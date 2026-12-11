import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {requireBusiness as need} from './native-business-task.mjs';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const hex=/^[a-f0-9]{64}$/;
function installedRecorder(ctx) {
  const runtime=path.join(os.homedir(),'.local/share/zenithjoy/scrcpy-sdk33-v3.3.4-header-flush-62cacd64');
  const verifier=fileURLToPath(new URL('./runtime/scrcpy-runtime.py',import.meta.url));
  need(sha(fs.readFileSync(ctx.python))===ctx.python_sha256,'QUALIFICATION_HOST_CHECKER_SOURCE');
  const result=spawnSync(ctx.python,['-I',verifier,'verify','--runtime-kind','sdk33','--runtime-root',runtime],
    {encoding:'utf8',timeout:10000,maxBuffer:65536});
  need(result.status===0,'QUALIFICATION_CAPTURE_TOOL_UNVERIFIED');
  return JSON.parse(result.stdout);
}
export function nativeRecordingSource(ctx,verifyRuntime=installedRecorder) {
  const config=fs.readFileSync(ctx.adb_host_config);
  need(fs.realpathSync(ctx.adb_host_config)===ctx.adb_host_config && sha(config)===ctx.adb_host_config_sha256,
    'QUALIFICATION_ADB_HOST_UNVERIFIED');
  const policy=JSON.parse(config);
  need(policy.schema_version===2 && policy.host_id===ctx.host && /^tcp:127\.0\.0\.1:[1-9]\d{0,4}$/.test(policy.endpoint) &&
    Number(policy.endpoint.split(':').at(-1))<=65535 && fs.realpathSync(policy.adb_realpath)===policy.adb_realpath &&
    sha(fs.readFileSync(policy.adb_realpath))===policy.adb_sha256,'QUALIFICATION_ADB_HOST_UNVERIFIED');
  const runtime=verifyRuntime(ctx);
  need(runtime.verified===true && path.isAbsolute(runtime.client_path) && path.isAbsolute(runtime.server_path) &&
    path.isAbsolute(runtime.library_directory) && hex.test(runtime.client_sha256) && hex.test(runtime.server_sha256),
    'QUALIFICATION_CAPTURE_TOOL_UNVERIFIED');
  need(typeof ctx.adb_serial==='string' && /^[A-Za-z0-9_.:-]+$/.test(ctx.adb_serial),'QUALIFICATION_ADB_BINDING_MISMATCH');
  return {schema:'native-scrcpy/v1',command:runtime.client_path,sha256:runtime.client_sha256,
    server_sha256:runtime.server_sha256,args:['-s',ctx.adb_serial,'--force-adb-forward','--no-window','--no-playback',
      '--video-bit-rate=1M','--max-fps=12','--audio-source=playback','--audio-dup','--require-audio'],
    env:{ADB:policy.adb_realpath,ADB_SERVER_SOCKET:policy.endpoint,SCRCPY_SERVER_PATH:runtime.server_path,DYLD_LIBRARY_PATH:runtime.library_directory}};
}
