import * as net from 'node:net';
import * as tls from 'node:tls';
import { redactSecrets } from '@dolfinhos/core';
import { assertPublicHost, htmlToText, publicLookup } from './web.js';

export interface ImapOptions {
  host: string;
  /** Padrão: 993 (TLS direto). */
  port?: number;
  user: string;
  /** Senha (ou senha de app). */
  pass?: string;
  /** Token OAuth2 (Gmail, Microsoft 365): entra por XOAUTH2 no lugar da senha. */
  accessToken?: string;
  /** Padrão: `INBOX`. */
  mailbox?: string;
  /** Exige TLS (padrão: sim). Desligue só para um servidor local de testes. */
  requireTLS?: boolean;
  /** Padrão: 20 s. */
  timeoutMs?: number;
  /** Recusa servidor na rede interna (para hosts digitados pela empresa). Padrão: não. */
  publicOnly?: boolean;
}

export interface InboundEmail {
  uid: number;
  messageId?: string;
  from: { name?: string; address: string };
  to: string[];
  subject: string;
  /** Texto da mensagem (do HTML quando não há texto puro). */
  text: string;
  date?: string;
  inReplyTo?: string;
}

type Reply = { tag: string; status: string; text: string; untagged: Array<{ line: string; literals: Buffer[] }> };

/** Conversa IMAP com literais (`{n}` seguido de n bytes), que é como as mensagens chegam. */
function imapSession(socket: net.Socket) {
  let buffer = Buffer.alloc(0);
  let current: { line: string; literals: Buffer[] } | null = null;
  let need = 0;
  let untagged: Reply['untagged'] = [];
  const waiting = new Map<string, { resolve: (r: Reply) => void; reject: (e: Error) => void }>();
  let greeting: ((line: string) => void) | null = null;
  let failure: Error | null = null;

  const onLine = (full: { line: string; literals: Buffer[] }) => {
    if (greeting) {
      const g = greeting;
      greeting = null;
      return g(full.line);
    }
    const tagged = full.line.match(/^(A\d+) (OK|NO|BAD)\b ?(.*)$/);
    if (tagged) {
      const w = waiting.get(tagged[1]!);
      waiting.delete(tagged[1]!);
      const reply = { tag: tagged[1]!, status: tagged[2]!, text: tagged[3] ?? '', untagged };
      untagged = [];
      w?.resolve(reply);
    } else if (full.line.startsWith('+')) {
      // Pedido de continuação (ex.: XOAUTH2 recusado manda o motivo e espera): responde vazio para o servidor encerrar o comando.
      socket.write('\r\n');
    } else untagged.push(full);
  };

  socket.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (need > 0) {
        if (buffer.length < need) return;
        current!.literals.push(buffer.subarray(0, need));
        buffer = buffer.subarray(need);
        need = 0;
        continue;
      }
      const end = buffer.indexOf('\r\n');
      if (end < 0) return;
      const line = buffer.subarray(0, end).toString('utf8');
      buffer = buffer.subarray(end + 2);
      current ??= { line: '', literals: [] };
      current.line += line;
      const literal = line.match(/\{(\d+)\}$/);
      if (literal) {
        need = Number(literal[1]);
        continue;
      }
      const done = current;
      current = null;
      onLine(done);
    }
  });
  const fail = (e: Error) => {
    failure = e;
    for (const w of waiting.values()) w.reject(e);
    waiting.clear();
  };
  socket.on('error', fail);
  socket.on('close', () => fail(failure ?? new Error('O servidor de e-mail fechou a conexão.')));

  let n = 0;
  return {
    greeting: () => new Promise<string>((resolve) => (greeting = resolve)),
    command(text: string): Promise<Reply> {
      if (failure) return Promise.reject(failure);
      const tag = `A${++n}`;
      return new Promise((resolve, reject) => {
        waiting.set(tag, { resolve, reject });
        socket.write(`${tag} ${text}\r\n`);
      });
    },
  };
}

