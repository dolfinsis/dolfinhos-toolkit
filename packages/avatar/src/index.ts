/**
 * Rostos dos operadores: uma forma arredondada em contorno grosso, com dois
 * olhos ovais e uma abertura no alto à direita onde fica o sinal (o ponto que
 * pulsa quando o operador trabalha ou espera aprovação). Uma cor só, com
 * degradê suave, numa tela 256.
 *
 * Mesmo formato do `AvatarSpec` do `@dolfinhos/core`, sem depender dele: o
 * frontend instala só este pacote.
 */

export type HeadShape = 'square' | 'tab' | 'circle' | 'capsule' | 'egg' | 'pebble' | 'hexagon' | 'drop';

export interface AvatarSpec {
  shape: HeadShape;
  /** Cor do rosto, `#rrggbb`. Use uma de `AVATAR_COLORS` (contrastam com fundo branco). */
  color: string;
}

/**
 * - `idle`: parado, pisca de vez em quando
 * - `thinking`: olhos para cima, de lado
 * - `speaking`: olhos pulsam enquanto o texto chega
 * - `working`: olhos estreitos, varrendo (usando uma ferramenta); o sinal pulsa
 * - `waiting`: olha de um lado para o outro (esperando aprovação); o sinal pulsa
 * - `happy`: olhos em arco (terminou)
 * - `error`: olhos em ×
 * - `sleeping`: olhos fechados (operador pausado)
 */
export type Expression = 'idle' | 'thinking' | 'speaking' | 'working' | 'waiting' | 'happy' | 'error' | 'sleeping';

export const HEAD_SHAPES: readonly HeadShape[] = ['square', 'tab', 'circle', 'capsule', 'egg', 'pebble', 'hexagon', 'drop'];
export const EXPRESSIONS: readonly Expression[] = ['idle', 'thinking', 'speaking', 'working', 'waiting', 'happy', 'error', 'sleeping'];
/** Cores da família: todas com contraste de pelo menos 3:1 em fundo branco, inclusive no ponto mais claro do degradê. */
export const AVATAR_COLORS: readonly string[] = [
  '#2563eb', '#0284c7', '#0f766e', '#15803d', '#4d7c0f', '#a16207', '#c2410c', '#dc2626',
  '#e11d48', '#be123c', '#db2777', '#c026d3', '#9333ea', '#7c3aed', '#4f46e5', '#475569',
];

const COLOR = /^#[0-9a-fA-F]{6}$/;
const FALLBACK_COLOR = '#2563eb';

/** Até este tamanho (px) vale o corte pequeno: contorno fechado, sem sinal (detalhes que viram ruído). */
export const SMALL_SIZE = 24;

const STROKE = 30;
/** Comprimento da abertura no contorno (já contando as pontas redondas da linha). */
const GAP = 82;

const rr = (x: number, y: number, w: number, h: number, [a, b, c, d]: [number, number, number, number]) =>
  `M${x + a} ${y}H${x + w - b}A${b} ${b} 0 0 1 ${x + w} ${y + b}V${y + h - c}A${c} ${c} 0 0 1 ${x + w - c} ${y + h}H${x + d}A${d} ${d} 0 0 1 ${x} ${y + h - d}V${y + a}A${a} ${a} 0 0 1 ${x + a} ${y}Z`;

/**
 * Cada forma: contorno, comprimento dele, onde começa a abertura (deslocamento
 * do traço), onde fica o sinal e o centro dos olhos (um pouco acima do centro:
 * o centro óptico). Comprimentos medidos no navegador (`getTotalLength`).
 */
