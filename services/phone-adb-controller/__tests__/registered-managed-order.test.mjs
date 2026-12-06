import test from 'node:test';
import assert from 'node:assert/strict';
import {createOrderActions} from '../registered-activity/managed-order-tools.mjs';

const hash='a'.repeat(64),commit='b'.repeat(40);
function fixture(){
 const s={record_id:'rec1234567',target_douyin_id:'target',profile_url:'https://www.douyin.com/user/example'};
 const c={profile:'test',serial:'phone',line:'yuesheng',source_commit:commit,sender_id:'me'};
 const binding={task_id:'task',run_id:'run',business:{scope:s},resource:{context:c},deadline_ms:Date.now()+60000};
 const fields={'状态':'待触达','发送状态':'未发送','抖音号':'target','主页链接':s.profile_url};
 let row={record_id:s.record_id,fields},attempted=false;
 const api={get:async()=>structuredClone(row),put:async(id,update)=>{row.fields={...row.fields,...update};}};
 const auth={message:'收到',message_sha256:hash,nonce:'nonce',expires_at:binding.deadline_ms};
 const actions=createOrderActions({inLock:async(_b,fn)=>fn({api,read:async()=>({record:structuredClone(row),lead:{status:'待触达',send_status:'未发送'}}),
  authorize:()=>auth,checkRisk:async()=>{},hasAttempt:()=>attempted,burn:()=>{assert.equal(attempted,false);attempted=true;}})});
 return {actions,binding,api,row};
}
test('原单一次 prepared 后无法释放，发送预算在触机之前永久消费',async()=>{
 const f=fixture();
 await f.actions.order('order_claim',f.binding);
 await f.actions.order('order_prepare',f.binding);
 await assert.rejects(f.actions.order('order_release',f.binding));
 const p=await f.actions.readPreparedOrder(f.binding);
 assert.equal(p.message,'收到');
 assert.equal((await f.actions.reserveSendOnce(f.binding,p.nonce)).reserved,true);
 await assert.rejects(f.actions.reserveSendOnce(f.binding,p.nonce));
 await assert.rejects(f.actions.order('order_release',f.binding));
});
test('发送前实时重读文案和原订单，变更后不消费',async()=>{
 const f=fixture();
 await f.actions.order('order_claim',f.binding);
 await f.actions.order('order_prepare',f.binding);
 f.row.fields['话术内容']='替换';
 await assert.rejects(f.actions.reserveSendOnce(f.binding,'nonce'));
});
test('写入消费标记回执丢失时，重启也不能再次取得发送权限',async()=>{
 const f=fixture();
 await f.actions.order('order_claim',f.binding);await f.actions.order('order_prepare',f.binding);
 const put=f.api.put;
 f.api.put=async(id,changes)=>{await put(id,changes);throw Error('timeout after PUT');};
 await assert.rejects(f.actions.reserveSendOnce(f.binding,'nonce'),/timeout/);
 f.api.put=put;
 await assert.rejects(f.actions.reserveSendOnce(f.binding,'nonce'),/SEND_PROTECTED/);
 await assert.rejects(f.actions.readPreparedOrder(f.binding),/SEND_PROTECTED/);
});
test('本轮未准备的原订单可以单独释放，其他 run 不可释放',async()=>{
 const f=fixture();await f.actions.order('order_claim',f.binding);
 await assert.rejects(f.actions.order('order_release',{...f.binding,run_id:'different'}));
 assert.deepEqual(await f.actions.order('order_release',f.binding),{released:true});
 assert.equal(f.row.fields['状态'],'待触达');
});
