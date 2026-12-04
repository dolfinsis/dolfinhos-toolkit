import { randomUUID } from 'node:crypto';
import * as net from 'node:net';
import * as tls from 'node:tls';
import { defineTool, redactSecrets, type DolfinhosTool, type ServerContext } from '@dolfinhos/core';
import { z } from 'zod';

export interface SmtpOptions {
  host: string;
  /** Padrão: 587 (STARTTLS). Com 465 a conexão já começa criptografada. */
  port?: number;
  user?: string;
  pass?: string;
  /** Remetente: `"Atendimento <atendimento@empresa.com>"` ou só o endereço. */
  from: string;
  /** Exige criptografia (padrão: sim). Desligue só para um relay local de testes. */
  requireTLS?: boolean;
  /** Padrão: 20 s. */
  timeoutMs?: number;
  /** Nome que o servidor vê no EHLO. Padrão: `dolfinhos.local`. */
  clientName?: string;
}

export interface EmailMessage {
  to: string[];
  cc?: string[];
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
  /** `Message-ID` da mensagem que esta responde (mantém a conversa no mesmo fio). */
  inReplyTo?: string;
}

const ADDRESS = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/;

/** Separa `"Nome" <email>`; recusa quebras de linha (que injetariam cabeçalhos). */
export function parseAddress(value: string) {
  if (/[\r\n]/.test(value)) throw new Error('Endereço de e-mail inválido.');
  const match = value.trim().match(/^(?:"?([^"<]*?)"?\s*)?<([^>]+)>$/);
  const address = (match ? match[2]! : value).trim();
  if (!ADDRESS.test(address)) throw new Error(`Endereço de e-mail inválido: ${address}`);
  return { name: match?.[1]?.trim() || undefined, address };
}

const encodeWord = (text: string) => (/^[\x20-\x7e]*$/.test(text) ? text : `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`);
const formatAddress = ({ name, address }: { name?: string; address: string }) => (name ? `${encodeWord(name.replace(/"/g, "'"))} <${address}>` : address);
const base64Lines = (text: string) => Buffer.from(text, 'utf8').toString('base64').replace(/.{1,76}/g, '$&\r\n');

