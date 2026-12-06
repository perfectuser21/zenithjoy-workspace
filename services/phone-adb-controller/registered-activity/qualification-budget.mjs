function need(ok,reason){if(!ok)throw Error('ACTIVITY_EVIDENCE_'+reason);}
export function qualificationBudget(business,videoId){
  const input=business.scope?.qualification_input,coverage=input?.coverage;
  const duration=coverage?.source_duration_display_seconds;
  need(input?.video_id===videoId&&coverage?.kind==='full_video'
    &&Number.isInteger(coverage.capture_max_seconds)&&coverage.capture_max_seconds>0&&coverage.capture_max_seconds<=300
    &&(!Object.hasOwn(coverage,'source_duration_display_seconds')||
      Number.isFinite(duration)&&duration>0&&duration<=coverage.capture_max_seconds)
    &&[coverage.max_capture_sessions,coverage.max_asr_calls,coverage.max_judge_primary_calls].every(limit=>limit===1),'COVERAGE_INPUT');
  if(Object.hasOwn(business,'qualification_coverage_seconds')){
    const explicit=business.qualification_coverage_seconds;
    need(Number.isInteger(explicit)&&explicit===duration,'COVERAGE_DURATION_CONFLICT');
  }
  const asrMax=Object.hasOwn(coverage,'asr_max_request_seconds')?coverage.asr_max_request_seconds:300;
  need(Number.isInteger(asrMax)&&asrMax>0&&asrMax<=300,'COVERAGE_ASR_LIMIT');
  return {duration,captureMax:coverage.capture_max_seconds,asrMax};
}

export function checkRecordingGrant(business,args,history){
  if(!Object.hasOwn(business?.scope??{},'qualification_input'))return;
  const ids=business.scope.video_ids;
  need(Array.isArray(ids)&&ids.length===1&&args[1]===ids[0],'COVERAGE_VIDEO');
  const {captureMax}=qualificationBudget(business,ids[0]);
  need(Number(args[0])<=captureMax&&!history.some(event=>event.kind==='phone_record_start'),'COVERAGE_CAPTURE_LIMIT');
}
