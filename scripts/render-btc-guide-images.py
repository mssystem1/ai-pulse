"""Render the Terminal guide figures from the retained November BTC evidence."""

from datetime import datetime, timezone
import json
import os
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


ROOT = Path(__file__).resolve().parent.parent
EVIDENCE = ROOT / "docs/evidence/btc-november-walkthrough-2026-11-29"
OUTPUT = ROOT / "apps/web/public/terminal-guide"
INK, MUTED, GRID = "#15263b", "#46586e", "#d8e2ec"
PAPER, WHITE = "#f4f7fa", "#ffffff"
AMBER, RED, TEAL, BLUE = "#815318", "#a83347", "#087460", "#3559a6"


def read(name):
    return json.loads((EVIDENCE / name).read_bytes())


def font(size, bold=False):
    windows = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
    for candidate in (windows / ("segoeuib.ttf" if bold else "segoeui.ttf"),
                      "DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf"):
        try:
            return ImageFont.truetype(str(candidate), size)
        except OSError:
            continue
    return ImageFont.load_default(size=size)


def utc(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp() * 1000


def base(height, label, title, subtitle):
    image = Image.new("RGB", (1320, height), PAPER)
    draw = ImageDraw.Draw(image)
    draw.text((48, 33), label, BLUE, font(20, True))
    draw.text((48, 63), title, INK, font(40, True))
    draw.text((48, 121), subtitle, MUTED, font(22))
    return image, draw


def price_chart(ticket, trigger):
    raw = json.loads(read("observation-4H.json")["rawResponse"])
    start, end = utc("2026-11-17T00:00:00Z"), utc("2026-11-20T00:00:00Z")
    bars = sorted((int(row[0]), *map(float, row[1:5])) for row in raw["data"]
                  if row[8] == "1" and start <= int(row[0]) < end)
    step = 4 * 3_600_000
    assert [b[0] for b in bars] == list(range(int(start), int(end), step))
    assert trigger == bars[4][0] + step
    image, draw = base(732, "HISTORICAL CASE  /  OKX BTC-USDT", "The break and subsequent rebound",
                       "Completed 4H candles  ·  17–20 November 2026  ·  USDT / UTC")
    left, top, right, bottom = 108, 205, 1030, 637
    y_min, y_max = 60800, 65900

    def x(t):
        return left + (t - start) / (end - start) * (right - left)

    def y(price):
        return bottom - (price - y_min) / (y_max - y_min) * (bottom - top)

    draw.rounded_rectangle((48, 168, 1272, 688), radius=16, fill=WHITE, outline=GRID, width=2)
    draw.rectangle((int(x(trigger)), top, right, bottom), fill="#eef4fb")
    for price in (62000, 63000, 64000, 65000):
        py = y(price)
        draw.line((left, py, right, py), fill=GRID, width=1)
        draw.text((left - 12, py), f"{price:,}", MUTED, font(15), anchor="rm")
    for day in range(4):
        px = x(start + day * 86_400_000)
        draw.line((px, top, px, bottom), fill=GRID, width=1)
        draw.text((px, bottom + 13), f"Nov {17 + day}", MUTED, font(17), anchor="ma")
    levels = [("SL", ticket["hardStop"], RED), ("Entry", ticket["entry"], AMBER),
              *[(f"TP{i}", t["price"], TEAL) for i, t in enumerate(ticket["targets"], 1)]]
    for label, price, color in levels:
        py = y(price)
        for px in range(int(x(trigger)), right, 16):
            draw.line((px, py, min(right, px + 8), py), fill=color, width=2)
        draw.text((right + 19, py), f"{label}  {price:,.2f}", color, font(20, True), anchor="lm")
    for t, open_, high, low, close in bars:
        px = x(t + step / 2)
        color = TEAL if close >= open_ else RED
        draw.line((px, y(high), px, y(low)), fill=color, width=2)
        upper, lower = sorted((y(open_), y(close)))
        draw.rectangle((px - 7, upper, px + 7, max(upper + 2, lower)), fill=color)
    line = x(trigger)
    draw.line((line, top, line, bottom), fill=BLUE, width=2)
    draw.text((line + 10, top + 8), "20:00 UTC  ·  setup becomes eligible", BLUE, font(18, True))
    draw.text((48, 702), "Source: OKX spot candle archive. Shaded area is the price path after the decision.", MUTED, font(17))
    image.save(OUTPUT / "btc-november-4h.png", optimize=True)


def event_chart(ticket):
    starts, stop = ticket["events"]
    first, second = (ticket["firstTargetContactsAfterStop"][str(n)] for n in (1, 2))
    image, draw = base(520, "EXECUTION SEQUENCE  /  17–19 NOVEMBER 2026", "The stop traded before either target",
                       "Public OKX trade prints in UTC, shown in chronological order")
    cards = [
        ("NOV 17  ·  20:17:04", "Entry crossed", f"{starts['printPrice']:,.2f}", "Limit 63,910.00", AMBER),
        ("NOV 17  ·  21:24:22", "Stop traded", f"{stop['printPrice']:,.2f}", "Case-study ticket ends", RED),
        ("NOV 18  ·  14:38:37", "TP1 level traded", f"{first['printPrice']:,.2f}", "After the stop", TEAL),
        ("NOV 19  ·  20:29:49", "TP2 level traded", f"{second['printPrice']:,.2f}", "After the stop", TEAL),
    ]
    card_width, space = 291, 20
    for i, (clock, label, print_, note, color) in enumerate(cards):
        left = 48 + i * (card_width + space)
        right = left + card_width
        draw.rounded_rectangle((left, 189, right, 413), radius=15, fill=WHITE, outline=GRID, width=2)
        draw.line((left + 18, 192, right - 18, 192), fill=color, width=4)
        draw.text((left + 20, 213), clock, MUTED, font(17, True))
        draw.text((left + 20, 250), label, INK, font(26, True))
        draw.text((left + 20, 291), print_, color, font(38, True))
        draw.text((left + 20, 356), note, MUTED, font(20))
        if i < len(cards) - 1:
            draw.line((right + 3, 300, right + space - 4, 300), fill=MUTED, width=2)
            draw.polygon(((right + space - 6, 295), (right + space - 2, 300), (right + space - 6, 305)), fill=MUTED)
    draw.text((48, 451), "Price prints are market observations. The spacing shows sequence, not elapsed time.", MUTED, font(21))
    image.save(OUTPUT / "btc-november-events.png", optimize=True)


if __name__ == "__main__":
    replay = read("replay.json")
    ticket = next(t for t in replay["tickets"] if t["label"] == "Continuation after 4H support break")
    assert ticket["state"] == "stopped"
    price_chart(ticket, utc(replay["availability"]["triggerClose"]))
    event_chart(ticket)