/** A mensagem no formato MIME, pronta para o comando DATA. */
export function buildMime(from: string, message: EmailMessage, domain = 'dolfinhos.local') {
  if (/[\r\n]/.test(message.subject) || (message.inReplyTo && /[\r\n]/.test(message.inReplyTo))) throw new Error('Assunto inválido.');
  const sender = parseAddress(from);
  const headers = [
    `From: ${formatAddress(sender)}`,
    `To: ${message.to.map((a) => formatAddress(parseAddress(a))).join(', ')}`,
    ...(message.cc?.length ? [`Cc: ${message.cc.map((a) => formatAddress(parseAddress(a))).join(', ')}`] : []),
    ...(message.replyTo ? [`Reply-To: ${formatAddress(parseAddress(message.replyTo))}`] : []),
    `Subject: ${encodeWord(message.subject)}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${randomUUID()}@${sender.address.split('@')[1] ?? domain}>`,
    ...(message.inReplyTo ? [`In-Reply-To: ${message.inReplyTo}`, `References: ${message.inReplyTo}`] : []),
    'MIME-Version: 1.0',
  ];
  if (!message.html) return [...headers, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', base64Lines(message.text)].join('\r\n');
  const boundary = `dlf-${randomUUID()}`;
  return [
    ...headers,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(message.text),
    `--${boundary}`,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(message.html),
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

/** Lê respostas SMTP (inclusive as de várias linhas: `250-...` até `250 ...`). */
function replies(socket: net.Socket) {
  let buffer = '';
  let lines: string[] = [];
  const ready: Array<{ code: number; lines: string[] }> = [];
  const waiting: Array<{ resolve: (r: { code: number; lines: string[] }) => void; reject: (e: Error) => void }> = [];
  let failure: Error | null = null;
  const onData = (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    let i: number;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i).replace(/\r$/, '');
      buffer = buffer.slice(i + 1);
      lines.push(line);
      if (/^\d{3}(?: |$)/.test(line)) {
        const reply = { code: Number(line.slice(0, 3)), lines };
        lines = [];
        const next = waiting.shift();
        if (next) next.resolve(reply);
        else ready.push(reply);
      }
    }
  };
  const onError = (e: Error) => {
    failure = e;
    for (const w of waiting.splice(0)) w.reject(e);
  };
  socket.on('data', onData);
  socket.on('error', onError);
  socket.on('close', () => onError(failure ?? new Error('O servidor de e-mail fechou a conexão.')));
  return {
    next: () =>
      ready.length ? Promise.resolve(ready.shift()!) : failure ? Promise.reject(failure) : new Promise<{ code: number; lines: string[] }>((resolve, reject) => waiting.push({ resolve, reject })),
    detach: () => {
      socket.off('data', onData);
      socket.off('error', onError);
    },
  };
}

/** Envia um e-mail por SMTP. Devolve o `Message-ID` gerado. */
export async function sendSmtp(options: SmtpOptions, message: EmailMessage): Promise<{ messageId: string }> {
  const port = options.port ?? 587;
  const requireTLS = options.requireTLS !== false;
  const recipients = [...message.to, ...(message.cc ?? [])].map((a) => parseAddress(a).address);
  if (!recipients.length) throw new Error('Informe pelo menos um destinatário.');
  const data = buildMime(options.from, message);
  const messageId = data.match(/^Message-ID: (.+)$/m)![1]!;

  let socket: net.Socket = port === 465 ? tls.connect({ host: options.host, port, servername: options.host }) : net.connect({ host: options.host, port });
  socket.setTimeout(options.timeoutMs ?? 20_000, () => socket.destroy(new Error('O servidor de e-mail demorou demais para responder.')));
  let reader = replies(socket);
  const expect = async (codes: number[], what: string) => {
    const reply = await reader.next();
    if (!codes.includes(reply.code)) throw new Error(redactSecrets(`SMTP recusou ${what}: ${reply.lines.join(' ').slice(0, 300)}`));
    return reply;
  };
  const send = (line: string) => socket.write(`${line}\r\n`);

  try {
    await expect([220], 'a conexão');
    const name = options.clientName ?? 'dolfinhos.local';
    send(`EHLO ${name}`);
    let ehlo = await expect([250], 'o EHLO');
    const secure = () => socket instanceof tls.TLSSocket;
    if (!secure() && ehlo.lines.some((l) => /STARTTLS/i.test(l))) {
      send('STARTTLS');
      await expect([220], 'o STARTTLS');
      reader.detach();
      const plain = socket;
      socket = await new Promise<tls.TLSSocket>((resolve, reject) => {
        const upgraded = tls.connect({ socket: plain, servername: options.host }, () => resolve(upgraded));
        upgraded.once('error', reject);
      });
      reader = replies(socket);
      send(`EHLO ${name}`);
      ehlo = await expect([250], 'o EHLO');
    }
    if (requireTLS && !secure()) throw new Error('O servidor de e-mail não oferece conexão criptografada (STARTTLS).');
    if (options.user) {
      const auth = ehlo.lines.join(' ').toUpperCase();
      if (auth.includes('PLAIN') || !auth.includes('LOGIN')) {
        send(`AUTH PLAIN ${Buffer.from(`\u0000${options.user}\u0000${options.pass ?? ''}`).toString('base64')}`);
        await expect([235], 'o login');
      } else {
        send('AUTH LOGIN');
        await expect([334], 'o login');
        send(Buffer.from(options.user).toString('base64'));
        await expect([334], 'o login');
        send(Buffer.from(options.pass ?? '').toString('base64'));
        await expect([235], 'o login');
      }
    }
    send(`MAIL FROM:<${parseAddress(options.from).address}>`);
    await expect([250], 'o remetente');
    for (const to of recipients) {
      send(`RCPT TO:<${to}>`);
      await expect([250, 251], `o destinatário ${to}`);
    }
    send('DATA');
    await expect([354], 'o envio');
    // Linhas que começam com ponto ganham outro ponto (o ponto sozinho encerra a mensagem).
    socket.write(`${data.replace(/\r\n\./g, '\r\n..')}\r\n.\r\n`);
    await expect([250], 'a mensagem');
    send('QUIT');
    return { messageId };
  } finally {
    socket.end();
    socket.destroy();
  }
}

export interface EmailToolsOptions<TCtx extends object> {
  /** Conta SMTP; ou uma por empresa (com a senha do cofre de credenciais). */
  smtp: SmtpOptions | ((ctx: TCtx) => SmtpOptions | Promise<SmtpOptions>);
  /** Padrão: `email_enviar`. */
  name?: string;
  /** Padrão: `['email']`. */
  tags?: string[];
  /** Recusa destinos (ex.: só domínios de clientes). Devolva a mensagem para o operador, ou `true`. */
  canSendTo?: (addresses: string[], ctx: TCtx) => true | string | Promise<true | string>;
}

/** Ferramenta de envio de e-mail para os operadores. Tipo `send`: as regras padrão pedem aprovação. */
export function emailTools<TCtx extends object = ServerContext>(options: EmailToolsOptions<TCtx>): DolfinhosTool<TCtx>[] {
  const list = z.array(z.string().max(320)).max(20);
  return [
    defineTool({
      name: options.name ?? 'email_enviar',
      title: 'Enviar e-mail',
      description: 'Envia um e-mail de texto. Use para responder clientes, fornecedores ou a equipe.',
      kind: 'send',
      risk: 'medium',
      entity: 'contact',
      tags: options.tags ?? ['email'],
      parameters: z.object({
        para: list.min(1).describe('Endereços dos destinatários'),
        copia: list.optional(),
        assunto: z.string().min(1).max(200),
        texto: z.string().min(1).max(20_000),
        responder_a: z.string().max(998).optional().describe('Message-ID do e-mail que esta mensagem responde'),
      }),
      approvalSummary: ({ para, assunto }) => `Enviar e-mail para ${para.join(', ')}: "${assunto}"`,
      async execute({ para, copia, assunto, texto, responder_a }, ctx: TCtx) {
        const addresses = [...para, ...(copia ?? [])].map((a) => parseAddress(a).address);
        const allowed = options.canSendTo ? await options.canSendTo(addresses, ctx) : true;
        if (allowed !== true) throw new Error(allowed);
        const smtp = typeof options.smtp === 'function' ? await options.smtp(ctx) : options.smtp;
        const sent = await sendSmtp(smtp, { to: para, ...(copia ? { cc: copia } : {}), subject: assunto, text: texto, ...(responder_a ? { inReplyTo: responder_a } : {}) });
        return { enviado: true, para: addresses, messageId: sent.messageId };
      },
    }),
  ];
}
