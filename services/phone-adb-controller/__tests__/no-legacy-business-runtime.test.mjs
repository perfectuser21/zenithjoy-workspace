import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {canonical,digest} from '../canonical-json.mjs';

test('四条获客流程的旧预制运行链不再存在',()=>{
 for(const file of ['runtime-definition.mjs','runtime-receipts.mjs','runtime-binding.mjs','native-task-lease.mjs','producer-descriptor.mjs','collection-acceptance-probe.mjs','leadgen-sampled-admission.js','standalone-skill-authority.mjs','public-preflight-route.mjs','epoch-source-compatibility.mjs','wf-run.sh','wf-run-lib.sh','workflow-result.sh'])
  assert.equal(existsSync(new URL(`../${file}`,import.meta.url)),false,`${file} 必须物理删除`);
});
test('共享证据摘要与执行计划身份仍以通用实现一致',()=>{
 const a={z:4,a:{z:3,b:2}},b={a:{b:2,z:3},z:4};
 assert.equal(canonical(a),canonical(b));assert.equal(digest(a),digest(b));
 const registry=readFileSync(new URL('../registered-activity/profiles/douyin_video_processing.json',import.meta.url),'utf8');
 assert.ok(registry.includes('douyin_video_processing'));
});
test('双机部署核验不再要求已退役的旧业务运行器',()=>{
 const source=readFileSync(new URL('../deployment-backend.mjs',import.meta.url),'utf8');
 assert.doesNotMatch(source,/['"]runtime-definition\.mjs['"]/);
 assert.match(source,/['"]canonical-json\.mjs['"]/);
});

test('旧获客评论评分及业务 outbox 预制执行器已物理删除',()=>{
 for(const file of ['sort-comments.js','sort-comments-lib.js','judge-comment.js','judge-recipient.js','lead-record-outbox.js','leadgen-policy-review.js','leadgen-score-context.js','leadgen-score-exclusion.js','leadgen-committed-partial.js','leadgen-frozen-policy-evidence.js','queued-recipient-evidence.js'])
  assert.equal(existsSync(new URL(`../${file}`,import.meta.url)),false,`${file} 必须物理删除`);
 assert.equal(existsSync(new URL('../../../scripts/leadgen-bridge-revalidate.cjs',import.meta.url)),false);
});
test('部署清单不会重新打包已删除的旧运行和评分文件',()=>{
 const source=readFileSync(new URL('../deploy.sh',import.meta.url),'utf8');
 const start=source.indexOf('MMV_JS_FILES=('),end=source.indexOf('# 在任何SSH前',start);
 assert.ok(start>=0&&end>start);
 const declarations=source.slice(start,end);
 for(const file of ['runtime-definition.mjs','runtime-receipts.mjs','runtime-binding.mjs','native-task-lease.mjs','producer-descriptor.mjs','collection-acceptance-probe.mjs','wf-run.sh','wf-run-lib.sh','workflow-result.sh','leadgen-sampled-admission.js','sort-comments.js','judge-comment.js','lead-record-outbox.js'])
  assert.equal(declarations.includes(file),false,`${file} 不得重新打包`);
});
test('Python 设备诊断只接受通用 phone_scope，拒绝旧业务 scope 和跨版本快照',async()=>{
 const python=String.raw`import hashlib,importlib.util,json,sys
from pathlib import Path
spec=importlib.util.spec_from_file_location('policy',sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
source='a'*40; run='12345678-1234-4234-8234-123456789abc'; task='12345678-1234-4234-8234-123456789abd'
def make():
 b={'foundation_worker':{'protocol':'commander-foundation-v1','run_id':run,'task_id':task},'deployment':{'source_commit':source},'phone_scope':{'source_commit':source}}
 b['snapshot_sha256']=hashlib.sha256(json.dumps(b,sort_keys=True,separators=(',',':'),ensure_ascii=False,allow_nan=False).encode()).hexdigest();return b
ctx={'manifest':{'source_commit':source}}
b=make(); assert m.frozen_verifier_identity(ctx,Path('/tmp')/run,b)[0]['task_id']==task
for name,mut in [('old',lambda x:x.update(discovery_phone_scope=x.pop('phone_scope'))),('tamper',lambda x:x['phone_scope'].update(source_commit='b'*40)),('legacy',lambda x:x.update(standalone_skill={'protocol':'codex-exec-v1'}))]:
 x=make();mut(x)
 if name!='tamper':
  body={k:v for k,v in x.items() if k!='snapshot_sha256'};x['snapshot_sha256']=hashlib.sha256(json.dumps(body,sort_keys=True,separators=(',',':'),ensure_ascii=False,allow_nan=False).encode()).hexdigest()
 try:m.frozen_verifier_identity(ctx,Path('/tmp')/run,x)
 except (ValueError,KeyError,TypeError):pass
 else:raise AssertionError(name+' accepted')
`;
 const module=new URL('../adb-host-instance-policy.py',import.meta.url);
 const {spawnSync}=await import('node:child_process');
 const result=spawnSync('python3',['-I','-c',python,module.pathname],{encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);
});
test('通用设备子进程不能把 137 异常退出按业务路径特判为安全返回',async()=>{
 const {classifyLeafReturn}=await import('../collection-leaf-producer.mjs');
 for(const code of [0,1])assert.equal(classifyLeafReturn({code,signal:null,tainted:false,stderr:Buffer.alloc(0)}),true);
 for(const result of [{code:137,signal:null,tainted:false,stderr:Buffer.alloc(0)},{code:0,signal:'SIGTERM',tainted:false,stderr:Buffer.alloc(0)},{code:0,signal:null,tainted:true,stderr:Buffer.alloc(0)}])
  assert.equal(classifyLeafReturn(result),false);
 const source=readFileSync(new URL('../collection-leaf-producer.mjs',import.meta.url),'utf8');
 assert.doesNotMatch(source,/douyin-leadgen-ui/);
});
test('共享设备权限模块不含 101 专用旧冻结锁分支',()=>{
 const source=readFileSync(new URL('../public-domain-authority.mjs',import.meta.url),'utf8');
 assert.doesNotMatch(source,/code101LockAuthority|cloud-101-epoch-source-compatibility|bindPublicCodePreflightLock|readPublicCodePreflightLock/);
 assert.match(source,/export function publicDomainTaskMatches/);
});

test('设备启动入口不再派发旧获客专属迁移，同时保留真实启动校验', async()=>{
 const {main}=await import('../device-epoch-fence-review.mjs');
 for(const command of ['fence-plan','fence-materialize','fence-apply','fence-resume-plan','fence-resume-apply','fence-resume-inspect','fence-resume-auth-prepare'])
  await assert.rejects(main([command]), error=>error.code==='USAGE_inspect_TASK_STATE_or_diagnose_TASK_STATE_EMPTY_DIRECTORY');
 const review=readFileSync(new URL('../device-epoch-fence-review.mjs',import.meta.url),'utf8');
 assert.match(review,/verify-startup/);
});

test('旧业务结果校验器不能再进入新 Skill 运行配置',()=>{
 assert.equal(existsSync(new URL('../registered-activity/business-readback-verifier.mjs',import.meta.url)),false);
 const source=readFileSync(new URL('../registered-activity/profile-definition.mjs',import.meta.url),'utf8');
 assert.doesNotMatch(source,/business-readback-verifier\.mjs|sharedReadbackVerifier/);
});

test('102 播放轨迹预写判断已退役',()=>{
 for(const file of ['native-playback-rail.mjs','native-playback-thumb.mjs'])
  assert.equal(existsSync(new URL(`../${file}`,import.meta.url)),false,`${file} 必须物理删除`);
});
test('旧悦升设备迁移执行器不再进入新版本，历史只读验证继续保留',()=>{
 for(const part of ['migration','issuer','execution','readback','plan','local-lock','host-reads'])
  assert.equal(existsSync(new URL(`../device-epoch-fence-yuesheng-${part}.mjs`,import.meta.url)),false,part);
 const admission=readFileSync(new URL('../device-epoch-fence-admission.mjs',import.meta.url),'utf8');
 assert.match(admission,/phone-candidates/);
 assert.match(admission,/record\.migration\.binding_sha256/);
 assert.match(admission,/yuesheng-adb-daemon-binding\.py/);
});
