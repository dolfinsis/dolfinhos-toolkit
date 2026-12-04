/**
 * Agenda no formato cron de 5 campos (`minuto hora dia mês dia-da-semana`),
 * no fuso da empresa. Aceita `*`, números, listas (`1,15`), faixas (`1-5`) e
 * passos (`*\/15`, `8-18/2`). Domingo é 0 ou 7. Como no cron, quando dia do
 * mês e dia da semana são restritos, vale qualquer um dos dois.
 */
export const DEFAULT_TIME_ZONE = 'America/Sao_Paulo';

interface Parsed {
  minute: Set<number>;
  hour: Set<number>;
  day: Set<number>;
  month: Set<number>;
  weekday: Set<number>;
  anyDay: boolean;
  anyWeekday: boolean;
}

const FIELDS: Array<[name: string, min: number, max: number]> = [
  ['minuto', 0, 59],
  ['hora', 0, 23],
  ['dia', 1, 31],
  ['mês', 1, 12],
  ['dia da semana', 0, 7],
];

function field(text: string, [name, min, max]: [string, number, number]) {
  const values = new Set<number>();
  for (const part of text.split(',')) {
    const m = part.match(/^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/);
    if (!m) throw new Error(`Agenda inválida no campo ${name}: "${part}".`);
    const from = m[1] === '*' ? min : Number(m[2]);
    const to = m[1] === '*' ? max : m[3] !== undefined ? Number(m[3]) : m[4] !== undefined ? max : from;
    const step = m[4] !== undefined ? Number(m[4]) : 1;
    if (from < min || to > max || from > to || step < 1) throw new Error(`Agenda inválida no campo ${name}: "${part}" (de ${min} a ${max}).`);
    for (let v = from; v <= to; v += step) values.add(v);
  }
  return values;
}

export function parseCron(expression: string): Parsed {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error('A agenda precisa de 5 campos: minuto hora dia mês dia-da-semana.');
  const [minute, hour, day, month, weekday] = parts.map((p, i) => field(p, FIELDS[i]!));
  if (weekday!.has(7)) weekday!.add(0);
  return { minute: minute!, hour: hour!, day: day!, month: month!, weekday: weekday!, anyDay: parts[2] === '*', anyWeekday: parts[4] === '*' };
}

export function isValidTimeZone(timeZone: string) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

const formatters = new Map<string, Intl.DateTimeFormat>();
/** Hora de parede no fuso, como um Date em UTC (só os campos importam). */
function wallClock(date: Date, timeZone: string) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
    formatters.set(timeZone, f);
  }
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute));
}

/** Converte a hora de parede do fuso para o instante real (acerta a diferença duas vezes por causa do horário de verão). */
function fromWallClock(wall: number, timeZone: string) {
  let guess = wall - (wallClock(new Date(wall), timeZone) - wall);
  guess = wall - (wallClock(new Date(guess), timeZone) - guess);
  return new Date(guess);
}

const MINUTE = 60_000;

/** Próximo horário da agenda depois de `after` (nunca o próprio `after`). */
export function nextCronRun(expression: string, after: Date, timeZone = DEFAULT_TIME_ZONE): Date {
  const cron = parseCron(expression);
  if (!isValidTimeZone(timeZone)) throw new Error(`Fuso horário desconhecido: "${timeZone}".`);
  let t = wallClock(after, timeZone) + MINUTE;
  const limit = t + 5 * 366 * 24 * 60 * MINUTE;
  while (t < limit) {
    const d = new Date(t);
    if (!cron.month.has(d.getUTCMonth() + 1)) {
      t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
      continue;
    }
    const dayOk = cron.day.has(d.getUTCDate());
    const weekdayOk = cron.weekday.has(d.getUTCDay());
    const matchesDay = cron.anyDay && cron.anyWeekday ? true : cron.anyDay ? weekdayOk : cron.anyWeekday ? dayOk : dayOk || weekdayOk;
    if (!matchesDay) {
      t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
      continue;
    }
    if (!cron.hour.has(d.getUTCHours())) {
      t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours() + 1);
      continue;
    }
    if (!cron.minute.has(d.getUTCMinutes())) {
      t += MINUTE;
      continue;
    }
    const real = fromWallClock(t, timeZone);
    if (real.getTime() > after.getTime()) return real;
    t += MINUTE;
  }
  throw new Error('Esta agenda nunca acontece (ex.: 31 de fevereiro).');
}
