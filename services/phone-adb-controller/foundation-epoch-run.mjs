import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, basename } from 'node:path';
import { canonical, digest, freezeFenceReference, isYueshengCleanEpoch, readPrivatePolicy, recordBytes } from './device-epoch-fence-reference.mjs';
import { privateDirectory } from './device-epoch-fence-files.mjs';
import { persistStartupReceipt } from './device-epoch-fence-review.mjs';
import { readFoundationHostProof, registeredHostBinding } from './device-epoch-fence-admission.mjs';
import { readFrozen } from './runtime-definition.mjs';

const protocol = 'commander-foundation-v1';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hash = /^[a-f0-9]{64}$/;
const bindingKeys = [
  'workflow_id', 'workflow_definition_version_id', 'attempt_key', 'release_id',
  'observation_id', 'runtime_snapshot_sha256',
];
const same = (a, b) => canonical(a) === canonical(b);
const need = condition => {
  if (!condition) throw Error('FOUNDATION_EPOCH_RUN_AUTHORITY');
};

export function buildFoundationEpochSnapshot({ run, task, binding, context, record, spec, files, verifier }) {
  const { task_id, run_id } = run;
  const job = task?.result?.foundation_runner, machine = job?.machine_id;
  const { company } = record.resource;
  const key = run.contract?.workflow;
  need(uuid.test(task_id ?? '') && uuid.test(run_id ?? '') && uuid.test(binding?.id ?? '')
   && hash.test(run.definition_sha256 ?? '') && hash.test(run.runtime_revision ?? '')
   && run.input?.run_tag === run_id && Number.isSafeInteger(run.deadline_ms) && run.deadline_ms > Date.now());
  need(isYueshengCleanEpoch(record) && context.serial === spec.serial && record.resource.serial === spec.serial
   && context.profile === spec.profile && record.resource.profile === spec.profile
   && context.company_id === company.company_id && context.tenant_id === company.tenant_id);
  need(typeof machine === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(machine)
   && /^[a-z][a-z0-9_]{0,99}$/.test(key ?? ''));
  need(task.id === task_id && task.status === 'in_progress' && task.claimed_by === 'foundation:' + machine
   && task.tenant_id === company.tenant_id && task.payload?.commander_protocol === protocol
   && task.payload.workflow_key === key && task.payload.foundation_request?.machine_id === machine
   && job.task_id === task_id && job.run_id === run_id && same(job.run, run)
   && job.release?.id === binding.release_id && job.release.target === machine + '/' + key
   && job.release.environment === 'production');
  need(binding.source_kind === 'internal' && binding.run_id === run_id
   && [binding.workflow_id, binding.workflow_definition_version_id, binding.release_id, binding.observation_id].every(id => uuid.test(id ?? ''))
   && binding.attempt_key === task_id + ':1' && hash.test(binding.payload?.runtime_snapshot_sha256 ?? ''));
  const definition = Object.fromEntries(bindingKeys.map(key => [key,
    key === 'runtime_snapshot_sha256' ? binding.payload[key] : binding[key]
  ]));
  need(bindingKeys.every(key => job.definition?.[key] === definition[key]));
  need(Object.keys(files).length > 0 && Object.entries(files).every(([name, sha]) =>
    /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(name) &&
    !name.split('/').some(part => part === '.' || part === '..') && hash.test(sha)));
  const body = {
    foundation_worker: {
      protocol, task_id, run_id, machine_id: machine, company,
      definition_sha256: run.definition_sha256, runtime_revision: run.runtime_revision, definition,
      ...(verifier ? { verifier_release: verifier } : {}),
      run_binding: { run_binding_id: binding.id, workflow_id: binding.workflow_id,
        workflow_definition_version_id: binding.workflow_definition_version_id, attempt_key: binding.attempt_key },
    },
    run_identity: { capability: key, tag: run_id, profile: spec.profile, serial: spec.serial, run_id },
    discovery_phone_scope: spec,
    deployment: { source_commit: spec.source_commit, observation_id: binding.observation_id, release_id: binding.release_id },
    release: { id: binding.release_id },
    files,
  };
  return { ...body, snapshot_sha256: digest(body) };
}

export async function freezeFoundationEpochRun({ runDirectory, run, context, read, home = homedir() }) {
  privateDirectory(runDirectory);
  const target = join(runDirectory, 'run-definition.json');
  const configuration = context.adb_epoch;
  need(basename(runDirectory) === run.run_id && uuid.test(configuration?.epoch_id ?? '')
   && hash.test(configuration.record_sha256 ?? '') && context.transport === 'local');
  const policy = JSON.parse(readPrivatePolicy(context.adb_host_config));
  const recordPath = join(home, '.local/share/zenithjoy/device-epoch-fences', context.serial, configuration.epoch_id + '.json');
  need(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(context.serial ?? ''));
  const raw = recordBytes(recordPath), record = JSON.parse(raw);
  need(digest(raw) === configuration.record_sha256 && isYueshengCleanEpoch(record)
   && record.new_route.policy_path === context.adb_host_config
   && record.new_route.policy_sha256 === context.adb_host_config_sha256
   && record.resource.adb_serial === context.adb_serial
   && record.resource.line === context.line);
  const spec = { target: policy.host_id, source_commit: record.runtime_source.commit,
    policy, profile: context.profile, serial: context.serial, expected_account: context.account };
  const reference = freezeFenceReference({ scope: spec, epochId: configuration.epoch_id, home });
  need(reference.sha256 === configuration.record_sha256);
  spec.policy_binding = { policy_path: context.adb_host_config, policy_sha256: context.adb_host_config_sha256, epoch_fence: reference };
  const [taskReply, definition] = await Promise.all([read('/tasks/' + run.task_id),read('/runs/' + run.run_id + '/definition')]);
  const manifestBytes = recordBytes(join(runDirectory, 'manifest.json'));
  const manifest = JSON.parse(manifestBytes);
  const hostProofFiles = Object.hasOwn(manifest.profile ?? {}, 'registered_activity') ? [registeredHostBinding] : [
    'bundle/.leadgen-run/host/leadgen-host-receipt.json', 'bundle/.leadgen-run/host/context.json',
  ];
  const files = { 'manifest.json': digest(manifestBytes), ...Object.fromEntries(hostProofFiles.map(
    name => [name, digest(recordBytes(join(runDirectory, name)))]
  )) };
  let verifier;
  if (context.source_commit && context.source_commit !== record.runtime_source.commit) {
    privateDirectory(context.runtime_root);
    const manifest = JSON.parse(recordBytes(join(context.runtime_root, 'deployment-manifest.json')));
    need(manifest.source_repo === 'perfectuser21/zenithjoy-workspace'
     && manifest.source_commit === context.source_commit && /^[a-f0-9]{40}$/.test(manifest.source_commit)
     && manifest.target === policy.host_id && manifest.environment === 'staging:' + manifest.source_commit
     && uuid.test(manifest.release_id ?? '') && uuid.test(manifest.observation_id ?? ''));
    verifier = { source_commit: manifest.source_commit, release_id: manifest.release_id, observation_id: manifest.observation_id };
  }
  const frozen = buildFoundationEpochSnapshot({ run, task: taskReply.task ?? taskReply, binding: definition.binding,
    context, record, spec, files, verifier });
  readFoundationHostProof({ runDirectory, identity: frozen.foundation_worker, spec, files });
  if (!existsSync(target)) {
    try { persistStartupReceipt(target, frozen); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  recordBytes(target);
  need(same(readFrozen(runDirectory), frozen));
  return frozen;
}