const quote = (value: string) => {
  if (/[\r\n\0]/.test(value)) throw new Error('Usuário ou senha com caracteres inválidos.');
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
};

/** Decodifica palavras MIME (`=?UTF-8?B?...?=` e `=?ISO-8859-1?Q?...?=`) dos cabeçalhos. */
export function decodeWords(value: string) {
  return value.replace(/(=\?[^?]+\?[bBqQ]\?[^?]*\?=)\s+(?==\?)/g, '$1').replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (_, charset: string, enc: string, data: string) => {
    const bytes = enc.toUpperCase() === 'B' ? Buffer.from(data, 'base64') : quotedPrintable(data.replace(/_/g, ' '));
    return decodeBytes(bytes, charset);
  });
}

function quotedPrintable(text: string) {
  const clean = text.replace(/=\r?\n/g, '');
  const out: number[] = [];
  for (let i = 0; i < clean.length; i++) {
    if (clean[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(clean.slice(i + 1, i + 3))) {
      out.push(parseInt(clean.slice(i + 1, i + 3), 16));
      i += 2;
    } else out.push(...Buffer.from(clean[i]!, 'latin1'));
  }
  return Buffer.from(out);
}

function decodeBytes(bytes: Buffer, charset = 'utf-8') {
  try {
    return new TextDecoder(charset.trim().toLowerCase()).decode(bytes);
  } catch {
    return bytes.toString('utf8');
  }
}

function splitHeaders(raw: Buffer) {
  const text = raw.toString('latin1');
  const end = text.search(/\r?\n\r?\n/);
  const head = end < 0 ? text : text.slice(0, end);
  const bodyStart = end < 0 ? raw.length : end + (text.slice(end).startsWith('\r\n\r\n') ? 4 : 2);
  const headers = new Map<string, string>();
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) {
      const name = line.slice(0, i).trim().toLowerCase();
      if (!headers.has(name)) headers.set(name, Buffer.from(line.slice(i + 1).trim(), 'latin1').toString('utf8'));
    }
  }
  return { headers, body: raw.subarray(bodyStart) };
}

const param = (value: string | undefined, name: string) => value?.match(new RegExp(`${name}\\s*=\\s*"?([^";]+)"?`, 'i'))?.[1];

/** Texto de uma parte MIME (procura `text/plain`; usa `text/html` se for o que há). */
function partText(raw: Buffer, depth = 0): { plain?: string; html?: string } {
  const { headers, body } = splitHeaders(raw);
  const type = (headers.get('content-type') ?? 'text/plain').toLowerCase();
  if (type.startsWith('multipart/') && depth < 5) {
    const boundary = param(headers.get('content-type'), 'boundary');
    if (!boundary) return {};
    const parts = body.toString('latin1').split(`--${boundary}`).slice(1, -1);
    const found: { plain?: string; html?: string } = {};
    for (const part of parts) {
      const got = partText(Buffer.from(part.replace(/^\r?\n/, ''), 'latin1'), depth + 1);
      found.plain ??= got.plain;
      found.html ??= got.html;
    }
    return found;
  }
  if (/attachment/i.test(headers.get('content-disposition') ?? '')) return {};
  const encoding = (headers.get('content-transfer-encoding') ?? '').toLowerCase();
  const bytes = encoding === 'base64' ? Buffer.from(body.toString('latin1').replace(/\s+/g, ''), 'base64') : encoding === 'quoted-printable' ? quotedPrintable(body.toString('latin1')) : body;
  const text = decodeBytes(bytes, param(type, 'charset') ?? 'utf-8');
  if (type.startsWith('text/plain')) return { plain: text };
  if (type.startsWith('text/html')) return { html: text };
  return {};
}

const parseFrom = (value: string) => {
  const decoded = decodeWords(value);
  const m = decoded.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>/);
  return m ? { ...(m[1]!.trim() ? { name: m[1]!.trim() } : {}), address: m[2]!.trim().toLowerCase() } : { address: decoded.trim().toLowerCase() };
};

