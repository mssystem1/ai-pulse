# Trading Terminal

Trading Terminal is an independent PULSE workspace at `/trading-terminal`, with its tab immediately after Portfolio. The app's existing brand, header controls, network/payment selector, appearance/language controls and other tabs retain their behavior. Global Quick/Pro, Spot and Autopilot remain separate services.

## Trader workflow

1. Connect the owner wallet and sign the Terminal login message. This authenticates private state; it is not a payment or trade.
2. Review the server-published pass, supported payment network and capacity limits. Explicitly purchase access. A report purchase is not required.
3. Select the asset and primary timeframe once. Inspect the shared Pro chart and its primary, execution and higher-context evidence roles.
4. Use Market tools for measurements, Market Radar for ordered events, or Follow setup for one eligible plan. Discover or buy a version in Indicator Market; build visual/script calculations in Create indicator. My indicators stores local creations, wallet purchases and applied studies. Compare its price overlays or named panes with the chart.
5. Record actual trades in My open positions. Review observations, state changes and notification delivery in Alerts & activity.

The main website has separate Terminal and Indicator Market product sections. Portfolio provides an entry to the owner's Terminal records while keeping unverified journal values outside verified Spot/Autopilot performance. The in-app handbook is `/docs#docs-trading-terminal`, with additional `/docs#docs-indicator-market` and `/docs#docs-create-indicator` walkthroughs.

### Workspace navigation

The sidebar uses the same workspace pattern as Spot and Autopilot. A compact picker serves narrow screens. Section changes preserve the selected market/timeframe and do not replace the existing PULSE header or top tabs.

| Destination | URL query | Purpose |
|---|---|---|
| Trading Terminal | `terminalSection=market` | Live price chart, current setup and applied indicator panes |
| Market tools | `terminalSection=tools` | Profiles, executed flow, footprints, OI/funding and liquidity history |
| Market Radar | `terminalSection=radar` | Create and manage ordered price-event watches |
| Create indicator | `terminalSection=creator` | Visual/script Studio, actual-source preview, calculation references and optional publication |
| Indicator Market | `terminalSection=indicators` | Discover listings, review service terms and purchase tools |
| My indicators | `terminalSection=my-indicators` | Created drafts, published and purchased versions, applied/installed studies |
| My open positions | `terminalSection=positions` | Record and monitor actual user-reported fills |
| Alerts & Activity | `terminalSection=activity` | Wallet-linked Telegram settings and dated item history |

These query parameters apply to `/trading-terminal`. Section navigation preserves one selected asset and timeframe.

Choose BTC, ETH, HYPE, SOL, DOGE, BNB, Zcash (ZEC) or OKB in the single Market dropdown. Other spot market opens the optional exact-pair input; unsupported pairs are never replaced with another asset. An independent timestamped ticker updates the current-price line across timeframe changes. The actual exchange-supplied developing candle follows that quote and refreshes its real volume. Hover or tap a candle to inspect its highlighted UTC time, OHLC, volume and change. Completed candles and confirmation studies remain separate; ticker updates preserve chart zoom, saved setup prices and original report exports.

To record a position, enter its market, direction, entry price and size. Choose coins, position value **at entry**, or initial futures margin and leverage; the journal converts these to base-asset quantity once. Stop-loss and individual target fields are optional, as are an earlier UTC opening time and exchange name. The default opening time is pinned when the form opens, and a lost-response retry reuses the same request identity and time.

## Distinct market functions

| Function | Input | Result |
| --- | --- | --- |
| Market tools | Market/frame and the stated captured source window | VWAP/value, executed flow/footprint, OI/funding and book evidence with provenance and coverage |
| Indicator Market | Built-in or bounded creator formula and actual Market-tools evidence | Installed chart panes, portable calculation import/export, source coverage and versioned free/paid managed-service listings |
| Market Radar | Boundary, detector, observation frame and expiry | Ordered Developing/Completed/Failed/Expired/Data needed events, with history and optional alerts |
| Follow setup | A currently eligible immutable setup version | Its saved policy's next requirement and lifecycle; old plans cannot be revived by resetting the watch |
| My positions | Actual user-recorded fills, protection and closes | A separate private journal with explicit provenance; observed prices do not prove executions |

