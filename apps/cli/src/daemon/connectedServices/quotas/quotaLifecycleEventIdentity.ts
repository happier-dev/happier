function normalizeEventIdPart(value: string | null | undefined): string {
  const normalized = typeof value === 'string' && value.trim().length > 0 ? value.trim() : 'none';
  return normalized.replace(/[^a-zA-Z0-9._:-]+/gu, '_');
}

export function buildQuotaLifecycleCycleId(input: Readonly<{
  resetAtMs: number | null;
}>): string {
  return `reset_at_${input.resetAtMs ?? 'none'}`;
}

export function normalizeQuotaLifecycleEventCycleId(input: Readonly<{
  resetAtMs?: number | null;
  cycleId?: string | null;
}>): string {
  const cycleId = typeof input.cycleId === 'string' ? input.cycleId.trim() : '';
  const resetMatch = /(?:^|:)reset_at_([a-zA-Z0-9._-]+)/u.exec(cycleId);
  if (resetMatch) return `reset_at_${resetMatch[1]}`;
  if (input.resetAtMs != null) return buildQuotaLifecycleCycleId({ resetAtMs: input.resetAtMs });
  return cycleId || 'none';
}

export function buildQuotaLifecycleTranscriptEventId(params: Readonly<{
  eventType: string;
  issueFingerprint: string | null | undefined;
  resetAtMs?: number | null;
  cycleId?: string | null;
  reason: string | null | undefined;
}>): string {
  const issueFingerprint = typeof params.issueFingerprint === 'string' && params.issueFingerprint.trim().length > 0
    ? params.issueFingerprint
    : 'quota-blocked';
  return [
    params.eventType,
    normalizeEventIdPart(issueFingerprint),
    normalizeEventIdPart(normalizeQuotaLifecycleEventCycleId({
      resetAtMs: params.resetAtMs,
      cycleId: params.cycleId,
    })),
    normalizeEventIdPart(params.reason),
  ].join(':');
}
