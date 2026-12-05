import { defineConnector, redactSecrets, type ConnectorDefinition, type InboundMessage, type ServerContext } from '@dolfinhos/core';
import { AUTOMATIC_SENDER, emailTools, parseAddress, sendSmtp, verifySmtp, type SmtpOptions } from './email.js';
import { fetchUnread, type ImapOptions } from './imap.js';
import { assertPublicHost, braveSearch, tavilySearch, webTools, type SearchProvider } from './web.js';
import { evolution, messagingTools, whatsappCloud, type ChannelMessage } from './whatsapp.js';

/**
 * Conectores prontos para a empresa ligar no Studio: escolhe, cola a
 * credencial, testa e liga. Passe ao `createDolfinhos({ connectors })` e as
 * ações ao `createOrchestrator` com `connectorTools(connectors, store)`.
 */
export interface ConnectorOptions {
  fetch?: typeof fetch;
}

/** Conversas individuais com texto (grupos e mensagens sem texto ficam de fora). */
const toInbound = (messages: ChannelMessage[]): InboundMessage[] =>
  messages.filter((m) => !m.isGroup && m.text.trim()).map((m) => ({ id: m.id, from: m.from, text: m.text, ...(m.contactName ? { contactName: m.contactName } : {}) }));

const failure = (error: unknown) => redactSecrets(error instanceof Error ? error.message : String(error));

/** WhatsApp pela API oficial da Meta (Cloud API). */
export function whatsappCloudConnector<TCtx extends object = ServerContext>(options: ConnectorOptions = {}): ConnectorDefinition<TCtx> {
  const f = options.fetch ?? fetch;
  const adapter = (v: Record<string, string>) =>
    whatsappCloud({ phoneNumberId: v.phoneNumberId!, accessToken: v.accessToken!, ...(v.appSecret ? { appSecret: v.appSecret } : {}), ...(v.verifyToken ? { verifyToken: v.verifyToken } : {}), fetch: f });
  return defineConnector<TCtx>({
    id: 'whatsapp-cloud',
    label: 'WhatsApp (API oficial da Meta)',
    description: 'Os operadores enviam mensagens pelo número da empresa na API oficial do WhatsApp.',
    helpUrl: 'https://developers.facebook.com/docs/whatsapp/cloud-api/get-started',
    fields: [
      { name: 'phoneNumberId', label: 'Id do número (Phone Number ID)', placeholder: '123456789012345', help: 'No painel da Meta, em WhatsApp › Configuração da API.' },
      { name: 'accessToken', label: 'Token de acesso', secret: true, help: 'De preferência o token permanente de um usuário de sistema.' },
      { name: 'appSecret', label: 'Chave secreta do app (para receber)', secret: true, optional: true, help: 'Em Configurações do app › Básico. Sem ela, os operadores só enviam.' },
    ],
    async test(v) {
      if (!/^\d{5,30}$/.test(v.phoneNumberId ?? '')) return 'O id do número tem só dígitos.';
      try {
        const res = await f(`https://graph.facebook.com/v23.0/${encodeURIComponent(v.phoneNumberId!)}?fields=display_phone_number`, { headers: { authorization: `Bearer ${v.accessToken}` } });
        if (res.status === 401 || res.status === 403) return 'A Meta recusou o token. Gere outro e cole de novo.';
        if (res.status === 400 || res.status === 404) return 'A Meta não achou este número com este token. Confira o id do número.';
        if (!res.ok) return `A Meta respondeu ${res.status}. Tente de novo em alguns minutos.`;
        return true;
      } catch (error) {
        return `Não consegui falar com a Meta: ${failure(error)}`;
      }
    },
    tools: (values) => messagingTools<TCtx>({ adapter: async (ctx) => adapter(await values(ctx)) }),
    inbound: {
      channel: 'whatsapp',
      generated: ['verifyToken'],
      active: (v) => !!v.appSecret,
      steps: (v) => [
        { label: 'URL de retorno (Callback URL)', value: '{url}' },
        { label: 'Token de verificação (Verify token)', value: v.verifyToken ?? '' },
        { label: 'Campo do webhook para assinar', value: 'messages' },
      ],
      webhook(request, v) {
        const a = adapter(v);
        if (request.method === 'GET') {
          const challenge = a.challenge(request.query);
          return challenge ? { status: 200, body: challenge, messages: [] } : { status: 403, messages: [] };
        }
        if (!a.verify({ ...(request.rawBody !== undefined ? { rawBody: request.rawBody } : {}), headers: request.headers })) return { status: 401, messages: [] };
        return { status: 200, messages: toInbound(a.parse(request.body)) };
      },
      reply: async (v, message, text) => void (await adapter(v).sendText(message.from, text)),
    },
  });
}

