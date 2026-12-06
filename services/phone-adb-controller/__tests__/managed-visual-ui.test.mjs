import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inspectVisual,visualFields} from '../registered-activity/managed-visual-ui.mjs';
import {createOrderActions} from '../registered-activity/managed-order-tools.mjs';

const order={target_douyin_id:'receiver',sender_douyin_id:'sender',message:'经批准的完整测试正文'};
const rect='[10,30][30,60]';
const empty={dm_page:'chat',dm_chat_title:'同名账号',dm_editor_value:'EMPTY_FIELD',dm_outgoing_messages:'[]',dm_risk:'clear',dm_editor_bounds:rect};
test('模糊归属、同名、错向气泡不能证明发送，清晰的新发气泡可以',()=>{
 for(const id of ['receive','Receiver',null])assert.throws(()=>inspectVisual('identity',{dm_page:'profile',douyin_id:id},null,order));
 assert.equal(inspectVisual('identity',{dm_page:'profile',douyin_id:'receiver'},null,order).target_verified,true);
 const after={...empty,dm_outgoing_messages:JSON.stringify([order.message])};
 assert.equal(inspectVisual('after',after,empty,order).status,'sent');
 for(const variant of [{dm_chat_title:'另一个人'},{dm_outgoing_messages:null},{dm_page:'group_chat'},{dm_editor_value:null},{dm_risk:null}]){
  assert.notEqual((()=>{try{return inspectVisual('after',{...after,...variant},empty,order).status;}catch{return 'unknown';}})(),'sent');
 }
 assert.equal(inspectVisual('after',{...after,dm_risk:'restricted'},empty,order).status,'restricted');
 assert.throws(()=>inspectVisual('ready',{...empty,dm_editor_value:order.message,dm_send_bounds:null},empty,order));
 assert.deepEqual(inspectVisual('ready',{...empty,dm_editor_value:order.message,dm_send_bounds:rect},empty,order).point,[20,45]);
 assert.ok(visualFields('ready').includes('dm_recipient_avatar_bounds'));
});
test('纯视觉领单前必须先有同一活动的本人原图',async()=>{
 let touched=0;
 const api=createOrderActions({inLock:()=>{touched++;throw Error('未经核对进入原订单');}});
 await assert.rejects(api.order('order_claim',{business:{observation_mode:'vision_only'},resource:{context:{account:'sender'}}}),/VISUAL/);
 assert.equal(touched,0);
});

test('视觉本人入口必须来自本轮原图底部唯一「我」，不能用聊天或其它坐标',async()=>{
 const {selfTabCommand}=await import('../registered-activity/visual-self-tab.mjs');
 const image={action_name:'screen',sha256:'a'.repeat(64),bytes:Buffer.alloc(24)};
 image.bytes.writeUInt32BE(500,16);image.bytes.writeUInt32BE(1000,20);
 const row={image_source:{kind:'phone_screenshot'},image_action:'screen',image_sha256:image.sha256,raw_object_fields:{dm_self_tab_bounds:'[410,900][490,990]'}};
 assert.deepEqual(selfTabCommand(image,row,'shot').argv,['open-self-tab-visual','shot',image.sha256,'450','945']);
 for(const bounds of [null,'[410,200][490,300]','[0,0][500,900]']){
  assert.throws(()=>selfTabCommand(image,{...row,raw_object_fields:{dm_self_tab_bounds:bounds}},'shot'));
 }
 assert.throws(()=>selfTabCommand(image,{...row,image_action:'old'},'shot'));
});
