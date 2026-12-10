// Our glass theme in any hue: the teal one (hue 175) is the reference, every colour is that
// teal turned to the chosen hue. c scales the saturation: 1 as the teal, 0 graphite, up to 1.6.
// l moves the backgrounds' lightness, -1 to 1 (0 as the teal); the text stays put, so it stays readable.
// The accent sits opposite the canvas on the wheel (orange for teal), and stays orange for graphite;
// where "opposite" lands in mustard and olive (a blue canvas: 218° gave #c8c841, Artem 10.12), it's
// orange too. Or the one chosen in the picker: a = its hue (absent: this automatic one).

const hex = (n) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, "0");
export function hsl(h, s, l, a) {
  h = ((h % 360) + 360) % 360; s /= 100; l /= 100;
  const k = (n) => (n + h / 30) % 12, f = (n) => l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return `#${hex(f(0) * 255)}${hex(f(8) * 255)}${hex(f(4) * 255)}${a ?? ""}`;
}

export const PRESETS = [
  { name: "Бірюза", h: 175, c: 1 },
  { name: "Небо", h: 205, c: 1 },
  { name: "Індиго", h: 235, c: 0.9 },
  { name: "Фіалка", h: 270, c: 0.8 },
  { name: "Троянда", h: 335, c: 0.8 },
  { name: "Пісок", h: 35, c: 0.8 },
  { name: "Мох", h: 110, c: 0.7 },
  { name: "Графіт", h: 210, c: 0 },
];

// What the picker shows for a choice: a mid-tone of its canvas.
export const swatch = ({ h, c, l = 0 }) => hsl(h, Math.min(100, 10 + 45 * c), 50 + 8 * l);

// The accents to pick from, besides «Авто».
export const ACCENTS = [
  { name: "Помаранч", a: 20 }, { name: "Корал", a: 5 }, { name: "Рожевий", a: 330 }, { name: "Фіолет", a: 265 },
  { name: "Синій", a: 215 }, { name: "Бірюза", a: 175 }, { name: "Зелений", a: 140 },
];
const OLIVE = (x) => { const k = ((x % 360) + 360) % 360; return k >= 40 && k <= 100; };
export function accentOf({ h, c, a }, dark) {
  if (typeof a === "number") return dark ? hsl(a, 57, 64) : hsl(a, 55, 52);
  if (!c) return dark ? "#d89470" : "#c8663f";
  const k = h + (dark ? 206 : 202);
  return OLIVE(k) ? (dark ? "#d89470" : "#c8663f") : dark ? hsl(k, 57, 64) : hsl(k, 55, 52);
}

export function colors({ h, c, l = 0, a }, dark) {
  const d = h - 175, s = (x) => Math.min(100, x * c);
  const L = (x, k) => Math.max(0, Math.min(100, x + k * l));
  const accent = accentOf({ h, c, a }, dark);
  if (dark) {
    const ink = h + 48; // the text's cool grey, turned with the rest
    return {
      canvas: hsl(191 + d, s(44), L(7, 6)),
      chrome: hsl(190 + d, s(41), L(12, 6), "99"),
      background: hsl(188 + d, s(44), L(10, 6), "8f"),
      surface: "#ffffff0d", hover: "#ffffff1a", selected: "#ffffff21", border: "#ffffff1f",
      popover: hsl(190 + d, s(45), L(13, 5), "f2"),
      foreground: hsl(ink, 10 + s(20), 77),
      muted: hsl(ink - 2, 6 + s(11), 59),
      dim: hsl(ink - 3, 5 + s(10), 44),
      accent,
    };
  }
  const tint = hsl(180 + d, s(66), 17);
  return {
    canvas: hsl(173 + d, 6 + s(24), L(84, 9)),
    chrome: "#ffffff9e",
    background: hsl(180 + d, s(33), 99, "c7"),
    surface: tint + "0a", hover: tint + "12", selected: tint + "1f", border: tint + "1f",
    popover: hsl(165 + d, s(40), 98, "f5"),
    foreground: hsl(198 + d, 5 + s(16), 19),
    muted: hsl(196 + d, 3 + s(8), 38),
    dim: hsl(195 + d, 3 + s(6), 56),
    accent,
  };
}