Radar's reclaim, breakout acceptance and breakout failure are event detectors. Their results are not orders. Each existing strategy retains its own admission policy, including passive bounded entry versus reaction/confirmation requirements. Chart zoom does not recalculate tool windows or edit a setup's Entry/SL/TP. Current tools use their stated captured windows; the footprint selector inspects available completed execution buckets.

### Timeframe roles

| Primary | New setup confirmation | Execution tools | Higher context |
| --- | --- | --- | --- |
| 15m | Completed 15m candle | 5m | 1H |
| 1H | Completed 1H candle | 15m | 4H |
| 4H | Completed 4H candle | 1H | 1D UTC |
| 1D UTC | Completed daily candle | 4H | 1W UTC |
| 1W UTC | Completed weekly candle | 1D UTC | 1M UTC |

Value anchors/windows, setup expiry and entry/stop/target interpretation follow the actual frame and strategy. A completed weekly candle and the current quote have different timestamps. Chart AVWAP uses quote turnover divided by base volume over the completed candles in the selected frame from the stated anchor. If source history lacks turnover, the label identifies the HLC3 estimate. The bands show dispersion across candle averages. Market tools VWAP uses captured trades. Historical structural levels may remain useful when evaluating a new reaction.

The primary close fixes the evidence cutoff for a new setup. The planner uses open and close for the body and directional change, highs and lows to test levels and locate protection, and ATR for volatility. A structural reversal against higher-timeframe context also needs directional follow-through and volume at least equal to the previous 20 consecutive primary candles' average. Finer candles can establish when already-published prices were reached. A published passive limit keeps its original entry rules.

### Chart indicator controls

The setup view shows candles, volume, EMA 12/25, anchored VWAP and its bands, support and resistance, RSI 14, and captured volume profile and footprints when available. **More chart studies** controls those displays and the optional averages, regression and volatility studies. **Structure view** enables wave hypotheses, longer trend studies and one supported parallel channel.

Enable **Fibonacci levels** under **More chart studies**. A and B are the high and low wicks of the recent completed candles on the selected timeframe, in chronological order. Solid lines mark retracements and dashed lines mark projections outside the range. **Fit Fibonacci range** brings the measured candles and their projections into view. **Reset view** restores the usual scale.

| Timeframe | Maximum lookback | Farthest projection |
| --- | --- | --- |
| 15m | 48 candles (12 hours) | 1.618× |
| 1H | 48 candles (48 hours) | 1.618× |
| 4H | 42 candles (7 days) | 2.618× |
| 1D | 60 candles (60 days) | 4.236× |
| 1W | 156 candles (3 years) | 4.236× |

Turn on **Wave hypotheses** to see confirmed patterns in the completed candles. The chart draws consolidation rails from two lower highs and two higher lows, marks the completed breakout, and shows the sweep and subsequent hold when price reclaims a prior swing. If the swing count passes its validation rules, the chart labels its anchors. The panel lists up to three forward price references for the selected direction with their calculation basis. **Show on chart** fits the confirmed structure. Trade plans show entry, protection and take-profit zones.

New setups keep a candle-derived or structural target zone when one is available. A single-price objective, including a measured target, becomes a zone extending away from entry by up to 0.2 ATR14 from the latest completed candle on the selected timeframe. The band stops before the next target and uses the market's price precision. The original price is the first-contact edge for payoff and tracking. Previously published setups can still show their original target prices.

After a selloff, a hold above a reclaimed swing and an RSI14 recovery can qualify a tactical long. A later completed higher-low pullback can supply a new limit entry if its protection stays above the defended swing and the nearest resistance leaves enough room. Each rule uses completed candles on the selected timeframe. As price recovers, a new short needs a completed rejection of known resistance. Once price has passed an unentered short's first target, the earlier entry belongs in **Recovery watch** for review. Any already-observed weekly setup continues tracking its saved stop and targets.

**Conditional recovery long** identifies support from the selected daily or weekly chart, with the time of its next close. The research variant uses a sweep of previously known support, a close at least 0.25 ATR above it, a lower wick covering at least 35% of the range, and volume at least 1.5 times the previous 20 completed bars. The previous RSI14 must be 40 or lower. Its illustrative limit uses the lower body edge. PULSE prices fixed protection below the sweep low and checks the nearest resistance and staged exits. The research candidate has no follow action.

