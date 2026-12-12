import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {parse} from 'yaml';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const base = '299cb9c3a29c9cf72ca9a4167b9aa9f43b2d59b2';
export function legacyContractDocuments(names) {
  return Object.fromEntries(names.map(name => [name, parse(execFileSync('git',
    ['show', `${base}:product-map/contracts/${name}.yaml`], {cwd: root, encoding: 'utf8'}))]));
}
