"""Captions in the Minecraft font: built from the spoken words, and drawn the same way for the preview and the export."""
from __future__ import annotations

import functools, json, re, struct, zlib

import numpy as np

from .cues import Caption, Captions
from .paths import sfx

CENTER = 505            # of the 1080 px wide frame: left of the buttons that every app draws on the right
WIDEST = 880
SHADOW = (27, 27, 27)
HAY, WATER, WEB, SLIME, YELLOW = "#ffd23f", "#4db8ff", "#ffffff", "#7ae64a", "#ffe14d"

# How the finished videos already look, so that switching to editable captions changes nothing until something is edited
LOOKS = {
    "which-one-saves-you": {"y": 1265, "size": 10, "hold": 0.7, "colors": {"hay": HAY, "water": WATER, "cobweb": WEB, "slime": SLIME, "number one": HAY, "number two": WATER, "number three": WEB, "number four": SLIME}},
    "mc-two-nines": {"y": 1275, "size": 9, "hold": 0.6, "gap": 0.3, "colors": {w: YELLOW for w in "dig once treasure lucky shovel swiss cheese shipwreck f3 chunk nine heart sea chest 40 nines two 16".split()} | {"x": "#ff5147"}},
    "frozen-ocean": {"y": 1190, "size": 13, "hold": 0.5, "words": 1, "color": HAY, "colors": {"him": "#ff4b3e"}},
}
PLAIN = {"y": 1200, "size": 10, "hold": 0.6, "gap": 0.3, "colors": {}}                              # a new project


def look(slug: str) -> dict:
    return LOOKS.get(slug, PLAIN)


def build(words: list[dict], k: dict, prefix: str = "c") -> list[Caption]:
    """Short phrases that end where a sentence or a line of the script ends. words: {w, s, e, line?}"""
    bare = [re.sub(r"[^a-z0-9]", "", w["w"].lower()) for w in words]
    groups, cur = [], []
    for i, w in enumerate(words):
        cur.append(i)
        nxt = words[i + 1] if i + 1 < len(words) else None
        size = len(" ".join(words[j]["w"] for j in cur))
        if (not nxt or len(cur) >= k.get("words", 3) or re.search(r"[.,?!]$", w["w"]) or size + len(nxt["w"]) > 15
                or nxt.get("line") != w.get("line") or ("gap" in k and nxt["s"] - w["e"] > k["gap"])):
            groups.append(cur)
            cur = []
    out = []
    for n, g in enumerate(groups):
        hot, color = [], None
        for at, i in enumerate(g):
            pairs = [bare[i]] + ([f"{bare[i - 1]} {bare[i]}"] if i else []) + ([f"{bare[i]} {bare[i + 1]}"] if i + 1 < len(bare) else [])
            if c := next((k["colors"][x] for x in pairs if x in k["colors"]), None):
                hot.append(at)
                color = c
        text = " ".join(words[i]["w"].upper() for i in g)
        e = words[g[-1]]["e"] + k["hold"]
        if n + 1 < len(groups):
            e = min(e, words[groups[n + 1][0]]["s"])
        out.append(Caption(id=f"{prefix}{n + 1}", s=words[g[0]]["s"], e=max(e, words[g[0]]["s"]), text=(re.sub(r"[.,]+$", "", text) if k.get("words") == 1 else text)[:80],
                           color=k.get("color", "#ffffff"), hot=hot, **({"hotColor": color} if color else {})))
    return out


def defaults(slug: str, words: list[dict]) -> Captions:
    k = look(slug)
    return Captions(y=k["y"], size=k["size"], items=build(words, k))


@functools.lru_cache(1)
def _font() -> list[tuple[int, np.ndarray]]:
    """95 glyphs from space to ~, read from the user's own copy of the game. They are never part of the Studio."""
    out = []
    for g in json.loads((sfx.ROOT / "mc-assets/font/ascii.json").read_text(encoding="utf-8"))["glyphs"]:
        w, rows = g.split(":")
        out.append((int(w), np.array([[b >> x & 1 for x in range(8)] for b in bytes.fromhex(rows)], bool)))
    return out


