import {nativeAudioGrant, readNativeAudioOriginal} from './native-audio-original.mjs';
import {existsSync} from 'node:fs';
import {join, isAbsolute} from 'node:path';
import {exact, need} from './registered-activity/business-scope.mjs';
import {digest, durableFile, privateDirectory, readLocalFile} from './registered-phone-evidence.mjs';
import {publishAsrReceipt, readPhoneAudioOriginal, wavDuration, validateProviderReceipt} from './registered-activity/asr-tools.mjs';
import {transcribeRecording} from './registered-activity/asr-source.mjs';

const artifactName = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/;
const sha = /^[a-f0-9]{64}$/;
const maxAudio = 6 * 1024 ** 2;
const maxProof = 4 * 1024 ** 2;

function sourceAudio(scope, principal, grant, source) {
  if (Object.hasOwn(grant, 'recording_activity')) {
    exact(source, ['recording_action']);
    const {recording_activity,recording_action} = grant;
    need(typeof recording_action === 'string' && artifactName.test(recording_action) &&
      scope.activities?.includes(recording_activity) && source.recording_action === recording_action, 'ASR_RECORDING_SCOPE');
    const binding = {...principal,resource:scope.resource};
    const {fact} = readPhoneAudioOriginal(binding, recording_activity, recording_action);
    need(fact.bytes.length <= maxAudio, 'ASR_LENGTH');
    return {artifact_id:recording_action,sha256:fact.sha256,bytes:fact.bytes};
  }
  exact(source, ['artifact_id', 'sha256']);
  const {artifact_id, sha256} = source;
  need(typeof artifact_id === 'string' && artifactName.test(artifact_id) &&
    typeof sha256 === 'string' && sha.test(sha256), 'ASR_SOURCE');
  const {audio_dir} = grant;
  need(typeof audio_dir === 'string' && isAbsolute(audio_dir), 'ASR_DIRECTORIES');
  const folder = privateDirectory(audio_dir);
  const manifest = JSON.parse(readLocalFile(join(folder, artifact_id + '.json'), 4096));
  const expected = {...principal, workflow: scope.workflow, artifact_id, sha256};
  exact(manifest, Object.keys(expected));
  need(Object.keys(expected).every(key => manifest[key] === expected[key]), 'ASR_OWNER');
  return {artifact_id,sha256,bytes:readLocalFile(join(folder, artifact_id + '.wav'), maxAudio)};
}

export async function transcribeNativeAudio(scope, principal, input, {
  authorize, verifyProof, readLease, transcribe = transcribeRecording,
} = {}) {
  exact(input, ['audio_resource']);
  need(typeof authorize === 'function', 'ASR_AUTHORITY');
  const name = input.audio_resource;
  need(Number.isSafeInteger(scope.deadline) && scope.deadline > Date.now(), 'ASR_DEADLINE');
  await authorize();

  const recording=nativeAudioGrant(scope,name);
  let original;
  if (recording.source==='managed_recording') {
    original=await readNativeAudioOriginal(scope,principal,name,recording,{verifyProof,readLease});
  } else {
    const sources=scope.business?.scope?.audio_resources;
    need(sources && Object.hasOwn(sources,name),'ASR_GRANT');
    original=sourceAudio(scope,principal,recording,sources[name]);
  }
  const authorizeSource=async()=>{
    await authorize();
    if(original.assertDevice) await original.assertDevice();
  };
  const {artifact_id,sha256,bytes}=original;
  const {receipt_dir} = recording;
  need(typeof receipt_dir === 'string' && isAbsolute(receipt_dir), 'ASR_DIRECTORIES');
  need(digest(bytes) === sha256 && bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WAVE', 'ASR_DIGEST');
  const seconds = wavDuration(bytes);

  const owner = scope.resource.context.actor ?? principal.machine_id;
  need(typeof owner === 'string' && /^[A-Za-z0-9_.:-]{1,200}$/.test(owner), 'ASR_ACTOR');
  const action = digest(JSON.stringify([principal.task_id, principal.run_id, name, artifact_id, sha256]));
  const directory = privateDirectory(join(privateDirectory(receipt_dir), action), true);
  const providerFile = join(directory, 'provider.json');
  if (!existsSync(providerFile)) {
    await authorizeSource();
    try {
      durableFile(join(directory, 'started'), Buffer.from(action));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      need(false, 'ASR_ATTEMPT_RESERVED');
    }
    const audioFile = join(directory, 'source.wav');
    durableFile(audioFile, bytes);
    const text = await transcribe({
      binding: {resource: scope.resource, deadline_ms: scope.deadline},
      scope: {task_id: principal.task_id, run_id: principal.run_id, owner,
        action_id: 'asr-' + action, audio_sha256: sha256, video_id: artifact_id},
      audioFile, directory, authorize:authorizeSource,
      recordProvider: raw => {
        if (raw.http_status !== 200) return;
        validateProviderReceipt(raw);
        publishAsrReceipt(providerFile, raw);
      },
    });
    need(validateProviderReceipt(JSON.parse(readLocalFile(providerFile, maxProof))).text === text, 'ASR_TRANSCRIPT');
  }
  const provider = JSON.parse(readLocalFile(providerFile, maxProof));
  const result = validateProviderReceipt(provider);
  await authorizeSource();
  const capture=recording.source==='managed_recording' ? {
    audio_action:artifact_id,
    action_name:'asr-'+action,
    ...(recording.activity_key ? {activity_key:recording.activity_key} : {}),
  } : {};
  return {...result,task_id:principal.task_id,run_id:principal.run_id,audio_sha256:sha256,
    audio_resource:name,...capture,duration_seconds:seconds,provider_receipt_sha256:digest(JSON.stringify(provider))};
}
