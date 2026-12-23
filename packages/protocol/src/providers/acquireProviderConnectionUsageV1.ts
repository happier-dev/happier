import { buildProviderAccountUsageOpaqueLocalCredentialRef, buildProviderAccountUsageRecordId,
  ProviderAccountUsageSnapshotV1Schema } from '../connect/providerAccountUsagePrimitives.js';
import type { DaemonProviderUsageRefreshResponseV1, ProviderUsageSourceResultV1 } from '../rpc/providers.js';
import { createProviderErrorV1 } from './errors.js';
import type { ProviderUsageParseResultV1, ProviderUsageSourceV1 } from './contributions/v1.js';

type SourceRefusal = Omit<Extract<ProviderUsageSourceResultV1, { status: 'error' }>, 'sourceId'>
  | Readonly<{ status: 'not_configured' }>;
export type ProviderUsageObservationV1 = SourceRefusal | Readonly<{
  status: 'observed';
  subject: unknown;
  meters: ProviderUsageParseResultV1['meters'];
}>;

/** Account and Machine transports settle the same source observations into usage snapshots. */
export async function acquireProviderConnectionUsageV1(input: Readonly<{
  providerId: string;
  identity: NonNullable<Parameters<typeof createProviderErrorV1>[1]>;
  sources: readonly ProviderUsageSourceV1[];
  read(source: ProviderUsageSourceV1): Promise<ProviderUsageObservationV1>;
  staleAfterMs: number;
  now(): number;
}>): Promise<DaemonProviderUsageRefreshResponseV1> {
  if (input.sources.length === 0) return { status: 'not_supported' };
  const { providerId } = input;
  const sources = await Promise.all(input.sources.map(async (source): Promise<ProviderUsageSourceResultV1> => {
    const observation = await input.read(source);
    if (observation.status !== 'observed') return { sourceId: source.id, ...observation };
    try {
      const accountSubjectId = buildProviderAccountUsageOpaqueLocalCredentialRef({
        providerId, kind: 'connection-usage', value: JSON.stringify(observation.subject),
      });
      const recordKey = { providerId, accountSubjectId, subjectKind: 'unknown' as const, quotaScope: 'provider' as const };
      const observedAtMs = input.now();
      const snapshot = ProviderAccountUsageSnapshotV1Schema.parse({
        v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId,
        accountSubject: { kind: 'provisionalLocalSubject', id: accountSubjectId },
        observedAtMs, fetchedAtMs: observedAtMs, staleAfterMs: input.staleAfterMs,
        source: 'providerHttp', confidence: 'confirmed', state: observation.meters.length ? 'loaded_data' : 'loaded_empty',
        meters: observation.meters,
      });
      return { sourceId: source.id, status: 'ok', snapshot };
    } catch {
      return { sourceId: source.id, status: 'error', error: createProviderErrorV1('provider_probe_response_invalid', input.identity) };
    }
  }));
  return { status: 'success', sources };
}
