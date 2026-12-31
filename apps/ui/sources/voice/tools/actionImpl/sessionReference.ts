import {
  resolveSessionListLookupSessionServerScopeFromState,
  resolveSessionListPreferredSessionMetadataFromState,
} from '@/sync/domains/session/listing/sessionListLookupState';
import {
  resolveVoiceSessionLocationLabelFromMetadata,
  resolveVoiceSessionSharedTitleFromMetadata,
  resolveVoiceSessionTitleFromMetadata,
} from './sessionMetadata';
import { normalizeNonEmptyString } from './shared';
import {
  collectVoiceSessionCorpus,
  type VoiceSessionCorpusOptions,
  type VoiceSessionRow,
} from './voiceSessionRows';
import { readVoiceSessionOwnerMetadataFromState } from '@/voice/shared/readVoiceSessionOwnerMetadata';
import { resolveSessionAddressFromLocalState } from '@/sync/domains/session/resolveSessionAddressFromLocalState';
import { normalizeSessionAddress, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

/** A spoken name carries no reliable capitals, quotes or closing punctuation. */
export function normalizeVoiceSessionLookupTitle(value: string | null | undefined): string | null {
  const normalized = normalizeNonEmptyString(value);
  if (!normalized) return null;
  const withoutQuotes = normalized.replace(/^[\s"'`“”‘’]+|[\s"'`“”‘’]+$/g, '').trim();
  const withoutTrailingSentencePunctuation = withoutQuotes.replace(/[.!?,;:]+$/g, '').trim();
  return normalizeNonEmptyString(withoutTrailingSentencePunctuation ?? withoutQuotes)?.toLowerCase() ?? null;
}

function readVoiceSessionTitleWords(title: string | null | undefined): readonly string[] {
  return title?.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

/** People say part of a long title: the whole title counts first, then every title that has all the words said. */
function findVoiceSessionTitleMatches(rows: readonly VoiceSessionRow[], spokenTitle: string | null): readonly VoiceSessionRow[] {
  const whole = rows.filter(row => normalizeVoiceSessionLookupTitle(row.title) === spokenTitle);
  const spokenWords = readVoiceSessionTitleWords(spokenTitle);
  if (whole.length > 0 || spokenWords.length === 0) return whole;
  return rows.filter(row => {
    const words = readVoiceSessionTitleWords(row.title);
    return spokenWords.every(word => words.includes(word));
  });
}

export function resolveVoiceSessionRef(
  target: SessionAddress | string | null | undefined,
  state: unknown,
  options?: Readonly<{ serverId?: string | null; serverName?: string | null; activeServerId?: string | null }>,
): VoiceSessionCandidate | null {
  const normalizedSessionId = normalizeNonEmptyString(typeof target === 'string' ? target : target?.sessionId);
  if (!normalizedSessionId) return null;

  const lookupState = state as Parameters<typeof resolveSessionListPreferredSessionMetadataFromState>[0];
  const address = typeof target === 'object' && target
    ? normalizeSessionAddress(target.serverId, target.sessionId)
    : (
        normalizeSessionAddress(options?.serverId, normalizedSessionId)
        ?? resolveSessionAddressFromLocalState(lookupState, normalizedSessionId)
      );
  if (!address) return null;
  const metadata = resolveSessionListPreferredSessionMetadataFromState(lookupState, address, {
    activeServerId: options?.activeServerId,
  });
  const ownerMetadata = readVoiceSessionOwnerMetadataFromState(lookupState, address, {
    activeServerId: options?.activeServerId,
  });
  const title = resolveVoiceSessionSharedTitleFromMetadata(metadata)
    ?? resolveVoiceSessionTitleFromMetadata(ownerMetadata);
  const locationLabel = resolveVoiceSessionLocationLabelFromMetadata(
    ownerMetadata,
  );
  const serverName = normalizeNonEmptyString(options?.serverName)
    ?? resolveSessionListLookupSessionServerScopeFromState(lookupState, address)?.serverName
    ?? null;

  return {
    address,
    id: normalizedSessionId,
    ...(title ? { title } : {}),
    ...(locationLabel ? { locationLabel } : {}),
    serverId: address.serverId,
    ...(serverName ? { serverName } : {}),
  };
}

export type VoiceSessionCandidate = Readonly<{
  address: SessionAddress;
  id: string;
  title?: string;
  locationLabel?: string;
  serverId: string;
  serverName?: string;
  updatedAt?: number;
}>;

export type VoiceSessionReferenceResolution =
  | Readonly<{ kind: 'unique'; address: SessionAddress; candidate: VoiceSessionCandidate }>
  | Readonly<{ kind: 'ambiguous'; candidates: readonly VoiceSessionCandidate[] }>
  | Readonly<{ kind: 'mismatch' }>
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'incomplete' }>;

function rowToCandidate(row: VoiceSessionRow): VoiceSessionCandidate {
  return {
    address: row.address,
    id: row.id,
    ...(row.title ? { title: row.title } : {}),
    ...(row.locationLabel ? { locationLabel: row.locationLabel } : {}),
    serverId: row.serverId,
    ...(row.serverName ? { serverName: row.serverName } : {}),
    updatedAt: row.updatedAt,
  };
}

export function resolveVoiceSessionReference(
  input: Readonly<{ serverId?: string | null; sessionId?: string | null; sessionTitle?: string | null }>,
  state: unknown,
  options?: VoiceSessionCorpusOptions,
): VoiceSessionReferenceResolution {
  const sessionId = normalizeNonEmptyString(input.sessionId);
  const rawServerId = normalizeNonEmptyString(input.serverId);
  const serverId = rawServerId ? (resolveServerProfileScopeIdForIdentifier(rawServerId) || rawServerId) : null;
  const normalizedTitle = normalizeVoiceSessionLookupTitle(input.sessionTitle);
  const hasTitle = normalizeNonEmptyString(input.sessionTitle) !== null;
  if (hasTitle && !normalizedTitle) return { kind: 'none' };

  if (sessionId && serverId && !hasTitle) {
    const address = normalizeSessionAddress(serverId, sessionId)!;
    const candidate = resolveVoiceSessionRef(address, state);
    return { kind: 'unique', address, candidate: candidate ?? { address, id: sessionId, serverId } };
  }

  if (!sessionId && !hasTitle) return { kind: 'none' };
  const corpus = collectVoiceSessionCorpus(state, options);
  const rows = serverId
    ? corpus.rows.filter(row => row.serverId === serverId || areServerProfileIdentifiersEquivalent(row.serverId, serverId))
    : corpus.rows;
  const titleMatches = hasTitle ? findVoiceSessionTitleMatches(rows, normalizedTitle) : rows;
  const matches = sessionId ? titleMatches.filter(row => row.id === sessionId) : titleMatches;
  if (matches.length > 1) return { kind: 'ambiguous', candidates: matches.map(rowToCandidate) };
  const [match] = matches;
  // An exact address whose name also fits needs no complete list.
  if (!corpus.coverage.complete && !(match && sessionId && serverId)) return { kind: 'incomplete' };
  if (sessionId && hasTitle && titleMatches.length > 0 && !match) return { kind: 'mismatch' };
  if (!match) return { kind: 'none' };
  return { kind: 'unique', address: match.address, candidate: rowToCandidate(match) };
}

export function resolveVoiceSessionReferenceFromTitle(
  sessionTitle: string | null | undefined,
  state: unknown,
  options: VoiceSessionCorpusOptions,
): VoiceSessionReferenceResolution {
  return resolveVoiceSessionReference({ sessionTitle }, state, options);
}

/** Released bare result adapter. It only emits a target after qualified uniqueness is proven. */
export function resolveVoiceSessionIdFromTitle(
  sessionTitle: string | null | undefined,
  state: unknown,
  options: VoiceSessionCorpusOptions = { coverage: 'incomplete' },
): Readonly<{ sessionId: string; address: SessionAddress; session: VoiceSessionCandidate }> | null {
  const resolution = resolveVoiceSessionReferenceFromTitle(sessionTitle, state, options);
  return resolution.kind === 'unique'
    ? { sessionId: resolution.address.sessionId, address: resolution.address, session: resolution.candidate }
    : null;
}
