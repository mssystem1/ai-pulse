import type {TerminalMarketTools} from "@pulse/domain";
import {TerminalIndicatorPreview} from "./TerminalIndicatorPreview";
import {useGlobalChartAppearance} from "./useGlobalChartAppearance";
import type {TerminalChartIndicator} from "./terminalIndicatorChart";

const utc=(ts:number)=>new Date(ts).toISOString().slice(0,16).replace("T"," ")+" UTC";
const contracts=(value:number)=>value.toLocaleString(undefined,{maximumFractionDigits:2});
const percent=(value:number)=>value.toLocaleString(undefined,{maximumFractionDigits:4})+"%";

export function TerminalPositioningStudies({source}:{source:TerminalMarketTools["derivatives"]}){
  const appearance=useGlobalChartAppearance();
  const charts=[
    {id:"open-interest-history",title:"Open interest",units:"contracts",points:source.openInterestHistory??[],plot:"line",bucketMs:3_600_000,color:"#59c2ee",format:contracts},
    {id:"settled-funding-history",title:"Settled funding rate",units:"%",points:source.fundingHistory?.map(point=>({...point,value:point.value*100}))??[],plot:"histogram",color:"#b58aff",format:percent},
  ] as const;
  return <details className="terminal-positioning-studies" data-positioning-studies>
    <summary>Perpetual open interest &amp; funding</summary>
    <p className="global-control-hint">{source.instrumentId??"Selected market"} · OKX perpetuals. Open interest measures outstanding contracts. Funding shows the periodic cost of holding a position.</p>
    {source.fundingRate!==undefined&&source.fundingObservedAt!==undefined&&<p className="global-control-hint">Current funding estimate {percent(source.fundingRate*100)} · observed {utc(source.fundingObservedAt)}</p>}
    <div className="terminal-positioning-plots">{charts.map(({format,...chart})=>{
      const first=chart.points[0],last=chart.points.at(-1);
      if(!first||!last)return <section key={chart.id}><strong>{chart.title}</strong><p className="global-control-hint">History unavailable.</p></section>;
      const study:TerminalChartIndicator={...chart,source:source.source,status:source.status,windowStart:first.ts,windowEnd:last.ts};
      return <section key={chart.id}><strong>{chart.title} · {format(last.value)}{chart.units==="contracts"?" contracts":""}</strong>
        <TerminalIndicatorPreview study={study} appearance={appearance}/>
        <small>{utc(first.ts)} – {utc(last.ts)} · {chart.points.length} samples</small>
      </section>;
    })}</div>
  </details>;
}
