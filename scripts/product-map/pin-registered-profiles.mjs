// Bind already-committed profile bytes to their ordinary product-map documents.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync, readdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parse, parseDocument, stringify} from 'yaml';
import {registeredProfilePath, verifyRegisteredProfile} from '../../services/phone-adb-controller/registered-activity/profile-definition.mjs';

const repository = 'perfectuser21/zenithjoy-workspace';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

export function pinRegisteredProfiles(root, revision, workflows) {
  if (!/^[a-f0-9]{40}$/.test(revision) || !workflows.length || workflows.some(key => !/^[a-z][a-z0-9_]*$/.test(key)))
    throw Error('REGISTERED_PIN_ARGUMENT');
  const directory = path.join(root, 'product-map/contracts');
  const documents = Object.create(null), shared = new Set();
  for (const file of readdirSync(directory).filter(name => name.endsWith('.yaml'))) {
    const value = parse(readFileSync(path.join(directory, file), 'utf8'));
    documents[file.slice(0, -5)] = value;
    for (const slot of value?.activities ?? []) if (slot.ref) shared.add(slot.ref);
  }
  const changed = [];
  for (const workflow of workflows) {
    const file = path.join(directory, workflow + '.yaml'), original = readFileSync(file, 'utf8'), doc = parseDocument(original);
    const document = documents[workflow], name = registeredProfilePath(workflow);
    const bytes = execFileSync('git', ['--no-replace-objects', '-C', root, 'show', revision + ':' + name], {maxBuffer: 1024 * 1024});
    const frozen = JSON.parse(bytes);verifyRegisteredProfile(frozen, {documents, workflow});
    const ref = {repo: repository, path: name, revision, digest: 'sha256:' + hash(bytes)};
    const target = document.activities.find(slot => slot.key && !shared.has(workflow + '.' + slot.key))
      ?? document.activities.find(slot => slot.key);
    if (!target) throw Error('REGISTERED_PIN_SHARED_ACTIVITY: ' + workflow);
    const pinNodes = [{path: name, kind: 'code', digest: ref.digest},
      ...Object.entries(frozen.profile.files).map(([path, checksum]) => ({path,
        kind: path.startsWith('services/phone-adb-controller/skills/') ? 'skill' : 'code', digest: 'sha256:' + checksum}))];
    const bindings = pinNodes.map(({path, kind, digest}) => ({kind, repo: repository, path, revision, digest, purpose: 'foundation_host'}));
    const oldRef = doc.getIn(['runtime', 'profile_ref'], true);
    const edits = [[oldRef.range[0], oldRef.range[1], JSON.stringify(ref)]];
    for (const [i, slot] of document.activities.entries()) {
      if (!slot.key) continue;
      const current = slot.implementation_bindings, retained = current.filter(b => b.purpose !== 'foundation_host');
      if (slot === target) retained.push(...bindings);
      else if (retained.length === current.length) continue;
      const node = doc.getIn(['activities', i, 'implementation_bindings'], true);
      const next = stringify(retained, {lineWidth: 0}).trimEnd();
      const start = original.lastIndexOf('\n', node.range[0] - 1) + 1;
      const indentation = original.slice(start, node.range[0]);
      if (!/^ +$/.test(indentation)) throw Error('REGISTERED_PIN_BINDING_FORMAT');
      const rendered = next.split('\n').map(line => indentation + line).join('\n') + '\n';
      edits.push([start, node.range[2], rendered]);
    }
    let text = original;
    for (const [start, end, value] of edits.sort((a,b) => b[0] - a[0])) text = text.slice(0,start) + value + text.slice(end);
    const updated = parse(text);
    if (updated.runtime.profile_ref.digest !== ref.digest || updated.activities.find(a => a.key === target.key)
      .implementation_bindings.filter(b => b.purpose === 'foundation_host').length !== bindings.length) throw Error('REGISTERED_PIN_VERIFY');
    changed.push({file,text});
  }
  for (const {file, text} of changed) writeFileSync(file, text);
  return changed.map(({file}) => file);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [revision, ...workflows] = process.argv.slice(2);
  pinRegisteredProfiles(fileURLToPath(new URL('../../', import.meta.url)), revision, workflows);
}
