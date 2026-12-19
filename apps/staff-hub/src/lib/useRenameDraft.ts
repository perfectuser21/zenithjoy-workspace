import { useId, useLayoutEffect, useRef, useState } from 'react';
import { markDraftDirty } from './draftGuard';

// 表名与列名均在失焦时保存。收到跨页切企广播或保存被旧会话拒绝时仍需让用户复制、重试或放弃。
export function useRenameDraft(name: string, save: (next: string) => Promise<boolean>) {
  const key = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const editing = draft !== null;

  useLayoutEffect(() => {
    if (!editing) return;
    markDraftDirty(key, true);
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);
    return () => {
      window.removeEventListener('beforeunload', guard);
      markDraftDirty(key, false);
    };
  }, [editing, key]);

  async function commit() {
    if (pending.current || draft === null) return;
    const next = draft.trim();
    if (!next || next === name) {
      setDraft(null);
      return;
    }
    pending.current = true;
    setSaving(true);
    try {
      if (await save(next)) setDraft(null);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return {
    editing,
    begin: () => setDraft(name),
    input: {
      value: draft ?? '',
      readOnly: saving,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => setDraft(event.target.value),
      onBlur: () => void commit(),
      onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          void commit();
        } else if (event.key === 'Escape' && !pending.current) {
          setDraft(null);
        }
      },
    },
  };
}
