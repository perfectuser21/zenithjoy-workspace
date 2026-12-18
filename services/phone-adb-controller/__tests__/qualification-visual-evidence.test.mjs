import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';
import {verifyActivityAgentDecision} from '../qualification-agent-decision.mjs';

const archive = JSON.parse(fs.readFileSync(new URL('../leadgen-foundation/sources/102.json',import.meta.url)));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function fixture(t) {
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'qualification-visual-input-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const host=path.join(root,'host');
  for(const folder of ['native','receipts','qualification']) fs.mkdirSync(path.join(host,folder),{recursive:true,mode:0o700});
  function file(relative,value) {
    const filename=path.join(host,relative);
    const bytes=typeof value==='string'?value:JSON.stringify(value);
    fs.writeFileSync(filename,bytes,{mode:0o600});
    return {path:filename,sha256:hash(bytes)};
  }
  const name='qualification/visual-evidence.mjs',entry=archive.files[name];
  assert.equal(hash(entry.source),entry.sha256);
  const {loadQualificationVisualEvidence,primaryJudgeEvidence}=await import(pathToFileURL(file(name,entry.source).path));
  const videoId='7710295517595719291', identity={task_id:'fixture-task',run_id:'visual-run',run_tag:'visual-run'};
  const audio=file('native/source.wav','audio fixture');
  const video=file('receipts/video.json',{
    state:'terminal',binding:{activity:'qualification',args:['current-video-link'],identity},
    result:{exit_code:0,stdout:`video_id=${videoId}\n`},
  });
  const panels=['A','B','C','D','E'].map((label,index)=>{
    const frame=`receipts/${label}.png`,asset=file(frame,label+' fixture image bytes');
    return {label,frame,sha256:asset.sha256,pts_seconds:index+10};
  });
  const recording=file('native/source.mkv','video fixture'),sheet=file('receipts/sheet.jpg','five frames fixture');
  const coverage=file('receipts/coverage.json',{panels,recording,sheet_sha256:sheet.sha256});
  const proof={schema:'activity-evidence/v1',identity:{...identity,workflow:'102'},qualification_evidence:{
    audio,video_identity:video,coverage_json:coverage,coverage_image:sheet,recording,
    visual_observations:[{label:'B',text:'AI 简历工作台'},{label:'D',text:'PDF 导出'}],
  }};
  const proofPath=path.join(root,'proof.json');
  const save=(value=proof)=>fs.writeFileSync(proofPath,JSON.stringify(value),{mode:0o600});
  save();
  const policy={company_id:'company',tenant_id:'tenant',policy_id:'policy',version:34};
  const context={...policy,line:'example',source_commit:'a'.repeat(40),business_deadline_ms:Date.now()+20000,
    tasks:{'102':identity},verification:{proof_manifest_path:proofPath}};
  const input={context,video_id:videoId,audio:audio.path,artifact_dir:path.join(root,'journal')};
  const audioSha=audio.sha256;
  const read=()=>loadQualificationVisualEvidence({context,videoId,audio:audio.path,audioSha});
  return {input,proof,save,read,primaryJudgeEvidence};
}

test('资格画面原件与同一视频、音频和运行绑定',async t=>{
  const f=await fixture(t);
  const visual=f.read();
  assert.deepEqual(visual.frames.map(frame=>frame.label),['B','D']);
  const evidence=f.primaryJudgeEvidence('原话',visual);
  for(const text of ['原话','AI 简历工作台','PDF 导出'])assert.ok(evidence.includes(text));
  f.proof.qualification_evidence.audio.sha256='0'.repeat(64);
  f.save();
  assert.throws(f.read,/VISUAL_AUDIO_BINDING/);
});

test('画面缺失或视频绑定变化时拒绝交付',async t=>{
  const f=await fixture(t);
  const evidence=f.proof.qualification_evidence;
  const original=evidence.visual_observations;
  delete evidence.visual_observations;
  f.save();
  assert.throws(f.read,/VISUAL_OBSERVATIONS_REQUIRED/);
  evidence.visual_observations=original;
  const video=evidence.video_identity;
  const changed=fs.readFileSync(video.path,'utf8').replace(f.input.video_id,'7710295517595719292');
  fs.writeFileSync(video.path,changed);
  video.sha256=hash(changed);
  f.save();
  assert.throws(f.read,/VISUAL_VIDEO_BINDING/);
});

