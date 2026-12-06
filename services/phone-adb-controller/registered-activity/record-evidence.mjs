import {isRecord, digest, requireBinding} from './binding.mjs';
import {assignRecordField} from './record-receipts.mjs';
import {readPhoneActivityHistory, readPhoneArtifact} from '../registered-phone-evidence.mjs';

const trustedFields = ['task_id', 'run_id', 'run', 'observed_at', 'source_commit', 'profile', 'line_key', 'company_binding', 'evidence', 'digest'];

function hasFields(value, fields) {
  return isRecord(value) && Object.keys(value).length === fields.length &&
    fields.every(field => Object.hasOwn(value, field));
}

function readOwnedArtifact(reference, policy, {
  binding, activityKey, readArtifact = readPhoneArtifact, readHistory = readPhoneActivityHistory,
}) {
  requireBinding(hasFields(reference,['action','format']),'record_evidence_input');
  const {action,format}=reference;
  requireBinding(typeof action === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(action) &&
    Object.hasOwn(policy.formats, format), 'record_evidence_format');
  const artifact = readArtifact({binding, activityKey, actionName: action, format});
  const source = readHistory({binding, activityKey}).filter(event =>
    event.action_name === action && event.kind === policy.formats[format] && event.stage === 'completed');
  requireBinding(artifact.task_id === binding.task_id && artifact.run_id === binding.run_id &&
    artifact.activity_key === activityKey && artifact.action_name === action && artifact.format === format &&
    digest(artifact.bytes) === artifact.sha256 && source.length === 1 &&
    source[0].artifact?.sha256 === artifact.sha256, 'record_evidence_source');

  return {artifact,source:source[0]};
}

export function importRecordArtifacts(changes, references, declaration, authority) {
  requireBinding(isRecord(changes) && isRecord(declaration) &&
    hasFields(references,Object.keys(declaration)),'record_evidence_input');
  const record=structuredClone(changes);
  for (const [label, policy] of Object.entries(declaration)) {
    const {artifact,source}=readOwnedArtifact(references[label],policy,authority);
    const {action_name:action,format,sha256,run_id,activity_key}=artifact;
    assignRecordField(record,policy.target,{
      action,format,sha256,
      path:['registered-evidence',run_id,activity_key,action+'.'+format].join('/'),
      ...(typeof source.recorded_at==='string'?{observed_at:source.recorded_at}:{}),
    });
  }
  return record;
}

export function bindRecordEvidence(input, policy, {
  binding, activityKey, readArtifact = readPhoneArtifact, readHistory = readPhoneActivityHistory,
}) {
  requireBinding(hasFields(input, ['record', 'evidence']) && isRecord(input.record) &&
    hasFields(input.evidence, ['action', 'format']), 'record_evidence_input');
  const {action, format} = input.evidence;
  const claims = input.record[policy.column];
  requireBinding(isRecord(claims) && trustedFields.every(field => !Object.hasOwn(claims, field)), 'record_evidence_reserved');
  const {artifact, source} = readOwnedArtifact(input.evidence, policy, {binding,activityKey,readArtifact,readHistory});

  const context = binding.resource?.context;
  const observation = {
    ...claims,
    task_id: binding.task_id,
    run_id: binding.run_id,
    run: binding.run_id,
    ...(typeof source.recorded_at === 'string' ? {observed_at: source.recorded_at} : {}),
    ...(context ? {profile: context.profile, source_commit: context.source_commit, line_key: context.line, company_binding: {
      company_id: context.company_id,
      tenant_id: context.tenant_id,
      line_key: context.line,
      version: context.verification.policy_version,
      run_id: binding.run_id,
    }} : {}),
    evidence: {kind: policy.kinds?.[format] ?? format, sha256: artifact.sha256, action},
  };
  return {...input.record, [policy.column]: {...observation, digest: digest(JSON.stringify(observation))}};
}
