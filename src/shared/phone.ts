/**
 * Normalizes a phone number to international digits without "+" (the format
 * wa.me expects). Israeli local formats are converted to 972…; anything that
 * cannot be a valid number returns null instead of producing a broken link.
 */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/\d/.test(trimmed)) return null;
  const hasPlus = trimmed.startsWith('+');
  let digits = trimmed.replace(/\D/g, '');

  if (hasPlus || digits.startsWith('00')) {
    if (digits.startsWith('00')) digits = digits.slice(2);
    if (digits.startsWith('9720')) digits = '972' + digits.slice(4); // "+972 0…" typo
    return isValidInternational(digits) ? digits : null;
  }
  if (digits.startsWith('972')) {
    if (digits.startsWith('9720')) digits = '972' + digits.slice(4);
    return isValidIsraeli(digits) ? digits : null;
  }
  if (digits.startsWith('0')) {
    const candidate = '972' + digits.slice(1);
    return isValidIsraeli(candidate) ? candidate : null;
  }
  // Mobile written without the trunk zero, e.g. "52 123 4567".
  if (/^5\d{8}$/.test(digits)) return '972' + digits;
  return null;
}

function isValidIsraeli(digits: string): boolean {
  // Mobile: 972 5X XXX XXXX (12 digits). Landline / VoIP: 972 [2-4,7-9] XXX XXXX (11–12 digits).
  return /^9725\d{8}$/.test(digits) || /^972[234789]\d{7,8}$/.test(digits);
}

function isValidInternational(digits: string): boolean {
  if (digits.startsWith('972')) return isValidIsraeli(digits);
  return /^[1-9]\d{7,14}$/.test(digits);
}

export function whatsappLink(normalized: string, text: string): string {
  return `https://wa.me/${normalized}?text=${encodeURIComponent(text)}`;
}

export function telLink(raw: string): string {
  const normalized = normalizePhone(raw);
  return normalized ? `tel:+${normalized}` : `tel:${raw.replace(/[^\d+]/g, '')}`;
}
