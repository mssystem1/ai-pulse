"""Check the frozen November case study against public OKX spot trades."""

import argparse
import csv
import gzip
import hashlib
import io
import json
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parent.parent
EVIDENCE = ROOT / "docs/evidence/btc-november-walkthrough-2026-11-29"
PRIOR = EVIDENCE.parent / "btc-entry-reactions-2026-11-19"
DAY = 86_400_000
FOUR_HOURS = DAY // 6


def timestamp(s):
    return int(datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp() * 1000)


def utc(t):
    return datetime.fromtimestamp(t / 1000, timezone.utc).isoformat(timespec="milliseconds")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def candle_capture(name, step):
    capture = json.loads((EVIDENCE / name).read_bytes())
    raw = capture["rawResponse"]
    assert sha(raw.encode()) == capture["rawSha256"], name
    obj = json.loads(raw)
    assert obj["code"] == "0" and "instId=BTC-USDT&" in capture["url"]
    rows = sorted((int(row[0]), *(Decimal(x) for x in row[1:5])) for row in obj["data"]
                  if row[8] == "1" and int(row[0]) + step <= capture.get("asOf", float("inf")))
    assert rows and all(b[0] - a[0] == step for a, b in zip(rows, rows[1:])), name
    return rows


def trade_archive(cache, day):
    filename = f"2026-11-{day:02}.zip"
    raw = (cache / filename).read_bytes()
    date = filename[:-4]
    start = timestamp(date + "T00:00:00Z") - 8 * 3_600_000
    identity = f"BTC-USDT-trades-{date}.csv"
    manifest = {
        "file": filename,
        "url": f"https://static.okx.com/cdn/okex/traderecords/trades/daily/{date.replace('-', '')}/BTC-USDT-trades-{date}.zip",
        "sha256": sha(raw), "bytes": len(raw), "start": utc(start), "endExclusive": utc(start + DAY),
    }
    count = 0
    previous = None
    with ZipFile(io.BytesIO(raw)) as archive:
        assert archive.namelist() == [identity], filename
        with archive.open(identity) as binary:
            reader = csv.DictReader(io.TextIOWrapper(binary, encoding="utf-8-sig", newline=""))
            for row in reader:
                clock, trade_id = int(row["created_time"]), int(row["trade_id"])
                assert row["instrument_name"] == "BTC-USDT" and start <= clock < start + DAY, filename
                assert previous is None or (clock, trade_id) > previous, filename
                previous = (clock, trade_id)
                count += 1
                yield (clock, trade_id, Decimal(row["price"]), row["side"]), manifest
    assert count > 0, filename
    manifest["rows"] = count


