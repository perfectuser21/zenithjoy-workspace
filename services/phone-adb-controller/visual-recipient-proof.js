'use strict';
const {createPublicKey,createHash,verify}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {visualVerificationKey}=require('./company-config-lib.js');
const sha=s=>createHash('sha256').update(s).digest('hex');
const canonical=value=>JSON.stringify(value,(_key,v)=>v && typeof v==='object' && !Array.isArray(v)
  ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
function need(ok){if(!ok)throw Error('VISUAL_RECIPIENT_PROOF_INVALID');}
function validateVisualRecipient(e,scope,companyBinding){
  const anchor=visualVerificationKey(companyBinding);
  need(anchor && e?.version===2 && e.status==='verified' && e.scope && e.observations
    && isDeepStrictEqual(e.company_binding,companyBinding)&&typeof e.signature==='string');
  const {signature,...material}=e;
  const key=createPublicKey({key:Buffer.from(anchor,'base64'),format:'der',type:'spki'});
  need(key.asymmetricKeyType==='ed25519'&&verify(null,Buffer.from(canonical(material)),key,Buffer.from(signature,'base64')));
  const s=e.scope;
  need(['line_key','run','douyin_id','nickname','comment_body_sha256','video_url'].every(k=>scope[k]===s[k])
    &&typeof scope.comment_body==='string'&&sha(scope.comment_body)===s.comment_body_sha256
    &&companyBinding.profile===s.profile && companyBinding.line_key===s.line_key && companyBinding.run_id===s.run
    &&companyBinding.source_run===null&&s.source_run===null&&companyBinding.douyin_id!==s.douyin_id
    &&/^\d{16,24}$/.test(s.video_id)&&s.video_url==='https://www.douyin.com/video/'+s.video_id
    &&scope.profile_url===e.profile_url&&/^https:\/\/v\.douyin\.com\/[A-Za-z0-9_-]+\/$/.test(e.profile_url));
  const roles=['panel','profile','reopened','returned','card','video'];
  need(roles.every(k=>/^[a-f0-9]{64}$/.test(e.observations[k]?.image_sha256)&&/^[a-f0-9]{64}$/.test(e.observations[k]?.receipt_sha256))
    &&e.sha256?.profile===e.observations.profile.image_sha256&&e.sha256.returned===e.observations.returned.image_sha256);
  for(const k of ['panel','profile','returned','reopened']){
    const text=e.images?.[k];
    need(typeof text==='string'&&text.length<=Math.ceil(4*1024*1024/3)*4);
    const bytes=Buffer.from(text,'base64');
    need(bytes.length>40&&bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'&&bytes.toString('ascii',12,16)==='IHDR'
      &&bytes.readUInt32BE(16)>0&&bytes.readUInt32BE(20)>0&&bytes.toString('ascii',bytes.length-8,bytes.length-4)==='IEND'
      &&sha(bytes)===e.observations[k].image_sha256);
  }
  return {native_profile_verified:true,returned_comment_verified:true,native_profile_texts:[s.nickname,'抖音号：'+s.douyin_id,...(e.profile_ip?['IP：'+e.profile_ip]:[])],
    metadata:{account_type:'personal',profile_ip:e.profile_ip,region:e.region}};
}
module.exports={validateVisualRecipient,canonical};
