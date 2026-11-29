import React, {useMemo} from "react";
import {globalChartColor} from "./globalChartTheme";
import {terminalIndicatorSeries, type TerminalChartIndicator} from "./terminalIndicatorChart";

/** Show the most recent resolved series on its own scale. Whitespace from
 * the native chart also breaks this preview's line. */
export const TerminalIndicatorPreview = React.memo(function TerminalIndicatorPreview({study, appearance}: {
  study: TerminalChartIndicator;
  appearance: Parameters<typeof globalChartColor>[1];
}) {
  const series = useMemo(() => {
    const data = terminalIndicatorSeries(study);
    let end = data.length;
    while (end > 0 && data[end - 1].value === undefined) end--;
    return data.slice(Math.max(0, end - 100), end);
  }, [study]);
  const values = series.flatMap(point => point.value === undefined ? [] : [point.value]);
  if (!values.length) return null;
  const start = series[0].time, end = series.at(-1)!.time;
  const histogram = study.plot === "histogram";
  const low = Math.min(...values, histogram ? 0 : Infinity), high = Math.max(...values, histogram ? 0 : -Infinity);
  const x = (time: number) => start === end ? 100 : 4 + 192 * (time - start) / (end - start);
  const y = (value: number) => low === high ? 24 : 4 + 40 * (high - value) / (high - low);
  const color = globalChartColor(study.color ?? "#59c2ee", appearance);
  let path = "", connected = false;
  const isolated: {time:number;value:number}[] = [];
  for (const [index, point] of series.entries()) {
    if (point.value === undefined) { connected = false; continue; }
    if (!connected && series[index + 1]?.value === undefined) isolated.push({time:point.time,value:point.value});
    path += `${connected ? "L" : "M"}${x(point.time).toFixed(2)},${y(point.value).toFixed(2)} `;
    connected = true;
  }
  return <svg className="terminal-indicator-preview" data-indicator-preview={study.id} viewBox="0 0 200 48" role="img" aria-label={`${study.title}, recent values in ${study.units}`}>
    {histogram ? series.map(point => point.value === undefined ? null : <rect key={point.time} x={x(point.time)-1} y={Math.min(y(0),y(point.value))} width={2} height={Math.max(1,Math.abs(y(point.value)-y(0)))} fill={globalChartColor(point.color??color,appearance)}/>)
      : <><path d={path} stroke={color} strokeWidth={1.6} fill="none"/>{isolated.map(point => <circle key={point.time} cx={x(point.time)} cy={y(point.value)} r={2} fill={color}/>)}</>}
  </svg>;
});