TYPED = str.maketrans({"\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"', "\u2013": "-", "\u2014": "-"})


def _units(c: Caption) -> tuple[np.ndarray, np.ndarray]:
    """The text at one pixel per font pixel: which word each lit pixel belongs to (-1: none), and the colours per word."""
    cols, word = [], 0
    for ch in c.text.translate(TYPED):
        w, bits = _font()[ord(ch) - 32 if 32 <= ord(ch) < 127 else 31]
        cell = np.full((10, w + 1), -1)
        n = min(8, w + 1)
        cell[:8, :n][bits[:, :n]] = word
        cols.append(cell)
        word += ch == " "
    rgb = [tuple(bytes.fromhex((c.hotColor if i in c.hot else c.color)[1:])) for i in range(word + 1)]
    return np.hstack(cols) if cols else np.full((10, 1), -1), np.array(rgb, np.uint8)


def _blur(a: np.ndarray, sigma: float) -> np.ndarray:
    r = int(3 * sigma) + 1
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2)
    k /= k.sum()
    for axis in (0, 1):
        a = np.apply_along_axis(np.convolve, axis, a, k, "same")
    return a


def pop(t: float) -> float:
    k = min(1, max(0, t / 0.14))
    return 0.7 + 0.3 * k + np.sin(k * np.pi) * 0.12


def unit(c: Caption, size: int) -> int:
    """Pixels per font pixel. Long text gets smaller, by the rule the finished videos use."""
    return min(size, max(1, WIDEST // _units(c)[0].shape[1]), max(1, 150 // max(10, len(c.text))))


def draw(c: Caption, size: int, scale: float = 1.0) -> np.ndarray:
    """RGBA, text in the exact middle. scale: output pixels per pixel of the 1080x1920 frame."""
    lit, rgb = _units(c)
    u = unit(c, size) * scale
    margin = int(20 * scale) + 2
    h, w = (2 * round(n * u / 2) + 2 * margin for n in lit.shape)
    ys, xs = (np.arange(h) + 0.5 - h / 2) / u + 5, (np.arange(w) + 0.5 - w / 2) / u + lit.shape[1] / 2

    def at(dx: float) -> np.ndarray:
        y, x = np.floor(ys - dx).astype(int), np.floor(xs - dx).astype(int)
        ok = ((y >= 0) & (y < lit.shape[0]))[:, None] & ((x >= 0) & (x < lit.shape[1]))[None]
        return np.where(ok, lit[np.clip(y, 0, lit.shape[0] - 1)[:, None], np.clip(x, 0, lit.shape[1] - 1)[None]], -1)
    text, shade = at(0), at(0.8)
    out = np.zeros((h, w, 4), np.uint8)
    solid = (text >= 0) | (shade >= 0)
    out[..., 3] = np.where(solid, 255, np.round(_blur(solid.astype(float), 6 * scale) * 0.6 * 255))
    out[shade >= 0, :3] = SHADOW
    out[text >= 0, :3] = rgb[text[text >= 0]]
    return out


def png(a: np.ndarray) -> bytes:
    h, w, _ = a.shape
    raw = np.hstack([np.zeros((h, 1), np.uint8), a.reshape(h, w * 4)]).tobytes()
    chunk = lambda kind, d: struct.pack(">I", len(d)) + kind + d + struct.pack(">I", zlib.crc32(kind + d))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b"")


class Band:
    """The strip of the picture that captions live in, one RGBA image per frame."""

    def __init__(self, c: Captions, width: int, height: int, fps: float):
        self.c, self.fps, self.scale = c, fps, width / 1080
        tall = int((10 * c.size * 1.2 + 48) * self.scale)
        self.h, self.w = min(height, tall + tall % 2), width
        self.y = max(0, min(height - self.h, int((c.y + 5 * c.size) * self.scale - self.h / 2))) // 2 * 2
        self.items = sorted((x for x in c.items if x.text.strip() and x.e > x.s), key=lambda x: x.s)
        self.blank = np.zeros((self.h, self.w, 4), np.uint8).tobytes()
        self.last = (None, b"")

    def frame(self, n: int) -> bytes:
        t = n / self.fps
        x = next((x for x in reversed(self.items) if x.s <= t < x.e), None)
        if not x:
            return self.blank
        s = round(pop(t - x.s), 4)
        if self.last[0] != (x.id, s):
            a = draw(x, self.c.size, self.scale * s)
            out = np.zeros((self.h, self.w, 4), np.uint8)
            mid = (self.c.y + 5 * unit(x, self.c.size)) * self.scale - self.y       # the top of the text stays at y, whatever its size
            top, left = round(mid - a.shape[0] / 2), round(CENTER * self.scale - a.shape[1] / 2)
            y0, x0, y1, x1 = max(0, top), max(0, left), min(self.h, top + a.shape[0]), min(self.w, left + a.shape[1])
            out[y0:y1, x0:x1] = a[y0 - top:y1 - top, x0 - left:x1 - left]
            self.last = ((x.id, s), out.tobytes())
        return self.last[1]