/** Lê uma mensagem RFC 822 crua. */
export function parseEmail(raw: Buffer, uid = 0): InboundEmail {
  const { headers } = splitHeaders(raw);
  const { plain, html } = partText(raw);
  const date = headers.get('date');
  const parsedDate = date ? new Date(date) : null;
  return {
    uid,
    ...(headers.get('message-id') ? { messageId: headers.get('message-id')! } : {}),
    from: parseFrom(headers.get('from') ?? ''),
    to: (headers.get('to') ?? '')
      .split(',')
      .map((a) => parseFrom(a).address)
      .filter(Boolean),
    subject: decodeWords(headers.get('subject') ?? ''),
    text: (plain ?? (html ? htmlToText(html).text : '')).trim(),
    ...(parsedDate && !Number.isNaN(parsedDate.getTime()) ? { date: parsedDate.toISOString() } : {}),
    ...(headers.get('in-reply-to') ? { inReplyTo: headers.get('in-reply-to')! } : {}),
  };
}

/**
 * Busca as mensagens não lidas da caixa. Com `markSeen`, marca como lidas
 * as que foram entregues (para não processar duas vezes).
 */
export async function fetchUnread(options: ImapOptions, settings: { limit?: number; markSeen?: boolean } = {}): Promise<InboundEmail[]> {
  const port = options.port ?? 993;
  const requireTLS = options.requireTLS !== false;
  if (requireTLS && port !== 993) throw new Error('Use a porta 993 (IMAP com TLS).');
  if (options.publicOnly) await assertPublicHost(options.host);
  const lookup = options.publicOnly ? { lookup: publicLookup as any } : {};
  const socket: net.Socket = requireTLS ? tls.connect({ host: options.host, port, servername: options.host, ...lookup }) : net.connect({ host: options.host, port, ...lookup });
  socket.setTimeout(options.timeoutMs ?? 20_000, () => socket.destroy(new Error('O servidor de e-mail demorou demais para responder.')));
  const imap = imapSession(socket);
  const ok = async (text: string, what: string) => {
    const reply = await imap.command(text);
    if (reply.status !== 'OK') throw new Error(redactSecrets(`IMAP recusou ${what}: ${reply.text.slice(0, 200)}`));
    return reply;
  };
  try {
    const hello = await imap.greeting();
    if (!/^\* (OK|PREAUTH)/.test(hello)) throw new Error('O servidor de e-mail recusou a conexão.');
    if (options.accessToken) await ok(`AUTHENTICATE XOAUTH2 ${Buffer.from(`user=${options.user}\u0001auth=Bearer ${options.accessToken}\u0001\u0001`).toString('base64')}`, 'o login');
    else await ok(`LOGIN ${quote(options.user)} ${quote(options.pass ?? '')}`, 'o login');
    await ok(`SELECT ${quote(options.mailbox ?? 'INBOX')}`, 'a caixa');
    const search = await ok('UID SEARCH UNSEEN', 'a busca');
    const uids = search.untagged
      .flatMap((u) => (u.line.startsWith('* SEARCH') ? u.line.slice(8).trim().split(/\s+/) : []))
      .map(Number)
      .filter((n) => n > 0)
      .slice(0, settings.limit ?? 20);
    const emails: InboundEmail[] = [];
    for (const uid of uids) {
      const reply = await ok(`UID FETCH ${uid} (BODY.PEEK[])`, 'a mensagem');
      const raw = reply.untagged.find((u) => u.literals.length)?.literals[0];
      if (raw) emails.push(parseEmail(raw, uid));
      if (settings.markSeen) await ok(`UID STORE ${uid} +FLAGS (\\Seen)`, 'marcar como lida');
    }
    await imap.command('LOGOUT').catch(() => undefined);
    return emails;
  } finally {
    socket.destroy();
  }
}
