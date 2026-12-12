import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {copyFileSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync} from 'node:zlib';

const service=fileURLToPath(new URL('../../',import.meta.url));
const prefix='services/phone-adb-controller/';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const archive=readFileSync(new URL('./legacy-host-a2764.json.gz',import.meta.url));
const provenance=JSON.parse(readFileSync(new URL('./legacy-host-a2764.provenance.json',import.meta.url)));
// 历史方法仅从固定 Git 对象读取清单，不恢复已删除的运行时文件。
const pinBytes=execFileSync('git',['--no-replace-objects','-C',service,'show','3d2fd9bfcb23e82225701ec29e028f94d3093c76:services/phone-adb-controller/legacy-host-skill-archive.json']);
if(digest(pinBytes)!=='09c888928ef6cdd9d3be58b254afa7a9c7d0d641696e01cbf90256280db0ab10')throw Error('LEGACY_FIXTURE_PIN');
const pin=JSON.parse(pinBytes);
if(provenance.revision!==pin.revision||digest(archive)!==provenance.archive_sha256)throw Error('LEGACY_FIXTURE_ARCHIVE');
const historical=new Map(Object.entries(JSON.parse(gunzipSync(archive))).map(([path,value])=>[path,Buffer.from(value,'base64')]));
if(historical.size!==pin.paths.length||pin.paths.some(path=>!path.startsWith(prefix)||!historical.has(path.slice(prefix.length)))||
   [...historical].some(([path,bytes])=>digest(bytes)!==provenance.files[path]))throw Error('LEGACY_FIXTURE_CONTENT');

export function readLegacyHostFixture(file,encoding) {
 const bytes=historical.get(file)??readFileSync(join(service,file));
 return typeof encoding==='string'?bytes.toString(encoding):bytes;
}

export function copyLegacyHostFixture(file,destination) {
 if(historical.has(file))writeFileSync(destination,historical.get(file));
 else copyFileSync(join(service,file),destination);
}

export function stageLegacyHostFixture(destination) {
 for(const [path,bytes] of historical) {
  const target=join(destination,path);
  mkdirSync(dirname(target),{recursive:true});
  writeFileSync(target,bytes);
 }
}
