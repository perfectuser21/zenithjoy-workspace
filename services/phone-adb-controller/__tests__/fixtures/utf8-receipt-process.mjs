import {appendFileSync,writeFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const [mode, dir] = process.argv.slice(2);
if (mode === 'utf8') {
  const bytes = Buffer.from(JSON.stringify({status:'ok',reason:'实际视频采集完成，继续处理评论'})+'\n');
  const boundary = bytes.indexOf(Buffer.from('实'))+1;
  process.stdout.write(bytes.subarray(0,boundary));
  setTimeout(() => process.stdout.write(bytes.subarray(boundary)),30);
} else if (mode === 'timeout-parent') {
  process.on('SIGTERM',()=>{});
  const child=spawn(process.execPath,[fileURLToPath(import.meta.url),'timeout-child',dir],{stdio:'inherit'});
  writeFileSync(join(dir,'pids.json'),JSON.stringify({parent:process.pid,child:child.pid}));
  setInterval(()=>{},1000);
  setTimeout(()=>process.exit(0),6000);
} else if (mode === 'timeout-child') {
  process.on('SIGTERM',()=>{});
  setInterval(()=>appendFileSync(join(dir,'heartbeat'),'.'),20);
  setTimeout(()=>process.exit(0),6000);
} else {
  process.exitCode=1;
}