In the December 6 BTC replay, the daily candle reclaimed 41,540.70 USDT on 3.10 times its prior average volume. It closed at 04:00 Samara time and supplied a research limit of 43,078.90 and a fixed stop of 40,002.45. The 04:50 OKX five-minute candle touched the limit. The replay through 21:00 Samara time reached a high of 47,312.40 after that touch.

| Target | Zone (USDT) | Planned exit | Observed price path |
| --- | ---: | ---: | --- |
| TP1 | 45,489.20–45,914.30 | 50% | Reached in the 16:15 candle |
| TP2 | 55,134.00–58,952.60 | 30% | Pending at 21:00 |
| TP3 | 60,574.50–62,234.30 | 20% | Pending at 21:00 |

The weekly support watch identified 41,241.70, with its own next close on December 7 at 04:00 Samara time.

The earlier replay covered BTC, ETH, SOL, XRP, and LTC with 900 daily bars per asset and up to 464 weekly bars per asset. It used only candles completed by each assessment to build candidates, then checked subsequent price touches. Five-minute or hourly data resolved 16 cases where the primary candle obscured event order. Under that price-touch model, 6 of 26 daily candidates reached TP1 first after entry, 7 hit their stop first, and 13 reached TP1 before entry. Of 8 weekly candidates, 3 reached TP1 first after entry, 1 hit its stop first, and 4 reached TP1 before entry. TP1 can represent a partial exit. This sample supports keeping the early reclaim in research.

The latest completed candle's relative volume, high–low range and close location provide Wyckoff effort-versus-result context. A qualifying breakout retest or passive retest of a completed break can use a measured consolidation or leg for TP2 or TP3 after the nearer sourced target. The retest and its structural invalidation determine entry and the stop. A break can qualify on price structure while volume is still developing.

A tactical recovery uses a sweep of a previously confirmed primary swing, a following candle that holds that swing and closes beyond the sweep candle's opposite edge, and RSI14 crossing back from oversold or overbought. A qualified passive retest uses the reclaimed level, with a hard stop beyond the sweep wick. The setup also requires sufficient room to the closest target. The selected timeframe supplies the entry qualification and higher timeframes describe the wider market. The limit window ends five primary candles after the reclaim confirmation.

Daily Terminal setups use completed daily evidence. Weekly trend is displayed as context. If a daily candidate exceeds the 1.5 ATR entry-distance limit at the decision close, the planner checks whether the latest completed candle broke the previous day's high or low. A qualifying retest uses that known boundary and protects beyond the breakout candle's extreme. It still needs enough room to the nearest objective. When the latest quote has already reached TP1, Terminal displays the prices for review.

**Perpetual open interest & funding** below the chart shows hourly position size in contracts and realized funding on their source timestamps, with the current estimate labeled separately. **Ask PULSE** can review the selected wave path, price levels and evidence alongside the deterministic plan.

The **recent swing channel** searches up to 64 candles, with base anchors at least 12 bars apart. It helps locate price within the recent swing. The **wider trend channel** searches up to 180 candles, with a 40-bar minimum between base anchors. It helps compare today's move with the wider corridor on the same timeframe. Both need at least two confirmed touches on each rail and a fitted history of closes. Switch between channels to compare them. The thinner midpoint marks half the distance between the rails. A close outside a retained channel is labeled. Terminal channel rails stop at the last completed candle.

Use **Applied indicators** to show or hide individual lines and panes. The ATR template contains the ATR 14 pane plus two price lines at each candle's close ± 2 ATR. The two price lines start hidden and can be enabled independently. The browser remembers output visibility for the current wallet. **Reset studies** restores display defaults.

AI explanations receive the same deterministic qualification and payoff as the UI, separately from price-event progress. A confirmed retest or observed entry-area touch can still have `qualified=false` and `WAIT`. Neither establishes a venue fill. Questions about an older saved setup distinguish its assessment from current market eligibility.

Published opportunities are bound to a durable owner-scoped scenario ledger. Refresh updates market evidence while preserving the original prices, targets, start time and deadlines. The saved execution policy determines whether a target reached before entry ends the opportunity. The entry deadline can be earlier than the overall setup expiry. Recovery uses retained scenario records and verified market history.

The weekly chart retains its published plan while the entry is pending or the observed price path still has an outstanding allocation. Entry expiry applies before an entry price is observed. Afterward, the original hard stop and targets govern price tracking. When a daily candle puts entry and an exit in the same interval, PULSE uses complete five-minute Spot history when available to resolve the order. The chart marks each reached target and shows the remaining planned allocation. Record actual exchange fills separately in My open positions.

