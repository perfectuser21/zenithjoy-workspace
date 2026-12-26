import {readWorkflow} from './helpers/workflow-sources.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { loadContractsFromDisk, validateContracts, commanderContractsSpec, COMMANDER_SKILLS_DIR } from '../contracts-lib.mjs';

const keys = ['douyin_video_discovery', 'douyin_video_processing', 'douyin_comment_scoring', 'douyin_lead_outreach'];

test('四个Foundation合同绑定当前Commander Skill与唯一profile，拒绝旧wf_run执行身份', () => {
  const ctx = loadContractsFromDisk();
  for (const [index, key] of keys.entries()) {
    const doc = ctx.contracts[key];
    assert.equal(doc.commander_skill.name, `wf-${key}`, key);
    assert.equal(doc.runner, undefined);
    assert.equal(doc.runtime.kind, 'commander-foundation-v1');
    assert.equal(doc.runtime.profile_ref.path, `services/phone-adb-controller/registered-activity/profiles/${key}.json`);
    assert.notEqual(doc.execution_profile, 'codex_agent');
    const {profile,contract} = JSON.parse(readFileSync(join(ctx.repoRoot,doc.runtime.profile_ref.path),'utf8'));
    assert.equal(profile.commander.provider,'codex');
    const active = key === 'douyin_lead_outreach' ? '104-readonly' : 101 + index;
    assert.equal(profile.workflow_agent.workflow_skill,`services/phone-adb-controller/skills/douyin-leadgen-${active}/SKILL.md`);
    assert.ok(contract.activities.length);
    for(const {key: activity,runtime} of contract.activities) {
      assert.equal(runtime.entry,'host.mjs');
      assert.equal(runtime.executor_kind,'agent');
      assert.match(profile.skill_runtime.activities[activity].skill,/^services\/phone-adb-controller\/skills\/douyin-leadgen-activity-.*\/SKILL\.md$/);
    }
    const text = readWorkflow(join(COMMANDER_SKILLS_DIR, doc.commander_skill.name, 'SKILL.md')).toString('utf8');
    const frontmatter = parse(text.match(/^---\n([\s\S]*?)\n---/)[1]);
    assert.equal(frontmatter.name, doc.commander_skill.name);
    assert.equal(frontmatter.version, doc.commander_skill.version);
    assert.ok(text.includes(`runtime/skills/douyin-leadgen-${active}/SKILL.md`));
    const business = `douyin-leadgen-${101 + index}`;
    assert.ok(text.includes(`services/phone-adb-controller/skills/${business}/SKILL.md`));
    assert.ok(text.includes(`runtime/skills/${business}/SKILL.md`));
    assert.ok(text.includes('本run已验证的冻结部署清单'));
    assert.ok(text.includes('execution_path'), 'Activity独立方法必须读取本run真实冻结执行路径');
    assert.ok(text.includes('独立通用Checker'));
    assert.ok(text.includes('完整当前Activity Contract'));
    assert.ok(text.includes('runtime.checker_repair'));
    assert.ok(text.includes('未知不重做'));
    assert.equal(commanderContractsSpec(ctx).contracts[key], undefined, '不能把wf_run冒充codex_agent自动调用');
  }
  assert.deepEqual(validateContracts(ctx), []);
});

test('四个陪跑映射缺文件或版本漂移时原合同门禁拒绝', () => {
  for (const key of keys) {
    const missing = loadContractsFromDisk();
    missing.contracts[key].commander_skill = { name: 'wf-not_exist_leadgen', version: '0.1.0' };
    assert.ok(validateContracts(missing).some(e => e.includes(key) && /commander_skill.*不存在/.test(e)));
    const drift = loadContractsFromDisk();
    drift.contracts[key].commander_skill = { name: `wf-${key}`, version: '9.9.9' };
    assert.ok(validateContracts(drift).some(e => e.includes(key) && /commander_skill.*版本/.test(e)));
  }
});