const SHAPES: Record<HeadShape, { d: string; length: number; offset: number; signal: [number, number]; eyes: [number, number] }> = {
  square: { d: rr(36, 44, 184, 176, [56, 56, 56, 56]), length: 623.9, offset: 153.3, signal: [200.9, 57.9], eyes: [128, 128] },
  tab: { d: rr(26, 56, 204, 152, [84, 52, 36, 84]), length: 634.2, offset: 139.3, signal: [206.6, 64.6], eyes: [132, 128] },
  circle: { d: 'M128 34A98 98 0 1 1 128 230A98 98 0 1 1 128 34Z', length: 616, offset: 114.9, signal: [195.1, 60.5], eyes: [128, 128] },
  capsule: { d: rr(20, 70, 216, 128, [64, 64, 64, 64]), length: 578.2, offset: 162.4, signal: [203.9, 78.5], eyes: [128, 132] },
  egg: { d: rr(50, 30, 156, 200, [78, 78, 66, 66]), length: 588.5, offset: 111.6, signal: [189.4, 59.8], eyes: [128, 126] },
  pebble: {
    d: 'M131 40C188 40 222 80 218 138C214 192 178 220 124 218C70 216 36 186 38 130C40 76 76 40 131 40Z',
    length: 573.6,
    offset: 109.8,
    signal: [193.8, 63.5],
    eyes: [128, 126],
  },
  hexagon: {
    d: 'M43.1 157.9Q28 132 43.1 106.1L62.9 71.9Q78 46 108 46L148 46Q178 46 193.1 71.9L212.9 106.1Q228 132 212.9 157.9L193.1 192.1Q178 218 148 218L108 218Q78 218 62.9 192.1Z',
    length: 566.2,
    offset: 273.2,
    signal: [186.5, 62.6],
    eyes: [128, 132],
  },
  drop: {
    d: 'M106.2 72.2Q128 34 149.8 72.2L210.2 177.8Q232 216 188 216L68 216Q24 216 45.8 177.8Z',
    length: 545.4,
    offset: 101,
    signal: [149.6, 71.8],
    eyes: [128, 162],
  },
};

const EYE = { rx: 16, ry: 22, gap: 32 };

/** Animação de cada expressão; todas param com `prefers-reduced-motion`. */
const STYLE = `<style>
.dlf-eye{transform-box:fill-box;transform-origin:center}
.dlf-idle .dlf-eye{animation:dlf-blink 5s infinite}
.dlf-speaking .dlf-eye{animation:dlf-talk .32s ease-in-out infinite alternate}
.dlf-thinking .dlf-eyes{animation:dlf-float 2.4s ease-in-out infinite alternate}
.dlf-working .dlf-eyes{animation:dlf-scan 1.6s ease-in-out infinite alternate}
.dlf-waiting .dlf-eyes{animation:dlf-look 2.8s ease-in-out infinite}
.dlf-working .dlf-signal,.dlf-waiting .dlf-signal{animation:dlf-pulse 1.2s ease-in-out infinite alternate}
@keyframes dlf-blink{0%,92%,100%{transform:scaleY(1)}95%{transform:scaleY(.1)}}
@keyframes dlf-talk{to{transform:scaleY(.75)}}
@keyframes dlf-float{to{transform:translateY(-5px)}}
@keyframes dlf-scan{from{transform:translateX(-7px)}to{transform:translateX(7px)}}
@keyframes dlf-look{0%,100%{transform:none}30%{transform:translateX(-10px)}70%{transform:translateX(10px)}}
@keyframes dlf-pulse{to{opacity:.3}}
@media (prefers-reduced-motion:reduce){.dlf-eye,.dlf-eyes,.dlf-signal{animation:none!important}}
</style>`;

const mix = (hex: string, to: number, k: number) =>
  '#' + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * (1 - k) + to * k).toString(16).padStart(2, '0')).join('');

/** Cor válida do rosto (cor inválida vira o azul padrão: o valor vem do banco). */
export function headColor(spec: Pick<AvatarSpec, 'color'>) {
  return COLOR.test(spec.color) ? spec.color.toLowerCase() : FALLBACK_COLOR;
}

