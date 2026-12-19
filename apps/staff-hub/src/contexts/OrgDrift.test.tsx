import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AuthProvider } from './AuthContext';
import OrgSwitcher from '../components/OrgSwitcher';
import KnowledgeNewPage from '../pages/KnowledgeNewPage';
import { knowledgeJson } from '../lib/knowledgeFetch';
import { clearAllDrafts, hasUnsavedDraft } from '../lib/draftGuard';
import { fetchOrgs, switchOrg } from '../api/orgContext';

vi.mock('../api/betterAuth', () => ({ getSession: async () => ({ user: { id: 'u', name: '甲' } }) }));
vi.mock('../api/orgContext', () => ({ fetchOrgs: vi.fn(), switchOrg: vi.fn() }));

const context = (id: string) => ({
  active_org_id: id,
  needs_selection: false,
  orgs: ['A', 'B'].map(org_id => ({ org_id, name: org_id, role: 'member' })),
});
let message: (ev: { data: { type: string; orgId: string } }) => void;
const notify = (orgId: string) => act(async () => message({ data: { type: 'switch', orgId } }));
const request = vi.fn();
beforeEach(async () => {
  vi.stubGlobal('BroadcastChannel', class {
    set onmessage(fn: typeof message) { message = fn; }
    close() {}
    postMessage() {}
  });
  vi.stubGlobal('fetch', request.mockReset());
  vi.mocked(fetchOrgs).mockReset().mockResolvedValue(context('A'));
  vi.mocked(switchOrg).mockReset();
  render(<AuthProvider><OrgSwitcher /><KnowledgeNewPage /></AuthProvider>);
  await waitFor(() => expect(screen.getByTestId('current-org-label')).toHaveTextContent('A'));
});
afterEach(() => { clearAllDrafts(); vi.unstubAllGlobals(); });

it('跨页消息只触发会话回读，不从广播取身份', async () => {
  await notify('B');
  expect(fetchOrgs).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId('current-org-label')).toHaveTextContent('A');
});

it('旧页草稿不随会话漂移，遗漏广播时依旧按原组织前提提交并在冲突后保留草稿', async () => {
  fireEvent.change(screen.getByTestId('knowledge-conclusion'), { target: { value: '草稿内容' } });
  vi.mocked(fetchOrgs).mockResolvedValue(context('B'));
  request.mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: { code: 'ORG_CONTEXT_CHANGED' } }) });
  fireEvent.click(screen.getByTestId('knowledge-submit'));
  await screen.findByTestId('knowledge-submit-result');
  expect(new Headers(request.mock.calls[0][1].headers).get('If-Org-Match')).toBe('A');
  fireEvent.click(await screen.findByTestId('org-switch-draft-keep'));
  expect(screen.getByTestId('current-org-label')).toHaveTextContent('A');
  expect(screen.getByTestId('knowledge-conclusion')).toHaveValue('草稿内容');
  expect(hasUnsavedDraft()).toBe(true);
});

it('本页切换允许取消，不丢未保存输入', async () => {
  vi.stubGlobal('confirm', vi.fn(() => false));
  fireEvent.change(screen.getByTestId('knowledge-conclusion'), { target: { value: '草稿' } });
  fireEvent.click(screen.getByTestId('org-switcher-trigger'));
  fireEvent.click(screen.getByTestId('org-option-B'));
  expect(switchOrg).not.toHaveBeenCalled();
  expect(hasUnsavedDraft()).toBe(true);
});

it('已切换后丢弃原组织延迟解析的数据', async () => {
  let finish!: (value: unknown) => void;
  const body = new Promise(resolve => { finish = resolve; });
  request.mockResolvedValue({ ok: true, status: 200, json: () => body });
  const pending = knowledgeJson('/api/knowledge/db/tables');
  vi.mocked(fetchOrgs).mockResolvedValue(context('B'));
  await notify('B');
  expect(screen.getByTestId('current-org-label')).toHaveTextContent('B');
  finish({ success: true, data: 'A 的数据' });
  await expect(pending).rejects.toMatchObject({ code: 'ORG_CONTEXT_CHANGED' });
});
