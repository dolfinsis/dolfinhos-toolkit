import { createServer, type AddressInfo, type Server } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildMime, emailTools, parseAddress, sendSmtp } from '../src/index.js';

let server: Server;
let port: number;
let sessions: string[][] = [];

/** Servidor SMTP falso, sem criptografia, que grava os comandos. */
beforeAll(async () => {
  server = createServer((socket) => {
    const log: string[] = [];
    sessions.push(log);
    let data = false;
    let buffer = '';
    socket.write('220 falso ESMTP\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      let i: number;
      while ((i = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        log.push(line);
        if (data) {
          if (line === '.') {
            data = false;
            socket.write('250 2.0.0 aceito\r\n');
          }
          continue;
        }
        if (line.startsWith('EHLO')) socket.write('250-falso\r\n250-AUTH PLAIN LOGIN\r\n250 SIZE 1000000\r\n');
        else if (line.startsWith('AUTH PLAIN')) socket.write(line.endsWith(Buffer.from('\0ana\0certa').toString('base64')) ? '235 ok\r\n' : '535 senha errada\r\n');
        else if (line.startsWith('AUTH XOAUTH2')) {
          if (Buffer.from(line.split(' ')[2]!, 'base64').toString().includes('auth=Bearer bom')) socket.write('235 ok\r\n');
          else {
            socket.write('334 eyJzdGF0dXMiOiI0MDEifQ==\r\n');
            socket.once('data', () => socket.write('535 recusado\r\n'));
          }
        } else if (line.startsWith('MAIL FROM')) socket.write('250 ok\r\n');
        else if (line.startsWith('RCPT TO')) socket.write(line.includes('nao-existe') ? '550 sem caixa\r\n' : '250 ok\r\n');
        else if (line === 'DATA') {
          data = true;
          socket.write('354 manda\r\n');
        } else if (line === 'QUIT') socket.end('221 tchau\r\n');
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const smtp = () => ({ host: '127.0.0.1', port, user: 'ana', pass: 'certa', from: 'Atendimento Ágil <atendimento@empresa.com.br>', requireTLS: false });

describe('SMTP', () => {
  it('autentica, envia para todos e codifica assunto e corpo em UTF-8', async () => {
    sessions = [];
    const { messageId } = await sendSmtp(smtp(), { to: ['cliente@ex.com'], cc: ['gerente@ex.com'], subject: 'Sua 2ª via', text: 'Olá!\n.linha com ponto' });
    const log = sessions[0]!;
    expect(log).toContain('MAIL FROM:<atendimento@empresa.com.br>');
    expect(log).toContain('RCPT TO:<cliente@ex.com>');
    expect(log).toContain('RCPT TO:<gerente@ex.com>');
    expect(log).toContain(`Subject: =?UTF-8?B?${Buffer.from('Sua 2ª via').toString('base64')}?=`);
    expect(log).toContain(`Message-ID: ${messageId}`);
    const body = log.slice(log.indexOf('') + 1, log.indexOf('.')).join('');
    expect(Buffer.from(body, 'base64').toString()).toBe('Olá!\n.linha com ponto');
  });

  it('recusa sem criptografia quando ela é exigida, senha errada e destinatário inexistente', async () => {
    await expect(sendSmtp({ ...smtp(), requireTLS: true }, { to: ['a@ex.com'], subject: 'x', text: 'y' })).rejects.toThrow(/criptografada/);
    await expect(sendSmtp({ ...smtp(), pass: 'errada' }, { to: ['a@ex.com'], subject: 'x', text: 'y' })).rejects.toThrow(/login/);
    await expect(sendSmtp(smtp(), { to: ['nao-existe@ex.com'], subject: 'x', text: 'y' })).rejects.toThrow(/nao-existe/);
  });

  it('login com OAuth2 (XOAUTH2)', async () => {
    const oauth = { ...smtp(), pass: undefined, accessToken: 'bom' };
    expect((await sendSmtp(oauth, { to: ['a@ex.com'], subject: 'x', text: 'y' })).messageId).toMatch(/@empresa\.com\.br>$/);
    await expect(sendSmtp({ ...oauth, accessToken: 'ruim' }, { to: ['a@ex.com'], subject: 'x', text: 'y' })).rejects.toThrow(/OAuth2/);
  });

  it('não deixa injetar cabeçalhos', () => {
    expect(() => parseAddress('a@ex.com\r\nBcc: todos@ex.com')).toThrow();
    expect(() => buildMime('a@ex.com', { to: ['b@ex.com'], subject: 'oi\r\nBcc: x@ex.com', text: 't' })).toThrow();
    expect(parseAddress('"Ana Lima" <ana@ex.com>')).toEqual({ name: 'Ana Lima', address: 'ana@ex.com' });
  });

  it('ferramenta de envio: tipo send e regra de destino', async () => {
    const [tool] = emailTools({ smtp: smtp(), canSendTo: (to) => (to.every((a) => a.endsWith('@ex.com')) ? true : 'Só clientes cadastrados.') });
    expect(tool).toMatchObject({ name: 'email_enviar', kind: 'send' });
    const meta = { agentId: 'a', toolCallId: '1', screen: {} };
    await expect(tool!.execute({ para: ['x@outro.com'], assunto: 'a', texto: 'b' }, {}, meta)).rejects.toThrow('Só clientes cadastrados.');
    expect(await tool!.execute({ para: ['c@ex.com'], assunto: 'a', texto: 'b' }, {}, meta)).toMatchObject({ enviado: true, para: ['c@ex.com'] });
  });
});
