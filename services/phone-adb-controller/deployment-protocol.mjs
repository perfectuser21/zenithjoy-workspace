// 完整整包事务的固定协议；旧候选只能准备实验，不能冒充具备回退能力。
export function commanderMap(release){
 const workflows={};for(const w of release.payload.workflows){const key=w.payload.key;need(key&&!workflows[key],'冻结workflow key为空/重复');workflows[key]={snapshot_sha256:w.payload_sha256};}return{[release.id]:{workflows}};
}
const need=(ok,message)=>{if(!ok)throw Error('phone deployment protocol: '+message);};
export const V1='phone-package-transaction-v1',V2='phone-package-transaction-v2';
export function installationProtocol(value){
 const protocol=Object.hasOwn(value??{},'protocol')?value.protocol:V1;
 need(protocol===V1||protocol===V2,'unknown installation protocol');
 return protocol;
}
// a0ff7137a 的两份只读助手；旧会话控制 RPC 永久冻结，不授予 Commander 入口。
export const frozenHelpers=Object.freeze({
 'commander/wf-agent-handoff.py':'011d221a520190a77bb21d328cbc1b4d4138a8509752b2cb5ef5d63c5cc0ee50',
 'commander/wf-agent-lib.py':'290b2dc9bdcaddee59af3a85104f48472c9f91765b69c7845aafdd1828ea6b0a',
});
export function verifyFrozenHelper(path,sha){
 for(const [name,pin] of Object.entries(frozenHelpers))
  if(path===name||path?.endsWith('/'+name))need(sha===pin,'V2_HELPER_DRIFT');
}
export const retiredRuntimeFiles=Object.freeze([
 'wf-run.sh', 'wf-run-lib.sh', 'harvest-cron.sh', 'harvest-fallback.sh',
 'commander/AGENTS.md',
 'official-agent-control.mjs',
 'official-child-host.mjs',
 'single-video-recovery.js',
 'single-video-recovery-authority.js',
 'single-video-recovery-0353.js',
 'single-video-recovery-0353-authority.js',
 'qualification-maintenance-commander.mjs', 'official-skill-owner.mjs',
 'official-commander-sdk.mjs', 'legacy-commander-cli.mjs', 'commander-owner-reconcile.mjs',
 'official-model-turn.mjs',
 'official-owner-read-connection.mjs',
 'runner-official-commander.mjs',
 'leadgen-skill-agent.mjs',
 'official-gateway-dependencies.mjs',
 'official-gateway-runtime.json',
 'official-gateway-runtime.mjs',
 'vendor/official-gateway-client.LICENSE.txt',
 'vendor/official-gateway-client.mjs',
 'vendor/official-gateway-sdk.json',
]);
export const retiredGatewayFiles=Object.freeze([
 ...retiredRuntimeFiles,
 'scripts/build-official-gateway-sdk.mjs',
 'scripts/official-gateway-sdk-inputs.json',
 'cmdr-escort.txt',
 'cmdr-stream.txt'
]);
export const retiredInstallationFiles=Object.freeze([...retiredGatewayFiles,'deployment-effects.py'].sort());
export function verifyRetiredComponents(plan){
 need(!Object.hasOwn(plan,'commander_releases')&&
  !Object.values(plan.releases??{}).some(r=>r?.payload?.components?.some(
   c=>c.path?.startsWith('services/phone-adb-controller/commander/')||
    c.path==='services/phone-adb-controller/deployment-effects.py'||
    retiredGatewayFiles.some(name=>c.path==='services/phone-adb-controller/'+name))),'新版计划不能混入旧 Commander');
}
export function mmvScriptRoot(protocol){
 need(protocol===V1||protocol===V2,'unknown remote script protocol');
 return protocol===V1?'.openclaw/leadgen-scripts':'.local/share/zenithjoy/leadgen-scripts';
}
export function fixedPackageProtocol(bytes){
 const raw=bytes.toString().trim();
 for(const protocol of [V1,V2])if(raw===JSON.stringify({protocol}))return protocol;
 throw Error('unsupported fixed deployment protocol');
}
export function verifyTransactionProtocol(bytes){
 const value=JSON.parse(bytes);
 need(JSON.stringify(value)==='{"protocol":"phone-package-transaction-v1"}','unsupported protocol');
 return true;
}
export function inheritedDeploymentStdio(env){
 const values=['WF_DEPLOY_LOCK_FD','WF_DEPLOY_RESPONSE_FD'].map(key=>{
  need(/^[0-9]+$/.test(env[key]||''),'invalid descriptor');const n=Number(env[key]);
  need(Number.isSafeInteger(n)&&n>=3&&n<=1024,'invalid descriptor');return n;
 });
 need(values[0]!==values[1],'duplicate descriptor');
 const stdio=Array(Math.max(...values)+1).fill('ignore');stdio[1]='inherit';stdio[2]='inherit';
 for(const n of values)stdio[n]=n;return stdio;
}
export function restorationPlan(releases,manifests){
 const protocol=installationProtocol(manifests.mmv);
 const repo='perfectuser21/zenithjoy-workspace',sha=manifests.mmv.source_commit;
 need(/^[a-f0-9]{40}$/.test(sha),'invalid previous source');
 for(const target of ['xian-m4','mmv']){
  const r=releases[target],m=manifests[target];
  need(installationProtocol(m)===protocol,'previous protocol mismatch');
  if(protocol===V2)need(m.target===target&&m.environment==='production'&&typeof m.observation_id==='string'&&m.observation_id.length,'previous manifest identity');
  need(r?.id===m?.release_id&&r.target===target&&r.environment==='production','previous native release identity');
  need(m.source_repo===repo&&m.source_commit===sha&&r.payload.components.some(c=>c.kind==='repo'&&c.repo===repo&&c.revision===sha),'previous source mismatch');
 }
 const plan={source_repo:repo,source_commit:sha,environment:'production',release_ids:Object.fromEntries(Object.entries(releases).map(([host,r])=>[host,r.id])),releases};
 if(protocol===V1)return {...plan,commander_releases:commanderMap(releases.mmv)};
 verifyRetiredComponents(plan);
 return {...plan,protocol};
}
