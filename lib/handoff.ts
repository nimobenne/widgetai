import { NextRequest } from 'next/server';
import { z } from 'zod';
import { getSite, siteIdSchema } from './sites';
import { getStore } from './store';
import { ipHash } from './limits';
import { verifyWidgetToken } from './widgetToken';
import { BodyError, originAllowed, readBody, requestHost, widgetJson } from './widgetHttp';
import { logFailure, requiredEnv } from './observability';
import type { Site } from './types';

const clean = z.string().transform(value => value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim());
const inputSchema = z.object({
  siteId: siteIdSchema,
  sessionId: z.string().trim().min(1).max(128),
  consent: z.literal(true),
  email: clean.pipe(z.string().max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)),
  name: clean.pipe(z.string().max(100)).optional().default(''),
  message: clean.pipe(z.string().min(1).max(1000))
});

export function handoffEnabled(): boolean {
  return !!(process.env.TELEGRAM_BOT_TOKEN?.trim() && process.env.TELEGRAM_CHAT_ID?.trim());
}

export async function sendTelegram(text: string): Promise<void> {
  if (!handoffEnabled()) throw new Error('Telegram unavailable');
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      (async () => {
        const response = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN!.trim()}/sendMessage`, {
          method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID!.trim(), text }), signal: controller.signal
        });
        if (!response.ok || (await response.json()).ok !== true) throw new Error('Telegram failed');
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(new Error('Telegram timeout')); }, 5000);
      })
    ]);
  } finally { clearTimeout(timer); }
}

export function createHandoffHandler(deps = { getStore, sendTelegram }) {
  return async (req: NextRequest) => {
    let site: Site | null = null;
    const reply = (status: number, message: string) => widgetJson(req, site, { ok: false, message }, status);
    try {
      const input = inputSchema.parse(await readBody(req, 8192));
      site = await getSite(input.siteId);
      if (!site) return reply(404, 'Unknown site');
      if (!originAllowed(req, site)) return reply(403, 'Origin not allowed');
      requiredEnv('WIDGET_SIGNING_SECRET');
      if (!verifyWidgetToken(req.headers.get('x-widget-token'), { siteId: site.siteId, host: requestHost(req) }).ok) {
        return reply(401, 'Please reload the assistant to reconnect.');
      }
      if (!handoffEnabled()) return reply(503, 'The handoff form is unavailable.');
      const hash = ipHash(req.headers);
      const store = deps.getStore();
      const reservation = await store.reserveHandoff(site.siteId, hash);
      if (!reservation) return reply(429, 'The handoff limit has been reached. Please try again tomorrow.');
      const origin = req.headers.get('origin') || req.nextUrl.origin;
      const text = [`WidgetAI handoff · ${site.siteId}`, `Name: ${input.name || '(not provided)'}`,
        `Email: ${input.email}`, `Question: ${input.message}`, `Page: ${origin}`].join('\n');
      try { await deps.sendTelegram(text); }
      catch {
        await store.releaseHandoff(reservation);
        return reply(502, 'The message could not be delivered. Please try again.');
      }
      await store.countHandoff(site.siteId);
      return widgetJson(req, site, { ok: true });
    } catch (error) {
      if (error instanceof BodyError) return reply(error.status, error.message);
      if (error instanceof z.ZodError) return reply(400, 'Enter a valid email and question, and give consent to send them.');
      logFailure('/api/widget/handoff', error, 'db');
      return reply(503, 'The handoff form is unavailable. Please try again later.');
    }
  };
}
