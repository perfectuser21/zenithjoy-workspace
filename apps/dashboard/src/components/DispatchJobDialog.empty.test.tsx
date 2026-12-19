import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import DispatchJobDialog from './DispatchJobDialog';
import type { ScheduleDevice } from '../api/schedule.api';

afterEach(cleanup);
it('旧脚本任务退役后，真实目录显示空状态且不能派发', () => {
  const devices = [{ agent_id: 'test', name: '测试工作机', serial: 'TEST', online: true, depts: [], quotas: [], slots: [] }] as unknown as ScheduleDevice[];
  render(<DispatchJobDialog devices={devices} defaultAgentId="test" onClose={() => {}} onDone={() => {}} />);
  expect(screen.getByTestId('no-jobs')).toHaveTextContent(/还没有可派的活/);
  expect(screen.queryAllByTestId('job-option')).toHaveLength(0);
  expect(screen.queryByRole('button', { name: '派下去' })).toBeNull();
});
