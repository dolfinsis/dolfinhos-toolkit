import type { CapabilityKind, DolfinhosEvent } from '@dolfinhos/core/protocol';
import { ART, bezier, BOX, nearestColor, outline, type Color } from './dolphin.js';

type Point = { x: number; y: number };
type Tone = 'own' | 'ask' | 'done' | 'failed';
type Args = Record<string, any> | undefined;
interface Call { kind?: CapabilityKind; target?: string; args: Args }

export interface StageOperator { id: string; name: string; role?: string; avatar?: { color?: string } }
export interface StageOptions {
  /** O campo (ou botão) do pedido, onde quer que esteja. O principal mora nele, e a equipe se reúne em volta. */
  home: () => HTMLElement | null;
  /** A janela de aprovação, quando aberta: o palco a põe junto do item. */
  dialog: () => HTMLElement | null;
  /** Os dados da aplicação mudaram. Só é chamado quando o dolfinho chega ao destino. */
  onChange: () => unknown;
  /** Hora de mostrar (com o nome de quem pergunta, vazio para o principal) ou esconder (`null`) a aprovação. */
  onAsk: (who: string | null) => void;
  /** Aviso no lugar para onde o item vai, enquanto espera aprovação. */
  askLabel: () => string;
  operator: (id: string) => StageOperator | undefined;
}

const SIZE = 58;
const ARROW = 60;
const CHIEF = 'chefe';
const ease = bezier(0.7, 0, 0.2, 1);
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const marked = (key: string) => document.querySelector<HTMLElement>(`[data-dolfinhos="${CSS.escape(key)}"]`);
const visible = (el: Element | null | undefined): el is Element => !!el?.getClientRects().length;
/** Cores de quem é criado na hora. */
const SPARE: Color[] = ['jade', 'turquoise', 'indigo', 'amber', 'raspberry', 'mint', 'violet', 'plum', 'lilac'];

/** Um valor que a ação vai gravar e que a tela também marcou, como `stage:won`: é para lá que o item vai. */
const destinationOf = ({ args, target }: Call) => {
  for (const [field, value] of Object.entries({ ...args, ...args?.dados, ...args?.body })) {
    const key = `${field}:${value}`;
    if (['string', 'number'].includes(typeof value) && key !== target && visible(marked(key))) return key;
  }
  return null;
};
const add = (className: string, parent: Element) => {
  const el = document.createElement('div');
  el.className = className;
  return parent.appendChild(el);
};

/** Cópia solta do item. Leva os estilos calculados, porque sai de dentro dos seletores da aplicação. */
function copyOf(original: HTMLElement) {
  const copy = original.cloneNode(true) as HTMLElement;
  const from = [original, ...original.querySelectorAll<HTMLElement>('*')];
  const to = [copy, ...copy.querySelectorAll<HTMLElement>('*')];
  to.forEach((el, i) => {
    for (const name of ['id', 'name', 'data-dolfinhos']) el.removeAttribute(name);
    // shortcut: só os 80 primeiros elementos levam estilo, subir se alguém marcar itens muito maiores que um cartão.
    if (i >= 80 || !el.style) return;
    const style = getComputedStyle(from[i]!);
    for (const name of style) el.style.setProperty(name, style.getPropertyValue(name));
    el.style.transition = 'none';
  });
  copy.inert = true;
  return copy;
}

interface Puppet {
  key: string; name: string; color: Color; created: boolean; seat: number;
  root: HTMLElement; body: HTMLElement; eyes: HTMLElement; svg: SVGSVGElement; edge: SVGPathElement; fill: SVGPathElement; ring: HTMLElement; tag: HTMLElement | null;
  /** Lida a cada quadro: se a página rolar, ele acompanha o item. */
  anchor: () => Point;
  at: Point;
  flight: { from: Point; t0: number; ms: number; bend: number; done: () => void } | null;
  shape: number; wantShape: number; heading: number; scale: number; wantScale: number; tapAt: number; shakeAt: number; jumpAt: number;
  mark: { key: string; tone: Tone; label?: string } | null;
  load: { key: string; original: HTMLElement; opacity: string; copy: HTMLElement; w: number; h: number; drop?: { from: Point; t0: number; to: () => Point } } | null;
  asking: string | null; queue: (() => Promise<void>)[]; busy: boolean; worked: boolean; leaving: boolean;
}

