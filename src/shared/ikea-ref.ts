/** IKEA article / combination number helpers and shared-list link parsing. */

/** Accepts "202.074.10", "20207410", "s595.527.87", "S59552787" → "20207410". */
export function normalizeItemNo(input: string): string | null {
  const cleaned = input.trim().replace(/^[sS]/, '').replace(/[.\s-]/g, '');
  return /^\d{8}$/.test(cleaned) ? cleaned : null;
}

/** "20207410" → "202.074.10" (the format printed on IKEA price tags). */
export function formatItemNo(itemNo: string): string {
  return /^\d{8}$/.test(itemNo) ? `${itemNo.slice(0, 3)}.${itemNo.slice(3, 6)}.${itemNo.slice(6)}` : itemNo;
}

export type ListRefError = 'EMPTY' | 'NOT_IKEA' | 'WRONG_MARKET' | 'PRIVATE_LIST' | 'UNRECOGNIZED';

export type ListRefResult =
  | { ok: true; code: string; canonicalUrl: string }
  | { ok: false; error: ListRefError; message: string };

const CODE_RE = /^[A-Z0-9]{4,12}$/;

/**
 * Parses what a customer pastes: a share URL
 * (https://www.ikea.com/il/he/favourites/lists/share/SYN0A1/), with or without
 * query string, or the bare share code. Rejects private list links which only
 * work for the list owner.
 */
export function parseListReference(input: string, market = { retailUnit: 'il', language: 'he' }): ListRefResult {
  const raw = input.trim();
  if (!raw) return { ok: false, error: 'EMPTY', message: 'Paste the IKEA favourites share link.' };

  const canonical = (code: string) =>
    `https://www.ikea.com/${market.retailUnit}/${market.language}/favourites/lists/share/${code}/`;

  if (!/[/.]/.test(raw)) {
    const code = raw.toUpperCase();
    return CODE_RE.test(code)
      ? { ok: true, code, canonicalUrl: canonical(code) }
      : { ok: false, error: 'UNRECOGNIZED', message: 'This does not look like an IKEA share link or code.' };
  }

  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return { ok: false, error: 'UNRECOGNIZED', message: 'This does not look like a valid link.' };
  }
  const host = url.hostname.toLowerCase();
  if (host !== 'ikea.com' && !host.endsWith('.ikea.com')) {
    return { ok: false, error: 'NOT_IKEA', message: 'The link must point to ikea.com.' };
  }
  const segments = url.pathname.split('/').filter(Boolean);
  const retailUnit = segments[0]?.toLowerCase();
  if (retailUnit && retailUnit !== market.retailUnit) {
    return {
      ok: false,
      error: 'WRONG_MARKET',
      message: `This list is from IKEA "${retailUnit.toUpperCase()}". Please share a list from IKEA ${market.retailUnit.toUpperCase()}.`,
    };
  }
  const shareIdx = segments.findIndex((s, i) => s === 'share' && segments[i - 1] === 'lists');
  if (shareIdx >= 0) {
    const code = (segments[shareIdx + 1] ?? '').toUpperCase();
    if (CODE_RE.test(code)) return { ok: true, code, canonicalUrl: canonical(code) };
  }
  if (segments.includes('favourites') || segments.includes('favorites')) {
    return {
      ok: false,
      error: 'PRIVATE_LIST',
      message: 'This is a private favourites link. In the IKEA list press "Share" and send that link instead.',
    };
  }
  return { ok: false, error: 'UNRECOGNIZED', message: 'This link is not an IKEA favourites share link.' };
}

const ITEM_IN_LINE_RE = /(?<![\d.])[sS]?(\d{3})[.\s-]?(\d{3})[.\s-]?(\d{2})(?![\d])/;

export interface ParsedItemLine {
  itemNo: string;
  qty: number;
}

/**
 * Parses operator-entered lines such as "202.074.10 x4", "20207410 4",
 * "s59552787" (qty 1). Duplicate numbers are merged. Returns per-line errors.
 */
export function parseItemLines(text: string): { lines: ParsedItemLine[]; errors: string[] } {
  const merged = new Map<string, number>();
  const errors: string[] = [];
  text.split(/\n|;/).forEach((rawLine, idx) => {
    const line = rawLine.trim();
    if (!line) return;
    const m = ITEM_IN_LINE_RE.exec(line);
    if (!m) {
      errors.push(`Line ${idx + 1}: "${line}" has no IKEA article number (e.g. 202.074.10).`);
      return;
    }
    const itemNo = `${m[1]}${m[2]}${m[3]}`;
    const rest = `${line.slice(0, m.index)} ${line.slice(m.index + m[0].length)}`.trim();
    const q = /[x×*]\s*(\d{1,4})\b|\b(\d{1,4})\s*[x×*]|(?:^|\s)(\d{1,4})(?=\s|$)/i.exec(rest);
    const qty = q ? Number(q[1] ?? q[2] ?? q[3]) : 1;
    if (qty < 1 || qty > 999) {
      errors.push(`Line ${idx + 1}: quantity must be between 1 and 999.`);
      return;
    }
    merged.set(itemNo, (merged.get(itemNo) ?? 0) + qty);
  });
  return { lines: [...merged].map(([itemNo, qty]) => ({ itemNo, qty })), errors };
}
