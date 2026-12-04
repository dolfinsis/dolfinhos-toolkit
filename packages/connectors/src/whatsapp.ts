import { createHmac, timingSafeEqual } from 'node:crypto';
import { defineTool, redactSecrets, type DolfinhosTool, type ServerContext } from '@dolfinhos/core';
import { z } from 'zod';

/**
 * Mensagem recebida, igual para qualquer provedor: trocar de provedor de
 * WhatsApp é trocar o adaptador; o operador e a aplicação não mudam.
 */
export interface ChannelMessage {
  provider: string;
  /** Id da mensagem no provedor. */
  id: string;
  /** Telefone de quem mandou, só dígitos com DDI (ex.: `5511999999999`). Em grupo, o id do grupo. */
  from: string;
  /** Em grupo, o telefone de quem escreveu. */
  author?: string;
  contactName?: string;
  /** Texto, legenda da mídia ou título do botão escolhido. Vazio quando não há texto. */
  text: string;
  media?: { kind: 'image' | 'audio' | 'video' | 'document' | 'sticker'; id?: string; url?: string; mimeType?: string; fileName?: string };
  location?: { latitude: number; longitude: number; name?: string; address?: string };
  isGroup: boolean;
  /** ISO 8601. */
  timestamp: string;
  /** Corpo original do provedor, para o que o contrato não cobre. */
  raw: unknown;
}

export interface WebhookInput {
  /** Corpo exatamente como chegou (para conferir a assinatura). */
  rawBody?: string | Buffer;
  headers?: Record<string, string | string[] | undefined>;
  query?: Record<string, string | string[] | undefined>;
}

export interface MessagingAdapter {
  provider: string;
  /** Confere se o webhook veio mesmo do provedor. Rode antes de `parse`. */
  verify(input: WebhookInput): boolean;
  /** Mensagens recebidas no corpo do webhook (ignora status de entrega e mensagens enviadas pela própria conta). */
  parse(body: unknown): ChannelMessage[];
  sendText(to: string, text: string): Promise<{ id?: string }>;
}

const header = (headers: WebhookInput['headers'], name: string) => {
  const value = headers?.[name] ?? headers?.[name.toLowerCase()] ?? Object.entries(headers ?? {}).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
  return Array.isArray(value) ? value[0] : value;
};

const sameSecret = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Só dígitos, com DDI. */
export function normalizePhone(value: string) {
  const digits = value.replace(/@.*$/, '').replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) throw new Error(`Telefone inválido: informe DDI e DDD (ex.: 5511999999999).`);
  return digits;
}

const isoFromSeconds = (value: unknown) => {
  const n = Number(value);
  return new Date(Number.isFinite(n) && n > 0 ? n * 1000 : Date.now()).toISOString();
};

async function ensureOk(res: Response, provider: string) {
  if (res.ok) return res.json().catch(() => ({}));
  const text = await res.text().catch(() => '');
  throw new Error(redactSecrets(`${provider} respondeu ${res.status}: ${text.slice(0, 300)}`));
}

export interface WhatsAppCloudOptions {
  /** Id do número na Meta (Phone Number ID). */
  phoneNumberId: string;
  /** Token de acesso (de preferência de usuário de sistema). */
  accessToken: string;
  /** Segredo do app, para conferir a assinatura `X-Hub-Signature-256`. Sem ele, `verify` recusa tudo. */
  appSecret?: string;
  /** Token que você definiu no painel da Meta, para a verificação do webhook (GET). */
  verifyToken?: string;
  /** Padrão: `v23.0`. */
  apiVersion?: string;
  fetch?: typeof fetch;
}