let count = 0;

/**
 * O palco mostra o que o assistente faz: um dolfinho por agente. Nada aqui clica nem muda dados; tudo segue os
 * eventos da conversa. Sem React, para servir a outros frontends.
 */
export function openStage(options: StageOptions) {
  const low = add('dlf dlf-stage', document.body);
  const high = add('dlf dlf-stage dlf-stage-top', document.body);
  for (const layer of [low, high]) layer.setAttribute('aria-hidden', 'true');
  const rings = add('', low);
  const copies = add('', low);
  const puppets = new Map<string, Puppet>();
  const byAgent = new Map<string, Puppet>();
  const calls = new Map<string, Call>();
  let alive = true;
  let frame = 0;

  let lastHome = new DOMRect(innerWidth / 2, innerHeight, 0, 0);
  /** Se o campo sumir por um instante, vale o último lugar dele. */
  const homeRect = () => {
    const el = options.home();
    return visible(el) ? (lastHome = el.getBoundingClientRect()) : lastHome;
  };
  const atHome = (): Point => {
    const spot = options.home()?.querySelector('.dlf-spot');
    const r = visible(spot) ? spot.getBoundingClientRect() : homeRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  /** De que lado do campo há espaço. Campo largo usa as bordas; estreito ou botão, a lateral mais livre. */
  const sideOf = (r: DOMRect) => (r.width >= 300 ? (r.top >= innerHeight - r.bottom ? 'above' : 'below') : innerWidth - r.right >= r.left ? 'right' : 'left');
  /** A equipe se senta na borda do campo que tem espaço. */
  const atSeat = (seat: number) => (): Point => {
    const r = homeRect();
    const side = sideOf(r);
    if (side === 'above' || side === 'below') return { x: r.right - 44 - seat * 78, y: side === 'above' ? r.top - 22 : r.bottom + 26 };
    return { x: side === 'right' ? r.right + 48 + seat * 78 : r.left - 48 - seat * 78, y: Math.min(r.top + r.height / 2, innerHeight - 44) };
  };
  const outside = (seat: number) => (): Point => ({ x: seat % 2 ? -80 : innerWidth + 80, y: innerHeight * 0.35 });

  function spawn(key: string, name: string, role: string, color: Color, created: boolean): Puppet {
    const { pair, eyes: [x0, y0, x1, y1], image } = ART[color];
    const root = add('dlf-dolphin', high);
    const middle = add('dlf-dolphin-body', root);
    const id = `dlf-dolphin-${++count}`;
    // Só valores do próprio pacote entram neste HTML; nome e papel vão como texto, abaixo.
    middle.innerHTML = `<svg width="${BOX}" height="${BOX}"><defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${pair[0]}"/><stop offset="1" stop-color="${pair[1]}"/></linearGradient></defs><path fill="#fff" stroke="#fff" stroke-linejoin="round"/><path fill="url(#${id})"/></svg><div class="dlf-photo"><img src="${image}" alt=""></div><div class="dlf-photo"><div class="dlf-photo dlf-blink"><img class="dlf-eyes" src="${image}" alt=""></div></div>`;
    const svg = middle.querySelector('svg')!;
    const [edge, fill] = middle.querySelectorAll('path') as unknown as [SVGPathElement, SVGPathElement];
    const [, body, eyes] = middle.children as unknown as [Element, HTMLElement, HTMLElement];
    const eyesY = ((y0 + y1) / 2) * 100;
    eyes.style.transformOrigin = `${((x0 + x1) / 2) * 100}% ${eyesY}%`;
    const blink = middle.querySelector<HTMLElement>('.dlf-blink')!;
    blink.style.transformOrigin = `50% ${eyesY}%`;
    blink.style.animationDelay = `${-puppets.size * 1.3}s`;
    let tag: HTMLElement | null = null;
    if (key !== CHIEF) {
      tag = add('dlf-tag', root);
      tag.append(name);
      if (role) tag.appendChild(document.createElement('span')).textContent = ` · ${role}`;
      tag.style.background = `color-mix(in srgb, ${pair[1]} 72%, #000)`; // o nome precisa ser lido até no amarelo
    }
    const ring = add('dlf-ring', rings);
    ring.append(document.createElement('span'));
    ring.style.setProperty('--dlf-own', pair[1]);
    const taken = new Set([...puppets.values()].filter((p) => p.key !== CHIEF).map((p) => p.seat));
    let seat = 0;
    while (taken.has(seat)) seat++;
    const chief = puppets.get(CHIEF);
    const at = key === CHIEF ? atHome() : created && chief ? { ...chief.at } : outside(seat)();
    const puppet: Puppet = {
      key, name, color, created, seat, root, body, eyes, svg, edge, fill, ring, tag,
      anchor: key === CHIEF ? atHome : () => at, at, flight: null,
      shape: 0, wantShape: 0, heading: -135, scale: created ? 0.2 : 1, wantScale: 1, tapAt: -1e4, shakeAt: -1e4, jumpAt: -1e4,
      mark: null, load: null, asking: null, queue: [], busy: false, worked: false, leaving: false,
    };
    puppets.set(key, puppet);
    return puppet;
  }

  function placeDialog(p: Puppet) {
    const dialog = p.asking !== null && options.dialog();
    if (!dialog) return;
    const item = p.load?.copy ?? (p.asking ? marked(p.asking) : null);
    const r = visible(item) ? item.getBoundingClientRect() : null;
    const home = homeRect();
    const { offsetWidth: w, offsetHeight: h } = dialog;
    let side = sideOf(home);
    // Tela estreita: ao lado do botão não cabe.
    if ((side === 'left' && home.left < w + 26) || (side === 'right' && innerWidth - home.right < w + 26)) side = home.top >= innerHeight - home.bottom ? 'above' : 'below';
    // Junto do item, sem cobrir o campo; sem item na tela, junto do campo.
    const floor = side === 'above' ? home.top - 8 : innerHeight - 12;
    const x = r ? r.left + r.width / 2 - w / 2 : side === 'right' ? home.right + 14 : side === 'left' ? home.left - w - 14 : home.left + home.width / 2 - w / 2;
    const y = r ? (r.bottom + 14 + h < floor ? r.bottom + 14 : r.top - h - 14) : side === 'above' ? home.top - h - 14 : side === 'below' ? home.bottom + 14 : home.bottom - h;
    dialog.style.left = `${Math.max(12, Math.min(innerWidth - w - 12, x))}px`;
    dialog.style.top = `${Math.max(12, Math.min(innerHeight - h - 12, y))}px`;
  }

  function paint(p: Puppet, now: number) {
    const goal = p.anchor();
    const before = p.at;
    let wantHeading = -135;
    if (p.flight) {
      const { from, t0, ms, bend, done } = p.flight;
      const t = Math.min(1, (now - t0) / ms);
      const e = ease(t);
      const dx = goal.x - from.x;
      const dy = goal.y - from.y;
      const l = Math.hypot(dx, dy) || 1;
      const c = 4 * e * (1 - e) * bend;
      p.at = { x: from.x + dx * e - (dy / l) * c, y: from.y + dy * e + (dx / l) * c };
      const [mx, my] = [p.at.x - before.x, p.at.y - before.y];
      if (!p.load && t < 0.85) wantHeading = Math.hypot(mx, my) > 0.6 ? (Math.atan2(my, mx) * 180) / Math.PI : p.heading;
      if (t === 1) {
        p.flight = null;
        done();
      }
    } else p.at = goal;
    p.shape = Math.abs(p.wantShape - p.shape) < 0.004 ? p.wantShape : p.shape + (p.wantShape - p.shape) * 0.22;
    p.scale = Math.abs(p.wantScale - p.scale) < 0.004 ? p.wantScale : p.scale + (p.wantScale - p.scale) * 0.16;
    p.heading += (((((wantHeading - p.heading + 180) % 360) + 360) % 360) - 180) * 0.24;

    const still = calm();
    const shake = !still && now - p.shakeAt < 420 ? Math.sin((now - p.shakeAt) / 26) * 9 * (1 - (now - p.shakeAt) / 420) : 0;
    const press = Math.max(0, 1 - Math.abs(now - p.tapAt - 90) / 90) * 0.14;
    const jump = !still && now - p.jumpAt < 520 ? Math.sin(((now - p.jumpAt) / 520) * Math.PI) * -20 : 0;
    p.root.style.transform = `translate(${p.at.x + shake}px, ${p.at.y + jump}px) scale(${p.scale * (1 - press)})`;
    const { shape } = p;
    const [x0, y0, x1, y1] = ART[p.color].eyes;
    p.svg.style.opacity = String(Math.min(1, shape * 3));
    if (shape > 0) {
      const d = outline(p.color, shape, p.heading, SIZE, ARROW);
      p.edge.setAttribute('d', d);
      p.fill.setAttribute('d', d);
      p.edge.setAttribute('stroke-width', String(ARROW * 0.09 * shape));
    }
    p.body.style.opacity = String(Math.max(0, 1 - shape * 2.2));
    p.body.style.transform = `scale(${1 - 4 * shape * (1 - shape) * 0.18})`;
    p.eyes.style.transform = `translate(${-shape * ((x0 + x1) / 2 - 0.5) * SIZE}px, ${-shape * ((y0 + y1) / 2 - 0.5) * SIZE}px) scale(${1 + shape * ((ARROW * 0.27) / ((x1 - x0) * SIZE) - 1)})`;

    const el = p.mark && marked(p.mark.key);
    if (p.mark && visible(el)) {
      const r = el.getBoundingClientRect();
      Object.assign(p.ring.style, { left: `${r.left - 3}px`, top: `${r.top - 3}px`, width: `${r.width + 6}px`, height: `${r.height + 6}px`, opacity: '1', borderRadius: `${(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 8) + 3}px` });
      p.ring.dataset.tone = p.mark.tone;
      p.ring.firstElementChild!.textContent = p.mark.label ?? '';
    } else p.ring.style.opacity = '0';

    if (p.load) {
      const { copy, drop, w, h } = p.load;
      let to = { x: p.at.x - w * 0.55, y: p.at.y - h * 0.6 };
      let tilt = Math.max(-7, Math.min(7, (p.at.x - before.x) * 0.5)) + shake * 0.4;
      if (drop) {
        const q = ease(Math.min(1, (now - drop.t0) / 260));
        const end = drop.to();
        to = { x: drop.from.x + (end.x - drop.from.x) * q, y: drop.from.y + (end.y - drop.from.y) * q };
        tilt = 0;
      }
      copy.style.transform = `translate(${to.x}px, ${to.y}px) rotate(${tilt}deg)`;
    }
    placeDialog(p);
  }
  const resting = (p: Puppet, now: number) =>
    p.key === CHIEF && !p.flight && !p.busy && p.shape === p.wantShape && p.scale === p.wantScale && !p.mark && !p.load && p.asking === null && now - p.jumpAt > 520;
  function draw(now: number) {
    if (!alive) return;
    for (const p of [...puppets.values()]) paint(p, now);
    // Só o principal em casa: nada para desenhar até o próximo evento.
    frame = [...puppets.values()].every((p) => resting(p, now)) ? 0 : requestAnimationFrame(draw);
  }
  const wake = () => {
    if (!frame && alive) frame = requestAnimationFrame(draw);
  };

  const fly = (p: Puppet, to: () => Point, bend = 40) => {
    p.root.classList.remove('dlf-seated');
    p.wantShape = 1;
    const end = to();
    const l = Math.hypot(end.x - p.at.x, end.y - p.at.y);
    p.anchor = to;
    wake();
    if (calm() || l < 4) return Promise.resolve();
    const hurry = p.queue.length > 3 ? 0.5 : 1;
    return new Promise<void>((done) => {
      p.flight = { from: p.at, t0: performance.now(), ms: Math.min(720, 280 + l * 0.6) * hurry, bend: Math.min(bend, l * 0.15), done };
    });
  };
  /** Vai até o item, rolando a página se preciso. Devolve `false` se ele não está nesta tela. */
  const visit = async (p: Puppet, key: string | undefined) => {
    const el = key ? marked(key) : null;
    if (!key || !visible(el)) return false;
    const r = el.getBoundingClientRect();
    if (r.top < 0 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth) {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: calm() ? 'instant' : 'smooth' });
      await wait(320);
    }
    let last = p.at;
    // Se o item sumir (a pessoa trocou de tela), ele fica no último lugar em vez de saltar para o canto.
    await fly(p, () => {
      const q = marked(key)?.getBoundingClientRect();
      if (q?.width) last = { x: q.left + (q.width > 420 ? q.width / 2 : Math.min(q.width * 0.8, q.width - 34)), y: q.top + Math.min(q.height * 0.7, 90) };
      return last;
    });
    return true;
  };
  const pick = (p: Puppet, key: string) => {
    const original = marked(key);
    if (!original || calm()) return;
    const { width: w, height: h } = original.getBoundingClientRect();
    const copy = copyOf(original);
    Object.assign(copy.style, { position: 'absolute', inset: '0 auto auto 0', width: `${w}px`, height: `${h}px`, margin: '0', boxSizing: 'border-box', boxShadow: '0 22px 44px rgba(13,33,89,.26)' });
    copies.append(copy);
    p.load = { key, original, opacity: original.style.opacity, copy, w, h };
    original.style.opacity = '.3';
  };
  const release = async (p: Puppet) => {
    const load = p.load;
    if (!load) return;
    const m = new DOMMatrix(getComputedStyle(load.copy).transform);
    const now = marked(load.key);
    if (visible(now)) {
      const own = now === load.original ? load.opacity : now.style.opacity;
      if (now !== load.original) now.style.opacity = '0';
      load.drop = {
        from: { x: m.e, y: m.f },
        t0: performance.now(),
        to: () => {
          const q = (marked(load.key) ?? now).getBoundingClientRect();
          return { x: q.left, y: q.top };
        },
      };
      await wait(270);
      now.style.opacity = own;
    }
    load.original.style.opacity = load.opacity;
    load.copy.remove();
    p.load = null;
  };
  const inside = (p: Puppet, key: string, dx = 0) => () => {
    const q = marked(key)?.getBoundingClientRect();
    return q?.width ? { x: q.left + q.width * 0.6 + dx, y: q.top + Math.min(110, q.height * 0.6) } : p.at;
  };

  /** Recarregar enquanto outro leva um cartão faria esse cartão pular antes da hora: espera um pouco por ele. */
  const reload = async (p: Puppet) => {
    for (let i = 0; i < 12 && [...puppets.values()].some((o) => o !== p && o.load && !o.load.drop && o.asking === null); i++) await wait(100);
    await options.onChange();
    await wait(30); // a tela já desenhou os dados novos
  };

  /** Quem já está de saída não volta atrás: chamado de novo, vem outro. */
  const present = (key: string) => {
    const p = puppets.get(key);
    return p && !p.leaving ? p : undefined;
  };
  const colorsInUse = () => new Set([...puppets.values()].map((p) => p.color));
  const join = async (p: Puppet) => {
    await fly(p, atSeat(p.seat), 60);
    p.root.classList.add('dlf-seated');
    p.wantShape = 0;
    p.jumpAt = performance.now();
  };
  const call = (id: string, name = id) => {
    const found = options.operator(id);
    const p = present(`op:${id}`) ?? spawn(`op:${id}`, found?.name ?? name, found?.role ?? '', nearestColor(found?.avatar?.color ?? '#0d7480', colorsInUse()), false);
    run(p, () => join(p));
    return p;
  };
  /** Quem é criado na hora sai de dentro do principal; quem é chamado vem de fora. */
  const create = (name: string) => {
    const used = colorsInUse();
    const p = spawn(`new:${name}`, name, '', SPARE.find((c) => !used.has(c)) ?? 'jade', true);
    puppets.get(CHIEF)!.tapAt = performance.now();
    run(p, () => join(p));
    return p;
  };
  const leave = async (p: Puppet) => {
    p.mark = null;
    if (p.asking !== null) {
      p.asking = null;
      options.onAsk(null);
    }
    await release(p);
    if (p.key === CHIEF) {
      if (p.worked) await fly(p, atHome);
      p.worked = false;
      p.wantShape = 0;
      return;
    }
    // Entrega o resultado ao principal e sai do jeito que veio.
    await fly(p, atHome, -50);
    const chief = puppets.get(CHIEF)!;
    if (!chief.worked) chief.jumpAt = performance.now();
    if (p.created) {
      p.wantShape = 0;
      p.wantScale = 0;
      await wait(calm() ? 0 : 260);
    } else await fly(p, outside(p.seat));
    p.root.remove();
    p.ring.remove();
    if (puppets.get(p.key) === p) puppets.delete(p.key);
  };
  const dismiss = (p: Puppet | undefined) => {
    if (!p || p.leaving) return;
    p.leaving = p.key !== CHIEF;
    run(p, () => leave(p));
  };

  /** Cada dolfinho tem a sua fila: um pode estar voltando enquanto o outro já começa. */
  function run(p: Puppet, step: () => Promise<void>) {
    p.queue.push(step);
    wake();
    if (p.busy) return;
    p.busy = true;
    void (async () => {
      while (alive && p.queue.length) await p.queue.shift()!().catch(console.error);
      p.busy = false;
    })();
  }

  const start = (p: Puppet, info: Call) => async () => {
    if (p.load) return; // já aprovado: o item continua na mão dele
    const { target } = info;
    const destination = destinationOf(info);
    if (!target || !(await visit(p, target))) return;
    p.worked = true;
    p.tapAt = performance.now();
    p.mark = { key: target, tone: 'own' };
    if (destination) {
      await wait(160);
      pick(p, target);
      p.mark = { key: destination, tone: 'own' };
    }
  };
  const ask = (p: Puppet, info: Call) => async () => {
    const { target } = info;
    const destination = destinationOf(info);
    if (target && (await visit(p, target))) {
      p.worked = true;
      p.tapAt = performance.now();
      p.mark = { key: target, tone: 'ask' };
      if (destination) {
        await wait(160);
        pick(p, target);
        p.mark = { key: destination, tone: 'ask', label: options.askLabel() };
        await fly(p, inside(p, destination, -150), 20);
        p.shakeAt = performance.now();
        await wait(calm() ? 0 : 420);
      }
    }
    p.asking = target ?? '';
    options.onAsk(p.key === CHIEF ? '' : p.name);
  };
  const finish = (p: Puppet, info: Call, status: string) => async () => {
    const { kind, target } = info;
    const destination = destinationOf(info);
    if (p.asking !== null) {
      p.asking = null;
      options.onAsk(null);
    }
    if (status === 'success') {
      if (destination && p.load) {
        p.mark = { key: destination, tone: 'done' };
        await fly(p, inside(p, destination), -50);
      }
      if (kind && kind !== 'read') await reload(p);
      await release(p);
      if (p.worked && target && kind !== 'read') {
        p.wantShape = 0;
        p.jumpAt = performance.now();
        p.mark = { key: target, tone: 'done' };
        await wait(560);
      }
    } else {
      const key = destination ?? target;
      if (status === 'error' && key) {
        p.mark = { key, tone: 'failed' };
        p.shakeAt = performance.now();
        await wait(420);
      }
      await release(p);
    }
    p.mark = null;
  };

  const puppetOf = (e: Extract<DolfinhosEvent, { type: 'agent.active' }>) => {
    const known = byAgent.get(e.agentId);
    if (e.operatorId === CHIEF || known?.key === CHIEF) return puppets.get(CHIEF)!;
    if (e.operatorId) return present(`op:${e.operatorId}`) ?? call(e.operatorId, e.agentName);
    const made = present(`new:${e.agentName}`) ?? (known && !known.leaving ? known : undefined);
    // Sem equipe nem transferência, quem fala é o principal, com o nome que a aplicação lhe deu.
    return made ?? (e.fromAgentId ? create(e.agentName) : puppets.get(CHIEF)!);
  };

  function event(e: DolfinhosEvent) {
    if (!alive) return;
    const chief = puppets.get(CHIEF)!;
    if (e.type === 'agent.active') {
      const p = puppetOf(e);
      byAgent.set(e.agentId, p);
      // Chamado antes de a lista de operadores chegar, ele nasceu com o id no lugar do nome.
      if (p.tag && p.name !== e.agentName) p.tag.firstChild!.textContent = p.name = e.agentName;
    } else if (e.type === 'tool.calling' || e.type === 'tool.approval_required') {
      const info: Call = { ...(e.kind ? { kind: e.kind } : {}), ...(e.target ? { target: e.target } : {}), args: e.args as Args };
      calls.set(e.toolCallId, info);
      const p = byAgent.get(e.agentId) ?? chief;
      // Passo interno (montar a equipe, propor o plano): o principal não fica em cima do último item que consultou.
      if (!e.kind && p.key === CHIEF && p.worked) run(p, () => leave(p));
      if (e.type === 'tool.approval_required') run(p, ask(p, info));
      else if (e.kind) run(p, start(p, info));
      else if (e.toolName === 'acionar_operador') call(String(info.args?.operador));
      else if (e.toolName === 'delegar_tarefa') create(String(info.args?.nome || 'Especialista'));
    } else if (e.type === 'tool.result') {
      const p = byAgent.get(e.agentId) ?? chief;
      const info = calls.get(e.toolCallId);
      const ok = e.status === 'success';
      if (e.toolName === 'concluir_tarefa' && ok) dismiss(p);
      else if (e.toolName === 'acionar_operador' && !ok) dismiss(puppets.get(`op:${info?.args?.operador}`));
      else if (e.toolName === 'delegar_tarefa' && !ok) dismiss(puppets.get(`new:${info?.args?.nome || 'Especialista'}`));
      else if (info) run(p, finish(p, info, e.status));
    }
  }

  spawn(CHIEF, '', '', 'blue', false);
  wake();
  addEventListener('resize', wake);
  addEventListener('scroll', wake, true);
  // Parado, o palco não desenha. O campo pode mudar de lugar sem evento nenhum: dados que chegam, barra de rolagem, menu que cresce.
  const watch = setInterval(() => {
    const chief = puppets.get(CHIEF)!;
    const home = atHome();
    if (!frame && Math.hypot(home.x - chief.at.x, home.y - chief.at.y) > 0.5) wake();
  }, 250);
  return {
    event,
    /** A conversa parou (fim, erro ou interrupção): todos voltam. */
    end() {
      for (const p of [...puppets.values()]) dismiss(p);
      byAgent.clear();
      calls.clear();
    },
    /** O campo mudou de lugar: se o principal está em casa, voa até lá. */
    settle() {
      const chief = puppets.get(CHIEF)!;
      const home = atHome();
      if (chief.busy || Math.hypot(home.x - chief.at.x, home.y - chief.at.y) <= 4) return;
      run(chief, async () => {
        await fly(chief, atHome);
        chief.wantShape = 0;
      });
    },
    close() {
      alive = false;
      cancelAnimationFrame(frame);
      clearInterval(watch);
      removeEventListener('resize', wake);
      removeEventListener('scroll', wake, true);
      for (const p of puppets.values()) if (p.load) p.load.original.style.opacity = p.load.opacity;
      low.remove();
      high.remove();
    },
  };
}