class Ticket:
    def __init__(self, label, start, deadline, entry, stop, targets, *, eligible=True, cancel_first=True):
        self.label = label
        self.start, self.deadline = start, deadline
        self.entry, self.stop = Decimal(str(entry)), Decimal(str(stop))
        self.targets = [(Decimal(str(price)), Decimal(str(fraction))) for price, fraction in targets]
        self.eligible, self.cancel_first = eligible, cancel_first
        self.state = "pending" if eligible else "admission_rejected"
        self.events = []
        self.max_price = None
        self.min_price = None
        self.first_entry_contact = None
        self.first_contacts_after_stop = {}
        self.remaining = Decimal(1)
        self.net = Decimal(0)
        self.fee = Decimal("0.001")
        self.slip = Decimal("0.0002")

    def note(self, kind, clock, trade_id=None, price=None, **fields):
        event = {"event": kind, "time": utc(clock), **fields}
        if trade_id is not None:
            event.update(tradeId=trade_id, printPrice=float(price))
        self.events.append(event)

    def candle_close(self, clock, close):
        if self.cancel_first and self.state == "pending" and self.start < clock < self.deadline and close > self.entry:
            self.state = "cancelled_reclaim"
            self.note(self.state, clock, close=float(close))

    def observe(self, trade):
        clock, trade_id, price, _ = trade
        if clock <= self.start:
            return
        if clock < self.deadline:
            self.max_price = price if self.max_price is None else max(self.max_price, price)
            self.min_price = price if self.min_price is None else min(self.min_price, price)
            if self.first_entry_contact is None and price >= self.entry:
                self.first_entry_contact = {"time": utc(clock), "tradeId": trade_id, "printPrice": float(price)}
        if self.state == "pending" and clock >= self.deadline:
            self.state = "expired_unfilled"
            self.note(self.state, self.deadline)
        if self.state == "pending":
            if self.cancel_first and price <= self.targets[0][0]:
                self.state = "cancelled_tp1_before_entry"
                self.note(self.state, clock, trade_id, price)
            elif price > self.entry:
                self.state = "open"
                self.net -= self.entry * self.fee
                self.note("entry_penetration", clock, trade_id, price, assumedPrice=float(self.entry))
        if self.state == "stopped":
            for index, (target, _) in enumerate(self.targets, 1):
                if price <= target and index not in self.first_contacts_after_stop:
                    self.first_contacts_after_stop[index] = {"time": utc(clock), "tradeId": trade_id, "printPrice": float(price)}
        if self.state != "open":
            return
        if price >= self.stop:
            assumed = price * (1 + self.slip)
            self.net += self.remaining * (self.entry - assumed * (1 + self.fee))
            self.note("stop_breach", clock, trade_id, price, assumedPrice=float(assumed), fraction=float(self.remaining))
            self.remaining = Decimal(0)
            self.state = "stopped"
            return
        for index, (target, fraction) in enumerate(self.targets, 1):
            kind = f"tp{index}_contact"
            if price <= target and all(event["event"] != kind for event in self.events):
                self.net += fraction * (self.entry - target * (1 + self.fee))
                self.remaining -= fraction
                self.note(kind, clock, trade_id, price, assumedPrice=float(target), fraction=float(fraction))
        if self.remaining == 0:
            self.state = "targets_completed"

    def report(self):
        risk = self.stop - self.entry
        net_stop = self.stop * (1 + self.slip) * (1 + self.fee) - self.entry * (1 - self.fee)
        return {
            "label": self.label, "at": utc(self.start), "entryExpiresAt": utc(self.deadline),
            "entry": float(self.entry), "hardStop": float(self.stop),
            "targets": [{"price": float(p), "fraction": float(f)} for p, f in self.targets],
            "grossWeightedR": float(sum(f * (self.entry - p) for p, f in self.targets) / risk),
            "stopDistance": float(risk), "costedStopDistance": float(net_stop),
            "state": self.state, "events": self.events, "firstEntryContactWhileScheduled": self.first_entry_contact,
            "firstTargetContactsAfterStop": self.first_contacts_after_stop,
            "maxPriceInObservedOrderWindow": float(self.max_price) if self.max_price is not None else None,
            "minPriceInObservedOrderWindow": float(self.min_price) if self.min_price is not None else None,
            "hypotheticalNetUsdtPerBtc": float(self.net) if self.remaining == 0 else None,
            "hypotheticalNetR": float(self.net / risk) if self.remaining == 0 else None,
        }


