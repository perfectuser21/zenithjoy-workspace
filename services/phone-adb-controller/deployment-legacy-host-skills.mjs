// 旧手机服务的发布输入。原生 Workflow 冻结器继续读取本次发布的中央 Skill。
import {execFileSync} from 'node:child_process';
import {mkdirSync,chmodSync,writeFileSync,readFileSync,realpathSync,lstatSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {fixedSourceEnvironment,readArchivedDeploymentSource,readDeploymentSource} from './deployment-fixed-source.mjs';
import {digest} from './runtime-definition.mjs';

const prefix='services/phone-adb-controller/';
const descriptor=prefix+'legacy-host-skill-archive.json';
function need(value){if(!value)throw Error('LEGACY_HOST_SKILL_SOURCE_INVALID');}

export function legacyHostSource(root,commit){
  need(/^[a-f0-9]{40}$/.test(commit));
  const git=(...args)=>execFileSync('git',['-C',root,...args],{env:fixedSourceEnvironment(),stdio:['ignore','pipe','pipe']});
  const exists=git('ls-tree',commit,'--',descriptor).length!==0;
  const pin=exists?JSON.parse(git('show',commit+':'+descriptor)):{paths:[]};
  need(Array.isArray(pin.paths) && (!exists || (/^[a-f0-9]{40}$/.test(pin.revision) && pin.paths.length>0)));
  const selected=new Set(pin.paths);
  need(selected.size===pin.paths.length && [...selected].every(path=>/^services\/phone-adb-controller\/skills\/douyin-leadgen-(?:10[1-4]|activity-10[1-4]-[a-z-]+)\/(?:SKILL\.md|references\/[a-z0-9-]+\.(?:md|json))$/.test(path)));
  const cached=new Map();
  return {selected, read(path){
    if(!selected.has(path))return readDeploymentSource(root,commit,path);
    if(!cached.has(path))cached.set(path,readArchivedDeploymentSource(root,pin.revision,path));
    return cached.get(path);
  }};
}

// MMV 和 M4 都从同一张已验 manifest 取旧文件，保持当前中央工作树干净。
export function stageLegacyHostSkills(root,commit,dir,manifests){
  const source=legacyHostSource(root,commit),written=new Set(),stat=lstatSync(dir);
  need(stat.isDirectory() && !stat.isSymbolicLink() && stat.uid===process.getuid() && !(stat.mode&0o077));
  for(const manifest of manifests){
    need(manifest.source_commit===commit && Array.isArray(manifest.files));
    for(const entry of manifest.files){
      if(!source.selected.has(entry.path))continue;
      const file=entry.path.slice(prefix.length), bytes=source.read(entry.path);
      need(file===entry.deployed_path && digest(bytes)===entry.content_sha256);
      if(written.has(file))continue;
      const target=join(dir,file);
      mkdirSync(dirname(target),{recursive:true,mode:0o700});
      writeFileSync(target,bytes,{flag:'wx',mode:0o644});
      chmodSync(target,0o644);
      written.add(file);
    }
  }
  need(written.size===source.selected.size);
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [root,sha,dir,...files]=process.argv.slice(2);
  need(files.length===2);
  stageLegacyHostSkills(realpathSync(root),sha,realpathSync(dir),files.map(file=>JSON.parse(readFileSync(file))));
}
