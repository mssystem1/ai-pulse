import {candleCloseTime,heldSwingReclaim,type GlobalReport} from "@pulse/schemas";

/** Completed primary-price evidence for the recovery phase after a selloff. */
export function terminalRecoveryEvidence(report:GlobalReport){
  const frame=report.snapshot.timeframe,cutoff=Date.parse(report.snapshot.observedAt);
  const candles=report.candles.filter(c=>c.confirmed&&(candleCloseTime(c.ts,frame)??Infinity)<=cutoff);
  const last=candles.at(-1);
  if(!last)return {watch:false,reclaim:null};
  const momentum=new Map(report.indicators.rsi.points.map(p=>[p.ts,p.value]));
  const reclaim=heldSwingReclaim(report.indicators.pivots,candles,frame,12);
  const before=reclaim?momentum.get(reclaim.testTs):undefined,after=reclaim?momentum.get(reclaim.confirmationTs):undefined;
  const recovery=reclaim?.direction==="up"&&before!==undefined&&before<30&&after!==undefined&&after>=30?reclaim:null;
  return {watch:(momentum.get(last.ts)??100)<30||recovery!==null,reclaim:recovery};
}

/** A new short needs fresh rejection of a level known before the test. */
export function terminalRejectedResistance(report:GlobalReport,entry:number,recoveryAt=0){
  const bar=report.candles.at(-1),frame=report.snapshot.timeframe;
  const atr=report.indicators.atr.points.at(-1)?.value;
  if(!bar?.confirmed||bar.ts<recoveryAt||bar.close>=bar.open||!atr)return false;
  const levelTest=(price:number,knownAt:number)=>knownAt<=bar.ts&&bar.high>=price&&bar.close<price&&Math.abs(price-entry)<=atr*.25;
  return Boolean(report.horizonContext?.zones.some(z=>z.role==="resistance"&&levelTest(z.lower,z.knownAt)))||
    report.indicators.pivots.some(p=>p.kind==="high"&&p.confirmedAt!==null&&levelTest(p.price,candleCloseTime(p.confirmedAt,frame)??Infinity));
}
