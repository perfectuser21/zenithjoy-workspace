import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {requireBusiness as need} from './native-business-task.mjs';

const execute=promisify(execFile);
const ffmpeg=process.env.DOUYIN_FFMPEG_BIN || (process.platform==='darwin'?'/opt/homebrew/bin/ffmpeg':'/usr/bin/ffmpeg');
const ffprobe=process.env.DOUYIN_FFPROBE_BIN || (process.platform==='darwin'?'/opt/homebrew/bin/ffprobe':'/usr/bin/ffprobe');

export function verifyPlaybackObservation(sample,video,physical) {
  const ids=new Set([...sample.activity.matchAll(/FeedParam\{[^}\n]*(?:\}[^\n]*?)?\baid='(\d{16,24})'/g)].map(match=>match[1]));
  need(ids.size===1 && ids.has(video) &&
    /mCurrentFocus=.*com\.ss\.android\.ugc\.aweme\/(?:com\.ss\.android\.ugc\.aweme)?\.detail\.ui\.DetailActivity\b/.test(sample.window),
    'QUALIFICATION_OBSERVED_VIDEO_MISMATCH');
  need(sample.serial.trim()===physical && /^\d+$/.test(sample.sdk.trim()) && Number(sample.sdk.trim())>=33,'QUALIFICATION_OBSERVED_DEVICE_MISMATCH');
  const uid=/^package:com\.ss\.android\.ugc\.aweme uid:(\d+)$/.exec(sample.uid.trim())?.[1];
  const players=sample.audio.split('PlaybackActivityMonitor dump time:')[1]?.split('  players:')[1]?.split('Events log:')[0];
  const active=players?.split('\n').filter(line=>line.includes('AudioPlaybackConfiguration ') && line.includes(' state:started '));
  need(uid && active?.length===1 && new RegExp('type:android\\.media\\.AudioTrack u/pid:'+uid+'/[0-9]+ state:started ').test(active[0]) &&
    /usage=USAGE_MEDIA\b.*mutedState:none\s+FormatInfo/.test(active[0]),'QUALIFICATION_OBSERVED_AUDIO_MISMATCH');
}

export async function verifyDirectMedia(recording,wav,minimumSeconds) {
  const probe=async(file)=>JSON.parse((await execute(ffprobe,['-v','error','-protocol_whitelist','file,pipe',
    '-show_entries','format=format_name:stream=codec_type,codec_name,sample_rate,channels','-of','json',file],{timeout:12000})).stdout);
  const [media,sound]=await Promise.all([probe(recording),probe(wav)]);
  const audio=media.streams.filter(s=>s.codec_type==='audio'),video=media.streams.filter(s=>s.codec_type==='video');
  need(media.format.format_name.split(',').includes('matroska') && audio.length===1 && video.length===1 &&
    audio[0].codec_name==='opus' && audio[0].sample_rate==='48000','QUALIFICATION_RECORDING_TRACKS');
  const track=sound.streams[0];
  need(sound.format.format_name==='wav' && sound.streams.length===1 && track.codec_name==='pcm_s16le' &&
    track.channels===1 && track.sample_rate==='16000','QUALIFICATION_RECORDING_PCM');
  const pcm=async(file)=>(await execute(ffmpeg,['-v','error','-protocol_whitelist','file,pipe','-i',file,'-map','0:a:0','-ac','1',
    '-ar','16000','-f','s16le','pipe:1'],{encoding:'buffer',timeout:30000,maxBuffer:32000*301})).stdout;
  const [original,submitted]=await Promise.all([pcm(recording),pcm(wav)]);
  const seconds=original.length/32000;
  need(submitted.equals(original) && original.some(v=>v!==0) && seconds>=minimumSeconds && seconds<=300,'QUALIFICATION_RECORDING_AUDIO_MISMATCH');
  return seconds;
}
