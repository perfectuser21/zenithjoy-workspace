import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import WorkbenchTablePage from '../pages/WorkbenchTablePage';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AuthProvider, useAuth } from './AuthContext';
import OrgSwitcher from '../components/OrgSwitcher';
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

function OrgTable() {
  const { currentOrgId } = useAuth();
  return currentOrgId ? (
    <Routes key={currentOrgId}><Route path="/tables/:tableId" element={<WorkbenchTablePage />} /></Routes>
  ) : null;
}

beforeEach(async () => {
  vi.stubGlobal('BroadcastChannel', class {
    set onmessage(fn: typeof message) { message = fn; }
    close() {}
    postMessage() {}
  });
  vi.stubGlobal('fetch', request.mockReset());
  vi.mocked(fetchOrgs).mockReset().mockResolvedValue(context('A'));
  vi.mocked(switchOrg).mockReset();
  render(<MemoryRouter initialEntries={['/tables/t']}><AuthProvider><OrgSwitcher />
    <OrgTable />
  </AuthProvider></MemoryRouter>);
  await waitFor(() => expect(screen.getByTestId('current-org-label')).toHaveTextContent('A'));
});
afterEach(() => { clearAllDrafts(); vi.unstubAllGlobals(); });

// 只替换入场数据与网格布局，编辑、改名请求和会话前提使用真实实现。
vi.mock('../lib/workbenchFetch', async original => ({
  ...await original<typeof import('../lib/workbenchFetch')>(),
  getTable: async () => ({ name: 'Table', fields: [{ field_id: 'f', name: 'Column', field_type: 'text' }] }),
  listViews: async () => ({ views: [{ view_id: 'v', name: 'Default', view_type: 'grid', filters: [], sorts: [], hidden_field_ids: [] }], active_view_id: 'v' }),
  listRows: async () => ({ rows: [], total: 0 }),
  listRowsWith: async () => ({ rows: [], total: 0 }),
  listRowTrash: async () => [],
}));
vi.mock('../components/WorkbenchRollupConfig', () => ({ default: () => null }));
vi.mock('../components/WorkbenchRowDetailPanel', () => ({ default: () => null }));
vi.mock('ag-grid-react', () => ({
  AgGridReact: ({ columnDefs }: { columnDefs: import('ag-grid-community').ColDef[] }) => {
    const col = columnDefs.find(c => c.headerComponentParams?.fieldId === 'f');
    if (!col) return null;
    const Header = col.headerComponent;
    return <Header displayName="Column" {...col.headerComponentParams} />;
  },
}));

for (const [label, input, path] of [
  ['Table', 'table-name-rename-input', '/tables/t'],
  ['Column', 'colhead-input-f', '/tables/t/fields/f'],
]) {
  it(label + ' 切企广播保留草稿，失焦写入携带原企业，409 后允许保留再取消', async () => {
    fireEvent.doubleClick(await screen.findByText(label));
    fireEvent.change(screen.getByTestId(input), { target: { value: '未提交' } });
    vi.mocked(fetchOrgs).mockResolvedValue(context('B'));
    await notify('B');
    expect(hasUnsavedDraft()).toBe(true);
    expect(screen.getByTestId('current-org-label')).toHaveTextContent('A');
    expect(request).not.toHaveBeenCalled();
    request.mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: { code: 'ORG_CONTEXT_CHANGED' } }) });
    fireEvent.blur(screen.getByTestId(input));
    await screen.findByTestId('table-page-error');
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toBe('/api/knowledge/db' + path);
    expect(new Headers(request.mock.calls[0][1].headers).get('If-Org-Match')).toBe('A');
    fireEvent.click(await screen.findByTestId('org-switch-draft-keep'));
    expect(screen.getByTestId(input)).toHaveValue('未提交');
    expect(hasUnsavedDraft()).toBe(true);
    fireEvent.keyDown(screen.getByTestId(input), { key: 'Escape' });
    expect(hasUnsavedDraft()).toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it(label + ' 未收到广播时仍按旧企业提交，拒绝后只可明确放弃草稿再切换', async () => {
    fireEvent.doubleClick(await screen.findByText(label));
    fireEvent.change(screen.getByTestId(input), { target: { value: '未提交' } });
    vi.mocked(fetchOrgs).mockResolvedValue(context('B'));
    request.mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: { code: 'ORG_CONTEXT_CHANGED' } }) });
    fireEvent.keyDown(screen.getByTestId(input), { key: 'Enter' });
    const discard = await screen.findByTestId('org-switch-draft-discard');
    expect(screen.getByTestId(input)).toHaveValue('未提交');
    expect(new Headers(request.mock.calls[0][1].headers).get('If-Org-Match')).toBe('A');
    fireEvent.click(discard);
    await waitFor(() => expect(screen.getByTestId('current-org-label')).toHaveTextContent('B'));
    expect(screen.queryByTestId(input)).toBeNull();
    expect(hasUnsavedDraft()).toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it(label + ' 正常提交只写一次，在收到成功回执后才解除保护', async () => {
    fireEvent.doubleClick(await screen.findByText(label));
    fireEvent.change(screen.getByTestId(input), { target: { value: '改名' } });
    let finish!: (value: unknown) => void;
    request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    fireEvent.keyDown(screen.getByTestId(input), { key: 'Enter' });
    fireEvent.blur(screen.getByTestId(input));
    expect(hasUnsavedDraft()).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][1].method).toBe('PATCH');
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ name: '改名' });
    await act(async () => finish({ ok: true, json: async () => ({ success: true, data: { field_id: 'f', name: '改名', field_type: 'text' } }) }));
    expect(screen.queryByTestId(input)).toBeNull();
    expect(hasUnsavedDraft()).toBe(false);
  });
}
