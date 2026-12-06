import { createHash, randomUUID } from "node:crypto";
import {isComplimentaryTestWallet,type AppConfig} from "@pulse/config";
import { createTerminalMarketSnapshot, advanceTerminalRadar, newTerminalRadar, restoreGlobalScenarioBoundPlan, advanceGlobalScenario, newGlobalScenario, isGlobalScenarioTerminal } from "@pulse/analysis";
import { fetchTerminalTapeoutComponent, buildMarketContext, getTicker, type getHistoricalCandles } from "@pulse/market";
import { globalSetupAdmission, terminalFrameProfile, type TerminalMarketSnapshot, type TerminalRadarDefinition, type TerminalRadarState, type TerminalTapeoutComponent } from "@pulse/domain";
import { GlobalReportSchema, GlobalScenarioSchema, type GlobalAssessment, type GlobalReport, type GlobalScenario } from "@pulse/schemas";
import { recheckSavedGlobalReport } from "./globalAssessmentRoutes.js";
import { TerminalAuth } from "./terminalAuth.js";
import { appendTerminalActivity, createTerminalStore, terminalAccess, suspendExpiredTerminal, terminalMonitoringDueAt, type TerminalActivity, type TerminalPassGrant, type TerminalPosition, type TerminalRadar, type TerminalSourceIssue, type TerminalStore, type TerminalWatch, type TerminalWorkspace } from "./terminalStore.js";
import { inspectTelegramConfiguration } from "./telegram.js";
import { StoreRedis } from "./storeRedis.js";
import { createGlobalScenarioStore, GlobalScenarioHistoryUnavailableError, reconcileGlobalScenarioAssessment, type GlobalScenarioStore } from "./globalScenarioStore.js";
import { terminalPricePathEvents } from "./terminalPricePath.js";
import { retainTerminalWeeklySetup } from "./terminalWeeklySetup.js";
import { createTerminalLiveCandles } from "./terminalLiveCandle.js";
import type { TerminalMarketHistory } from "./terminalMarketHistory.js";
import { coalesceTerminalIncident, formatTerminalNotification, terminalDependencyIssue, terminalNotificationConsent, terminalRadarNotification, terminalRadarSourceIssue, type TerminalNotificationActivity, type TerminalNotificationIssue } from "./terminalNotifications.js";

/** Safe delivery diagnostics deliberately expose only a small allowlist of
 * transport codes and numeric HTTP statuses. Never persist raw fetch errors,
 * response bodies, bot URLs, tokens, or recipient details in workspace state. */
export function telegramDeliveryFailureReason(error: unknown): string {
  const outer = error && typeof error === "object" ? error as { name?: unknown; status?: unknown; telegramCode?: unknown; code?: unknown; cause?: unknown } : {};
  const cause = outer.cause && typeof outer.cause === "object" ? outer.cause as { code?: unknown; name?: unknown } : {};
  const name = String(outer.name ?? cause.name ?? "");
  if (name === "TimeoutError" || name === "AbortError") return "Telegram delivery timed out; acknowledgement is uncertain and automatic resend is suppressed.";
  const status = Number(outer.status);
  if (Number.isInteger(status) && status >= 100 && status <= 599) {
    const telegramCode = Number(outer.telegramCode);
    return Number.isInteger(telegramCode) && telegramCode >= 100 && telegramCode <= 599
      ? `Telegram returned HTTP ${status} (API code ${telegramCode}); acknowledgement is uncertain and automatic resend is suppressed.`
      : `Telegram returned HTTP ${status}; acknowledgement is uncertain and automatic resend is suppressed.`;
  }
  const code = String(cause.code ?? outer.code ?? "").toUpperCase();
  const safeCodes = new Set(["ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "ENOTFOUND", "ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);
  if (safeCodes.has(code)) return `Telegram transport failed (${code}); acknowledgement is uncertain and automatic resend is suppressed.`;
  return "Telegram delivery failed; acknowledgement is uncertain and automatic resend is suppressed.";
}

export type TerminalDependencies = {
  store?: TerminalStore;
  snapshot?: typeof createTerminalMarketSnapshot;
  assess?: (report: GlobalReport) => Promise<GlobalAssessment>;
  recheckMarket?: typeof buildMarketContext;
  quote?: typeof getTicker;
  candles?: NonNullable<Parameters<typeof createTerminalLiveCandles>[0]>["load"];
  weeklyHistoryCandles?: typeof getHistoricalCandles;
  history?: () => TerminalMarketHistory;
  tapeout?: () => Promise<TerminalTapeoutComponent>;
  now?: () => number;
  telegramRecipient?: (owner: string) => Promise<number | null>;
  telegramSend?: (recipient: number, text: string) => Promise<number>;
  scenarios?: GlobalScenarioStore;
  observePassGrant?: (grant: TerminalPassGrant) => Promise<void>;
};
const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 32);
export class TerminalRadarRequestConflictError extends Error { readonly code = "terminal_radar_request_conflict"; }
export type TerminalQuote = { instId: string; price: number; ts: number; source: "okx-public-spot"; observedAt: number };
export function terminalLimits(cfg: AppConfig) { return { activeWatches: cfg.TERMINAL_MAX_WATCHES, activeRadars: cfg.TERMINAL_MAX_RADARS, openPositions: cfg.TERMINAL_MAX_POSITIONS, aiQuestionsPerDay: cfg.TERMINAL_AI_QUESTIONS_PER_DAY, historyRetentionDays: cfg.TERMINAL_RETENTION_DAYS, monitorIntervalMs: cfg.TERMINAL_MONITOR_INTERVAL_MS }; }
export const terminalScenarioNext = (state: string) => ({ awaiting_location: "Wait for a new eligible location test.", awaiting_event: "Wait for the saved execution policy's later confirmation.", confirmed_awaiting_fill: "Review a return inside the saved entry region before its deadline.", entry_observed: "Price path reached the entry; record an actual fill separately.", invalidated: "This setup ended. Review a separate new setup version.", expired: "This setup expired. Review a separate new setup version.", completed: "This opportunity has finished; it cannot be restarted." }[state] ?? "Inspect the saved setup's next required event.");
/** A scenario event proves price-policy progress, never full trade admission. */
export function terminalConfirmationMessage(assessment: GlobalAssessment, scenarioState: string) {
  const blockers = assessment.blockers.length ? ` Blockers: ${assessment.blockers.join(", ")}.` : "";
  const payoff = Number.isFinite(assessment.firstObstacleRewardRisk) ? ` Nearest-obstacle reward: ${assessment.firstObstacleRewardRisk!.toFixed(2)}R.` : "";
  const action = assessment.state === "technical_valid" && !assessment.blockers.length ? "Review entry eligibility" : "WAIT";
  return `Price policy confirmation observed; this event alone does not qualify an entry. Current assessment: ${action} (${assessment.state}).${blockers}${payoff} ${terminalScenarioNext(scenarioState)} A fresh quote, payoff and every remaining entry rule still require review; no venue fill or order authorization is established.`;
}
/** Do not expose provider exception text: it can contain credentials, request
 * URLs or private storage keys. Keep a useful, stable diagnosis instead. */
