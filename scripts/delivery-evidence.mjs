export const gates = ['L1 Process', 'L2 Consistency', 'L3 Code', 'L4 E2E', 'L4 Runtime', 'Integration',
  'Core Regression', 'Android CI', 'Line02 Lead', 'Orphan E2E', 'Smoke Glob', 'WeChat CS']
  .map(name => name + ' Gate Passed').concat('Skill source ownership', 'Smoke Glob Runner');
export const mergeCriterion = '同 HEAD 原生 CI、独立验证、按保护合并后读回 main 和原单交接';

export function bindingIssue(criterion, digest, evidence, head, mergeSha) {
  if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/i.test(digest)) return { reason: '缺验收项绑定证据' };
  const entries = evidence.filter(e => typeof e?.sha256 === 'string' && e.sha256.toLowerCase() === digest.toLowerCase());
  if (entries.some(e => /^\s*(FAIL|FAILED|FAILURE|ERROR)\s*$/i.test(e.result))) {
    return { reason: '验收项证据失败', failed: true };
  }
  if (!entries.some(e => e.sha256 === digest)) return { reason: '缺验收项绑定证据' };
  if (entries.some(e => e.head_sha !== undefined && e.head_sha !== head)) return { reason: '验收项 HEAD 不符' };
  const receipt = criterion === mergeCriterion && /^[a-f0-9]{40}$/.test(mergeSha) && entries.length === 1 &&
    entries[0].result === `MERGED ${mergeSha}，${gates.length}/${gates.length}`;
  if (!receipt && entries.some(e => typeof e.result !== 'string' || !/^PASS(?:\+NOTES)?$/i.test(e.result.trim()))) {
    return { reason: '验收项 result 非标准', hint: '（应为 PASS 或 PASS+NOTES）' };
  }
}
