// Types for extract.mjs (plain JS so it runs as-is inside agent sandboxes); the site's TypeScript needs them.
export function htmlToText(html: string): string;
export function normalizeForMatch(s: string): string;
export const BLOCKED: { host: RegExp; path?: RegExp; reason: string }[];
export function blockedReason(url: string): string | null;
