import assert from 'node:assert/strict';
import test from 'node:test';
import {readClockRows} from '../native-qualification-originals.mjs';

const noisy=[{text:'00:00T00:41',confidence:.3,box:[.347,.764,.3,.029]}];
const good={text:'00:00 / 00:41',confidence:1};
test('仅从同一画面的候选区域二次读含真实斜杠的完整时码',async()=>{
  let called=0;
  const result=await readClockRows(noisy,720,1280,async region=>{
    called++;assert.ok(region.x>=0&&region.y>=0&&region.x+region.w<=720&&region.y+region.h<=1280);
    return [good];
  });
  assert.equal(called,1);
  assert.deepEqual(result.map(m=>m.slice(1,3)),[['00:00','00:41']]);
  const unexpected=()=>assert.fail('不应裁切');
  assert.equal((await readClockRows([good],720,1280,unexpected)).length,1);
  for(const rows of [[{text:'00:00',confidence:1},{text:'00:41',confidence:1}],[{...good,confidence:.5}],[{text:'00:00 T 00:41',confidence:1}]]){
    assert.equal((await readClockRows(noisy,720,1280,async()=>rows)).length,0);
  }
  await assert.rejects(readClockRows(noisy,720,1280,async()=>[good,good]),/AMBIGUOUS/);
  await assert.rejects(readClockRows([...noisy,...noisy],720,1280,unexpected),/AMBIGUOUS/);
});