function eyes(expression: Expression, ink: string, [cx, cy]: [number, number]) {
  const line = (d: string) => `<path d="${d}" fill="none" stroke="${ink}" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/>`;
  const one = (x: number) => {
    switch (expression) {
      case 'happy':
        return line(`M${x - 15} ${cy + 7}Q${x} ${cy - 15} ${x + 15} ${cy + 7}`);
      case 'error':
        return line(`M${x - 11} ${cy - 11}L${x + 11} ${cy + 11}M${x + 11} ${cy - 11}L${x - 11} ${cy + 11}`);
      case 'sleeping':
        return line(`M${x - 15} ${cy + 3}Q${x} ${cy + 13} ${x + 15} ${cy + 3}`);
      case 'thinking':
        return `<ellipse class="dlf-eye" cx="${x + 7}" cy="${cy - 9}" rx="${EYE.rx * 0.85}" ry="${EYE.ry * 0.85}" fill="${ink}"/>`;
      case 'working':
        return `<ellipse class="dlf-eye" cx="${x}" cy="${cy + 5}" rx="${EYE.rx + 2}" ry="${EYE.ry / 2}" fill="${ink}"/>`;
      default:
        return `<ellipse class="dlf-eye" cx="${x}" cy="${cy}" rx="${EYE.rx}" ry="${EYE.ry}" fill="${ink}"/>`;
    }
  };
  return `<g class="dlf-eyes">${one(cx - EYE.gap)}${one(cx + EYE.gap)}</g>`;
}

const escapeXml = (text: string) => text.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

export interface HeadSvgOptions {
  expression?: Expression;
  /** Largura e altura em px. Padrão: 64. */
  size?: number;
  /** Texto para leitores de tela (o nome do operador). Sem ele, o SVG fica decorativo. */
  title?: string;
  /** Inclui as animações. Padrão: sim. */
  animated?: boolean;
  /** Fundo onde o rosto aparece. Em `dark` a cor clareia para continuar visível. Padrão: `light`. */
  background?: 'light' | 'dark';
}

/** O rosto como texto SVG (para `innerHTML`, e-mail, favicon ou servidor). */
export function headSvg(spec: AvatarSpec, options: HeadSvgOptions = {}): string {
  const expression = options.expression ?? 'idle';
  // Sem a classe da expressão, o CSS de outro rosto animado na página não pega este.
  const animated = options.animated !== false;
  const size = options.size ?? 64;
  const base = headColor(spec);
  const color = options.background === 'dark' ? mix(base, 255, 0.35) : base;
  const shape = SHAPES[spec.shape] ?? SHAPES.square;
  const small = size <= SMALL_SIZE;

  // O id depende só da cor: rostos iguais na página compartilham o mesmo degradê, sem conflito.
  const id = `dlf-g${color.slice(1)}`;
  const ink = `url(#${id})`;
  const gradient = `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="24" y1="24" x2="232" y2="232"><stop offset="0" stop-color="${mix(color, 255, 0.16)}"/><stop offset="1" stop-color="${mix(color, 0, 0.06)}"/></linearGradient></defs>`;
  const gap = small ? '' : ` stroke-dasharray="${(shape.length - GAP).toFixed(1)} ${GAP}" stroke-dashoffset="${-shape.offset}"`;
  const outline = `<path d="${shape.d}" fill="none" stroke="${ink}" stroke-width="${STROKE}" stroke-linecap="round" stroke-linejoin="round"${gap}/>`;
  const signal = small ? '' : `<circle class="dlf-signal" cx="${shape.signal[0]}" cy="${shape.signal[1]}" r="15" fill="${ink}"/>`;

  const a11y = options.title ? `role="img" aria-label="${escapeXml(options.title)}"` : 'aria-hidden="true"';
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="${size}" height="${size}" ${a11y} class="dlf-head${animated ? ` dlf-${expression}` : ''}">` +
    (animated ? STYLE : '') +
    (options.title ? `<title>${escapeXml(options.title)}</title>` : '') +
    gradient +
    outline +
    signal +
    eyes(expression, ink, shape.eyes) +
    '</svg>'
  );
}

/** Expressão a partir dos eventos SSE do painel (`type` de cada `DolfinhosEvent`). */
export function expressionFor(eventType: string | undefined, status?: string): Expression {
  switch (eventType) {
    case 'run.started':
      return 'thinking';
    case 'text.delta':
      return 'speaking';
    case 'tool.calling':
      return 'working';
    case 'tool.approval_required':
      return 'waiting';
    case 'tool.result':
      return status === 'error' ? 'error' : 'thinking';
    case 'run.completed':
      return status === 'awaiting_approval' ? 'waiting' : 'happy';
    case 'run.error':
      return 'error';
    default:
      return 'idle';
  }
}