/** Só https, fora da rede interna e sem seguir redirecionamento: o endereço foi a empresa que digitou. */
const publicFetch =
  (f: typeof fetch): typeof fetch =>
  async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.protocol !== 'https:') throw new Error('Use um endereço https.');
    await assertPublicHost(url.hostname);
    return f(input, { ...init, redirect: 'error' });
  };

/** WhatsApp por uma Evolution API (v2) da própria empresa. */
export function evolutionConnector<TCtx extends object = ServerContext>(options: ConnectorOptions = {}): ConnectorDefinition<TCtx> {
  const f = publicFetch(options.fetch ?? fetch);
  const adapter = (v: Record<string, string>) => evolution({ baseUrl: v.baseUrl!, instance: v.instance!, apiKey: v.apiKey!, ...(v.webhookToken ? { webhookToken: v.webhookToken } : {}), fetch: f });
  return defineConnector<TCtx>({
    id: 'whatsapp-evolution',
    label: 'WhatsApp (Evolution API)',
    description: 'Os operadores enviam mensagens por uma instância da Evolution API que a empresa já usa.',
    helpUrl: 'https://doc.evolution-api.com',
    fields: [
      { name: 'baseUrl', label: 'Endereço da Evolution API', placeholder: 'https://evo.suaempresa.com.br' },
      { name: 'instance', label: 'Nome da instância' },
      { name: 'apiKey', label: 'Chave da API', secret: true, help: 'A chave global ou a da instância.' },
    ],
    async test(v) {
      try {
        const base = v.baseUrl!.replace(/\/+$/, '');
        const res = await f(`${base}/instance/connectionState/${encodeURIComponent(v.instance!)}`, { headers: { apikey: v.apiKey! } });
        if (res.status === 401 || res.status === 403) return 'A Evolution recusou a chave. Confira a chave da API.';
        if (res.status === 404) return 'A Evolution não achou esta instância. Confira o nome.';
        if (!res.ok) return `A Evolution respondeu ${res.status}.`;
        const state = ((await res.json().catch(() => ({}))) as { instance?: { state?: string } }).instance?.state;
        if (state && state !== 'open') return `A instância existe, mas o WhatsApp não está conectado (estado: ${state}). Leia o QR code no painel da Evolution.`;
        return true;
      } catch (error) {
        return `Não consegui falar com a Evolution: ${failure(error)}`;
      }
    },
    tools: (values) =>
      messagingTools<TCtx>({
        name: 'whatsapp_enviar_evolution',
        adapter: async (ctx) => adapter(await values(ctx)),
      }),
    inbound: {
      channel: 'whatsapp',
      generated: ['webhookToken'],
      steps: (v) => [
        { label: 'URL do webhook', value: `{url}?token=${v.webhookToken ?? ''}` },
        { label: 'Evento', value: 'MESSAGES_UPSERT' },
      ],
      webhook(request, v) {
        const a = adapter(v);
        if (request.method !== 'POST' || !a.verify(request)) return { status: 401, messages: [] };
        return { status: 200, messages: toInbound(a.parse(request.body)) };
      },
      reply: async (v, message, text) => void (await adapter(v).sendText(message.from, text)),
    },
  });
}