## Data and Tapeout boundaries

Measurements come from explicitly identified exchange sources. Profiles and footprints use retained executions within the chosen UTC session. Candle-based anchored studies remain distinct from exact trade-weighted value. Spot base-asset quantities and Futures contract quantities are collected and calculated separately. OI units and funding kind/time remain explicit. Missing executions and order-book observations stay unknown rather than becoming zero.

### Retained sessions and liquidity history

The **Market-tools execution window** (previously **Executed-volume session**) is the UTC interval of actual trades used to calculate session VWAP, POC, volume profile/value area, buy/sell flow and complete execution footprints. It changes the participation context, not chart candles, setup prices or selected strategy. A daily window describes recent session trading; a month supplies a broader value view. Missing periods cannot be inferred from candles.

**Follow chart timeframe** chooses these defaults:

| Primary chart | Executed-trade session | Order-book history |
| --- | --- | --- |
| 15m | Today, UTC | Last hour |
| 1H | This week, UTC | Last 6 hours |
| 4H | This week, UTC | Last 24 hours |
| 1D UTC | This month, UTC | Last 7 days |
| 1W UTC | This month, UTC | Last 7 days |

Weekly charts use the largest supported calendar session, one month, not full-cycle execution coverage. Manual **Today**, **Previous day**, **This week**, **This month** and **Custom UTC range** selections are available; custom ranges support up to 31 days. Manual session and book windows survive chart remounts through browser-session window preferences keyed by market, without storing wallet tokens or report data. Choose Follow chart timeframe separately in each control to restore automatic selection. Weeks start Monday; current sessions stop at the last completed UTC minute.

Complete profiles require verified coverage across the entire requested range. Developing profiles expose missing intervals, source knowledge time and resumable backfill status. VWAP and deviation bands use exact execution moments before price-bin rounding. The native session value area expands around POC to cover at least 70% of retained volume; the histogram never expands levels merely to make them look farther apart.

The collector first uses official daily execution archives when published, otherwise it pages the public historical tape with execution-ID continuity. UTC sessions crossing the execution archives' UTC+8 day boundary use both source files. Immutable compressed chunks, content hashes, durable cursors and fenced leases allow restart and prevent duplicate quantities. Only fully covered execution candles become footprints. Price/CVD lines break across missing display buckets; observed cumulative delta cannot establish unknown flow.

**Liquidity over time** shows actual resting bids/offers, with 1h, 6h, 24h and 7d choices. The collector replays every update in the exchange's dated 400-level book archive before sampling; forward collection retains real book snapshots. The default display stores 50 levels per side at one-minute cadence. Each cell exposes its actual source timestamp, price band and quantities. Color is size in one observation, never a sum of the same resting order across repeated polls. Hatched columns and explicit source gaps remain unknown. Sampled observations do not establish what happened between samples, consumed liquidity or liquidation prices. The archive does not provide publisher sequence/checksum IDs; archive integrity and chronological replay are verified without claiming such continuity.

Its automatic display span shows up to the latest captured hour for a one-hour history window and the full captured period for broader windows. Explicit 15-minute/hour/full display choices remain available. The book-history window is independent of the executed-trade session; current book, OI and funding retain their own timestamps.

**Update missing market history** requests a bounded collection turn. Collection saves new executions and book snapshots; backfill requests available older exchange records for missing periods. Saved cursors resume progress across batches. While the view is active the browser refreshes measurements and requests further turns automatically; configured workers run independently of the page. The button is an immediate retry, not a report purchase or order. A finished batch is not a claim that all requested history is complete. Retry cannot manufacture an unpublished archive; coverage, missing intervals and source messages remain visible.

Official execution archives typically appear after two days and book archives after three; actual availability varies by instrument. Newly started services need time to collect recent book history. Backfill cannot manufacture unpublished observations. The illustrated app guide uses the verified **1 November 2026 BTC Spot session: 177,587 executions, VWAP 77,953.3661, POC 78,005, VAL 77,820, VAH 78,220**, plus 1,440 retained one-minute order-book observations. This is explicitly a historical example, not a current trade recommendation.

