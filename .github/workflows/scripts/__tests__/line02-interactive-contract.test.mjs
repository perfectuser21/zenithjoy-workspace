import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
const read = path => readFileSync(path,'utf8');
test('retired web and Kotlin workflows are absent from automatic CI',()=>{
 for(const name of ['e2e-line02-keyword-comment.yml','e2e-line02-android-collect.yml','nightly-real-machine-staging.yml']) assert.equal(existsSync('.github/workflows/'+name),false);
});
test('retired Kotlin-only tests cannot remain in the active L1 real-device suite',()=>{
 const ci=read('.github/workflows/ci-l1-process.yml');
 for(const name of ['line02-android-collect-realmachine-smoke.agent-id','line02-android-collect-realmachine-smoke.ui-bounds','stage2-comment-await','dm-search-input-await','collect-poll-diagnostics','douyin-launch-gesture-fallback','smoke-device-readiness']){
  assert.equal(existsSync('.github/workflows/scripts/__tests__/'+name+'.test.sh'),false,name);
  assert.ok(!ci.includes(name+'.test.sh'),name);
 }
 for(const name of ['smoke-adb-binding-and-state-isolation','smoke-logcat-narrowing'])assert.ok(ci.includes(name+'.test.sh'),name+' mixed shared guard remains');
});
