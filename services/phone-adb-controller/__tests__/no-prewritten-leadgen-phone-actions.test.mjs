import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const controller = readFileSync(new URL('../douyin-phone-adb', import.meta.url), 'utf8');
test('手机控制器不再提供 101–104 专用预写动作', () => {
  for (const command of ['private-message-send', 'open-search', 'open-comments', 'search-video-tab', 'search-video-cards', 'collect-comments', 'commenter-identity', 'commenter-profile-card-link', 'commenter-card-link', 'open-self-tab-visual', 'open-self-tab', 'open-bound-video-url', 'open-bound-profile', 'current-video-link', 'back-to-results', 'search-kw-matches', 'video-cards-from-xml', 'card-unknown-duration-from-xml', 'card-bottom-hint-from-xml', 'card-viewport-hint-from-xml', 'search-grid-scroll', 'results-controls-from-xml', 'filter-panel-location', 'on-search-results', 'detail-restored', 'own-profile', 'account-current', 'account-visual-tap', 'account-switch', 'search-time-layer', 'open-video', 'open-app', 'set-playback-speed']) {
    assert.doesNotMatch(controller, new RegExp(`^  ${command}\\)`, 'm'), command);
  }
  for (const fn of ['send_private_message', '_verify_private_message_delta', 'open_comments', 'read_commenter_identity', 'record_play_control', 'record_recover_native', 'record_refresh_track_volume', 'ensure_media_volume', 'set_playback_speed']) {
    assert.doesNotMatch(controller, new RegExp(`^${fn}\\(\\)`, 'm'), fn);
  }
});
test('旧动作的业务判断和分发保护也不得残留', () => {
  for (const fn of ['_is_fresh_share_detail_xml','_is_search_results_fg','_search_kw_matches','_is_video_detail_xml','_is_copy_success_guide_xml','nonce_sdk31_field','clip_state_file'])
    assert.doesNotMatch(controller, new RegExp(`^${fn}\\(\\)`, 'm'), fn);
  assert.doesNotMatch(controller, /^\s*if \[\[ "\$command" == (private-message-send|commenter-profile-card-link|current-video-link)/m);
  assert.doesNotMatch(controller, /^\s*private-message-send\)/m);
  assert.doesNotMatch(controller, /DOUYIN_DETAIL_PLAYBACK/);
});
test('旧资格录音执行与身份判断不再由手机控制器提供', () => {
  for (const command of ['record-start','record-status','record-stop','record-extract-audio','record-bound-start','native-audio-evidence'])
    assert.doesNotMatch(controller, new RegExp(`^  ${command}(?:\\||\\))`, 'm'), command);
  for (const fn of ['record_start','record_stop','record_native_audio','record_playback_state','record_detail_foreground'])
    assert.doesNotMatch(controller, new RegExp(`^${fn}\\(\\)`, 'm'), fn);
});

test('101–104 的 Skill 不引用对标流程仍使用的旧主页宏',()=>{
  const base=new URL('../skills/',import.meta.url);
  const names=readdirSync(base).filter(n=>/^douyin-leadgen-(?:101|102|103|104|activity-(?:101|102|103|104)-.+)$/.test(n));
  assert.deepEqual(names.toSorted(),[
    'douyin-leadgen-101','douyin-leadgen-102','douyin-leadgen-103','douyin-leadgen-104',
    'douyin-leadgen-activity-101-collect-videos','douyin-leadgen-activity-102-cleanup',
    'douyin-leadgen-activity-102-collection','douyin-leadgen-activity-102-dedup',
    'douyin-leadgen-activity-102-preflight','douyin-leadgen-activity-102-qualification',
    'douyin-leadgen-activity-103-mark-leads','douyin-leadgen-activity-103-scoring',
    'douyin-leadgen-activity-104-cleanup','douyin-leadgen-activity-104-preflight',
    'douyin-leadgen-activity-104-send-dm','douyin-leadgen-activity-104-write-back',
  ].toSorted(),'必须检查四条 workflow 和全部 activity 的实际 Skill');
  const legacy=/\b(?:open-user-profile|profile-video-cards|back-to-profile|on-user-profile|profile-check|profile-grid-cards|resolve-sec-uid)\b/;
  for(const name of names)assert.doesNotMatch(readFileSync(new URL(name+'/SKILL.md',base),'utf8'),legacy,name);
});
