import {candleCloseTime} from "./candleTimeframe.js";

type Candle={ts:number;high:number;low:number;close:number;confirmed:boolean};

/** A day's high and low become known at the open of the next UTC candle. */
export function previousDailyBreak(previous:Candle,source:Candle,side:"long"|"short"){
  if(!previous.confirmed||!source.confirmed||candleCloseTime(previous.ts,"1Dutc")!==source.ts)return;
  const kind=side==="long"?"high" as const:"low" as const,price=previous[kind];
  if(side==="long"?source.low>price||source.close<=price:source.high<price||source.close>=price)return;
  return {reference:"previous-candle" as const,id:`prior-candle-${previous.ts}-${kind}`,kind,price,anchorTs:previous.ts,confirmedAt:previous.ts,knownAt:source.ts};
}
