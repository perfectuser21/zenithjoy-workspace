import {test} from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {spawn, spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {phoneLockFixtureEnv} from './helpers/phone-lock-fixture.mjs';
const client=new URL('../adb-managed-client.py',import.meta.url).pathname;

function epochCalls(useCase) {
  const fixture = String.raw`
import importlib.util
import json
import sys
from types import SimpleNamespace
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('managed_client', sys.argv[1])
client = importlib.util.module_from_spec(spec)
spec.loader.exec_module(client)
case = sys.argv[2]
calls = []
identity = 'fixture-hardware'
locator = '127.0.0.1:15701'
transport = 'usb' if case == 'usb' else 'tcp'
target = identity if transport == 'usb' else locator
policy = {
    'schema_version': 2, 'transport': transport, 'port': 5045,
    'endpoint': 'tcp:127.0.0.1:5045', 'adb_bin': sys.executable,
    'adb_realpath': sys.executable,
}

def inspect(_policy):
    calls.append('inventory')
    return {'devices': [{'serial': target, 'state': 'device'}]}

def select_route(serial, endpoint):
    assert endpoint == policy['endpoint']
    if serial not in {device['serial'] for device in inspect(policy)['devices']}:
        raise ValueError('ADB_ROUTE_TARGET_UNAVAILABLE')

def authorize(_policy, serial, run_dir):
    assert (serial, run_dir) == (identity, '/fixture/run')
    calls.append('full-epoch-proof')
    if case == 'refused':
        raise ValueError('EPOCH_BUSINESS_DRIFT')
    if case == 'moved':
        return {'adb_serial': '127.0.0.1:15702'}
    return {'adb_serial': locator} if transport == 'tcp' else {}

def execve(binary, args, env):
    assert binary == sys.executable and env['ADB_SERVER_SOCKET'] == policy['endpoint']
    calls.append(['execute', args[6]])

instance = SimpleNamespace(verify_binary=lambda policy: None,
    authorize_epoch=authorize, adb_environment=lambda environment: {})
route = SimpleNamespace(read_host_policy=lambda: policy,
    instance_module=lambda: instance, select_route=select_route, inspect_managed_host=inspect)
with patch.dict(client.os.environ, {'ZJ_ADB_HOST_CONFIG': '/fixture/policy', 'WFR_RUN_DIR': '/fixture/run'}, clear=True), \
     patch.object(client, 'route_module', return_value=route), \
     patch.object(client, 'client_version', side_effect=lambda *args, **kwargs: calls.append('client-version')), \
     patch.object(client.os, 'execve', side_effect=execve):
    try:
        client.main(['-s', identity, 'get-state'])
    except ValueError as error:
        calls.append(['refused', str(error)])
print(json.dumps(calls))
`;
  const result = spawnSync('python3', ['-c', fixture, client, useCase], {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('云手机候选地址只触发一次执行前完整设备核验', () => {
  const calls = epochCalls('cloud');
  assert.equal(calls.filter(call => call === 'full-epoch-proof').length, 1);
  assert.deepEqual(calls.slice(-3), ['client-version', 'full-epoch-proof', ['execute', '127.0.0.1:15701']]);
});

test('云手机候选地址漂移或中央权限核验拒绝时不执行设备调用', () => {
  for (const [fixture, error] of [
    ['moved', 'ADB_MANAGED_DEVICE_IDENTITY_CHANGED'],
    ['refused', 'EPOCH_BUSINESS_DRIFT'],
  ]) {
    const calls = epochCalls(fixture);
    assert.deepEqual(calls.slice(-3), ['client-version', 'full-epoch-proof', ['refused', error]]);
    assert.ok(calls.every(call => call[0] !== 'execute'));
  }
});

test('USB物理手机仍以原始设备标识做一次完整核验', () => {
  const calls = epochCalls('usb');
  assert.deepEqual(calls, ['inventory', 'client-version', 'full-epoch-proof', ['execute', 'fixture-hardware']]);
});
async function fixture(t,{version='0029',devices='SER1\tdevice\nSER2\tdevice\n'}={}){
 const dir=mkdtempSync(join(tmpdir(),'managed-adb-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const requests=[],sockets=new Set();
 const server=net.createServer(c=>{sockets.add(c);c.on('close',()=>sockets.delete(c));c.on('error',()=>{});let bytes=Buffer.alloc(0);c.on('data',b=>{bytes=Buffer.concat([bytes,b]);if(bytes.length<4)return;const n=parseInt(bytes.subarray(0,4).toString(),16);if(bytes.length<4+n)return;const service=bytes.subarray(4,4+n).toString();requests.push(service);const value=service==='host:version'?version:service==='host:devices'?devices:null;if(value===null){c.end('FAIL0003bad');return;}const data=Buffer.from(value);c.end(Buffer.concat([Buffer.from('OKAY'+data.length.toString(16).padStart(4,'0')),data]));});});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{for(const c of sockets)c.destroy();server.close();});
 const port=server.address().port,config=join(dir,'config.json'),log=join(dir,'calls'),adb=join(dir,'adb');
 writeFileSync(adb,`#!/usr/bin/env python3\nimport json,sys,os\na=sys.argv[1:]\nwith open(${JSON.stringify(log)},'a') as f:f.write(json.dumps(a)+'\\n')\nif a==['version']: print('Android Debug Bridge version 1.0.41')\nelse:\n print(json.dumps({'args':a,'socket':os.environ.get('ADB_SERVER_SOCKET'),'vendor_keys':os.environ.get('ADB_VENDOR_KEYS'),'adb_port':os.environ.get('ANDROID_ADB_SERVER_PORT')}))\n`,{mode:0o755});
 const policy={schema_version:1,host_id:'xian-m4',transport:'usb',endpoint:`tcp:127.0.0.1:${port}`,forbidden_ports:[],adb_bin:adb};
 const save=()=>writeFileSync(config,JSON.stringify(policy),{mode:0o600});save();
 const run=(args,extra={})=>new Promise(resolve=>{const env={...process.env,HOME:dir,ZJ_ADB_HOST_CONFIG:config,...extra};const c=spawn('python3',[client,...args],{env});let out='',err='';c.stdout.on('data',b=>out+=b);c.stderr.on('data',b=>err+=b);c.on('close',status=>resolve({status,out,err}));});
 return {dir,port,config,log,adb,policy,save,run,requests,server};
}
test('受管设备命令只用policy binary/numeric host/port和精确serial',async t=>{
 const f=await fixture(t);const r=await f.run(['-s','SER1','shell','getprop','ro.product.model'],{DOUYIN_ADB_BIN:'/bad/override',ANDROID_ADB_SERVER_PORT:String(f.port),ADB_VENDOR_KEYS:'/wrong/caller-key'});assert.equal(r.status,0,r.err);const out=JSON.parse(r.out);assert.deepEqual(out.args,['-H','127.0.0.1','-P',String(f.port),'-s','SER1','shell','getprop','ro.product.model']);assert.equal(out.socket,f.policy.endpoint);assert.equal(out.vendor_keys,null);assert.equal(out.adb_port,null);
});
test('相同canonical-H/-P可接受，不能改变路由',async t=>{const f=await fixture(t);assert.equal((await f.run(['-H','127.0.0.1','-P',String(f.port),'-s','SER1','get-state'])).status,0);for(const args of [['-P','1','-s','SER1','get-state'],['-H','localhost','-s','SER1','get-state'],['-L',f.policy.endpoint,'devices']]){const r=await f.run(args);assert.notEqual(r.status,0);assert.match(r.err,/ADB_MANAGED_/);}});
test('所有server生命周期和全局绕过命令网络前拒绝',async t=>{const f=await fixture(t);for(const op of ['start-server','kill-server','server','nodaemon','connect','disconnect','reconnect','root','unroot','tcpip','usb']){const r=await f.run(['-s','SER1',op]);assert.notEqual(r.status,0,op);assert.match(r.err,/ADB_MANAGED_/);}assert.deepEqual(f.requests,[]);assert.equal(existsSync(f.log),false);});
test('无serial/其他serial/多serial/transport-ID及任意全局开关拒绝',async t=>{const f=await fixture(t);for(const a of [['shell','id'],['-s','OTHER','get-state'],['-s','SER1','-s','SER2','get-state'],['-t','1','shell','id'],['-a','devices']]){const r=await f.run(a);assert.notEqual(r.status,0);assert.match(r.err,/ADB_(MANAGED|ROUTE)_/);}});
test('devices走raw纯读，不启动client；version只检查本机client',async t=>{const f=await fixture(t);let r=await f.run(['devices','-l']);assert.equal(r.status,0,r.err);assert.match(r.out,/SER1\tdevice/);assert.equal(existsSync(f.log),false);r=await f.run(['version']);assert.equal(r.status,0,r.err);assert.match(r.out,/1\.0\.41/);assert.deepEqual(readFileSync(f.log,'utf8').trim().split('\n').map(JSON.parse),[['version']]);});
test('缺失/坏配置/不私有/显式空路径都不降级legacy',async t=>{const f=await fixture(t);for(const override of [{ZJ_ADB_HOST_CONFIG:join(f.dir,'missing')},{ZJ_ADB_HOST_CONFIG:''}]){const r=await f.run(['devices'],override);assert.notEqual(r.status,0);assert.match(r.err,/ADB_(HOST|MANAGED)_/);}chmodSync(f.config,0o644);const r=await f.run(['devices']);assert.notEqual(r.status,0);assert.match(r.err,/ADB_HOST_CONFIG_PERMISSIONS/);assert.deepEqual(f.requests,[]);});
test('默认HOME策略存在时启用；wrapper本身缺默认策略也拒绝',async t=>{const f=await fixture(t);const {mkdirSync}=await import('node:fs');mkdirSync(join(f.dir,'.config/zenithjoy'),{recursive:true});writeFileSync(join(f.dir,'.config/zenithjoy/adb-service.json'),JSON.stringify(f.policy),{mode:0o600});let r=await f.run(['-s','SER2','get-state'],{ZJ_ADB_HOST_CONFIG:undefined});assert.equal(r.status,0,r.err);rmSync(join(f.dir,'.config/zenithjoy/adb-service.json'));r=await f.run(['devices'],{ZJ_ADB_HOST_CONFIG:undefined});assert.notEqual(r.status,0);assert.match(r.err,/ADB_MANAGED_CONFIG_REQUIRED/);});
test('错误server协议和offline serial均在实际client动作前拒绝',async t=>{const f=await fixture(t,{version:'0028'});const r=await f.run(['-s','SER1','get-state']);assert.notEqual(r.status,0);assert.match(r.err,/ADB_(ROUTE|MANAGED)_/);assert.equal(existsSync(f.log),false);});
test('客户端协议不匹配拒绝设备动作，不调用kill/start',async t=>{const f=await fixture(t);writeFileSync(f.adb,readFileSync(f.adb,'utf8').replace('1.0.41','1.0.40'));const r=await f.run(['-s','SER1','get-state']);assert.notEqual(r.status,0);assert.match(r.err,/ADB_MANAGED_CLIENT_PROTOCOL/);assert.deepEqual(readFileSync(f.log,'utf8').trim().split('\n').map(JSON.parse),[['version']]);});
test('受管消费者均显式接入共享client且微信不再自启server',()=>{for(const name of ['douyin-phone-adb','wall-lib.sh','device-job-claimer.sh','phone-recovery.mjs'])assert.match(readFileSync(new URL('../'+name,import.meta.url),'utf8'),/adb-managed-client\.py/,name);const wx=readFileSync(new URL('../../wechat-moments-controller/wechat-moments-adb',import.meta.url),'utf8');assert.match(wx,/adb-managed-client\.py/);assert.doesNotMatch(wx,/"\$ADB" start-server/);});
test('显式环境端口错配/相对路径均拒绝且不调用client',async t=>{const f=await fixture(t);for(const extra of [{ADB_SERVER_SOCKET:'tcp:127.0.0.1:1'},{ANDROID_ADB_SERVER_PORT:'1'},{ANDROID_ADB_SERVER_ADDRESS:'localhost'},{DOUYIN_ADB_PORT:'1'},{ZJ_ADB_HOST_CONFIG:'relative.json'}]){const r=await f.run(['-s','SER1','get-state'],extra);assert.notEqual(r.status,0);assert.match(r.err,/ADB_(MANAGED|HOST)_/);}assert.equal(existsSync(f.log),false);});
test('raw devices也拒绝附加server，不因无serial绕过host守卫',async t=>{const f=await fixture(t),g=await fixture(t);f.policy.forbidden_ports=[g.port];f.save();const r=await f.run(['devices']);assert.notEqual(r.status,0);assert.match(r.err,/ADB_HOST_EXTRA_SERVER/);assert.equal(existsSync(f.log),false);});
test('offline及重复serial都拒绝，不运行实际设备命令',async t=>{for(const devices of ['SER1\toffline\n','SER1\tdevice\nSER1\tdevice\n']){const f=await fixture(t,{devices});const r=await f.run(['-s','SER1','get-state']);assert.notEqual(r.status,0);assert.match(r.err,/ADB_(HOST|ROUTE|MANAGED)_/);assert.equal(existsSync(f.log),false);}});
test('受管server未知时recovery在拿手机锁/USB动作前失败',async()=>{const {recoverPhones}=await import('../phone-recovery.mjs');const calls=[];await assert.rejects(recoverPhones({managed:true,targets:[{profile:'p',serial:'SER1'}],run:(bin,args)=>{calls.push([bin,...args]);return {status:2,stdout:''};},bins:{adb:'managed',ctl:'ctl',hub:'hub'},sleep:async()=>{},notify:async()=>true,state:{},now:1,log:()=>{}}),/ADB_MANAGED_UNAVAILABLE/);assert.deepEqual(calls,[['managed','devices']]);});
test('wall和controller实际调用在策略激活后忽略旧binary，未激活保legacy',async t=>{
 const f=await fixture(t);const env={...process.env,HOME:f.dir,ZJ_ADB_HOST_CONFIG:f.config,ADB:'/forbidden-legacy-adb',DOUYIN_ADB_BIN:'/forbidden-legacy-adb',DOUYIN_PYTHON_BIN:'python3',...phoneLockFixtureEnv(join(f.dir,'profiles'),join(f.dir,'tmp'))};
 writeFileSync(f.adb,readFileSync(f.adb,'utf8').replace("else:\n print(json.dumps", "elif a[-1:]==['get-state']: print('device')\nelif a[-2:]==['getprop','ro.product.model']: print('MODEL')\nelse:\n print(json.dumps"));
 const wallenv=join(f.dir,'wall.env');writeFileSync(wallenv,'ZJ_API_BASE=http://127.0.0.1:1\nZJ_LICENSE=fixture\n');
 const run=(bin,args,extra={})=>new Promise(resolve=>{const c=spawn(bin,args,{env:{...env,...extra}});let out='',err='';c.stdout.on('data',b=>out+=b);c.stderr.on('data',b=>err+=b);c.on('close',status=>resolve({status,out,err}));});
 const wall=new URL('../wall-lib.sh',import.meta.url).pathname;
 const r=await run('bash',['-c','. "$1"; wall_load_env && wall_adb -s SER1 get-state','fixture',wall],{ZJ_WALL_ENV:wallenv,ZJ_WALL_STATE_DIR:join(f.dir,'wall'),ZJ_WALL_LOG:join(f.dir,'wall.log')});assert.equal(r.status,0,r.err);assert.equal(r.out.trim(),'device');
 const reg=join(f.dir,'profiles');writeFileSync(reg,'p\tSER1\tMODEL\t1199\t2663\n');const c=await run('zsh',[new URL('../douyin-phone-adb',import.meta.url).pathname,'--profile','p','status'],{DOUYIN_PHONE_REGISTRY:reg});assert.equal(c.status,0,c.err);assert.match(c.out,/SER1 device MODEL/);
 const legacy=await run('bash',['-c','. "$1"; wall_load_env; printf "%s" "$ADB"','fixture',wall],{ZJ_ADB_HOST_CONFIG:undefined,ZJ_WALL_ENV:wallenv,ZJ_WALL_STATE_DIR:join(f.dir,'wall'),ADB:'/legacy-fixture'});assert.equal(legacy.out,'/legacy-fixture');
});
test('微信受管实际status走共享client且不调用start-server',async t=>{
 const f=await fixture(t),reg=join(f.dir,'profiles');writeFileSync(reg,'p\tSER1\tMODEL\t1199\t2663\n');writeFileSync(f.adb,readFileSync(f.adb,'utf8').replace("else:\n print(json.dumps", "elif a[-1:]==['get-state']: print('device')\nelif a[-2:]==['dumpsys','window']: print('mCurrentFocus=Window com.tencent.mm/.Main')\nelse:\n print(json.dumps"));
 const r=await new Promise(resolve=>{const c=spawn('zsh',[new URL('../../wechat-moments-controller/wechat-moments-adb',import.meta.url).pathname,'--profile','p','status'],{env:{...process.env,HOME:f.dir,ZJ_ADB_HOST_CONFIG:f.config,WECHAT_PHONE_REGISTRY:reg,WECHAT_ADB_BIN:'/bad/legacy'}});let out='',err='';c.stdout.on('data',b=>out+=b);c.stderr.on('data',b=>err+=b);c.on('close',status=>resolve({status,out,err}));});assert.equal(r.status,0,r.err);assert.match(r.out,/serial=SER1/);const calls=readFileSync(f.log,'utf8').trim().split('\n').map(JSON.parse);assert.ok(calls.some(x=>x[0]==='-H'&&x[4]==='-s'&&x[5]==='SER1'));assert.equal(calls.some(x=>x.includes('start-server')),false);
});
