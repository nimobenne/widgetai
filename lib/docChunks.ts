import type { Chunk } from './search';

const MAX_CHARS = 1500;

function clean(text: string): string {
  return text
    .replace(/\{%[^%]*%\}/g, '')
    .replace(/\{\{\s*(?:global|user|config)setting\("([^"]+)"[^}]*\}\}/g, '`$1`')
    .replace(/\{\{[^}]*\}\}/g, '')
    .replace(/<\/?(?:span|div|style|img|br|p|a|center|figure|figcaption|video|source|iframe)\b[^>]*>/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^(?:!!!|\?\?\?\+?)\s*\w+\s*"?([^"\n]*)"?$/gm, '$1')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Matches the anchor rule of Python-Markdown, which builds the published docs.
function slug(heading: string, seen: Set<string>): string {
  const base = heading.normalize('NFKD').replace(/[^\x00-\x7f]/g, '').replace(/[^\w\s-]/g, '').trim().toLowerCase().replace(/[-\s]+/g, '-');
  let id = base;
  for (let n = 1; seen.has(id); n++) id = `${base}_${n}`;
  seen.add(id);
  return id;
}

export function pageUrl(baseUrl: string, path: string): string {
  return baseUrl + path.replace(/\.md$/, '/').replace(/(^|\/)index\/$/, '$1');
}

/** Splits one MkDocs page at its headings, then long sections at paragraphs. */
export function chunkPage(markdown: string, path: string, baseUrl: string): Chunk[] {
  const front = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  const page = front?.[1].match(/^title:\s*(.+)$/m)?.[1].trim() || path.replace(/\.md$/, '');
  const url = pageUrl(baseUrl, path);
  const seen = new Set<string>();
  const sections: { heading: string; url: string; lines: string[] }[] = [{ heading: page, url, lines: [] }];
  let fence = false;
  for (const line of markdown.slice(front?.[0].length ?? 0).split(/\r?\n/)) {
    if (/^\s*```/.test(line)) fence = !fence;
    const heading = fence ? null : line.match(/^#{1,6}\s+(.+?)\s*#*$/);
    if (heading) {
      const text = clean(heading[1]).replace(/[`*]/g, '');
      sections.push({ heading: text, url: `${url}#${slug(text, seen)}`, lines: [] });
    } else sections[sections.length - 1].lines.push(line);
  }
  return sections.flatMap(section => {
    const title = (section.heading === page ? page : `${page}: ${section.heading}`).replace(/[[\]]/g, '');
    const pieces: string[] = [];
    let piece = '';
    for (const paragraph of clean(section.lines.join('\n')).split(/\n\n+/)) {
      for (let rest = paragraph; rest; rest = rest.slice(MAX_CHARS)) {
        const part = rest.slice(0, MAX_CHARS);
        if (piece && piece.length + part.length + 2 > MAX_CHARS) { pieces.push(piece); piece = ''; }
        piece += (piece ? '\n\n' : '') + part;
      }
    }
    if (piece) pieces.push(piece);
    return pieces.map(body => ({ url: section.url, title, body }));
  });
}
