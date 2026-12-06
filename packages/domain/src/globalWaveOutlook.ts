import {candleCloseTime,heldSwingReclaim,type GlobalAnchor,type GlobalReport} from "@pulse/schemas";
import {terminalRecoveryEvidence} from "./terminalRecovery.js";

type Direction = "up" | "down";
type ProjectionBasis="wave-extension"|"range-height"|"equal-legs";
type Reference = {price:number;ts:number;basis:"confirmed-swing"|"observed-extreme"|"structure-zone"|ProjectionBasis;zone?:{lower:number;upper:number};measure?:{anchors:readonly GlobalAnchor[];knownAt:number;breakoutTs?:number}};
type WavePath = {direction:Direction;trigger:Reference;objectives:Reference[];passedObjectives:Reference[];brokenAtClose:boolean;crossedByQuote:boolean};
type Candle=GlobalReport["candles"][number];
type Contraction={direction:Direction;upper:readonly [GlobalAnchor,GlobalAnchor];lower:readonly [GlobalAnchor,GlobalAnchor];breakout:{ts:number;close:number}};

function candleParticipation(window:readonly Candle[],frame:string){
  const last=window.at(-1);
  const closePosition=last&&last.high>last.low?(last.close-last.low)/(last.high-last.low):null;
  if(window.length!==21||window.slice(1).some((bar,i)=>candleCloseTime(window[i].ts,frame)!==bar.ts))return {volumeRatio:null,rangeRatio:null,closePosition};
  const prior=window.slice(0,-1);
  const volume=prior.reduce((sum,bar)=>sum+bar.volume,0)/20;
  const spread=prior.reduce((sum,bar)=>sum+bar.high-bar.low,0)/20;
  return {volumeRatio:volume>0?last!.volume/volume:null,rangeRatio:spread>0?(last!.high-last!.low)/spread:null,closePosition};
}

function consolidationHeight(pivots:GlobalAnchor[],candles:Candle[],side:Direction,frame:string):{reference:Reference;pattern:Contraction}|undefined{
  if(pivots.length<4)return;
  const anchors=pivots.slice(-4),[a,b,c,d]=anchors;
  if(a.kind===b.kind||a.kind!==c.kind||b.kind!==d.kind)return;
  const [low,higherLow]=a.kind==="low"?[a,c]:[b,d];
  const [high,lowerHigh]=a.kind==="high"?[a,c]:[b,d];
  if(!(low.price<higherLow.price&&higherLow.price<lowerHigh.price&&lowerHigh.price<high.price))return;
  const knownAt=candleCloseTime(d.confirmedAt!,frame)!;
  const recent=candles.slice(-20),span=recent.filter(bar=>bar.ts>=a.ts);
  if(span[0]?.ts!==a.ts||span.slice(1).some((bar,i)=>candleCloseTime(span[i].ts,frame)!==bar.ts))return;
  const edge=side==="down"?low.price:high.price,sign=side==="down"?-1:1;
  const breakout=span.find(bar=>bar.close<low.price||bar.close>high.price);
  if(!breakout||candleCloseTime(breakout.ts,frame)!<knownAt||sign*(breakout.close-edge)<=0||span.slice(span.indexOf(breakout)+1).some(bar=>sign*(bar.close-edge)<=0))return;
  if(span.some(bar=>bar.ts>=b.ts&&bar.ts<breakout.ts&&(bar.low<low.price||bar.high>high.price)))return;
  return {
    reference:{price:edge+sign*(high.price-low.price),ts:a.ts,basis:"range-height",measure:{anchors,knownAt:candleCloseTime(breakout.ts,frame)!,breakoutTs:breakout.ts}},
    pattern:{direction:side,upper:[high,lowerHigh],lower:[low,higherLow],breakout:{ts:breakout.ts,close:breakout.close}},
  };
}

function equalLegs(pivots:GlobalAnchor[],candles:Candle[],side:Direction,frame:string,trigger:number):Reference|undefined{
  const sign=side==="up"?1:-1,kind=side==="up"?"high":"low",recent=candles.slice(-60);
  // Use the latest uninterrupted impulse and reaction with a material retracement.
  for(let i=pivots.length-1;i>=2;i--){
    const [a,b,c]=pivots.slice(i-2,i+1);
    if(a.ts<recent[0].ts)break;
    if(b.kind!==kind||a.kind===kind||c.kind===kind||sign*(trigger-b.price)<0)continue;
    const leg=b.price-a.price,retrace=(b.price-c.price)/leg;
    if(sign*leg<=0||retrace<1/3||retrace>2/3)continue;
    const span=recent.filter(bar=>bar.ts>=a.ts);
    if(span.slice(1).some((bar,j)=>candleCloseTime(span[j].ts,frame)!==bar.ts)||span.some(bar=>bar.ts>c.ts&&(side==="up"?bar.low<c.price:bar.high>c.price)))continue;
    const knownAt=candleCloseTime(c.confirmedAt!,frame)!;
    const breakout=span.find(bar=>bar.ts>=knownAt&&sign*(bar.close-b.price)>0);
    return {price:c.price+leg,ts:c.ts,basis:"equal-legs",measure:{anchors:[a,b,c],knownAt,breakoutTs:breakout?.ts}};
  }
}

