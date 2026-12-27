import { describe, it, expect } from 'vitest';
import { transition } from '../skillDraftStateMachine';

describe('skillDraftStateMachine — transition', () => {
  it('不再通过创建、续聊、生成或回答恢复旧路径', () => {
    expect(transition('idle', 'CREATE')).toBe('idle');
    expect(transition('idle', 'SEND_MESSAGE')).toBe('idle');
    expect(transition('chatting', 'GENERATE')).toBe('chatting');
    expect(transition('error', 'GENERATE')).toBe('error');
    expect(transition('error', 'SEND_MESSAGE')).toBe('error');
    expect(transition('needs_input', 'ANSWER')).toBe('needs_input');
  });

  it('generating → done（DONE）/ error（ERROR）（legacy alias，兼容旧数据）', () => {
    expect(transition('generating', 'DONE')).toBe('done');
    expect(transition('generating', 'ERROR')).toBe('error');
  });

  it('running → done（DONE）/ error（ERROR）/ needs_input（NEEDS_INPUT）', () => {
    expect(transition('running', 'DONE')).toBe('done');
    expect(transition('running', 'ERROR')).toBe('error');
    expect(transition('running', 'NEEDS_INPUT')).toBe('needs_input');
  });

  it('待输入时仍能处理失败回执', () => {
    expect(transition('needs_input', 'ERROR')).toBe('error');
  });

  it('done 是终态，任何 action 都不再转移', () => {
    expect(transition('done', 'SEND_MESSAGE')).toBe('done');
    expect(transition('done', 'GENERATE')).toBe('done');
  });

  it('未知 action 不改变当前状态', () => {
    expect(transition('chatting', 'UNKNOWN_ACTION')).toBe('chatting');
  });
});
