import test from 'node:test';
import assert from 'node:assert/strict';
import {writeAll} from '../device-epoch-fence-reference.mjs';
import {main} from '../device-epoch-fence-review.mjs';

test('通用持久写入处理短写，零写拒绝',()=>{
 let total=0,calls=0;
 writeAll(1,Buffer.from('complete'),(_fd,_bytes,_offset,length)=>{calls++;const n=Math.min(2,length);total+=n;return n;});
 assert.equal(total,8);assert.ok(calls>1);
 assert.throws(()=>writeAll(1,Buffer.from('x'),()=>0),/EPOCH_WRITE_INCOMPLETE/);
});

for(const command of ['fence-plan','fence-materialize','fence-apply','fence-resume-plan','fence-resume-apply','fence-resume-inspect','fence-resume-auth-prepare'])
 test(`已退役迁移入口 ${command} 拒绝执行`,async()=>{
  await assert.rejects(main([command]),error=>error.code==='USAGE_inspect_TASK_STATE_or_diagnose_TASK_STATE_EMPTY_DIRECTORY');
 });
