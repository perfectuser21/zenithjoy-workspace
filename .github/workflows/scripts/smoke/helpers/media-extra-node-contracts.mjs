import {spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../../../../../',import.meta.url));
const contracts = new Map([
  ['prototype', 'apps/realtime-voice-mvp/server-local-contract.test.mjs'],
  ['ime', 'services/phone-adb-controller/__tests__/private-message-delta.test.mjs'],
  ['locator-operator', '.github/workflows/scripts/operator/rpa-locator-assist-probe.test.mjs'],
]);
const contract = contracts.get(process.argv[2]);
if (!contract) throw new Error('Unknown media contract');
const env={...process.env};for(const key of Object.keys(env))if(/API_KEY|SECRET|TOKEN|PASSWORD|PRIVATE_KEY/.test(key))delete env[key];
const result=spawnSync(process.execPath,['--test','--test-reporter=tap',contract],{cwd:root,env,encoding:'utf8'});process.stdout.write(result.stdout??'');process.stderr.write(result.stderr??'');
const count=label=>Number((result.stdout??'').match(new RegExp(`^# ${label} (\\d+)$`,'m'))?.[1]??NaN);
if(result.status!==0||!(count('tests')>0)||count('pass')!==count('tests')||count('skipped')!==0||count('fail')!==0)throw new Error('Node contract empty/skip/importfailure/failure cannot pass');
