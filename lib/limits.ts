import { createHash } from 'node:crypto';
import type { SiteConfig, UsageInput } from './types';
import { ConfigurationError, requiredEnv } from './observability';

function cap(name: 'DAILY_MESSAGE_CAP' | 'MONTHLY_MESSAGE_CAP', fallback: number): number {
  const value = process.env[name];
  if (value === undefined || value === '') return fallback;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > 2_147_483_646) {
    throw new ConfigurationError(name, 'invalid');
  }
  return Number(value);
}

export function usageInput(headers: Headers, site: Pick<SiteConfig, 'siteId' | 'dailyCap' | 'monthlyCap'>, sessionId: string): UsageInput {
  return {
    siteId: site.siteId,
    siteDailyCap: site.dailyCap,
    siteMonthlyCap: site.monthlyCap,
    ipHash: ipHash(headers),
    sessionHash: createHash('sha256').update(JSON.stringify([site.siteId, sessionId])).digest('hex'),
    ...messageCaps()
  };
}

export function messageCaps() {
  return { dailyCap: cap('DAILY_MESSAGE_CAP', 60), monthlyCap: cap('MONTHLY_MESSAGE_CAP', 1200) };
}

export function ipHash(headers: Headers): string {
  const salt = requiredEnv('IP_SALT');
  const ip = ['x-vercel-forwarded-for', 'x-real-ip', 'x-forwarded-for']
    .map(name => headers.get(name)?.split(',')[0].trim()).find(Boolean) || 'unknown';
  return createHash('sha256').update(`${ip}${salt}`).digest('hex');
}
