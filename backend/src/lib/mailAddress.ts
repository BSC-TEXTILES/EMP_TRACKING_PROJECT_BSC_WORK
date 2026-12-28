/** Characters that must be inside quotes in the name part of an email address. */
const NEEDS_QUOTES = /[()<>[\]:;@,.]/;

/** `Name <email>`, quoted when the name holds a character that mail servers would misread. */
export function formatAddress(name: string | null | undefined, email: string): string {
  const clean = (name ?? '').replace(/["\\]/g, '').replace(/\s+/g, ' ').trim();
  if (!clean) return email;
  return `${NEEDS_QUOTES.test(clean) ? `"${clean}"` : clean} <${email}>`;
}

/** Splits `Name <email>` (name quoted or not). A bare address has an empty name. */
export function parseAddress(value: string): { name: string; email: string } {
  const match = value.trim().match(/^(.*?)\s*<([^<>]+)>$/s);
  if (!match) return { name: '', email: value.trim() };
  return { name: match[1].replace(/["\\]/g, '').trim(), email: match[2].trim() };
}

/** Repairs a sender that was saved before names were quoted. */
export function normalizeAddress(value: string): string {
  const { name, email } = parseAddress(value);
  return formatAddress(name, email);
}
