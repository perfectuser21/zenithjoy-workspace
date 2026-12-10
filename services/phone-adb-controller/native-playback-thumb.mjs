// 每一帧各自从轨道横截面读滑块。返回 null 表示原件缺少可辨的移动标记。
const padding=8;
export const stripHeight=padding*2+1;
export const stripWidth=railWidth=>railWidth+padding*2;

function contrast(bytes,stride,x){
  const pixel=(dx,dy)=>bytes[(padding+dy)*stride+x+dx];
  const centerLine=(dx,dy)=>(pixel(dx-1,dy)+pixel(dx,dy)+pixel(dx+1,dy))/3;
  const core=Math.min(pixel(0,0),pixel(-1,0),pixel(1,0),pixel(0,-1),pixel(0,1));
  const surround=(pixel(-5,-4)+pixel(0,-5)+pixel(5,-4)+pixel(-5,4)+pixel(0,5)+pixel(5,4)+pixel(-5,0)+pixel(5,0))/8;
  let score=core>=190?core-surround:0;
  for(const y of [-2,0,2,3]){
    const mid=centerLine(0,y);
    if(mid<188)continue;
    const flanks=Math.max(Math.min(pixel(-5,y),pixel(-6,y)),Math.min(pixel(5,y),pixel(6,y)));
    score=Math.max(score,Math.min(mid-flanks,mid-pixel(0,y>=0?6:-6)));
  }
  // 白色背景上，浅灰圆弧可能比左右两侧略暗。
  for(let y=-2;y<=3;y++){
    const mid=centerLine(0,y),left=centerLine(-7,y),right=centerLine(7,y);
    if(Math.min(mid,left,right)>215)score=Math.max(score,3*Math.min(left-mid,right-mid));
  }
  return score;
}

export function readThumbPositions(bytes,railWidth,start,end,duration,rate) {
  const stride=stripWidth(railWidth),frameSize=stride*stripHeight;
  const positions=Array(end+1).fill(null);
  let last=0,lastIndex=start;
  for(let i=start;i<=end;i++){
    const frame=bytes.subarray(i*frameSize,(i+1)*frameSize);
    if(frame.length!==frameSize)break;
    // 时间仅用于排除不可能的跳跃，分值和输出位置只来自当前原帧。
    const travel=Math.ceil((i-lastIndex)/rate*railWidth/duration)+Math.ceil(railWidth/100);
    const jitter=Math.ceil(railWidth/128);
    let best=25,position=null;
    for(let x=0;x<railWidth;x++){
      const neighbor=x>=last-jitter && x<=last+travel;
      const reset=last>railWidth*.95 && x<railWidth*.05;
      if(!neighbor && !reset)continue;
      const score=contrast(frame,stride,x+padding);
      if(score>best){position=x;best=score;}
    }
    if(position===null)continue;
    positions[i]=position/railWidth;
    last=position;
    lastIndex=i;
  }
  return positions;
}