/** The optional quote selects which completed-candle references are still
 * ahead on the chart. Trigger confirmation and plan pricing use closed bars. */
export function globalWaveOutlook(report:GlobalReport,liveQuote?:number,setupSide?:"long"|"short"){
  const frame=report.snapshot.timeframe,asOf=Date.parse(report.snapshot.observedAt);
  const candles=report.candles.filter(c=>c.confirmed&&(candleCloseTime(c.ts,frame)??Infinity)<=asOf);
  const last=candles.at(-1),previous=candles.at(-2);
  if(!last)return null;
  const cutoff=candleCloseTime(last.ts,frame)!;
  const candleByTime=new Map(candles.map(c=>[c.ts,c]));
  const known=(a:GlobalAnchor)=>a.confirmedAt!==null&&candleByTime.has(a.ts)&&candleByTime.has(a.confirmedAt)&&(candleCloseTime(a.confirmedAt,frame)??Infinity)<=cutoff;
  const pivots=report.indicators.pivots.filter(known).sort((a,b)=>a.ts-b.ts);
  const observedReclaim=heldSwingReclaim(pivots,candles,frame)??(report.terminalSetup?terminalRecoveryEvidence(report).reclaim:null);
  const setupDirection=setupSide==="long"?"up":setupSide==="short"?"down":null;
  const reclaim=setupDirection&&observedReclaim?.direction!==setupDirection?null:observedReclaim;
  const wave=report.waveCount;
  const anchors=wave.status==="candidate"&&wave.anchors.length>=3&&wave.anchors.every(known)?wave.anchors:[];
  const origin=anchors[0],one=anchors.find(a=>a.label==="1"),two=anchors.find(a=>a.label==="2"),b=anchors.find(a=>a.label==="B"),c=anchors.find(a=>a.label?.startsWith("C"));
  const direction=wave.direction==="up"||wave.direction==="down"?wave.direction:null;
  const sign=direction==="up"?1:-1;
  const recovered=Boolean(b&&c&&direction&&sign*(last.close-b.price)>0&&!candles.some(bar=>bar.ts>c.ts&&(direction==="up"?bar.low<=c.price:bar.high>=c.price)));
  const earlyImpulse=Boolean(origin&&one&&two&&direction&&wave.activeWave==="2?"&&sign*(one.price-two.price)>0&&sign*(two.price-origin.price)>0);
  const countValid=Boolean(origin&&direction&&!candles.some(bar=>bar.ts>origin.ts&&(direction==="up"?bar.low<=origin.price:bar.high>=origin.price)));
  const phase=!countValid?"confirmed-swings":recovered?"post-c-recovery":earlyImpulse?"wave-two":"candidate";
  const pivot=(a:GlobalAnchor):Reference=>{
    const source=candleByTime.get(a.ts);
    const ref={price:a.price,ts:a.ts,basis:"confirmed-swing" as const};
    if(!source||source[a.kind]!==a.price)return ref;
    const body=a.kind==="high"?Math.max(source.open,source.close):Math.min(source.open,source.close);
    return body===a.price?ref:{...ref,zone:{lower:Math.min(body,a.price),upper:Math.max(body,a.price)}};
  };
  const invalidation=countValid?(recovered&&c&&sign*(last.close-c.price)>0?pivot(c):pivot(origin!)):undefined;
  const participation=candleParticipation(candles.slice(-21),frame);
  const quote=liveQuote!==undefined&&Number.isFinite(liveQuote)&&liveQuote>0?liveQuote:undefined;
  const paths:WavePath[]=[];
  const patterns:Contraction[]=[];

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
    const extension=earlyImpulse&&countValid&&side===direction&&nextSwing===one?two!.price+1.618*(one!.price-origin!.price):null;
    const measured:Reference|undefined=extension===null?undefined:{price:extension,ts:two!.ts,basis:"wave-extension",measure:{anchors:[origin!,one!,two!],knownAt:candleCloseTime(two!.confirmedAt!,frame)!}};
    const continuation=equalLegs(pivots,candles,side,frame,trigger.price);
    const contraction=consolidationHeight(pivots,candles,side,frame);
    if(contraction)patterns.push(contraction.pattern);
    const repeatsWave=measured&&continuation?.measure?.anchors.every((a,i)=>a.ts===measured.measure?.anchors[i]?.ts);
    const candidates=[...ahead.map(pivot),measured,contraction?.reference,repeatsWave?undefined:continuation]
      .flatMap(ref=>ref&&Number.isFinite(ref.price)&&ref.price>0?[{...ref,price:Number(ref.price.toFixed(report.snapshot.pricePrecision))}]:[])
      .filter(ref=>after(ref.price,trigger.price)&&after(ref.price,last.close))
      .sort((a,b)=>move*(a.price-b.price));
    const distinct=candidates.filter((ref,i)=>i===0||ref.price!==candidates[i-1].price);
    const isAhead=(ref:Reference)=>quote===undefined||after(ref.price,quote);
    const objectives=distinct.filter(isAhead).slice(0,3);
    const passedObjectives=distinct.filter(ref=>!isAhead(ref)).slice(-3);
    paths.push({direction:side,trigger,objectives,passedObjectives,brokenAtClose:crossed,crossedByQuote:quote!==undefined&&after(quote,trigger.price)});
  }
  if(countValid&&direction==="down")paths.reverse();
  const selection=report.setupSelection,assessment=selection?.side==="long"||selection?.side==="short"?selection.side:selection?.assessment;
  const rsi=report.indicators.rsi.points.find(p=>p.ts===last.ts)?.value??null;
  const priorRsi=previous?report.indicators.rsi.points.find(p=>p.ts===previous.ts)?.value??null:null;
  const ema=report.indicators.ema?.find(e=>e.period===25)?.points.find(p=>p.ts===last.ts)?.value;
  const setupBias=report.terminalSetup?.bias;
  const fallback=ema!==undefined&&rsi!==null
    ?setupBias==="short"&&last.close<ema&&rsi<50?"down":setupBias==="long"&&last.close>ema&&rsi>50?"up":null
    :null;
  const structuralDirection=assessment==="long"?"up":assessment==="short"?"down":null;
  const leadDirection=setupDirection??reclaim?.direction??structuralDirection??fallback??(countValid?direction:null);
  const selected=paths.find(candidate=>candidate.direction===leadDirection)??null;
  const plan=report.discretionaryPlan;
  const confirmedPlan=reclaim&&selected&&plan?.evidence?.kind==="held_reclaim"&&plan.evidence.completedAt===reclaim.knownAt&&(plan.side==="long")===(leadDirection==="up")?plan:null;
  const path=confirmedPlan&&selected&&reclaim?(()=>{
    const references=confirmedPlan.targets.map((target,i):Reference=>({
      price:target.price,ts:target.anchorTs,basis:target.waveProjection?.method??(target.basis==="confirmed_swing"?"confirmed-swing":target.basis==="structure_zone"?"structure-zone":"observed-extreme"),
      zone:confirmedPlan.priceZones?.targets[i]?.lower===confirmedPlan.priceZones?.targets[i]?.upper?undefined:confirmedPlan.priceZones?.targets[i],
    }));
    const stillAhead=(ref:Reference)=>quote===undefined||(
      selected.direction==="up"?(ref.zone?.lower??ref.price)>quote:(ref.zone?.upper??ref.price)<quote
    );
    return {...selected,trigger:{price:reclaim.level,ts:reclaim.testTs,basis:"confirmed-swing" as const},
      brokenAtClose:true,objectives:references.filter(stillAhead),passedObjectives:references.filter(ref=>!stillAhead(ref))};
  })():selected&&reclaim?.direction==="up"?{...selected,trigger:{price:reclaim.level,ts:reclaim.testTs,basis:"confirmed-swing" as const},brokenAtClose:true}:selected;
  const supportsCount=Boolean(path&&countValid&&path.direction===direction);
  const opposing=paths.find(candidate=>candidate.direction!==leadDirection&&(candidate.direction==="up"?candidate.trigger.price>last.close:candidate.trigger.price<last.close));
  const lead=path?{path,basis:reclaim?"held-reclaim" as const:setupDirection||structuralDirection||fallback?"structure" as const:"elliott" as const,
    invalidation:reclaim?{price:reclaim.protection,ts:reclaim.testTs}:supportsCount?invalidation:opposing?.trigger}:null;
  const pattern=patterns.find(candidate=>candidate.direction===leadDirection)??null;
  return {phase,cutoff,close:last.close,anchors:countValid?anchors:[],paths,invalidation,lead,reclaim,pattern,supportsCount,rsi,priorRsi,...participation};
}
