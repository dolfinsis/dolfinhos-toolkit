import { createServer, type AddressInfo, type Server } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodeWords, fetchUnread, parseEmail, replyToEmails } from '../src/index.js';

const plain = [
  'From: =?UTF-8?B?Sm/Do28gU2lsdmE=?= <Joao@Cliente.com>',
  'To: suporte@empresa.com',
  'Subject: =?ISO-8859-1?Q?Boleto_n=E3o_chegou?=',
  'Message-ID: <m1@cliente.com>',
  'Date: Thu, 04 Dec 2026 10:00:00 -0300',
  'Content-Type: text/plain; charset=utf-8',
  'Content-Transfer-Encoding: quoted-printable',
  '',
  'Ol=C3=A1, o boleto de dezembro n=C3=A3o chegou.',
  '',
].join('\r\n');

const multipart = [
  'From: noreply@sistema.com',
  'To: suporte@empresa.com',
  'Subject: Aviso',
  'Content-Type: multipart/mixed; boundary="xx"',
  '',
  '--xx',
  'Content-Type: multipart/alternative; boundary="yy"',
  '',
  '--yy',
  'Content-Type: text/html; charset=utf-8',
  'Content-Transfer-Encoding: base64',
  '',
  Buffer.from('<p>Seu pedido <b>saiu</b> para entrega</p>').toString('base64'),
  '--yy--',
  '--xx',
  'Content-Type: application/pdf',
  'Content-Disposition: attachment; filename="nota.pdf"',
  '',
  'JVBERi0=',
  '--xx--',
  '',
].join('\r\n');

let server: Server;
let port: number;
const log: string[] = [];
const seen = new Set<number>();

/** Servidor IMAP falso com duas mensagens não lidas. */
beforeAll(async () => {
  const messages: Record<number, string> = { 7: plain, 9: multipart };
  server = createServer((socket) => {
    socket.write('* OK IMAP falso pronto\r\n');
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      let i: number;
      while ((i = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        log.push(line);
        const [tag, ...rest] = line.split(' ');
        const cmd = rest.join(' ');
        if (cmd.startsWith('LOGIN')) socket.write(cmd === 'LOGIN "ana" "s\\"enha"' ? `${tag} OK logado\r\n` : `${tag} NO senha errada\r\n`);
        else if (cmd.startsWith('AUTHENTICATE XOAUTH2')) {
          const decoded = Buffer.from(cmd.split(' ')[2]!, 'base64').toString();
          socket.write(decoded.includes('auth=Bearer bom') ? `${tag} OK logado\r\n` : '+ eyJzdGF0dXMiOiI0MDAifQ==\r\n');
          if (!decoded.includes('auth=Bearer bom')) socket.once('data', () => socket.write(`${tag} NO token inválido\r\n`));
        } else if (cmd.startsWith('SELECT')) socket.write(`* 2 EXISTS\r\n${tag} OK selecionada\r\n`);
        else if (cmd === 'UID SEARCH UNSEEN') socket.write(`* SEARCH ${Object.keys(messages).filter((u) => !seen.has(Number(u))).join(' ')}\r\n${tag} OK\r\n`);
        else if (cmd.startsWith('UID FETCH')) {
          const uid = Number(cmd.split(' ')[2]);
          const raw = Buffer.from(messages[uid]!, 'utf8');
          socket.write(`* 1 FETCH (UID ${uid} BODY[] {${raw.length}}\r\n`);
          socket.write(raw);
          socket.write(`)\r\n${tag} OK\r\n`);
        } else if (cmd.startsWith('UID STORE')) {
          seen.add(Number(cmd.split(' ')[2]));
          socket.write(`${tag} OK\r\n`);
        } else if (cmd === 'LOGOUT') socket.end(`* BYE\r\n${tag} OK\r\n`);
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const imap = () => ({ host: '127.0.0.1', port, user: 'ana', pass: 's"enha', requireTLS: false });

describe('IMAP', () => {
  it('lê as não lidas: cabeçalhos codificados, quoted-printable, HTML dentro de multipart e anexo ignorado', async () => {
    const emails = await fetchUnread(imap());
    expect(emails).toHaveLength(2);
    expect(emails[0]).toMatchObject({
      uid: 7,
      from: { name: 'João Silva', address: 'joao@cliente.com' },
      subject: 'Boleto não chegou',
      text: 'Olá, o boleto de dezembro não chegou.',
      messageId: '<m1@cliente.com>',
      date: '2026-12-04T13:00:00.000Z',
    });
    expect(emails[1]!.text).toBe('Seu pedido saiu para entrega');
    expect(log.some((l) => l.includes('BODY.PEEK[]'))).toBe(true);
  });

  it('senha errada e token recusado viram erro, sem travar', async () => {
    await expect(fetchUnread({ ...imap(), pass: 'x' })).rejects.toThrow(/login/);
    await expect(fetchUnread({ ...imap(), pass: undefined, accessToken: 'ruim' })).rejects.toThrow(/login/);
    expect(await fetchUnread({ ...imap(), pass: undefined, accessToken: 'bom' })).toHaveLength(2);
  });

  it('exige TLS fora dos testes', async () => {
    await expect(fetchUnread({ host: 'imap.test', port: 143, user: 'a' })).rejects.toThrow(/993/);
  });

  it('decodeWords e parseEmail aguentam o básico', () => {
    expect(decodeWords('=?UTF-8?Q?Ol=C3=A1?= =?UTF-8?Q?_mundo?=')).toBe('Olá mundo');
    expect(parseEmail(Buffer.from('From: a@b.com\r\nSubject: oi\r\n\r\ncorpo')).text).toBe('corpo');
  });

  it('rodada da caixa: responde pelo bot, ignora resposta automática e marca como lida', async () => {
    seen.clear();
    const chats: any[] = [];
    const smtp = createServer((socket) => {
      socket.write('220 ok\r\n');
      let data = false;
      socket.on('data', (chunk) => {
        for (const line of chunk.toString().split('\r\n').filter(Boolean)) {
          if (data) {
            if (line === '.') {
              data = false;
              socket.write('250 ok\r\n');
            }
            continue;
          }
          if (line.startsWith('EHLO')) socket.write('250 ok\r\n');
          else if (line === 'DATA') {
            data = true;
            socket.write('354 manda\r\n');
          } else if (line === 'QUIT') socket.end('221 tchau\r\n');
          else socket.write('250 ok\r\n');
        }
      });
    });
    await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', r));
    const results = await replyToEmails({
      imap: imap(),
      smtp: { host: '127.0.0.1', port: (smtp.address() as AddressInfo).port, from: 'suporte@empresa.com', requireTLS: false },
      ctx: () => ({ tenantId: 't1' }),
      dolfinhos: {
        async chat(args) {
          chats.push(args);
          return { status: 'completed', text: 'Vou reenviar o boleto agora.' };
        },
      },
    });
    smtp.close();
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ replied: true, status: 'completed' });
    expect(chats[0]).toMatchObject({ sessionKey: 'email:joao@cliente.com:<m1@cliente.com>', meta: { canal: 'email', contato: 'João Silva' } });
    expect(chats[0].message).toContain('Assunto: Boleto não chegou');
    expect([...seen].sort()).toEqual([7, 9]);
  });
});
