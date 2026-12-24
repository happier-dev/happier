export function formatProviderSkipWarning(params: { providerId: string; reason: string }): string {
  const cleaned = params.reason.replace(/\s+/g, ' ').trim();
  const compact = cleaned.length > 240 ? `${cleaned.slice(0, 237)}...` : cleaned;
  return `[providers] skipping ${params.providerId}: ${compact}`;
}