export function terminalWatchSourceIssue(input: { assessment?: GlobalAssessment | null; error?: unknown; sourceReportUnavailable?: boolean }, at: number): TerminalSourceIssue {
  const blockers = (input.assessment?.blockers ?? []).filter(b => ["history", "source_revised", "quote"].includes(b));
  const text = input.error instanceof Error ? input.error.message : "";
  const [code, message] = input.sourceReportUnavailable || /saved setup source report is invalid/i.test(text) ? ["saved_source_unavailable", "The saved setup source report is missing or its integrity could not be verified. Restore its original source; a different plan cannot replace it."]
    : blockers.includes("source_revised") ? ["candles_revised", "The exchange revised candles used by this setup. Its saved prices and progress are preserved; review a new setup rather than treating revised history as confirmation."]
    : blockers.includes("history") ? ["candle_history_incomplete", "Completed candles are missing, stale or contain a gap on the setup or execution timeframe. Monitoring will retry; progress stays at the last verified observation."]
    : blockers.includes("quote") ? ["quote_unavailable", "The same-market quote is missing or older than 60 seconds. Completed-candle progress is preserved while a fresh quote is requested."]
    : /predates the saved report/i.test(text) ? ["source_clock_behind", "The recheck returned evidence older than the saved report. Monitoring will retry without rewinding the setup clock."]
    : /identity|instrument|currency|timeframe.*match/i.test(text) ? ["source_identity_mismatch", "The returned source does not match this setup's market, venue, currency or timeframe. Progress is preserved until a matching source is available."]
    : /retained scenario history|history.*reconcil/i.test(text) ? ["scenario_history_unavailable", "Complete retained scenario history is required before delayed observations can be reconciled. The original opportunity has not restarted."]
    : /revision|priced.*contract/i.test(text) ? ["setup_revision_mismatch", "The saved priced setup revision could not be matched. Refreshing cannot replace its original entry, stop or targets."]
    : /timeout|timed out|abort/i.test(text) ? ["source_timeout", "The market-source request timed out. Monitoring will retry and keep the last verified setup progress."]
    : ["source_unavailable", "The market source could not be rechecked. Monitoring will retry; no entry, stop or target is inferred from unavailable data."];
  return { code, message, detectedAt: new Date(at).toISOString(), blockers };
}
/** Repair only the known pre-fix serialization defect: an otherwise valid
 * saved source included later watch progress. Original source bytes, priced
 * rules and the live ledger stay intact; only a read-time source clone gets
 * its publication-time lifecycle before strict report validation. */
