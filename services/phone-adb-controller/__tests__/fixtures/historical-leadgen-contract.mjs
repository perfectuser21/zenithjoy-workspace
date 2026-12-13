import {parse} from 'yaml';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';

// Historical script consumers retain their original contract/step regression
// inputs. These Git bytes are test fixtures, never current runtime fallbacks.
export const HISTORICAL_LEADGEN_REVISION='c3de2aca5e4dc8a7846863f55510005f1e57f57e';
const flows='douyin_(?:video_discovery|video_processing|comment_scoring|lead_outreach)';
const contract=new RegExp('^product-map/contracts/'+flows+'\\.yaml$');
const step=new RegExp('^services/phone-adb-controller/plans/'+flows+'\\.steps\\.json$');
const archive=readFileSync(new URL('./historical-leadgen-c3de.json.gz',import.meta.url));
const provenance=JSON.parse(readFileSync(new URL('./historical-leadgen-c3de.provenance.json',import.meta.url)));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
if(provenance.revision!==HISTORICAL_LEADGEN_REVISION||hash(archive)!==provenance.archive_sha256)throw Error('HISTORICAL_FIXTURE_SOURCE');
const originals=JSON.parse(gunzipSync(archive));
export function historicalLeadgenText(path){
 if(!contract.test(path)&&!step.test(path)&&!/^services\/phone-adb-controller\/skills\/douyin-leadgen-activity-(?:101-collect-videos|102-(?:preflight|dedup|qualification|collection|cleanup)|103-(?:scoring|mark-leads))\/SKILL\.md$/.test(path))throw Error('HISTORICAL_FIXTURE_PATH');
 const text=originals[path];
 if(typeof text!=='string'||hash(text)!==provenance.files[path]?.sha256)throw Error('HISTORICAL_FIXTURE_DIGEST');
 return text;
}
// The original control protocol consumes the complete method from the central
// revision pinned by this historical business release.
export const historicalActivitySkill = name =>
  historicalLeadgenText('services/phone-adb-controller/skills/douyin-leadgen-activity-'+name+'/SKILL.md');
export const historicalSteps=flow=>JSON.parse(historicalLeadgenText('services/phone-adb-controller/plans/'+flow+'.steps.json'));
export const historicalContract=flow=>historicalLeadgenText('product-map/contracts/'+flow+'.yaml');

// 旧登记工具仍须以其真实发行合同回归。当前派单只消费独立数据策略。
const recordArchive=readFileSync(new URL('./historical-leadgen-8a111.json.gz',import.meta.url));
const recordSource=JSON.parse(readFileSync(new URL('./historical-leadgen-8a111.provenance.json',import.meta.url)));
if(recordSource.revision!=='8a111480f4e6f2f0caf171c89d67a569037e76e0'||hash(recordArchive)!==recordSource.archive_sha256)throw Error('HISTORICAL_RECORD_SOURCE');
const recordContracts=JSON.parse(gunzipSync(recordArchive));
export function archivedRecordPolicy(key) {
  const path='product-map/contracts/'+key+'.yaml';
  if(!contract.test(path))throw Error('HISTORICAL_FIXTURE_PATH');
  const raw=recordContracts[path];
  if(typeof raw!=='string'||hash(raw)!==recordSource.files[path]?.sha256)throw Error('HISTORICAL_RECORD_DIGEST');
  return parse(raw).implementation.foundation_registration.record_stores;
}
