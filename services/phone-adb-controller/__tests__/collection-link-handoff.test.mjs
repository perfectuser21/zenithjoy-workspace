import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import YAML from 'yaml';

const root=new URL('../../../',import.meta.url);
const source=relative=>readFileSync(new URL(relative,root));
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const contract=YAML.parse(source('product-map/contracts/douyin_video_processing.yaml').toString());
const profileBytes=source(contract.runtime.profile_ref.path);
const {profile,contract:frozen}=JSON.parse(profileBytes);
const binding=profile.skill_runtime.activities.collection;
const methodBytes=source(binding.skill);
const skill=methodBytes.toString();
const collection=contract.activities.find(a=>a.key==='collection');
const policy=collection.postconditions.find(p=>["每条评论以原生 UID、"].some(prefix => p.asserts.startsWith(prefix))).asserts;

test('正式采集绑定本轮已验收的资格移交，为当前视频保留原位置和摘要',()=>{
 assert.equal('sha256:'+digest(profileBytes),contract.runtime.profile_ref.digest);
 assert.equal(digest(methodBytes),profile.files[binding.skill]);
 assert.deepEqual(Object.keys(binding),['skill']);
 assert.equal(frozen.activities.find(a=>a.key==='collection').acceptance, undefined);
 assert.match(collection.inputs.find(input=>input.type==='Video').source,/独立验收.*video_id.*judgment_status/);
 assert.match(policy,/原路径.*SHA-256.*已验收/);
 assert.match(policy,/不得复制、改名/);
 assert.match(skill,/连续性.*复用已验收的视频身份原件/);
});

test('清楚的原生页面和连续设备锁才能复用，错 VID 和未知导航需回验',()=>{
 assert.match(skill,/同 VID、有效租约/);
 assert.match(skill,/无切页、锁交接、外部接管或未知导航.*新鲜页面.*免重复分享取链/);
 assert.match(skill,/连续性不成立.*重新核出精确 VID/);
 assert.match(policy,/同一设备与有效锁.*无切换接管或未知导航/);
 assert.match(policy,/原生页面与登记工具序列.*视频详情或评论页/);
 assert.match(policy,/连续性未证须重新取得原生身份/);
});

test('复用仅覆盖入口，持久化仍须逐人核对原生主页、正文和返回配对',()=>{
 assert.match(policy,/复用仅替代入口重复取链/);
 for(const field of ['原生 UID','完整正文','真实主页 URL','recipientEvidence','返回同一评论页的原件'])assert.ok(policy.includes(field),field);
 assert.match(skill,/返回同一视频的同一条评论.*核完整正文和昵称/);
 assert.match(skill,/从当前控件树确定目标，树读不到时看当前截图/);
 assert.match(skill,/确认唯一链接.*打开该抖音 HTTPS 主页.*按新页面核同一完整抖音号/);
 assert.match(skill,/纯视觉回到该行时重新读取昵称、正文和 comment_author/);
 assert.match(skill,/评论面板、原生主页、重新打开的同一主页与返回同一评论四份原件/);
 assert.doesNotMatch(skill,/phone_open_pasted_profile/);
 assert.equal(collection.required_host_tools,undefined);
 assert.ok(contract.implementation.foundation_registration.record_stores.collection.operations.includes('insert'));
});

test('采集子 Agent 使用现场页面核对视频身份，不加载旧业务入口',()=>{
 assert.equal(profile.adapter,undefined);
 assert.equal(profile.workflow_agent.resource_provider,undefined);
 assert.equal(profile.workflow_agent.result_verifier,undefined);
 assert.deepEqual(Object.keys(binding),['skill']);
 assert.match(skill,/现场.*控件树|当前控件树/);
 assert.match(skill,/同一视频|同 VID/);
 assert.doesNotMatch(skill,/current-video-link|native-identity\.py|leadgen-workflow/);
});