/** API oficial do WhatsApp (Cloud API da Meta). */
export function whatsappCloud(options: WhatsAppCloudOptions): MessagingAdapter & {
  /** Resposta da verificação do webhook (GET): o `hub.challenge` se o token bater, senão `null`. */
  challenge(query: WebhookInput['query']): string | null;
  /** Baixa a mídia de uma mensagem recebida (`media.id`). */
  downloadMedia(mediaId: string): Promise<{ data: ArrayBuffer; mimeType: string }>;
} {
  const f = options.fetch ?? fetch;
  const graph = `https://graph.facebook.com/${options.apiVersion ?? 'v23.0'}`;
  const auth = { authorization: `Bearer ${options.accessToken}` };
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  return {
    provider: 'whatsapp-cloud',
    challenge(query) {
      if (!options.verifyToken || one(query?.['hub.mode']) !== 'subscribe') return null;
      const token = one(query?.['hub.verify_token']) ?? '';
      return sameSecret(token, options.verifyToken) ? (one(query?.['hub.challenge']) ?? null) : null;
    },
    verify({ rawBody, headers }) {
      const signature = header(headers, 'x-hub-signature-256');
      if (!options.appSecret || !signature || rawBody === undefined) return false;
      const expected = `sha256=${createHmac('sha256', options.appSecret).update(rawBody).digest('hex')}`;
      return sameSecret(signature, expected);
    },
    parse(body) {
      const out: ChannelMessage[] = [];
      for (const entry of (body as any)?.entry ?? [])
        for (const change of entry?.changes ?? []) {
          const value = change?.value ?? {};
          const names = new Map<string, string>((value.contacts ?? []).map((c: any) => [c.wa_id, c.profile?.name]));
          for (const m of value.messages ?? []) {
            const media = ['image', 'audio', 'video', 'document', 'sticker'].includes(m.type) ? m[m.type] : undefined;
            const text =
              m.text?.body ?? media?.caption ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? m.button?.text ?? '';
            out.push({
              provider: 'whatsapp-cloud',
              id: String(m.id),
              from: String(m.from),
              ...(names.get(m.from) ? { contactName: names.get(m.from)! } : {}),
              text,
              ...(media ? { media: { kind: m.type, id: media.id, mimeType: media.mime_type, ...(media.filename ? { fileName: media.filename } : {}) } } : {}),
              ...(m.location ? { location: { latitude: m.location.latitude, longitude: m.location.longitude, name: m.location.name, address: m.location.address } } : {}),
              isGroup: false,
              timestamp: isoFromSeconds(m.timestamp),
              raw: m,
            });
          }
        }
      return out;
    },
    async sendText(to, text) {
      const res = await f(`${graph}/${encodeURIComponent(options.phoneNumberId)}/messages`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: normalizePhone(to), type: 'text', text: { body: text, preview_url: false } }),
      });
      const data = await ensureOk(res, 'WhatsApp');
      return { id: data?.messages?.[0]?.id };
    },
    async downloadMedia(mediaId) {
      const info = await ensureOk(await f(`${graph}/${encodeURIComponent(mediaId)}`, { headers: auth }), 'WhatsApp');
      const file = await f(info.url, { headers: auth });
      if (!file.ok) throw new Error(`WhatsApp respondeu ${file.status} ao baixar a mídia.`);
      return { data: await file.arrayBuffer(), mimeType: info.mime_type ?? file.headers.get('content-type') ?? 'application/octet-stream' };
    },
  };
}

export interface EvolutionOptions {
  /** Endereço da sua Evolution API (ex.: `https://evo.suaempresa.com`). */
  baseUrl: string;
  /** Nome da instância. */
  instance: string;
  /** Chave de API (global ou da instância). */
  apiKey: string;
  /**
   * A Evolution não assina os webhooks. Configure a URL do webhook com
   * `?token=<este valor>` (ou o cabeçalho `x-webhook-token`) para `verify`
   * saber que veio dela. Sem ele, `verify` recusa tudo.
   */
  webhookToken?: string;
  fetch?: typeof fetch;
}

/** Evolution API (v2), muito usada com WhatsApp Web. */
export function evolution(options: EvolutionOptions): MessagingAdapter {
  const f = options.fetch ?? fetch;
  const base = options.baseUrl.replace(/\/+$/, '');
  return {
    provider: 'evolution',
    verify({ headers, query }) {
      if (!options.webhookToken) return false;
      const fromQuery = query?.token;
      const token = header(headers, 'x-webhook-token') ?? (Array.isArray(fromQuery) ? fromQuery[0] : fromQuery);
      return !!token && sameSecret(token, options.webhookToken);
    },
    parse(body) {
      const b = body as any;
      const event = String(b?.event ?? '').toLowerCase().replace(/_/g, '.');
      if (event !== 'messages.upsert') return [];
      const out: ChannelMessage[] = [];
      for (const d of Array.isArray(b.data) ? b.data : [b.data]) {
        if (!d?.key || d.key.fromMe) continue;
        const jid = String(d.key.remoteJid ?? '');
        const isGroup = jid.endsWith('@g.us');
        const msg = d.message ?? {};
        const mediaKey = (['imageMessage', 'audioMessage', 'videoMessage', 'documentMessage', 'stickerMessage'] as const).find((k) => msg[k]);
        const media = mediaKey ? msg[mediaKey] : undefined;
        const text =
          msg.conversation ??
          msg.extendedTextMessage?.text ??
          media?.caption ??
          msg.buttonsResponseMessage?.selectedDisplayText ??
          msg.listResponseMessage?.title ??
          msg.templateButtonReplyMessage?.selectedDisplayText ??
          '';
        out.push({
          provider: 'evolution',
          id: String(d.key.id),
          from: jid.replace(/@.*$/, ''),
          ...(isGroup && d.key.participant ? { author: String(d.key.participant).replace(/@.*$/, '') } : {}),
          ...(d.pushName ? { contactName: d.pushName } : {}),
          text,
          ...(media
            ? { media: { kind: mediaKey!.replace('Message', '') as 'image', ...(media.url ? { url: media.url } : {}), ...(media.mimetype ? { mimeType: media.mimetype } : {}), ...(media.fileName ? { fileName: media.fileName } : {}) } }
            : {}),
          ...(msg.locationMessage ? { location: { latitude: msg.locationMessage.degreesLatitude, longitude: msg.locationMessage.degreesLongitude, name: msg.locationMessage.name, address: msg.locationMessage.address } } : {}),
          isGroup,
          timestamp: isoFromSeconds(d.messageTimestamp),
          raw: d,
        });
      }
      return out;
    },
    async sendText(to, text) {
      const res = await f(`${base}/message/sendText/${encodeURIComponent(options.instance)}`, {
        method: 'POST',
        headers: { apikey: options.apiKey, 'content-type': 'application/json' },
        body: JSON.stringify({ number: normalizePhone(to), text }),
      });
      const data = await ensureOk(res, 'Evolution API');
      return { id: data?.key?.id };
    },
  };
}