export function terminalImmutableSourceReport(original: GlobalReport): GlobalReport {
  const report = structuredClone(original);
  if (GlobalReportSchema.safeParse(report).success) return report;
  const lifecycle = GlobalScenarioSchema.safeParse(report.scenario), cutoff = Date.parse(report.snapshot?.observedAt);
  if (!lifecycle.success || !Number.isFinite(cutoff) || lifecycle.data.startedAt > cutoff || lifecycle.data.updatedAt <= cutoff) throw new Error("The saved setup source report is invalid; its original priced evidence must be restored");
  report.scenario = advanceGlobalScenario(lifecycle.data.definition, newGlobalScenario(lifecycle.data.definition), lifecycle.data.events.filter(event => event.at <= cutoff), cutoff);
  if (!GlobalReportSchema.safeParse(report).success) throw new Error("The saved setup source report is invalid beyond its lifecycle clock; no replacement plan is inferred");
  return report;
}
export class TerminalRuntime {
  readonly liveCandle: ReturnType<typeof createTerminalLiveCandles>;
  readonly store: TerminalStore;
  readonly auth: TerminalAuth;
  readonly now: () => number;
  readonly scenarios: GlobalScenarioStore;
  private market = new Map<string, { at: number; value: Promise<TerminalMarketSnapshot> }>();
  // Shared by all owners/timeframes handled by this runtime. Quote requests
  // neither regenerate reports nor write lifecycle/journal state.
  private quotes = new Map<string, { at: number; value: Promise<TerminalQuote> }>();
  private component?: { at: number; value: Promise<TerminalTapeoutComponent> };
  private redis: StoreRedis | null;
  constructor(readonly cfg: AppConfig, readonly deps: TerminalDependencies = {}) {
    this.store = deps.store ?? createTerminalStore(cfg); this.auth = new TerminalAuth(this.store, cfg.BASE_URL); this.now = deps.now ?? Date.now;
    this.liveCandle = createTerminalLiveCandles({ now: this.now, load: deps.candles });
    this.scenarios = deps.scenarios ?? createGlobalScenarioStore({ ...cfg, PERSISTENCE_NAMESPACE: `${cfg.PERSISTENCE_NAMESPACE}:terminal`, REPORT_RETENTION_DAYS: cfg.TERMINAL_RETENTION_DAYS }, { replayLatePriceEvents: true });
    const url = cfg.QUEUE_PROVIDER === "redis" ? cfg.REDIS_URL : cfg.QUEUE_PROVIDER === "upstash_kv" ? cfg.KV_REST_API_URL : "";
    this.redis = url ? new StoreRedis(url, cfg.KV_REST_API_TOKEN) : null;
  }
  access(workspace:TerminalWorkspace,now=this.now()) {return terminalAccess(workspace,now,isComplimentaryTestWallet(this.cfg,workspace.owner));}
  private monitoringDueAt(workspace:TerminalWorkspace,now=this.now()) {return terminalMonitoringDueAt(workspace,now,isComplimentaryTestWallet(this.cfg,workspace.owner));}
  async snapshot(instId: string, timeframe: string) {
    const frame = terminalFrameProfile(timeframe).timeframe, key = `${instId}:${frame}`, now = this.now(), old = this.market.get(key);
    if (old && now - old.at < 15_000) return old.value;
    if (this.market.size >= 100) this.market.delete(this.market.keys().next().value!);
    const value = this.deps.snapshot ? this.deps.snapshot({ instId, timeframe: frame, now }) : createTerminalMarketSnapshot({ instId, timeframe: frame });
    this.market.set(key, { at: now, value });
    value.catch(() => { if (this.market.get(key)?.value === value) this.market.delete(key); });
    return value;
  }
  async quote(instId: string): Promise<TerminalQuote> {
    if (!/^[A-Z0-9]{2,20}-(USDT|USDC|USD)$/.test(instId)) throw new Error("A supported Spot asset is required");
    const now = this.now(), old = this.quotes.get(instId);
    const validate = (quote: TerminalQuote) => {
      const at = this.now();
      if (quote.instId !== instId || !Number.isFinite(quote.price) || quote.price <= 0 || !Number.isSafeInteger(quote.ts) || quote.ts < 0 || quote.ts > at + 5000 || at - quote.ts > 15_000) throw new Error("A fresh matching OKX Spot quote is unavailable");
      return quote;
    };
    if (old && now - old.at < 1000) return old.value.then(validate);
    if (this.quotes.size >= 100) this.quotes.delete(this.quotes.keys().next().value!);
    const value = (this.deps.quote ?? getTicker)(instId).then(ticker => {
      if (ticker.instId !== instId || ticker.priceCurrency !== undefined && ticker.priceCurrency !== instId.split("-").at(-1)) throw new Error("The Spot quote does not match the requested asset and currency");
      return validate({ instId, price: ticker.last, ts: Number(ticker.ts), source: "okx-public-spot", observedAt: this.now() });
    });
    this.quotes.set(instId, { at: now, value });
    value.catch(() => { if (this.quotes.get(instId)?.value === value) this.quotes.delete(instId); });
    return value;
  }
  private scenarioScope(owner: string) { return { ownerWallet: owner.toLowerCase(), networkKey: "terminal" }; }
  /** Before first publication after the ledger upgrade, an existing owner's
   * followed source is authoritative. Refreshing cannot mint a later birth. */
  private async seedWatchedScenario(owner: string, snapshot: TerminalMarketSnapshot) {
    const scenarioId = snapshot.report.scenario?.scenarioId;
    if (!scenarioId || await this.scenarios.get(this.scenarioScope(owner), scenarioId)) return;
    const value = await this.store.get(owner), oldest = value.watches.filter(w => w.instId === snapshot.instId && w.timeframe === snapshot.timeframe && w.scenario.scenarioId === scenarioId).sort((a, b) => a.scenario.startedAt - b.scenario.startedAt)[0];
    if (!oldest) return;
    const report = await this.store.loadWatchReport(owner, oldest);
    await this.scenarios.advance(this.scenarioScope(owner), oldest.scenario.definition, oldest.scenario.events, oldest.scenario.updatedAt, report.discretionaryPlan);
  }
  /** Raw exchange caches remain shared and unbound. Only an owner-isolated
   * clone may receive durable opportunity prices, clocks and terminal state. */
  async bindOwnerSnapshot(owner: string, raw: TerminalMarketSnapshot) {
    const snapshot = structuredClone(raw);
    const scope=this.scenarioScope(owner);
    const workspace=snapshot.timeframe==="1Wutc"&&snapshot.report.terminalSetup?await this.store.get(owner):null;
    const restored=workspace?await retainTerminalWeeklySetup(scope,snapshot.report,workspace,this.scenarios,this.deps.weeklyHistoryCandles):null;
    const activeSaved=restored?.scenario?.state==="entry_observed"||restored?.scenario?.outcome?.kind==="ambiguous_bar";
    const recoveryLong=restored?.discretionaryPlan?.side==="short"&&snapshot.report.discretionaryPlan?.side==="long"&&globalSetupAdmission(snapshot.report).geometryEligible;
    if(restored&&(activeSaved||(!snapshot.setupReview?.model&&!recoveryLong))){
      snapshot.report=restored;
      delete snapshot.setupReview;
    }
    else{
      await this.seedWatchedScenario(owner, snapshot);
      await this.scenarios.applyToReport(scope, snapshot.report, (report, definition) =>
        terminalPricePathEvents(report, definition, Date.parse(report.snapshot.observedAt), report.snapshot.priceCurrency));
    }
    const scenario=snapshot.report.scenario,instId=snapshot.instId,previousId=workspace?.weeklySetupIds?.[instId];
    if(workspace&&scenario&&(!isGlobalScenarioTerminal(scenario)||scenario.outcome?.kind==="ambiguous_bar")&&previousId!==scenario.scenarioId){
      await this.store.mutate(owner,value=>{
        if(value.weeklySetupIds?.[instId]!==previousId)return false;
        (value.weeklySetupIds??={})[instId]=scenario.scenarioId;
      });
    }
    return snapshot;
  }
  async ownerSnapshot(owner: string, instId: string, timeframe: string) { return this.bindOwnerSnapshot(owner, await this.snapshot(instId, timeframe)); }
  async tapeout() {
    const now = this.now();
    if (!this.component || now - this.component.at > 300_000) {
      const value = (this.deps.tapeout ?? (() => fetchTerminalTapeoutComponent({ now })))();
      this.component = { at: now, value }; value.catch(() => { if (this.component?.value === value) this.component = undefined; });
    }
    return this.component.value;
  }
  async assess(report: GlobalReport, scenario?: GlobalScenario) {
    if (this.deps.assess) return this.deps.assess(scenario ? { ...report, scenario: structuredClone(scenario) } : report);
    return recheckSavedGlobalReport(terminalImmutableSourceReport(report), this.deps.recheckMarket ?? buildMarketContext, { scenario });
  }
  async assessOwner(owner: string, original: GlobalReport, retainedScenario?: GlobalScenario) {
    const report = structuredClone(original), originalScenario = retainedScenario ?? report.scenario;
    if (!originalScenario) return this.assess(report);
    if (retainedScenario && (!report.scenario || retainedScenario.revisionId !== report.scenario.revisionId || JSON.stringify(retainedScenario.definition) !== JSON.stringify(report.scenario.definition))) throw new Error("The retained lifecycle must match the saved priced scenario revision");
    const scope = this.scenarioScope(owner);
    let record = await this.scenarios.get(scope, originalScenario.scenarioId);
    if (!record) record = await this.scenarios.advance(scope, originalScenario.definition, originalScenario.events, originalScenario.updatedAt, report.discretionaryPlan);
    if (record.snapshot.revisionId !== originalScenario.revisionId) throw new Error("This source opportunity already has a different bound priced revision; a refresh cannot replace it");
    if (record.boundPlan) restoreGlobalScenarioBoundPlan(report, record.boundPlan);
    const [assessment, current] = await Promise.all([this.assess(report, record.snapshot), this.deps.snapshot || !this.deps.assess ? this.snapshot(report.snapshot.instId, report.snapshot.timeframe).catch(() => null) : Promise.resolve(null)]);
    if (assessment.scenario && !assessment.blockers.some(blocker => blocker === "history" || blocker === "source_revised")) {
      const asOf = Date.parse(assessment.assessedAt), prices = current ? terminalPricePathEvents(current.report, record.snapshot.definition, asOf, report.snapshot.priceCurrency) : [];
      try { record = await this.scenarios.advance(scope, record.snapshot.definition, [...assessment.scenario.events, ...prices], asOf, report.discretionaryPlan); }
      catch (error) {
        if (!(error instanceof GlobalScenarioHistoryUnavailableError)) throw error;
        return reconcileGlobalScenarioAssessment(report, { ...assessment, state: "no_trade", permittedEntry: null, observedStop: null, blockers: [...new Set([...assessment.blockers, "history"])], lines: [error.message, ...assessment.lines] }, record);
      }
    }
    return reconcileGlobalScenarioAssessment(report, assessment, record);
  }
  async recipient(owner: string): Promise<number | null> {
    if (!this.cfg.FEATURE_TELEGRAM) return null;
    if (this.deps.telegramRecipient) return this.deps.telegramRecipient(owner);
    const configuration = inspectTelegramConfiguration();
    if (!configuration.complete || !/^[A-Za-z\d_]{5,32}$/.test(configuration.botUsername)) return null;
    if (!this.redis) return null;
    const prefix = `${this.cfg.PERSISTENCE_NAMESPACE}:telegram:wallet`, id = await this.redis.get<number>(`${prefix}:owner:${owner}`);
    if (!Number.isSafeInteger(id) || !id) return null;
    const linked = await this.redis.get<{ wallet: string }>(`${prefix}:account:${id}`);
    return linked?.wallet === owner ? id : null;
  }
  async workspace(owner: string) {
    let value = await this.store.get(owner); if (!this.access(value, this.now()).active && this.monitoringDueAt(value, this.now()) === 0) value = await this.store.mutate(owner, draft => suspendExpiredTerminal(draft, this.now()));
    const configuration = inspectTelegramConfiguration();
    let linkUnavailable = false;
    const linked = await this.recipient(owner).catch(() => { linkUnavailable = true; return null; });
    const botUsername = /^[A-Za-z\d_]{5,32}$/.test(configuration.botUsername) ? configuration.botUsername : null;
    const configured = this.cfg.FEATURE_TELEGRAM && configuration.complete && Boolean(botUsername);
    const botUrl = botUsername ? `https://t.me/${botUsername}` : null;
    const linkState = linkUnavailable || !configured && !this.deps.telegramRecipient ? "unavailable" as const : linked ? "linked" as const : "not_linked" as const;
    const watches = value.watches.map(({ report: _legacyReport, ...watch }) => watch);
    const serverNow = this.now();
    return { ...value, watches, serverNow, access: this.access(value, serverNow), telegram: { ...value.telegram, linked: Boolean(linked), configured, botUsername, botUrl, linkUrl: botUrl ? `${botUrl}?start=terminal_alerts` : null, linkState, linkedWallet: linked ? owner.toLowerCase() : null, nextStep: linkState === "unavailable" ? "Telegram delivery or wallet-link lookup is unavailable. Existing notification preferences are preserved." : linked ? "Choose alert types and enable Telegram notifications here. Also select Telegram on each setup, Radar or position you want to follow." : "Open the PULSE bot, link this exact wallet, sign the ownership message and confirm the address in Telegram. Return here and refresh the connection." }, limits: terminalLimits(this.cfg), execution: "journal-and-monitoring-only" };
  }
  private publish(value: TerminalWorkspace, event: TerminalNotificationActivity, telegram: boolean, recipient: number | null) {
    if (value.activity.some(item => item.id === event.id)) return;
    const coalesced = telegram && recipient && value.telegram.enabled && terminalNotificationConsent(event, value.telegram.events) ? coalesceTerminalIncident(value, event) : false;
    appendTerminalActivity(value, event);
    if (coalesced || !telegram || !recipient || !value.telegram.enabled || !terminalNotificationConsent(event, value.telegram.events)) return;
    const id = `td_${hash(`${event.id}:${recipient}`)}`;
    if (!value.deliveries.some(item => item.id === id)) value.deliveries.push({ id, eventId: event.id, subjectId: event.subjectId, recipientId: recipient, state: "queued", createdAt: event.at });
    value.deliveries = value.deliveries.slice(-1000);
  }
  private ownsMonitoringLease(value: TerminalWorkspace, token: string) {
    return value.monitoringLease?.token === token && value.monitoringLease.until > this.now();
  }
  async createWatch(owner: string, input: { instId: string; timeframe: string; setupVersionId: string; telegram: boolean }) {
    const source = await this.store.storage.read<TerminalMarketSnapshot>(this.store.key("setup", `${owner}:${input.setupVersionId}`));
    if (!source || source.instId !== input.instId || source.timeframe !== terminalFrameProfile(input.timeframe).timeframe || this.now() - source.observedAt > 300_000) throw new Error("Refresh the market and review its setup before following.");
    const assessment = await this.assessOwner(owner, source.report), scenario = assessment.scenario;
    if (!scenario || scenario.revisionId !== input.setupVersionId || ["invalidated", "expired", "completed", "entry_observed"].includes(scenario.state)) throw new Error("This opportunity has ended or its entry was already observed. A new watch cannot revive it.");
    const geometry = globalSetupAdmission(source.report);
    if (!geometry.geometryEligible) throw new Error(`This setup's saved entry, protection and nearest objective do not meet its risk rules. ${geometry.reasons.join(" ")}`);
    if (assessment.blockers.some(b => ["history", "source_revised", "quote"].includes(b))) throw new Error("Current eligibility cannot be assessed from complete fresh sources. Refresh after data recovers.");
    const now = this.now(), id = `tw_${hash(`${scenario.scenarioId}:${scenario.revisionId}:${owner}`)}`;
    const report = structuredClone(source.report);
    const reportRef = await this.store.saveWatchReport(owner, report, new Date(scenario.expiresAt).toISOString());
    return this.store.mutate(owner, value => {
      if (!this.access(value, now).active) throw new Error("An active Terminal pass is required");
      if (value.watches.some(watch => watch.id === id)) return false;
      if (value.watches.filter(w => !w.paused && Date.parse(w.expiresAt) > now && !["invalidated", "expired", "completed", "entry_observed"].includes(w.state)).length >= this.cfg.TERMINAL_MAX_WATCHES) throw new Error("Active setup-watch limit reached");
      value.watches.push({ ...input, timeframe: source.timeframe, id, createdAt: new Date(now).toISOString(), expiresAt: new Date(scenario.expiresAt).toISOString(), paused: false, state: scenario.state, reason: scenario.reason ?? assessment.lines[0] ?? "The original setup policy is preserved.", nextEvent: terminalScenarioNext(scenario.state), reportRef, scenario, lastObservedAt: assessment.assessedAt });
      appendTerminalActivity(value, { at: new Date(now).toISOString(), kind: "watch_started", subjectId: id, instId: input.instId, timeframe: source.timeframe, message: "Following the reviewed setup version. Historical observations remain historical; no trade was placed." });
    });
  }
  async createRadar(owner: string, input: { requestId?: string; instId: string; timeframe: string; detector: TerminalRadarDefinition["detector"]; boundary: number; side: "above" | "below"; tolerance: number; expiresAt: string; telegram: boolean }) {
    const now = this.now(), frame = terminalFrameProfile(input.timeframe), id = `tr_${randomUUID()}`, expiresAt = Date.parse(input.expiresAt);
    const creationHash = hash(JSON.stringify([input.instId, frame.timeframe, input.detector, input.boundary, input.side, input.tolerance, expiresAt, input.telegram]));
    const retry = (value: TerminalWorkspace) => {
      const previous = input.requestId ? value.radars.find(radar => radar.requestId === input.requestId) : undefined;
      if (!previous) return false;
      if (previous.creationHash !== creationHash) throw new TerminalRadarRequestConflictError("This Radar request belongs to a different accepted rule. Use a new request ID for a new detector.");
      return true;
    };
    const before = await this.store.get(owner);
    if (retry(before)) return before;
    if (expiresAt <= now || expiresAt > now + 90 * 86_400_000) throw new Error("Radar expiry must be within the next 90 days");
    // Fail before creating a live detector if the registered component is unavailable.
    const component = await this.tapeout();
    const definition: TerminalRadarDefinition = { version: "terminal-radar-v1", id, instId: input.instId, timeframe: frame.execution, detector: input.detector, boundary: input.boundary, side: input.side, tolerance: input.tolerance, createdAt: now, expiresAt };
    const snapshot = advanceTerminalRadar(definition, newTerminalRadar(definition), [], component, now);
    return this.store.mutate(owner, value => {
      if (retry(value)) return false;
      if (!this.access(value, this.now()).active) throw new Error("An active Terminal pass is required");
      if (expiresAt <= this.now()) throw new Error("This Radar deadline passed before creation was accepted");
      if (value.radars.filter(r => !r.paused && Date.parse(r.expiresAt) > now && !["completed", "failed", "expired"].includes(r.state)).length >= this.cfg.TERMINAL_MAX_RADARS) throw new Error("Active Market Radar limit reached");
      value.radars.push({ ...input, ...(input.requestId ? { creationHash } : {}), timeframe: frame.timeframe, id, createdAt: new Date(now).toISOString(), paused: false, state: snapshot.status, definition, snapshot, reason: snapshot.events.at(-1)?.reason ?? "Waiting for a new ordered event.", nextEvent: snapshot.next, lastObservedAt: new Date(now).toISOString() });
      appendTerminalActivity(value, { at: new Date(now).toISOString(), kind: "radar_started", subjectId: id, instId: input.instId, timeframe: frame.timeframe, message: `Market Radar started on ${frame.execution} completed observations. Tapeout circuit ${component.circuitId}, block ${component.blockNumber}.` });
    });
  }
  async cycleOwner(owner: string) {
    const now = this.now(), token = randomUUID();
    const claimed = await this.store.mutate(owner, value => {
      if (value.monitoringLease && value.monitoringLease.until > now || now - (value.lastMonitorAt ?? 0) < this.cfg.TERMINAL_MONITOR_INTERVAL_MS) return false;
      const due=this.monitoringDueAt(value,now);
      if(due>now){if(value.nextMonitorAt!==due){value.nextMonitorAt=due;return;}return false;}
      value.monitoringLease = { token, until: now + 120_000 }; value.lastMonitorAt = now; value.nextMonitorAt = now + this.cfg.TERMINAL_MONITOR_INTERVAL_MS;
    });
    if (claimed.monitoringLease?.token !== token) return { skipped: true };
    try {
      const access = this.access(claimed, now), recipient = await this.recipient(owner);
      if (!access.active) {
        await this.store.mutate(owner, value => {
          if (!this.ownsMonitoringLease(value, token)) return false;
          // Checkout can renew access while recipient/source reads are pending.
          // The claimed copy cannot end a pass that is active in this CAS.
          if (this.access(value, this.now()).active) return false;
          return suspendExpiredTerminal(value, this.now());
        });
      } else {
        const watches = await Promise.all(claimed.watches.filter(w => !w.paused && !["invalidated", "expired", "completed", "entry_observed"].includes(w.state)).map(async watch => {
          let report: GlobalReport;
          try { report = await this.store.loadWatchReport(owner, watch); }
          catch (error) { return { watch, assessment: null, sourceReportUnavailable: true, error }; }
          try { return { watch, assessment: await this.assessOwner(owner, report, watch.scenario), sourceReportUnavailable: false, error: undefined }; }
          catch (error) { return { watch, assessment: null, sourceReportUnavailable: false, error }; }
        }));
        const radars = await Promise.all(claimed.radars.filter(r => !r.paused && !["completed", "failed", "expired"].includes(r.state)).map(async radar => {
          const [marketRead, componentRead] = await Promise.allSettled([this.snapshot(radar.instId, radar.timeframe), this.tapeout()]);
          const market = marketRead.status === "fulfilled" ? marketRead.value : null, component = componentRead.status === "fulfilled" ? componentRead.value : null;
          const asOf = Math.max(this.now(), market?.observedAt ?? now), definition = radar.definition as TerminalRadarDefinition, previous = radar.snapshot as TerminalRadarState;
          let issue: TerminalNotificationIssue | undefined = componentRead.status === "rejected" ? terminalDependencyIssue(componentRead.reason, "component") : marketRead.status === "rejected" ? terminalDependencyIssue(marketRead.reason, "market") : undefined;
          let snapshot: TerminalRadarState;
          try {
            snapshot = advanceTerminalRadar(definition, previous, issue ? [] : market?.observations ?? [], issue ? null : component, asOf);
          } catch (error) {
            issue = terminalDependencyIssue(error, "component"); snapshot = advanceTerminalRadar(definition, previous, [], null, asOf);
          }
          if (issue && asOf < definition.expiresAt) {
            snapshot.status = "data_needed"; snapshot.next = "WAIT for source verification to recover; monitoring retries automatically and missing intervals must be verified.";
            const priorIssue = (radar as TerminalRadar & { notificationIssue?: TerminalNotificationIssue }).notificationIssue;
            snapshot.events = snapshot.events.filter(event => previous.events.some(old => old.id === event.id));
            if (previous.status !== "data_needed" || priorIssue?.code !== issue.code) snapshot.events.push({ id: `${radar.id}:data_needed:${issue.code}:${asOf}`, kind: "data_needed", at: asOf, reason: issue.message });
          } else if (snapshot.status === "data_needed") issue = terminalRadarSourceIssue(snapshot);
          return { radar, snapshot, issue };
        }));
        const positions = await Promise.all(claimed.positions.filter(p => !p.paused && p.status === "open").map(async position => {
          // Spot journal risk needs the current ticker, not a full multi-frame
          // report and every market tool. Injected snapshots remain supported.
          if(position.instrumentType==="spot"&&!this.deps.snapshot)return{position,market:null,reference:await this.quote(position.instId).catch(()=>null)};
          return{position,market:await this.snapshot(position.instId,position.timeframe).catch(()=>null),reference:null};
        }));
        await this.store.mutate(owner, value => {
          if (!this.ownsMonitoringLease(value, token)) return false;
          if (!this.access(value, this.now()).active) return false;
          for (const { watch, assessment, sourceReportUnavailable, error } of watches) {
            const current = value.watches.find(w => w.id === watch.id); if (!current || current.paused || current.lastObservedAt !== watch.lastObservedAt) continue;
            const bad = !assessment || assessment.blockers.some(b => ["history", "source_revised", "quote"].includes(b));
            const scenario = bad ? current.scenario : assessment.scenario ?? current.scenario;
            const stopBreach=assessment?.state==="invalidated"&&assessment.blockers.includes("cancelled");
            const state = stopBreach?"invalidated":bad ? "data_needed" : scenario.state;
            const sourceIssue = bad&&!stopBreach ? terminalWatchSourceIssue({ assessment, sourceReportUnavailable, error }, now) : undefined;
            const reason = stopBreach?"A fresh same-market quote reached the saved fixed hard stop. This setup supplies no new entry; no exchange fill or order cancellation is asserted.":sourceIssue?.message ?? scenario.reason ?? assessment!.lines[0] ?? terminalScenarioNext(state);
            for (const event of (stopBreach?[]:scenario.events.filter(e => !current.scenario.events.some(old => old.id === e.id)))) this.publish(value, { id: `watch:${current.id}:${event.id}`, at: new Date(now).toISOString(), sourceAt: new Date(event.at).toISOString(), kind: event.kind === "confirmation" ? "conditions_satisfied" : `watch_${event.kind}`, subjectId: current.id, instId: current.instId, timeframe: current.timeframe, message: event.kind === "confirmation" ? terminalConfirmationMessage(assessment!, scenario.state) : `${event.kind}: ${terminalScenarioNext(scenario.state)} Price observations do not establish a venue fill.` }, current.telegram, recipient);
            if (state !== current.state || sourceIssue && sourceIssue.code !== current.sourceIssue?.code) this.publish(value, { id: `watch-state:${current.id}:${state}:${sourceIssue?.code ?? "verified"}:${now}`, at: new Date(now).toISOString(), kind: state === "data_needed" ? "source_interruption" : `watch_${state}`, subjectId: current.id, instId: current.instId, timeframe: current.timeframe, message: reason }, current.telegram, recipient);
            current.scenario = scenario; current.state = state; current.reason = reason; current.nextEvent = bad&&!stopBreach ? "Monitoring retries automatically. Refresh conditions to retry now; incomplete intervals must be verified before progress resumes." : terminalScenarioNext(state); current.lastObservedAt = new Date(now).toISOString();
            if (sourceIssue) current.sourceIssue = sourceIssue; else delete current.sourceIssue;
          }
          for (const { radar, snapshot, issue } of radars) {
            const current = value.radars.find(r => r.id === radar.id); if (!current || current.paused || current.lastObservedAt !== radar.lastObservedAt) continue;
            const before = current.snapshot as TerminalRadarState;
            for (const event of snapshot.events.filter(e => !before.events.some(old => old.id === e.id))) this.publish(value, { id: `radar:${current.id}:${event.id}`, at: new Date(now).toISOString(), sourceAt: new Date(event.at).toISOString(), kind: event.kind === "data_needed" ? "source_interruption" : `radar_${event.kind}`, subjectId: current.id, instId: current.instId, timeframe: current.timeframe, message: event.kind === "data_needed" ? issue?.message ?? event.reason : event.reason, notification: terminalRadarNotification(current, event, snapshot, event.kind === "data_needed" ? issue : undefined) }, current.telegram, recipient);
            const retained = current as TerminalRadar & { notificationIssue?: TerminalNotificationIssue }, priorIssue = retained.notificationIssue;
            if (before.status === "data_needed" && snapshot.status !== "data_needed" && snapshot.status !== "expired") {
              const recovered = { code: priorIssue?.code ?? terminalRadarSourceIssue(before).code, message: "The source verification checks recovered. Monitoring can evaluate verified completed candles again; a missing interval still cannot count as confirmation." };
              this.publish(value, { id: `radar-recovered:${current.id}:${now}`, at: new Date(now).toISOString(), kind: "source_recovered", subjectId: current.id, instId: current.instId, timeframe: current.timeframe, message: recovered.message, notification: { ...terminalRadarNotification(current, { id: "recovered", at: now, kind: "started", reason: recovered.message }, snapshot, recovered), status: "recovered", next: snapshot.next } }, current.telegram, recipient);
            }
            if (issue) retained.notificationIssue = issue; else delete retained.notificationIssue;
            current.snapshot = snapshot; current.state = snapshot.status; current.reason = issue?.message ?? snapshot.events.at(-1)?.reason ?? snapshot.next; current.nextEvent = snapshot.next; current.lastObservedAt = new Date(now).toISOString();
          }
          for (const { position, market, reference } of positions) {
            const current = value.positions.find(p => p.id === position.id); if (!current || current.paused || current.status !== "open") continue;
            const derivatives = market?.tools.derivatives;
            const q = current.instrumentType === "perpetual" ? derivatives?.markPrice !== undefined ? { price: derivatives.markPrice, ts: derivatives.markPriceAt ?? 0 } : undefined : reference??market?.report.currentMarket?.quote;
            const source = current.instrumentType === "perpetual" ? `${derivatives?.source}:${derivatives?.instrumentId ?? "unknown-contract"}` : `${reference?.source??market?.report.snapshot.source}:${current.instId}`;
            const kind = current.instrumentType === "perpetual" ? "perpetual-mark-reference" as const : "spot-reference" as const;
            // Keep the accepted source cursor independently of the displayed
            // fresh mark. Outages must not erase chronology and permit a later
            // stale/revised provider response to create current risk events.
            const cursor = current.lastMarkObservation ?? current.lastMark;
            if (cursor && !current.lastMarkObservation) current.lastMarkObservation = { ...cursor };
            const cursorAt = cursor ? Date.parse(cursor.at) : null;
            const chronological = q && (!cursor || cursor.source === source && cursor.kind === kind && (q.ts > cursorAt! || q.ts === cursorAt && q.price === cursor.price));
            // A recent cached quote may still predate a newly recorded fill or
            // stop/target amendment. Evaluate the effective journal timeline,
            // rather than assigning that earlier price to later protection.
            const effectiveAt = current.events.reduce((latest, event) => Math.max(latest, Date.parse(event.executedAt)), current.events.length ? 0 : Date.parse(current.createdAt));
            const assessedAt = this.now(), fresh = q && Number.isFinite(q.price) && q.price > 0 && Number.isSafeInteger(q.ts) && q.ts <= assessedAt + 5000 && assessedAt - q.ts <= 60_000 && q.ts >= effectiveAt && chronological;
            const state = !fresh ? "source_interruption" : current.hardStop !== null && (current.side === "long" ? q.price <= current.hardStop : q.price >= current.hardStop) ? "protection_touched" : current.targets.some(target => current.side === "long" ? q.price >= target : q.price <= target) ? "target_touched" : "monitoring";
            if (state !== current.lastRiskState && state !== "monitoring") this.publish(value, { id: `position:${current.id}:${state}:${q?.ts ?? now}`, at: new Date(now).toISOString(), ...(fresh ? { sourceAt: new Date(q.ts).toISOString() } : {}), kind: state, subjectId: current.id, instId: current.instId, timeframe: current.timeframe, message: state === "source_interruption" ? "A fresh monotonic position mark at or after the latest effective journal event is required; older or revised source instants cannot establish current risk." : `${state.replaceAll("_", " ")}. This is a price observation; no protective order or exit fill is verified.` }, current.telegram, recipient);
            if (fresh) { current.lastMark = { price: q.price, at: new Date(q.ts).toISOString(), source, kind, venueMatches: current.venue.trim().toLowerCase() === "okx" }; current.lastMarkObservation = { ...current.lastMark }; } else delete current.lastMark;
            current.lastRiskState = state;
          }
        });
      }
      await this.deliver(owner, token);
      return { skipped: false };
    } finally { await this.store.mutate(owner, value => { if (value.monitoringLease?.token !== token) return false; delete value.monitoringLease; value.nextMonitorAt=this.monitoringDueAt(value,this.now()); }); }
  }
  async deliver(owner: string, monitoringToken?: string) {
    const now = this.now(), before = await this.store.get(owner);
    if (!before.deliveries.some(item => item.state === "queued" || item.state === "sending")) return;
    if (!this.access(before, now).active) { await this.store.mutate(owner, value => suspendExpiredTerminal(value, this.now())); return; }
    const recipient = await this.recipient(owner);
    let selectedId: string | undefined;
    const prepared = await this.store.mutate(owner, value => {
      selectedId = undefined;
      if (monitoringToken && !this.ownsMonitoringLease(value, monitoringToken)) return false;
      for (const item of value.deliveries) {
        if (item.state === "sending") { item.state = "uncertain"; item.error = "Delivery acknowledgement was interrupted; automatic resend is suppressed."; }
        const event = value.activity.find(e => e.id === item.eventId), subject = [...value.watches, ...value.radars, ...value.positions].find(s => s.id === item.subjectId);
        const active = this.access(value, this.now()).active;
        if (item.state === "queued" && (!recipient || item.recipientId !== recipient || !value.telegram.enabled || !event || !terminalNotificationConsent(event, value.telegram.events) || (!active || event?.kind === "pass_expired" || !subject || subject.paused || !subject.telegram))) item.state = "cancelled";
      }
      const item = value.deliveries.find(d => d.state === "queued");
      if (item) { item.state = "sending"; item.attemptedAt = new Date(now).toISOString(); selectedId = item.id; }
    });
    const item = prepared.deliveries.find(d => d.id === selectedId && d.state === "sending"); if (!item) return;
    const event = prepared.activity.find(e => e.id === item.eventId);
    let messageId: number | undefined, failure: string | undefined;
    try {
      if (!event || !recipient) throw new Error("Notification event or recipient is unavailable");
      // Recheck after asynchronous recipient lookup and preparation. Expiry
      // or revocation during either await must prevent the external send.
      const latest = await this.store.get(owner), subject = [...latest.watches,...latest.radars,...latest.positions].find(s=>s.id===item.subjectId);
      if (!this.access(latest,this.now()).active || !latest.telegram.enabled || !subject || subject.paused || !subject.telegram || !terminalNotificationConsent(event,latest.telegram.events)) {
        await this.store.mutate(owner,value=>{const saved=value.deliveries.find(d=>d.id===item.id);if(!saved||saved.state!=="sending")return false;saved.state="cancelled";}); return;
      }
      const text = formatTerminalNotification(event);
      if (this.deps.telegramSend) messageId = await this.deps.telegramSend(recipient, text);
      else {
        const token = process.env.TELEGRAM_BOT_TOKEN; if (!token) throw new Error("Telegram bot delivery is not configured");
        const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: recipient, text, disable_web_page_preview: true }), signal: AbortSignal.timeout(15_000) });
        let body: { ok?: boolean; result?: { message_id?: number }; error_code?: number } | undefined;
        try { body = await response.json() as typeof body; }
        catch (error) { if (response.ok) throw error; }
        if (!response.ok || !body?.ok || !Number.isSafeInteger(body?.result?.message_id)) {
          const failure = new Error();
          Object.assign(failure, { name: "TelegramHttpError", status: response.status, telegramCode: Number.isSafeInteger(body?.error_code) ? body?.error_code : undefined });
          throw failure;
        }
        messageId = body!.result!.message_id!;
      }
    } catch (error) { failure = telegramDeliveryFailureReason(error); }
    await this.store.mutate(owner, value => { const saved = value.deliveries.find(d => d.id === item.id); if (!saved || saved.state !== "sending") return false; saved.state = messageId !== undefined ? "acknowledged" : "uncertain"; if (messageId !== undefined) saved.messageId = messageId; if (failure) saved.error = failure; });
  }
}
const runtimes = new Map<string, TerminalRuntime>();
export function registerTerminalRuntime(runtime: TerminalRuntime) { runtimes.set(runtime.cfg.PERSISTENCE_NAMESPACE, runtime); }
export async function runTerminalCycle(cfg: AppConfig) {
  if (!cfg.FEATURE_TRADING_TERMINAL || cfg.TERMINAL_BACKGROUND_PAUSED) return { skipped: true };
  const runtime = runtimes.get(cfg.PERSISTENCE_NAMESPACE); if (!runtime) return { skipped: true, reason: "terminal_storage_unavailable" };
  const owners = await runtime.store.owners(cfg.TERMINAL_MONITOR_BATCH_SIZE, runtime.now());
  const results = [], deadline = Date.now() + 45_000;
  for (const owner of owners) { if (Date.now() >= deadline) break; results.push(await runtime.cycleOwner(owner).catch(() => ({ failed: true }))); }
  return { owners: owners.length, failures: results.filter(result => "failed" in result).length };
}
export function startTerminalMonitorWorker(cfg: AppConfig) {
  if (!cfg.FEATURE_TRADING_TERMINAL || cfg.TERMINAL_BACKGROUND_PAUSED || cfg.NODE_ENV === "test" || process.env.AUTOMATION_WORKER_ENABLED !== "1") return () => {};
  let running=false, failures=0, retryAt=0;
  const timer = setInterval(() => { if(running||Date.now()<retryAt)return; running=true; void runTerminalCycle(cfg).then(()=>{failures=0;}).catch(()=>{failures++;retryAt=Date.now()+Math.min(900_000,cfg.TERMINAL_MONITOR_INTERVAL_MS*2**Math.min(failures,5));console.warn("[terminal] Monitoring unavailable; retry backoff active");}).finally(()=>{running=false;}); }, cfg.TERMINAL_MONITOR_INTERVAL_MS);
  timer.unref(); return () => clearInterval(timer);
}