def make_replay(cache):
    spec_bytes = (EVIDENCE / "walkthrough-spec.json").read_bytes()
    spec = json.loads(spec_bytes)
    at = timestamp(spec["comparisonAt"])
    pre = candle_capture("prefix-4H.json", FOUR_HOURS)
    daily = candle_capture("prefix-1Dutc.json", DAY)
    weekly = candle_capture("prefix-1Wutc.json", 7 * DAY)
    post = candle_capture("observation-4H.json", FOUR_HOURS)
    prefix = {row[0]: row for row in pre}
    assert all(prefix.get(row[0], row) == row for row in post), "Exchange prefixes disagree"
    for clock in (timestamp(spec["early"]["at"]), at):
        a, b = [row for row in weekly if row[0] + 7 * DAY <= clock][-2:]
        assert b[2] < a[2] and b[3] < a[3], "Weekly context was unavailable"
    assert daily[-2][3] == 62000 and daily[-3][3] == 63315
    early_day = next(i for i, row in enumerate(daily) if row[0] == timestamp("2026-11-10T00:00:00Z"))
    left, swing, right, break_day = daily[early_day - 1 : early_day + 3]
    early = spec["early"]
    assert left[3] > swing[3] < right[3] and swing[3] == Decimal(str(early["entry"])) > break_day[4]
    assert break_day[0] + DAY == timestamp(early["at"]) and break_day[3] == Decimal(str(early["targets"][0]["price"]))
    break_4h = prefix[timestamp("2026-11-12T12:00:00Z")]
    assert prefix[break_4h[0] - FOUR_HOURS][4] >= swing[3] > break_4h[4]
    assert break_4h[2] + Decimal("0.1") == Decimal(str(early["stop"]))

    candidate = spec["continuation"]
    level = Decimal(candidate["entry"])
    i = next(i for i, row in enumerate(pre) if row[0] == timestamp("2026-11-16T12:00:00Z"))
    assert pre[i-1][3] > pre[i][3] < pre[i+1][3] and pre[i][3] == level
    assert pre[i+1][0] + FOUR_HOURS <= at and pre[-1][4] > level
    available = [b for b in post if at < b[0] + FOUR_HOURS <= timestamp(candidate["scanEndsAt"])]
    activation = None
    prev_close = pre[-1][4]
    for b in available:
        if b[4] > candidate["alternateBoundary"]:
            raise RuntimeError("Alternate takes priority before continuation")
        if prev_close >= level > b[4]:
            activation = b
            break
        prev_close = b[4]
    assert activation is not None, "No continuation trigger in the fixed window"
    start = activation[0] + FOUR_HOURS
    stop = activation[2] + Decimal("0.1")
    targets = [(t["price"], t["fraction"]) for t in candidate["targets"]]
    assert level > activation[4] > targets[0][0]
    assert sum((level - p) * Decimal(str(f)) for p, f in targets) >= stop - level

    old_path = json.loads(gzip.decompress((PRIOR / "later-15m.json.gz").read_bytes()))
    old_deadline = next(c["expiresAt"] for c in old_path["contracts"] if c["input"] == "original" and c["frame"] == "1Dutc")
    archived = json.loads((PRIOR / "replay-later.json").read_bytes())
    published, revision = [r for r in archived["results"] if r["snapshot"] == "nov17" and r["frame"] == "1Dutc" and r["selection"] == "selected"]
    assert not published["admission"]["eligible"] and revision["admission"]["eligible"]
    old = Ticket("Published EMA plan", at, old_deadline, published["entry"][0], published["stop"],
                 [(t["upper"], t["allocation"]) for t in published["targets"]], eligible=False)
    review_targets = [(t["upper"], t["allocation"]) for t in revision["targets"]]
    revised = Ticket("Retrospective 4H reaction", at, timestamp("2026-11-18T15:45:00Z"), revision["entry"][0], revision["stop"],
                     review_targets, cancel_first=False)
    carry = Ticket("Same reaction with TP1-first cancellation", at, revised.deadline, revised.entry, revised.stop, review_targets)
    late = Ticket("Continuation after 4H support break", start, start + DAY, level, stop, targets)
    first = Ticket("November 13 broken daily support", timestamp(early["at"]), timestamp(early["expiresAt"]), early["entry"], early["stop"],
                   [(t["price"], t["fraction"]) for t in early["targets"]])
    closes = {b[0] + FOUR_HOURS: b[4] for b in post}
    observed = {}
    archive_manifest = []
    checkpoints = (first, old, revised, carry, late)
    for day in (13, 14, 17, 18, 19, 20, 21):
        manifest = None
        close_clock = None
        for trade, manifest in trade_archive(cache, day):
            clock, _, price, _ = trade
            interval = clock // FOUR_HOURS * FOUR_HOURS
            if interval != close_clock:
                if interval in closes:
                    for ticket in checkpoints:
                        ticket.candle_close(interval, closes[interval])
                close_clock = interval
            if interval not in observed:
                observed[interval] = [price, price, price, price]
            else:
                row = observed[interval]
                row[1], row[2], row[3] = max(row[1], price), min(row[2], price), price
            for ticket in checkpoints:
                ticket.observe(trade)
        archive_manifest.append(manifest)

    expected = {b[0]: b[1:] for b in (*pre, *post)}
    mismatches = [utc(t) for t, row in observed.items() if t in expected and tuple(row) != expected[t]]
    assert not mismatches, f"Tick archives disagree with official candle OHLC: {mismatches}"
    start_early, end_early = timestamp(early["at"]), timestamp(early["expiresAt"])
    end = timestamp("2026-11-21T16:00:00Z")
    for begin, finish in [(start_early, end_early), (at // FOUR_HOURS * FOUR_HOURS, end)]:
        assert all(t in observed and t in expected for t in range(begin, finish, FOUR_HOURS))
    report = {
        "instrument": "OKX BTC-USDT spot", "specSha256": sha(spec_bytes),
        "archivePartitions": archive_manifest,
        "reconciled4HCandles": len(set(expected) & set(observed)),
        "observationsEndExclusive": utc(end),
        "availability": {"atComparison": "Conditional. No completed break below 63910.",
                         "triggerOpen": utc(activation[0]), "triggerClose": utc(start),
                         "triggerOHLC": [float(p) for p in activation[1:]],
                         "alternateCrossedBeforeTrigger": False},
        "archivedRevisionVerifiedThrough": revision["through"],
        "archivedRevisionEntryWindow": "Restrict the comparator to the previously audited observation window for an initial entry. This is an observation cutoff, not recovered order expiry. The entry occurs before it; subsequent contacts are tracked afterward.",
        "archivedRevisionAfterCutoff": "Further target contacts are an extension on public spot trade data, using the published audit's fixed prices.",
        "tickets": [t.report() for t in checkpoints],
    }
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archives", type=Path, default=ROOT / ".tmp/btc-november-walkthrough")
    parser.add_argument("--out", type=Path, help="Write JSON at this path instead of printing it")
    args = parser.parse_args()
    result = json.dumps(make_replay(args.archives), indent=2) + "\n"
    if args.out:
        args.out.write_text(result, encoding="utf-8")
    else:
        print(result, end="")
