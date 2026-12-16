/**
 * Token count formatting shared by the HUD components that show token
 * counts or the context window size (contextUsage, model).
 *
 * Examples: 850 → "850", 210_000 → "210k", 1_000_000 → "1M", 1_500_000 → "1.5M".
 */
export function formatTokenCount(tokens: number): string {
  const n = Math.max(0, Math.round(tokens));
  if (n < 1000) return String(n);
  const thousands = Math.round(n / 1000);
  if (thousands < 1000) return `${thousands}k`;
  const millions = Math.round(n / 100_000) / 10;
  return `${millions}M`;
}
