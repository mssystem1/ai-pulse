/**
 * Sequential, one-position account sensitivity for registered frozen setups.
 * All fills and marks are hypothetical OHLC observations inherited from the
 * selected canonical adapter path; this module does not infer missing prices.
 */
const BAR_MS = 900_000, EPS = 1e-9;
const finite = n => typeof n === 'number' && Number.isFinite(n);
function assert(ok, message) { if (!ok) throw new Error(message); }

function validateBars(bars) {
  assert(Array.isArray(bars), '15m bars must be an array');
  for (let i=0;i<bars.length;i++) {
    const b=bars[i];
    assert(Number.isSafeInteger(b.ts) && b.ts >= 0 && b.ts % BAR_MS === 0 && b.confirmed === true, 'Only confirmed aligned 15m bars are supported');
    assert([b.open,b.high,b.low,b.close].every(n=>finite(n)&&n>0) && b.high >= Math.max(b.open,b.close) && b.low <= Math.min(b.open,b.close) && b.high >= b.low, 'Invalid 15m OHLC');
    assert(!i || b.ts > bars[i-1].ts, '15m bars must be chronological and unique');
  }
}

/** Build isolated sensitivity accounts by period, horizon, selection and cost case. */
export function buildAccountSensitivity(rows, bars, { pathName='highFirst', initialEquity=10_000, riskFraction=.01, notionalCap=.5 } = {}) {
  assert(Array.isArray(rows), 'Account rows must be an array');
  assert(['highFirst','lowFirst'].includes(pathName), 'pathName must be highFirst or lowFirst');
  assert(finite(initialEquity) && initialEquity > 0 && finite(riskFraction) && riskFraction > 0 && riskFraction <= 1 && finite(notionalCap) && notionalCap > 0, 'Invalid account sizing settings');
  validateBars(bars);
  const cohorts = new Map();
  for (const row of rows) {
    assert(row?.contract && row.evaluation, 'Each account row needs a contract and evaluation');
    if (row.ledgerIncluded !== true) continue;
    const c=row.contract, p=row.evaluation.paths?.[pathName];
    assert(typeof c.id==='string' && Number.isSafeInteger(c.publishedAt), 'Invalid account contract identity');
    assert(['1Dutc','1Wutc'].includes(c.horizon) && ['selected','alternate'].includes(c.selection) && ['development','evaluation','regime-transfer'].includes(c.period), 'Invalid account cohort');
    assert(p && typeof p==='object', `Missing ${pathName} path for ${c.id}`);
    assert(['zero-fee-2bps','10bps-fee-2bps','strict-through-2bps'].includes(row.costCase), `Invalid cost case for ${c.id}`);
    const key=[c.period,c.horizon,c.selection,row.costCase].join('|');
    if (!cohorts.has(key)) cohorts.set(key,{period:c.period,horizon:c.horizon,selection:c.selection,costCase:row.costCase,rows:[]});
    cohorts.get(key).rows.push({row,path:p});
  }

  const summaries=[];
  for (const cohort of cohorts.values()) {
    const cohortStart=Math.min(...cohort.rows.map(x=>x.row.contract.publishedAt));
    const cohortEnd=Math.max(...cohort.rows.map(x=>x.row.contract.outcomeEnd??x.row.evaluation.outcomeEnd??x.row.evaluation.asOf??-Infinity));
    assert(Number.isFinite(cohortEnd)&&cohortEnd>=cohortStart, `Missing or invalid outcome cutoff for ${cohort.period}/${cohort.horizon}/${cohort.selection}`);
    const cohortBars=bars.filter(b=>b.ts>=Math.floor(cohortStart/BAR_MS)*BAR_MS&&b.ts+BAR_MS<=cohortEnd);
    const cohortBarMap = new Map(cohortBars.map(b=>[b.ts,b]));
    const ids=new Set(), candidates=[];
    let noEntry=0;
    for (const item of cohort.rows) {
      const {row,path}=item, c=row.contract;
      assert(!ids.has(c.id), `Duplicate included contract ${c.id}`); ids.add(c.id);
      if (!path.entry) { noEntry++; continue; }
      const entry=path.entry, risk=path.initialRisk;
      assert(finite(entry.price)&&entry.price>0&&finite(entry.fee)&&entry.fee>=0&&finite(risk)&&risk>0, `Invalid unit entry/risk for ${c.id}`);
      assert(Array.isArray(path.exits), `Missing exits for ${c.id}`);
      let exitUnits=0;
      for (const x of path.exits) {
        assert(finite(x.quantity)&&x.quantity>0&&finite(x.net)&&Array.isArray(x.executionWindow)&&x.executionWindow.length===2&&x.executionWindow.every(Number.isSafeInteger), `Invalid unit exit for ${c.id}`);
        exitUnits+=x.quantity;
      }
      assert(exitUnits <= 1 + EPS, `Exits exceed original unit for ${c.id}`);
      const fillBar=Math.floor(entry.at/BAR_MS)*BAR_MS;
      const finalRemaining=finite(path.remainingQuantity)?path.remainingQuantity:Math.max(0,1-exitUnits);
      assert(finalRemaining>=0&&finalRemaining<=1+EPS&&Math.abs(finalRemaining+exitUnits-1)<=1e-6, `Exit quantities do not reconcile for ${c.id}`);
      candidates.push({item,fillBar,entry,risk,finalRemaining,remaining:1,nextExit:0,exits:path.exits.slice().sort((a,b)=>a.executionWindow[1]-b.executionWindow[1])});
    }
    candidates.sort((a,b)=>a.fillBar-b.fillBar || a.item.row.contract.publishedAt-b.item.row.contract.publishedAt || a.item.row.contract.id.localeCompare(b.item.row.contract.id));
    let candidateIndex=0, equity=initialEquity, peak=initialEquity, maxDrawdown=0, totalFees=0, active=null;
    const trades=[], equityCurve=[], skippedOverlap=[]; let realizedPnl=0, maxRiskFraction=0, maxNotionalFraction=0, maxRiskCapR=0, gapMarks=0, maxDrawdownFraction=0;
    const settleExits = until => {
      if (!active) return;
      const {candidate:x,trade,scale}=active;
      while (x.nextExit<x.exits.length && x.exits[x.nextExit].executionWindow[1] <= until) {
        const exit=x.exits[x.nextExit++], pnl=exit.net*scale;
        realizedPnl+=pnl; trade.realizedPnl+=pnl;
        totalFees+=(exit.exitFee ?? 0)*scale;
        x.remaining=Math.max(0,x.remaining-exit.quantity);
        trade.remainingQuantity=x.remaining*scale;
        if (x.remaining<=EPS) { trade.remainingQuantity=0; trade.actualR=trade.realizedPnl/trade.riskAmount; trade.state='closed'; active=null; return; }
      }
    };
    for (const b of cohortBars) {
      const closeAt=b.ts+BAR_MS;
      // A prior position that exited at this bar's open releases the slot for
      // a contract entering at the same timestamp (exact chronological handoff).
      settleExits(b.ts);
      // Entry sizing uses equity available at the prior observed close. Only
      // runner-admitted rows are considered; simultaneous overlap is skipped.
      while (candidateIndex<candidates.length && candidates[candidateIndex].fillBar<=b.ts) {
        const x=candidates[candidateIndex++], c=x.item.row.contract;
        if (x.fillBar!==b.ts || !cohortBarMap.has(x.fillBar)) { skippedOverlap.push({id:c.id,reason:'entry_bar_missing'}); continue; }
        if (active) { skippedOverlap.push({id:c.id,reason:'another_included_position_open'}); continue; }
        const qty=Math.min(equity*riskFraction/x.risk,equity*notionalCap/x.entry.price);
        if (!(finite(qty)&&qty>0)) { skippedOverlap.push({id:c.id,reason:'nonpositive_equity'}); continue; }
        const riskAmount=qty*x.risk, notional=qty*x.entry.price;
        const trade={id:c.id,side:c.side,entryAt:x.entry.at,entryPrice:x.entry.price,quantity:qty,unitRisk:x.risk,riskAmount,riskFraction:riskAmount/equity,notional,notionalFraction:notional/equity,realizedPnl:0,entryFee:x.entry.fee*qty,
          actualR:null,ambiguousPathOnly:x.item.row.evaluation.ambiguous===true||x.item.row.evaluation.state==='ambiguous',state:x.item.path.state,remainingQuantity:x.remaining*qty};
        trades.push(trade); totalFees+=trade.entryFee;
        maxRiskFraction=Math.max(maxRiskFraction,trade.riskFraction); maxNotionalFraction=Math.max(maxNotionalFraction,trade.notionalFraction); maxRiskCapR=Math.max(maxRiskCapR,trade.riskAmount/(initialEquity*riskFraction));
        active={candidate:x,trade,scale:qty};
      }
      settleExits(b.ts);
      settleExits(closeAt);
      let unrealized=0;
      if (active) {
        const {candidate:x,trade,scale}=active;
        const sign=trade.side==='long'?1:-1;
        unrealized=sign*(b.close-x.entry.price)*scale*x.remaining - x.entry.fee*scale*x.remaining;
        if (x.item.path.qualityProblems?.length && x.item.path.qualityProblems.some(p=>p.kind==='missing_execution_path'&&p.before<=closeAt)) gapMarks++;
      }
      equity=initialEquity+realizedPnl+unrealized;
      peak=Math.max(peak,equity); maxDrawdown=Math.max(maxDrawdown,peak-equity);
      if (peak>0) maxDrawdownFraction=Math.max(maxDrawdownFraction,(peak-equity)/peak);
      equityCurve.push({at:closeAt,equity,realizedPnl,unrealized,activeContract:active?.trade.id??null});
    }
    while (candidateIndex<candidates.length) { const c=candidates[candidateIndex++].item.row.contract; skippedOverlap.push({id:c.id,reason:'entry_after_bar_window'}); }
    if (active) active.trade.state='censored_open';
    const endEquity=equityCurve.at(-1)?.equity??initialEquity;
    const gaps=[];
    for (let i=1;i<cohortBars.length;i++) if (cohortBars[i].ts!==cohortBars[i-1].ts+BAR_MS) gaps.push({after:cohortBars[i-1].ts,before:cohortBars[i].ts,missingBars:(cohortBars[i].ts-cohortBars[i-1].ts)/BAR_MS-1});
    summaries.push({period:cohort.period,horizon:cohort.horizon,selection:cohort.selection,costCase:cohort.costCase,pathName,
      eligibleContracts:cohort.rows.length,entryObservations:candidates.length,noEntryObservation:noEntry,openedTrades:trades.length,closedTrades:trades.filter(t=>t.state==='closed').length,
      censoredOpenTrades:trades.filter(t=>t.state==='censored_open').length,ambiguousPathContracts:trades.filter(t=>t.ambiguousPathOnly).length,skippedOverlap,initialEquity,endEquity,netPnl:endEquity-initialEquity,netReturn:endEquity/initialEquity-1,
      maxClosingMarkDrawdown:maxDrawdown,maxClosingMarkDrawdownFractionOfInitialEquity:maxDrawdown/initialEquity,maxClosingMarkDrawdownFractionOfPeak:maxDrawdownFraction,totalFees,maxRiskFraction,maxNotionalFraction,maxRiskCapR,
      trades,equityCurve,markQuality:{observed15mBars:cohortBars.length,missingPathMarkObservations:gapMarks,gaps},
      funding:null,shortFinancing:'unknown_unmodeled',interpretation:'Sequential one-active-position diagnostic from runner-included hypothetical contracts; account equity marks open residuals at each observed 15m close without forced liquidation. Ambiguous contracts are included only in the requested canonical-path sensitivity; not primary performance.'});
  }
  return {schema:'btc-setup-history-account-sensitivity-v1',pathName,settings:{initialEquity,riskFraction,notionalCap,activePositions:1,entryRiskBasis:'frozen unit entry-to-stop risk',marking:'15m close; no synthetic final exit'},accounts:summaries};
}
