export function parseCompatibleTranscript(response){
 if(!response||typeof response!=='object'||response.code&&response.code!=='Success'&&response.code!=='SUCCESS')return '';
 for(const output of [response.output,response.output?.output]){
  if(typeof output?.text==='string'&&output.text.trim()&&!output.text.includes('[REDACTED]'))return output.text;
  if(typeof output?.sentence?.text==='string'&&output.sentence.text.trim()&&!output.sentence.text.includes('[REDACTED]'))return output.sentence.text;
 }
 return '';
}