test('历史 Agent 结论核对同一动作同一尝试的受管准备原件',async t=>{
  const f=await fixture(t),transcript='模型原始转写中的明确依据';
  const dossier={scope:{video_id:f.input.video_id},visual:f.read(),transcript};
  const prepared={status:'prepared',dossier,dossier_sha256:hash(JSON.stringify(dossier))};
  const host=path.dirname(f.input.audio).replace(/\/native$/,'');
  const task=f.input.context.tasks['102'];
  f.input.context.checker_evidence_root=host;
  const activity='qualification',action='a'.repeat(64),dir=path.join(host,'control',task.run_id,'actions',action);
  const receipts=path.join(dir,'host-tools');
  fs.mkdirSync(receipts,{recursive:true,mode:0o700});
  const inputFile=path.join(dir,'activity-input.json'),bindingFile=path.join(dir,'host-tools-binding.json'),receipt=path.join(receipts,'prepare-for-agent.json');
  const identity={task_id:task.task_id,run_id:task.run_id,activity_key:activity,action_id:action,attempt:2,
    definition_sha256:'b'.repeat(64),input_sha256:'c'.repeat(64)};
  const frozen={activity_key:activity,identity,transport:'codex-cli',context:{execution_attempt:2},activity_contract:{runtime:{checker_repair:{effect_scope:'host_tools'}}}};
  const put=(name,data)=>{const body=JSON.stringify(data);fs.writeFileSync(name,body,{mode:0o600});return hash(body);};
  const inputSha=put(inputFile,frozen);
  const binding={activity_key:activity,identity,cwd:host,entry:'invoke.mjs',directory:receipts,input_file:inputFile,input_sha256:inputSha,
    kinds:['qualify-prepare','qualify-submit'],deadline_ms:f.input.context.business_deadline_ms};
  const bindingSha=put(bindingFile,binding);
  const args=[f.input.video_id,f.input.audio];
  const requestSha=hash(JSON.stringify({kind:'qualify-prepare',action_name:'prepare-for-agent',args}));
  const {publishActivityAgentDossier}=await import('../qualification-agent-decision.mjs');
  fs.mkdirSync(path.join(host,'qualification-receipts',f.input.video_id),{recursive:true,mode:0o700});
  const compact=publishActivityAgentDossier(f.input.context,prepared);
  const raw=put(receipt+'.stdout',{state:'terminal',binding:{activity,kind:'qualify-prepare',args,identity:task},result:{exit_code:0,stdout:JSON.stringify(compact)}});
  const terminal={binding_sha256:bindingSha,request_sha256:requestSha,state:'terminal',
    response:{state:'terminal',exit_code:0,evidence_ref:receipt,stdout_sha256:raw}};
  put(receipt,terminal);
  const proposal={dossier_sha256:prepared.dossier_sha256,preparation_action_name:'prepare-for-agent',
    verdict:'matched',reason:'原业务政策和证据支持资格',transcript_quote:transcript,frame_labels:['B']};
  const submitFile=path.join(receipts,'submit-agent.json');
  const inputFor=(value=proposal)=>({...f.input,operation:'submit_activity_agent',submission_action_name:'submit-agent',
    submission_wire:JSON.stringify(value)});
  const stageSubmit=(payload=inputFor())=>{put(submitFile,{state:'unknown',binding_sha256:bindingSha,
    request_sha256:hash(JSON.stringify({kind:'qualify-submit',action_name:'submit-agent',args:[...args,payload.submission_wire]}))});return payload;};
  const verify=(payload=inputFor())=>verifyActivityAgentDecision({context:f.input.context,inputFile,now:Date.now,
    submissionActionName:payload.submission_action_name,submissionWire:payload.submission_wire,
    dossier,dossierSha256:prepared.dossier_sha256,audio:f.input.audio});
  put(inputFile,{...frozen,identity:{...identity,attempt:3}});
  assert.throws(verify,/QUALIFICATION_AGENT_HOST_BINDING/);
  put(inputFile,frozen);
  put(bindingFile,{...binding,cwd:path.dirname(host)});
  assert.throws(verify,/QUALIFICATION_AGENT_HOST_BINDING/);
  put(bindingFile,binding);
  assert.throws(verify,/QUALIFICATION_AGENT_SUBMISSION_RECEIPT/);
  stageSubmit();
  put(receipt,{...terminal,state:'unknown'});
  assert.throws(verify,/QUALIFICATION_AGENT_PREPARATION_RECEIPT/);
  put(receipt,terminal);
  assert.throws(()=>verify(stageSubmit(inputFor({...proposal,dossier_sha256:'0'.repeat(64)}))),/QUALIFICATION_AGENT_DOSSIER_CHANGED/);
  assert.throws(()=>verify(stageSubmit(inputFor({...proposal,transcript_quote:'虚构引文'}))),/QUALIFICATION_AGENT_PROPOSAL_EVIDENCE/);
  const result=verify(stageSubmit());
  assert.equal(result.decision.verdict,'matched');
  assert.equal(result.provenance.authority.action_id,action);
  assert.equal(result.provenance.authority.attempt,2);
});
