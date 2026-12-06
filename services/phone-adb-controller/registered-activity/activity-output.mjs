import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {digest,isRecord,requireBinding,safeEntry} from './binding.mjs';

function ownedFile(file,originalProposal=false) {
  const directory=path.dirname(file), parent=fs.lstatSync(directory);
  requireBinding(fs.realpathSync(file)===file && parent.isDirectory() && parent.uid===process.getuid() &&
    !(parent.mode&0o077),'handoff_archive');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try {
    const stat=fs.fstatSync(fd);
    requireBinding(stat.isFile() && stat.nlink===1 && stat.uid===process.getuid() &&
      !(stat.mode&(originalProposal?0o022:0o077)) && stat.size>0 && stat.size<=4*1024*1024,'handoff_archive');
    const bytes=fs.readFileSync(fd);
    const end=fs.fstatSync(fd), named=fs.lstatSync(file);
    requireBinding(end.ctimeMs===stat.ctimeMs && end.mtimeMs===stat.mtimeMs && bytes.length===stat.size &&
      named.ino===stat.ino && named.dev===stat.dev && fs.realpathSync(file)===file,'handoff_archive');
    return bytes;
  } finally {fs.closeSync(fd);}
}

export function verifiedDelivery(activity,result) {
  return Boolean(activity.acceptance?.document?.delivery && result?.schema_version===1 &&
    ['completed','empty'].includes(result.status));
}

export function readActivityOutput({profile,run,activity,identity,input,result,canonicalDigest}) {
  const id=identity?.action_id, control=profile.skill_runtime.control_dir;
  requireBinding(safeEntry(control) && /^[0-9a-f]{64}$/.test(id??'') && input.action_id===id &&
    identity.task_id===run.task_id && identity.run_id===run.run_id && identity.activity_key===activity.key &&
    identity.definition_sha256===run.definition_sha256 && /^[0-9a-f]{64}$/.test(identity.input_sha256??''),
    'handoff_identity');
  const root=path.join(profile.cwd,control,run.run_id,'actions',id);
  const source=[path.join(root,'handoff','manifest.json'),path.join(root,'proposal.json')];
  const bytes=source.map((file,index)=>ownedFile(file,index===1));
  const [manifest,proposal]=bytes.map(value=>JSON.parse(value));
  requireBinding(manifest.format==='activity-handoff/v1' && isDeepStrictEqual(manifest.identity,identity),'handoff_identity');
  const evidence=Object.hasOwn(proposal,'handoff')?proposal.handoff:proposal.evidence;
  const payload={outputs:proposal.outputs,evidence};
  requireBinding(isRecord(payload.outputs) && isRecord(evidence) && isDeepStrictEqual(manifest.outputs,payload.outputs) &&
    manifest.binding_sha256===canonicalDigest({identity,delivery:activity.acceptance.document.delivery,payload}),'handoff_archive');
  const verified=result.outputs;
  const envelope=isRecord(verified) && Object.keys(verified).sort().join(',')==='evidence,outputs' &&
    isDeepStrictEqual(verified.outputs,manifest.outputs) && isDeepStrictEqual(verified.evidence,evidence);
  requireBinding(isDeepStrictEqual(verified,manifest.outputs)||envelope,'handoff_output_mismatch');
  return {outputs:manifest.outputs, source:source.map((file,i)=>({file,originalProposal:i===1,sha256:digest(bytes[i])}))};
}

export function requireActivityOutputUnchanged(source) {
  requireBinding(source.every(({file,originalProposal,sha256})=>digest(ownedFile(file,originalProposal))===sha256),'handoff_archive_drift');
}
