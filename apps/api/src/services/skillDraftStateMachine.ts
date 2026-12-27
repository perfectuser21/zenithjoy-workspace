export type SkillDraftStatus =
  | 'idle'
  | 'chatting'
  | 'generating' // legacy alias（保留兼容旧数据）
  | 'running'
  | 'needs_input'
  | 'done'
  | 'error';

const TRANSITIONS: Record<SkillDraftStatus, Partial<Record<string, SkillDraftStatus>>> = {
  idle: {},
  chatting: {},
  generating: { DONE: 'done', ERROR: 'error' },
  running: { DONE: 'done', ERROR: 'error', NEEDS_INPUT: 'needs_input' },
  needs_input: { ERROR: 'error' },
  done: {},
  error: {},
};

export function transition(current: SkillDraftStatus, action: string): SkillDraftStatus {
  return (TRANSITIONS[current]?.[action] as SkillDraftStatus) ?? current;
}