Market tools show the actual execution count and covered duration before a profile, aligned price/CVD plot or footprint. “Recent executions” describes a bounded sample, not a full UTC session. The profile's quoted price is the quote retained at that evidence capture; Refresh evidence updates those views together. The chart's independent current ticker is labelled separately. Closely spaced POC/VAL/VAH prices can be correct for a short, narrow capture. Label spacing and display precision improve readability without manufacturing wider levels.

Create Radar from a value-area edge or a saved chart level, then review its ordered stages, confirmation speed, first eligible candle close and expiry. Each stage requires a distinct new completed candle; the already-running candle is excluded. A macro daily sequence can require more than three days. The interface warns when paid access ends before the earliest completion. A reclaim detector's first stage means a new candle traded beyond the boundary; it does not establish liquidation, absorption or a crossing from inside on that candle. Starting the same reviewed Radar again after a lost response retains its original detector and expiry.

Radar uses a registered Tapeout component from X Layer, retaining processor/circuit identity, pinned block/code/netlist provenance and verified evaluation semantics. Source-derived price comparisons feed the causal event layer; the chain component does not prove exchange-feed truth or predict outcomes. Dependency failure blocks supported Radar evaluation instead of silently substituting an unrelated local-only demonstration. Private position and strategy data are not published on-chain.

Replay re-evaluates at most 512 retained source observations using the original detector and Tapeout definition. If the required prefix has been dropped, replay is unavailable; workspace retention does not imply unlimited raw observation history. Repeated polling cannot supply a later event. Past-history inspection is distinct from newly triggered monitoring and cannot invent a trade. Protocol use and local checks do not establish organizer acceptance or trading win rate.

### Portable indicators

