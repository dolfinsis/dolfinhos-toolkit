import { ART, type Color } from './dolphin-art.js';

export { ART, type Color };

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) || 0);
/** O dolfinho com a cor mais próxima da que a empresa escolheu, sem repetir a de quem já está na tela. */
export const nearestColor = (hex: string, used: Set<Color>): Color => {
  const wanted = rgb(hex);
  const far = (color: Color) => {
    const [a, b] = ART[color].pair.map(rgb) as [number[], number[]];
    return Math.hypot(...wanted.map((v, i) => v - (a[i]! + b[i]!) / 2));
  };
  return (Object.keys(ART) as Color[]).sort((a, b) => Number(used.has(a)) - Number(used.has(b)) || far(a) - far(b))[0]!;
};

const mix = (p: number, a: number, b: number) => a + (b - a) * p;
const ARROW = [[14, 12], [88, 40], [56, 55], [42, 88]].map(([x, y]) => [x! - 45, y! - 44] as const);
/** Distância até a borda da seta (negativa dentro dela). */
const distance = (x: number, y: number) => {
  let d = Infinity;
  let inside = false;
  ARROW.forEach(([ax, ay], i) => {
    const [bx, by] = ARROW[(i + 1) % 4]!;
    const p = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
    d = Math.min(d, Math.hypot(x - ax - p * (bx - ax), y - ay - p * (by - ay)));
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  });
  return inside ? -d : d;
};
// Calculadas no primeiro uso: quem importa só o chat não paga por elas.
let arrow: number[] | undefined;
const arrowOutline = () =>
  (arrow ??= Array.from({ length: 360 }, (_, i) => {
    const a = (i * Math.PI) / 180;
    let r = 2;
    while (distance(Math.cos(a) * r, Math.sin(a) * r) < 7) r += 0.1;
    return r / 100;
  }));
const bodies = new Map<Color, number[]>();
/** Contorno do corpo, alisado para a passagem até a seta. */
const bodyOutline = (color: Color) => {
  let table = bodies.get(color);
  if (!table) {
    const r = ART[color].outline;
    table = r.map((_, i) => {
      let sum = 0;
      for (let k = -5; k <= 5; k++) sum += r[(i + k + r.length) % r.length]!;
      return sum / 11;
    });
    bodies.set(color, table);
  }
  return table;
};
const read = (table: number[], degrees: number) => {
  const g = ((((degrees % 360) + 360) % 360) / 360) * table.length;
  const i = Math.floor(g);
  return mix(g - i, table[i % table.length]!, table[(i + 1) % table.length]!);
};

export const BOX = 160;
/** Contorno entre o dolfinho (`shape` 0) e a seta (`shape` 1), que aponta para `heading`. */
export function outline(color: Color, shape: number, heading: number, size: number, arrowSize: number) {
  const drop = 4 * shape * (1 - shape);
  const body = bodyOutline(color);
  const tip = arrowOutline();
  let d = '';
  for (let g = 0; g < 360; g += 2) {
    const radius = mix(drop * 0.45, mix(shape, read(body, g) * size, read(tip, g - heading - 135) * arrowSize), mix(shape, size * 0.33, arrowSize * 0.27));
    const a = (g * Math.PI) / 180;
    d += `${g ? 'L' : 'M'}${(BOX / 2 + Math.cos(a) * radius).toFixed(1)},${(BOX / 2 + Math.sin(a) * radius).toFixed(1)}`;
  }
  return `${d}Z`;
}

/** Bézier de CSS avaliada em JS. */
export const bezier = (x1: number, y1: number, x2: number, y2: number) => (x: number) => {
  const at = (u: number, p: number, q: number) => 3 * (1 - u) ** 2 * u * p + 3 * (1 - u) * u * u * q + u ** 3;
  let low = 0;
  let high = 1;
  let t = x;
  for (let i = 0; i < 14; i++) {
    if (at(t, x1, x2) < x) low = t;
    else high = t;
    t = (low + high) / 2;
  }
  return at(t, y1, y2);
};
