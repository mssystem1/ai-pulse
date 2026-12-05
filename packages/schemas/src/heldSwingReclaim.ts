import {candleCloseTime} from "./candleTimeframe.js";
import type {GlobalAnchor,GlobalCandle} from "./globalReport.js";

/** A sweep closes back across a previously confirmed swing. The following
 * bar must hold the swing and close through the sweep bar's opposite edge. */
export function heldSwingReclaim(pivots:readonly GlobalAnchor[],candles:readonly GlobalCandle[],frame:string,lookback=5){
  for(let index=candles.length-1;index>=Math.max(1,candles.length-lookback);index--){
    const test=candles[index-1],hold=candles[index],knownAt=candleCloseTime(hold.ts,frame);
    if(!test.confirmed||!hold.confirmed||knownAt===null||candleCloseTime(test.ts,frame)!==hold.ts)continue;
    const up=hold.close>test.high&&hold.low>test.low,down=hold.close<test.low&&hold.high<test.high;
    if(!up&&!down)continue;
    const swing=pivots.filter(p=>p.confirmedAt!==null&&p.ts<=p.confirmedAt&&(candleCloseTime(p.confirmedAt,frame)??Infinity)<=test.ts&&(up
      ?p.kind==="low"&&test.low<p.price&&test.close>p.price&&hold.low>=p.price
      :p.kind==="high"&&test.high>p.price&&test.close<p.price&&hold.high<=p.price)).sort((a,b)=>b.ts-a.ts)[0];
    if(!swing)continue;
    const protection=up?test.low:test.high;
    if(candles.slice(index+1).some((c,j)=>!c.confirmed||c.ts!==candleCloseTime(candles[index+j].ts,frame)||(up?c.close<=swing.price||c.low<=protection:c.close>=swing.price||c.high>=protection)))continue;
    return {direction:up?"up" as const:"down" as const,level:swing.price,levelKnownAt:candleCloseTime(swing.confirmedAt!,frame)!,protection,testTs:test.ts,confirmationTs:hold.ts,knownAt};
  }
  return null;
}