[PULSE Indicator Market](PULSE_INDICATOR_MARKET.md) has separate **Create indicator**, **Indicator Market** and **My indicators** destinations. The workspace now has eight sidebar sections without changing the PULSE header or top-level navigation. Its illustrated [trader](https://app.ai-pulse.tech/docs#docs-indicator-market) and [builder](https://app.ai-pulse.tech/docs#docs-create-indicator) guides cover actual workflows.

Create indicator defaults to **Visual & script Studio**: EMA20/50 overlays/crossover, Bollinger-style20/2 bands, RSI14, ATR14 and volatility bands, sweep/reclaim/hold stateflow, or Tapeout executed delta/EMA8. Enter a visible publisher name, inspect editable visual calculation blocks or compile the same portable script, select plots/units/colors, then preview actual inputs and Add & view on chart. Price outputs overlay the main pane; quantity/percentage outputs keep independent panes/scales. **Save to My indicators** retains private device-local creations. Market-source failure is explicit and leaves the design editable and saveable; it cannot stay indefinitely labelled as loading.

Studio's additive v4 graph supports up to 64 ordered nodes and 8 plots, full-window warm-up, completed OHLCV, actual bought/sold quantities, arithmetic, EMA/SMA, RSI/ATR, standard deviation, extrema, lag, comparisons/crosses, captured levels and ordered stateflow. Periods are 1–200 bars. Only earlier nodes may be referenced; loops, lookahead, arbitrary code and external fetches are rejected. Price and execution clocks remain separate; mixed calculations require aligned actual observations. A sweep captures its boundary; reclaim and hold require distinct later completed bars. A gap resets state. Indicator conditions do not start Radar, send Telegram, change Entry/SL/TP or place orders. This is a bounded PULSE language, not Pine compatibility.

The earlier **Executed-flow builder** remains available for v3 buy/sell formulas and EMA/SMA/rolling sum/cumulative recipes. Periods count actual printed source bars. A rolling 20 requires twenty full contiguous inputs; a clipped short edge cannot satisfy warm-up. v1/v2/v3 packages remain readable. No missing volume, candle or profile is invented.

The **Portable calculation core** picker is part of Create indicator. It recommends only exact registered numerical netlists/ports from the existing catalog; users can select without typing processor IDs. Optional advanced manual references also stay there. Pure OHLC graphs cannot borrow an unused flow registration. A `tap_delta` block uses the actual NAND numerical primitive; graph state, rolling work, data and plotting run in the compatible host. The reference makes the calculation identifiable and reusable across compatible apps; it does not certify inputs, trading returns or complete on-chain execution. Publication and reference checking are separate operations, and partial success is explicitly reported.

**My indicators** separates local creations, the wallet's published versions, purchased immutable versions, and applied/installed studies. Every card identifies the publisher. The marketplace explains its free/paid terms without flooding discovery with installed plots. For a paid version, review its name, publisher/wallet, exact version, token/network, price and expiry, then approve once. Header-selected routes are X Layer USDT0, Base native USDC and Arbitrum One native USDC; Arc/Robinhood creator checkout is unavailable. My indicators restores the original purchased version after delisting without another payment. Uncertain acknowledgement uses original-payment recovery. Indicator services are separate from Terminal passes and future versions, formulas remain public, and 100% of the quoted service price goes directly to the creator (gas separate).

Actual registered cores are CVD(1), buyer participation(2) and weighted flow(3), under processor `0x9e2849c04a513fe64db07521cbe52d078d905c0e`. See the [registration table](PULSE_INDICATOR_MARKET.md#registered-numerical-indicators). Existing funded Base purchase evidence does not establish live funded checkout on all payment networks or validate a later Studio release. New acceptance must test actual preview, authoring, chart outputs, purchase recovery and portable graph semantics directly.

Ask PULSE retains the selected source/indicator context. It uses `GROK_COPILOT_MODEL` when set, otherwise `GROK_MODEL`; AI explanations do not replace deterministic source/coverage and eligibility checks.

**Review with Grok** lets the model weigh in on which setup to publish. PULSE first validates sources, fixed protection and room to staged exits, then gives Grok’s preference a bounded weight when ranking qualified plans. A Grok caution can hold a plan when PULSE independently verifies opposing primary momentum or agrees across recent spot and perpetual execution flow. Without an admitted plan, Grok can explain which observed condition is missing. An explicit review uses the daily Terminal AI allowance. Market refresh reuses a review while the candidate evidence matches.

## Access and configuration

| Variable | Default | Purpose |
| --- | ---: | --- |
| `FEATURE_TRADING_TERMINAL` | `0` | Enables this product/API. Use `1` for full feature testing. |
| `TEST_WALLET_ADDRESS_X402` | `1` | Set to `0` to give the verified `TEST_WALLET_ADDRESS` complimentary Terminal access and installation of live paid indicator listings. |
| `PRICE_TERMINAL_PASS_24H` | `1.50` | 24-hour pass price |
| `PRICE_TERMINAL_PASS_7D` | `10.50` | 7-day pass price |
| `PRICE_TERMINAL_PASS_30D` | `45.00` | 30-day pass price |
| `TERMINAL_MAX_WATCHES` | `20` | Active setup-watch capacity per owner |
| `TERMINAL_MAX_RADARS` | `20` | Active Radar capacity per owner |
| `TERMINAL_MAX_POSITIONS` | `50` | Open journal-position capacity per owner |
| `TERMINAL_AI_QUESTIONS_PER_DAY` | `20` | Bounded AI-question allowance |
| `TERMINAL_RETENTION_DAYS` | `180` | Private workspace retention |
| `TERMINAL_MONITOR_INTERVAL_MS` | `60000` | Configured background observation interval; not a latency guarantee |

Pass prices allow exact settlement precision up to six decimals. The public catalog is the source for marketing, workspace and checkout. The reviewed amount must still match the fresh catalog and payment challenge before signing; a price change requires review. Existing paid receipts keep their accepted terms and recover access idempotently. These are standalone prepaid periods, with explicit renewal and no recurring debit. Actual access/limits are shown before purchase.

The access panel shows a live countdown for the recorded paid period, with days, hours, minutes and seconds. It uses the server clock and recorded expiry for 24h, 7d and 30d passes, including continuous stacked renewals. Reloading the page or changing a configured price does not restart purchased access. At zero, paid controls stop; recorded positions and exchange protection remain unchanged. Renewal is an explicit purchase.

Follow review retains the plan originally opened in the dialog while background market evidence refreshes. Questions opened from Market tools also retain the selected source capture, Spot/perpetual stream and completed footprint candle. Tool captures remain available for one hour; an expired capture must be refreshed and selected again rather than silently replaced with current data.

Current private-workspace login supports EOA `personal_sign` ownership signatures. Smart-contract-wallet signature verification is outside this release's tested support.

Use the existing Redis/KV configuration for durable owner state, authentication challenges/sessions, receipts, observations and delivery records. Production cannot replace durable storage with a browser cache or in-memory entitlement. Access applies to the authenticated owner, while payment-chain/token details remain attached to the purchase. Terminal settlement supports enabled X Layer, Base and Arbitrum routes. Arc and Robinhood Terminal purchases are unavailable; their existing services keep their own payment paths. The deployed catalog discloses actual availability.

`FEATURE_TERMINAL_TRADING` is an older execution flag and does not enable Trading Terminal. Terminal's journal/monitoring controls do not grant direct signed orders or automatic trading.

Market-history configuration is also environment-driven:

| Variable | Default | Purpose |
| --- | --- | --- |
| `TERMINAL_HISTORY_ENABLED` | `1` | Enable retained public sessions and liquidity history, alongside the Terminal feature flag |
| `TERMINAL_HISTORY_RETENTION_DAYS` | `31` | Public executed-trade cache, measured from the observation's UTC day |
| `TERMINAL_HISTORY_REDIS_DATASET_LIMIT_BYTES` | `1400000000` | Pause public-market collectors above this native Redis dataset size to leave space for persistence. Retained reads remain available. |
| `TERMINAL_HISTORY_BOOK_RETENTION_DAYS` | `7` | Retained book observation window, 1–31 days |
| `TERMINAL_HISTORY_BOOK_SAMPLE_MS` | `60000` | Actual book sampling cadence, 1,000–300,000 ms |
| `TERMINAL_HISTORY_BOOK_LEVELS` | `50` | Retained book levels per side, 5–400 |
| `TERMINAL_HISTORY_PAGES_PER_BATCH` | `20` | Maximum execution pages per resumable batch |
| `TERMINAL_HISTORY_WORK_MS` | `20000` | Work budget between source calls; an in-flight archive request may finish later |
| `TERMINAL_HISTORY_POLL_MS` | `15000` | Long-lived collector interval |
| `TERMINAL_HISTORY_MARKETS` | Eight listed Spot pairs | The first pair seeds recent execution history until a trader requests a pair. With demand-only depth disabled, the list also selects live book markets. |

Production history uses the existing durable Redis/KV configuration. On a long-lived API host, `FEATURE_TRADING_TERMINAL=1` and `TERMINAL_HISTORY_ENABLED=1` start public-data collection automatically; the trading automation switch is independent. Live books and execution/archive backfill have separate timers, source clients and fenced leases, so a slow historical download cannot stop current book sampling. Serverless hosts must call the authenticated automation tick on a regular schedule; browser collection alone is insufficient for continuous history. Configure serverless request duration to accommodate bounded archive downloads. Explicitly selected sessions receive a bounded priority turn while existing backlog resumes. A missing archive, rate limit or source outage leaves a visible gap, source/retry reason and resumable checkpoint.

## Monitoring, Telegram and expiry

Use the existing long-lived worker with `AUTOMATION_WORKER_ENABLED=1`, or the authenticated automation-tick deployment path. The same bounded worker state must prevent duplicate observation/notification processing. Exchange failures or stale sources produce Data needed rather than fabricated confirmation. A saved-plan watch first checks fresh lifecycle eligibility; expired/invalidated/completed opportunities require a new separately reviewed version.

Telegram requires the owner's existing verified chat link, enabled Telegram support and explicit event preferences. An outbox records delivery attempts and acknowledgements; uncertain sends are not blindly repeated. Unlink/pause/expiry changes must be reflected before further authorized sends. An alert requests review; a stop/target touch is not evidence of a filled exit.

Radar alerts identify the market and quote currency, Radar ID and detector, selected boundary/direction/tolerance, primary and actual execution timeframe, stage, triggering candle OHLC, candle close and retrieval times, next requirement and expiry. The link opens that exact item after owner sign-in. A failed Radar means its ordered pattern failed; it does not report a trade loss. Same-market interruptions with the same cause are grouped into one incident, with affected Radar IDs retained; recovery has its own notice. Individual item activity remains available, including when Telegram is paused. Provider exception text and credentials are never copied into messages.

Setup geometry is checked before a plan can be followed and again after price-policy confirmation. The saved price-zone policy keeps its existing 1R nearest-obstacle floor for unstaged plans. Verified staged exits can take a partial TP1 below 1R when the allocation-weighted payoff reaches 1R and the first obstacle has an exit. Older technical policies keep 1.5R. A quote crossing the first objective cannot promote a farther target to revive the same opportunity. The Terminal shows one setup or explains the market bias and why no entry qualifies. From 15m through 1D, completed higher-timeframe trend filters the direction before pricing. A sustained primary structural reversal can supersede it. A completed primary-frame reaction can supply a closer limit and its own protection when the original candidate fails admission. A saved weekly plan published under the previous policy retains its original entry evidence and levels.

In Alerts & activity, open the displayed PULSE bot, choose Link wallet (or `/wallet`), sign ownership in the browser and confirm the same wallet in the bot. Return to the app, check the link, select alert groups and enable notifications. Each setup, Radar and position also has an explicit Telegram switch; “Include all active watches and positions” opts in the current active items. Pause cancels queued messages while monitoring continues; enabling again does not resend historic events. The timeline shows the affected item, source time, delivery status and a link to inspect it.

Watch source reports remain immutable. Evolving lifecycle state travels separately under definition/revision validation, preserving entry/stop/target prices and deadlines. Data-needed events expose safe source-specific reasons, including missing saved evidence, revised candles, incomplete history and unavailable quotes, so a user can distinguish a refreshable outage from a plan that needs a new review.

After access expiry, journal/history can be read within retention, while monitoring and paid AI access show their stopped state. Expiry never closes an actual position or cancels an exchange order. A user-reported stop remains unverified unless an execution source confirms protection; current implementation does not invent exchange imports.

## Validation and release

The [6 November validation record](TRADING_TERMINAL_VALIDATION_2026-11-06.md) documents the earlier seven-issue follow-up, real session/heatmap examples, fresh five-frame admission audit and its original test boundaries. Its [JSON companion](TRADING_TERMINAL_VALIDATION_2026-11-06.json) retains the source clocks and geometry results. The later [Market tools deployment follow-up](TERMINAL_MARKET_TOOLS_FIX_2026-11-07.md) records the empty-session, continuous-collection and heatmap defects found after that validation. Trading Rules was rejected and is not an approved feature.

Run the new feature paths with `FEATURE_TRADING_TERMINAL=1`, `NODE_ENV=test` and `PULSE_SKIP_DOTENV=1` to avoid inheriting production credentials/workers. Verify owner isolation, exact/env-configured prices, receipt recovery, expiry, scenario eligibility, causal Radar replay, missing sources, manual-fill accounting, notification consent/deduplication, chart-view preservation and mobile/Clarity readability.

Deployment and public circuit fabrication/submission require their own recorded actions. Validation records must identify which wallet payments and circuit references were actually checked, rather than inferring them from local test doubles. Tests do not certify physical-device wallet acceptance, complete retained historical depth or trading profitability.

The [4 November acceptance record](TRADING_TERMINAL_ACCEPTANCE_2026-11-04.md) documents the approved 1.50 USDC Base purchase, final API/browser checks, five-timeframe audit and remaining validation limits.

The [5 November usability and data audit](TRADING_TERMINAL_USER_ISSUE_AUDIT_2026-11-05.md) records the ten user-reported defects, their corrections, public-source observations and scoped API/browser evidence.


### November 16 resource and expiry update

Expired access pauses every setup watch, Radar and position monitor, disables Telegram and cancels queued notifications. The send path checks access again after asynchronous recipient lookup. Renewal preserves the journal and saved tools; explicitly resume desired monitors and Telegram. Handled expiries and idle workspaces leave the recurring due-owner queue.

See [ten-issue audit](TERMINAL_TEN_ISSUE_AUDIT_2026-11-16.md) for configurable background pause, due-owner batch size, polling/backoff changes, chart clock modes and the [BTC report audit](BTC_REPORT_AUDIT_2026-11-16.md). A failed payoff now displays NO ENTRY prominently. Passive limit policies permit preparation at their supported source region without an extra future confirmation candle; confirmed-retest policies retain their own event.


Resource detail: hidden Market Tools no longer launch 15-second session reads or automatic 30-second collection batches. Visible retained views read every 60 seconds with backoff; explicit collection is a user action. With `TERMINAL_HISTORY_BOOK_DEMAND_ONLY=1` (default), the independent book worker samples only markets requested in the last fifteen minutes. Set it to 0 only for deliberately budgeted continuous collection across configured markets. Missing periods remain unknown; neither mode fabricates history.