export interface MessagingToolsOptions<TCtx extends object> {
  /** O adaptador; ou um por empresa (cada uma com o próprio número). */
  adapter: MessagingAdapter | ((ctx: TCtx) => MessagingAdapter | Promise<MessagingAdapter>);
  /** Padrão: `whatsapp_enviar`. */
  name?: string;
  /** Padrão: `['whatsapp']`. */
  tags?: string[];
  /** Recusa destinos (ex.: só clientes da empresa). Devolva a mensagem para o operador, ou `true`. */
  canSendTo?: (to: string, ctx: TCtx) => true | string | Promise<true | string>;
}

/**
 * Ferramenta de envio de WhatsApp para os operadores. É do tipo `send` (fala
 * com alguém de fora), então as regras padrão pedem aprovação.
 */
export function messagingTools<TCtx extends object = ServerContext>(options: MessagingToolsOptions<TCtx>): DolfinhosTool<TCtx>[] {
  const adapterFor = async (ctx: TCtx) => (typeof options.adapter === 'function' ? await options.adapter(ctx) : options.adapter);
  return [
    defineTool({
      name: options.name ?? 'whatsapp_enviar',
      title: 'Enviar WhatsApp',
      description: 'Envia uma mensagem de texto por WhatsApp para um telefone (com DDI e DDD).',
      kind: 'send',
      risk: 'medium',
      entity: 'contact',
      tags: options.tags ?? ['whatsapp'],
      parameters: z.object({
        para: z.string().min(10).max(30).describe('Telefone com DDI e DDD, ex.: 5511999999999'),
        texto: z.string().min(1).max(4096),
      }),
      approvalSummary: ({ para, texto }) => `Enviar WhatsApp para ${para}: "${texto.length > 120 ? `${texto.slice(0, 120)}…` : texto}"`,
      async execute({ para, texto }, ctx: TCtx) {
        const to = normalizePhone(para);
        const allowed = options.canSendTo ? await options.canSendTo(to, ctx) : true;
        if (allowed !== true) throw new Error(allowed);
        const sent = await (await adapterFor(ctx)).sendText(to, texto);
        return { enviado: true, para: to, ...(sent.id ? { id: sent.id } : {}) };
      },
    }),
  ];
}

/** O mínimo do cliente do `@dolfinhos/server` que a resposta automática usa. */
export interface ChatCapable<TCtx> {
  chat(args: {
    ctx: TCtx;
    message: string;
    sessionKey?: string;
    pod?: string;
    meta?: Record<string, unknown>;
    history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  }): Promise<{ status: 'completed' | 'awaiting_approval' | 'failed'; text: string }>;
}

export interface ReplyOptions<TCtx> {
  adapter: MessagingAdapter;
  dolfinhos: ChatCapable<TCtx>;
  /** Contexto do bot para a mensagem (empresa, ator de serviço, canal). */
  ctx: (message: ChannelMessage) => TCtx | Promise<TCtx>;
  /** Pod que atende (ex.: `'bot'`). */
  pod?: string;
  /** Conversa anterior que a aplicação guarda, usada quando a sessão é criada. */
  history?: (message: ChannelMessage) => Array<{ role: 'user' | 'assistant'; content: string }> | Promise<Array<{ role: 'user' | 'assistant'; content: string }>>;
  /** Padrão: responde só a conversas individuais com texto. */
  accept?: (message: ChannelMessage) => boolean;
}

/**
 * Responde às mensagens de um webhook já verificado: cada uma vira uma
 * conversa com o bot, e a resposta volta pelo mesmo provedor. Quando o bot
 * pede aprovação, nada é enviado: a resposta sai depois, pela caixa de
 * aprovações (`onRunFinished`).
 */
export async function replyToMessages<TCtx>(body: unknown, options: ReplyOptions<TCtx>) {
  const accept = options.accept ?? ((m: ChannelMessage) => !m.isGroup && !!m.text.trim());
  const results: Array<{ message: ChannelMessage; status: string; replied: boolean }> = [];
  for (const message of options.adapter.parse(body)) {
    if (!accept(message)) continue;
    const result = await options.dolfinhos.chat({
      ctx: await options.ctx(message),
      message: message.text,
      sessionKey: `${message.provider}:${message.from}:${message.id}`,
      ...(options.pod ? { pod: options.pod } : {}),
      meta: { canal: 'whatsapp', telefone: message.from, ...(message.contactName ? { contato: message.contactName } : {}) },
      ...(options.history ? { history: await options.history(message) } : {}),
    });
    const reply = result.status === 'completed' && result.text.trim();
    if (reply) await options.adapter.sendText(message.from, result.text.trim());
    results.push({ message, status: result.status, replied: !!reply });
  }
  return results;
}