/** E-mail por SMTP (a conta de envio da empresa). */
export function smtpConnector<TCtx extends object = ServerContext>(): ConnectorDefinition<TCtx> {
  const smtp = (v: Record<string, string>): SmtpOptions => ({
    host: v.host!,
    port: v.port ? Number(v.port) : 587,
    ...(v.user ? { user: v.user } : {}),
    ...(v.pass ? { pass: v.pass } : {}),
    from: v.from!,
    publicOnly: true,
  });
  const imap = (v: Record<string, string>): ImapOptions => ({
    host: v.imapHost!,
    port: v.imapPort ? Number(v.imapPort) : 993,
    user: v.user ?? '',
    ...(v.pass ? { pass: v.pass } : {}),
    publicOnly: true,
  });
  return defineConnector<TCtx>({
    id: 'email-smtp',
    label: 'E-mail',
    description: 'Os operadores enviam e-mails pela conta da empresa e, com o IMAP preenchido, respondem aos que chegam. Sempre com criptografia.',
    fields: [
      { name: 'host', label: 'Servidor SMTP', placeholder: 'smtp.suaempresa.com.br' },
      { name: 'port', label: 'Porta', optional: true, placeholder: '587', help: '587 (STARTTLS) ou 465 (SSL).' },
      { name: 'user', label: 'Usuário', optional: true, placeholder: 'atendimento@suaempresa.com.br' },
      { name: 'pass', label: 'Senha', secret: true, optional: true, help: 'No Gmail e no Microsoft 365, use uma senha de app.' },
      { name: 'from', label: 'Remetente', placeholder: 'Atendimento <atendimento@suaempresa.com.br>' },
      { name: 'imapHost', label: 'Servidor IMAP (para receber)', optional: true, placeholder: 'imap.suaempresa.com.br', help: 'Com ele, a caixa de entrada é lida a cada minuto. Usa o mesmo usuário e senha.' },
      { name: 'imapPort', label: 'Porta IMAP', optional: true, placeholder: '993' },
    ],
    async test(v) {
      if (v.port && !/^\d{1,5}$/.test(v.port)) return 'A porta é um número (ex.: 587).';
      try {
        parseAddress(v.from!);
      } catch {
        return 'O remetente precisa ser um e-mail (ex.: Atendimento <atendimento@empresa.com.br>).';
      }
      if (v.imapHost && !v.user) return 'Para receber, preencha o usuário (o mesmo da caixa de entrada).';
      if (v.imapPort && !/^\d{1,5}$/.test(v.imapPort)) return 'A porta IMAP é um número (ex.: 993).';
      try {
        await verifySmtp(smtp(v));
      } catch (error) {
        return failure(error);
      }
      if (!v.imapHost) return true;
      try {
        // Entra, abre a caixa e sai, sem ler nem marcar nada.
        await fetchUnread(imap(v), { limit: 0 });
        return true;
      } catch (error) {
        return `O envio funcionou, mas a leitura não: ${failure(error)}`;
      }
    },
    tools: (values) => emailTools<TCtx>({ smtp: async (ctx) => smtp(await values(ctx)) }),
    inbound: {
      channel: 'email',
      conversation: 'message',
      active: (v) => !!v.imapHost,
      steps: (v) => [{ label: 'Caixa lida a cada minuto', value: `${v.user} em ${v.imapHost}` }],
      async poll(v) {
        const emails = await fetchUnread(imap(v), { limit: 20, markSeen: true });
        return emails
          .filter((e) => e.text && !AUTOMATIC_SENDER.test(e.from.address.split('@')[0] ?? ''))
          .map((e) => ({
            id: e.messageId ?? `uid-${e.uid}`,
            from: e.from.address,
            ...(e.from.name ? { contactName: e.from.name } : {}),
            text: `Assunto: ${e.subject}\n\n${e.text}`,
            meta: { subject: e.subject, ...(e.messageId ? { messageId: e.messageId } : {}) },
          }));
      },
      async reply(v, message, text) {
        const subject = message.meta?.subject ?? '';
        await sendSmtp(smtp(v), {
          to: [message.from],
          subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`,
          text,
          ...(message.meta?.messageId ? { inReplyTo: message.meta.messageId } : {}),
        });
      },
    },
  });
}

/** Busca na internet com a chave da empresa (Brave ou Tavily). */
export function webSearchConnector<TCtx extends object = ServerContext>(options: ConnectorOptions = {}): ConnectorDefinition<TCtx> {
  const provider = (v: Record<string, string>): SearchProvider =>
    v.provider === 'tavily' ? tavilySearch({ apiKey: v.apiKey!, ...(options.fetch ? { fetch: options.fetch } : {}) }) : braveSearch({ apiKey: v.apiKey!, ...(options.fetch ? { fetch: options.fetch } : {}) });
  return defineConnector<TCtx>({
    id: 'busca-internet',
    label: 'Busca na internet',
    description: 'Os operadores pesquisam na internet com a conta de busca da empresa.',
    fields: [
      { name: 'provider', label: 'Provedor', options: [{ value: 'brave', label: 'Brave Search' }, { value: 'tavily', label: 'Tavily' }] },
      { name: 'apiKey', label: 'Chave da API', secret: true },
    ],
    async test(v) {
      try {
        await provider(v).search('Dolfinhos', { limit: 1 });
        return true;
      } catch (error) {
        const message = failure(error);
        return /\b(401|403)\b/.test(message) ? 'O provedor recusou a chave. Confira e cole de novo.' : `A busca não funcionou: ${message}`;
      }
    },
    tools: (values) => webTools<TCtx>({ search: async (ctx) => provider(await values(ctx)) }).filter((t) => t.name === 'internet_buscar'),
  });
}

/** Todos os conectores prontos. */
export function builtinConnectors<TCtx extends object = ServerContext>(options: ConnectorOptions = {}): ConnectorDefinition<TCtx>[] {
  return [whatsappCloudConnector<TCtx>(options), evolutionConnector<TCtx>(options), smtpConnector<TCtx>(), webSearchConnector<TCtx>(options)];
}
