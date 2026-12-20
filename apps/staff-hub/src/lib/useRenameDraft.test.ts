import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { hasUnsavedDraft } from './draftGuard';
import { useRenameDraft } from './useRenameDraft';

it('两个改名草稿独立登记，关闭其中一个不会解除另一个的切企保护', () => {
  const a = renderHook(() => useRenameDraft('表', vi.fn()));
  const b = renderHook(() => useRenameDraft('列', vi.fn()));
  act(() => { a.result.current.begin(); b.result.current.begin(); });
  a.unmount();
  expect(hasUnsavedDraft()).toBe(true);
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  b.unmount();
  expect(hasUnsavedDraft()).toBe(false);
});
