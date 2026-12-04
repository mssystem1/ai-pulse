import {candleCloseTime,type GlobalAnchor,type GlobalReport} from "@pulse/schemas";

type Direction = "up" | "down";
type Reference = {price:number;ts:number;basis:"confirmed-swing"|"observed-extreme"|"wave-extension"};
type WavePath = {direction:Direction;trigger:Reference;objective?:Reference;brokenAtClose:boolean};

/** Prices for the next test, derived from the selected frame's own completed
 * history. These chart references are independent of the priced setup. */
export function globalWaveOutlook(report:GlobalReport){
  const frame=report.snapshot.timeframe,asOf=Date.parse(report.snapshot.observedAt);
  const candles=report.candles.filter(c=>c.confirmed&&(candleCloseTime(c.ts,frame)??Infinity)<=asOf);
  const last=candles.at(-1),previous=candles.at(-2);
  if(!last)return null;
  const cutoff=candleCloseTime(last.ts,frame)!;
  const candleTimes=new Set(candles.map(c=>c.ts));
  const known=(a:GlobalAnchor)=>a.confirmedAt!==null&&candleTimes.has(a.ts)&&candleTimes.has(a.confirmedAt)&&(candleCloseTime(a.confirmedAt,frame)??Infinity)<=cutoff;
  const pivots=report.indicators.pivots.filter(known);
  const wave=report.waveCount;
  const anchors=wave.status==="candidate"&&wave.anchors.length>=3&&wave.anchors.every(known)?wave.anchors:[];
  const origin=anchors[0],one=anchors.find(a=>a.label==="1"),two=anchors.find(a=>a.label==="2"),b=anchors.find(a=>a.label==="B"),c=anchors.find(a=>a.label?.startsWith("C"));
  const direction=wave.direction==="up"||wave.direction==="down"?wave.direction:null;
  const sign=direction==="up"?1:-1;
  const recovered=Boolean(b&&c&&direction&&sign*(last.close-b.price)>0&&!candles.some(bar=>bar.ts>c.ts&&(direction==="up"?bar.low<=c.price:bar.high>=c.price)));
  const earlyImpulse=Boolean(origin&&one&&two&&direction&&wave.activeWave==="2?"&&sign*(one.price-two.price)>0&&sign*(two.price-origin.price)>0);
  const countValid=Boolean(origin&&direction&&!candles.some(bar=>bar.ts>origin.ts&&(direction==="up"?bar.low<=origin.price:bar.high>=origin.price)));
  const phase=!countValid?"confirmed-swings":recovered?"post-c-recovery":earlyImpulse?"wave-two":"candidate";
  const pivot=(a:GlobalAnchor):Reference=>({price:a.price,ts:a.ts,basis:"confirmed-swing"});
  const invalidation=countValid?(recovered&&c&&sign*(last.close-c.price)>0?pivot(c):pivot(origin!)):undefined;
  const volumeWindow=candles.slice(-21);
  const comparableVolume=volumeWindow.length===21&&volumeWindow.slice(1).every((bar,i)=>candleCloseTime(volumeWindow[i].ts,frame)===bar.ts);
  const priorVolume=comparableVolume?volumeWindow.slice(0,-1).reduce((sum,bar)=>sum+bar.volume,0)/20:0;
  const priorRange=comparableVolume?volumeWindow.slice(0,-1).reduce((sum,bar)=>sum+bar.high-bar.low,0)/20:0;
  const volumeRatio=priorVolume>0?last.volume/priorVolume:null,closePosition=last.high>last.low?(last.close-last.low)/(last.high-last.low):null;
  const rangeRatio=priorRange>0?(last.high-last.low)/priorRange:null;
  const paths:WavePath[]=[];

  for(const side of ["up","down"] as const){
    const move=side==="up"?1:-1,kind=side==="up"?"high":"low";
    const preferred=countValid&&side===direction?(earlyImpulse?one:!recovered?b:undefined):undefined;
    const after=(value:number,from:number)=>move*(value-from)>0;
    const ahead=pivots.filter(a=>a.kind===kind&&after(a.price,last.close)).sort((a,d)=>move*(a.price-d.price));
    const crossed=Boolean(preferred&&previous&&candleCloseTime(previous.ts,frame)===last.ts&&(candleCloseTime(preferred.confirmedAt!,frame)??Infinity)<=last.ts&&!after(previous.close,preferred.price)&&after(last.close,preferred.price));
    const nextSwing=preferred&&(after(preferred.price,last.close)||crossed)?preferred:ahead[0];
    // A new high or low without confirmed swings beyond it still has an
    // observed boundary. It only needs a price reference, not a forced count.
    const extreme=candles.slice(-20).reduce((best,bar)=>after(bar[kind],best[kind])?bar:best,last);
    const trigger=nextSwing?pivot(nextSwing):{price:extreme[kind],ts:extreme.ts,basis:"observed-extreme" as const};
    const next=ahead.find(a=>after(a.price,trigger.price));
    const extension=earlyImpulse&&countValid&&side===direction&&nextSwing===one?two!.price+1.618*(one!.price-origin!.price):null;
    const measured=extension!==null&&extension>0&&after(extension,trigger.price)&&after(extension,last.close)?{price:Number(extension.toPrecision(12)),ts:two!.ts,basis:"wave-extension" as const}:undefined;
    const objective=next&&(!measured||after(measured.price,next.price))?pivot(next):measured;
    paths.push({direction:side,trigger,objective,brokenAtClose:crossed});
  }
  if(countValid&&direction==="down")paths.reverse();
  return {phase,cutoff,close:last.close,anchors:countValid?anchors:[],paths,invalidation,volumeRatio,rangeRatio,closePosition};
}
