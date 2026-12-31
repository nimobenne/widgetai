export interface SiteConfig {
  siteId: string;
  name: string;
  allowedDomains: string[];
  greeting: string;
  starters: [string, string, string];
  sourceUrls: string[];
  /** Page sections (by heading) left out of the snapshot, to stay under its size limit. */
  skipSections?: string[];
  contactUrl: string;
  /** This site's own share of the message caps, per UTC day and calendar month. */
  dailyCap: number;
  monthlyCap: number;
  github?: { user: string; exclude?: string[]; monorepos?: string[] };
  extraFiles?: string[];
  /** Shows "Chat by Hookwerk" under the chat box. Off unless the site owner has said yes. */
  hookwerkLink?: boolean;
  /** Set when the site is answered by document search instead of a snapshot. */
  docs?: { repo: string; ref: string; path: string; exclude: string[]; baseUrl: string };
}

export interface Site extends SiteConfig { content: string }
export interface Source { title: string; url: string }
export interface HistoryMessage { role: 'user' | 'assistant'; content: string }
export interface UsageInput {
  siteId: string;
  siteDailyCap: number;
  siteMonthlyCap: number;
  ipHash: string;
  sessionHash: string;
  dailyCap: number;
  monthlyCap: number;
}
