import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { applyVoiceSessionTargetSelection } from '@/voice/binding/applyVoiceSessionTargetSelection';
import { useVoiceTargetStore } from '@/voice/runtime/voiceTargetStore';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { readAccountSessionFollowRelations, replaceSessionVoiceInclusions } from '@/sync/api/session/sessionFollowApi';
import { resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import {
  normalizeSessionAddress,
  sessionAddressKey,
  type SessionAddress,
} from '@/sync/domains/session/sessionAddress';
import { listSessionAddressesForSessionIdFromLocalState } from '@/sync/domains/session/resolveSessionAddressFromLocalState';
import { storage } from '@/sync/domains/state/storage';
import { SessionFollowErrorCodeV1Schema } from '@happier-dev/protocol/sessions/follow/api';
import type { VoiceTrackedTargetsActionResultV1 } from '@happier-dev/protocol/sessions/follow/voiceTrackedTargetsCompatibilityV1';

import {
  resolveVoiceSessionRef,
  resolveVoiceSessionReference,
  type VoiceSessionCandidate,
} from './sessionReference';
import type { VoiceSessionCorpusOptions } from './voiceSessionRows';

type VoiceTargetMutationError = Readonly<{
  ok: false;
  status: 'not_found' | 'ambiguous' | 'incomplete' | 'unavailable';
  error: Readonly<{
    code: 'session_not_found' | 'session_ambiguous' | 'session_lookup_incomplete' | 'session_follow_unavailable';
    message: string;
    sessionTitle?: string;
    sessionId?: string;
    candidates?: VoiceSessionCandidate[];
  }>;
}>;

function publishTrackedSessionProjection(
  projectionByKey: ReadonlyMap<string, SessionAddress>,
  state: unknown,
) {
  const sessionAddresses = [...projectionByKey.values()].sort((left, right) =>
    sessionAddressKey(left).localeCompare(sessionAddressKey(right)));
  useVoiceTargetStore.getState().setVoiceLiveContextSessionAddresses(sessionAddresses);
  const storedSessionAddresses = useVoiceTargetStore.getState().voiceLiveContextSessionAddresses;
  const sessions = storedSessionAddresses
    .map((address) => resolveVoiceSessionRef(address, state))
    .filter((session): session is VoiceSessionCandidate => Boolean(session));
  return {
    sessionIds: storedSessionAddresses.map((address) => address.sessionId),
    sessionAddresses: storedSessionAddresses.map((address) => ({ ...address })),
    sessions: sessions.map((session) => ({
      ...session,
      address: { ...session.address },
    })),
  };
}

function resolveBareTargetAddress(
  sessionId: string,
  state: unknown,
  serverId?: string | null,
): SessionAddress | null {
  const exact = normalizeSessionAddress(serverId, sessionId);
  if (exact) return exact;
  return resolveVoiceSessionRef(sessionId, state, {
    activeServerId: getActiveServerSnapshot().serverId,
  })?.address ?? null;
}

function unresolvedBareTarget(
  sessionId: string,
  state: Parameters<typeof listSessionAddressesForSessionIdFromLocalState>[0],
): VoiceTargetMutationError {
  const addresses = listSessionAddressesForSessionIdFromLocalState(state, sessionId);
  if (addresses.length > 1) {
    return {
      ok: false,
      status: 'ambiguous',
      error: {
        code: 'session_ambiguous',
        message: 'More than one Home has that session. Choose a Home before changing the Voice target.',
        sessionId,
        candidates: addresses.map((address) => ({
          address,
          id: address.sessionId,
          serverId: address.serverId,
        })),
      },
    };
  }
  return {
    ok: false,
    status: 'not_found',
    error: {
      code: 'session_not_found',
      message: 'I could not find that session.',
      sessionId,
    },
  };
}

export async function setPrimaryActionSessionId(params: Readonly<{
  sessionId: string | null;
  serverId?: string | null;
  sessionTitle?: string | null;
  updateLastFocused?: boolean;
  corpus?: VoiceSessionCorpusOptions;
}>): Promise<
  | Readonly<{
    ok: true;
    status: 'ok';
    sessionId: string | null;
    serverId: string | null;
    address: SessionAddress | null;
    session?: VoiceSessionCandidate;
  }>
  | VoiceTargetMutationError
> {
  const state = storage.getState();
  let address: SessionAddress | null = null;
  let session: VoiceSessionCandidate | null = null;

  if (params.sessionTitle) {
    const resolution = resolveVoiceSessionReference(
      { serverId: params.serverId, sessionId: params.sessionId, sessionTitle: params.sessionTitle },
      state,
      params.corpus ?? { coverage: 'incomplete' },
    );
    if (resolution.kind !== 'unique') {
      const sessionTitle = String(params.sessionTitle).trim();
      if (resolution.kind === 'ambiguous') {
        return {
          ok: false,
          status: 'ambiguous',
          error: {
            code: 'session_ambiguous',
            message: `More than one session is titled "${sessionTitle}". Choose a Home or session.`,
            sessionTitle,
            candidates: [...resolution.candidates],
          },
        };
      }
      if (resolution.kind === 'incomplete') {
        return {
          ok: false,
          status: 'incomplete',
          error: {
            code: 'session_lookup_incomplete',
            message: `I cannot verify that "${sessionTitle}" is unique because I cannot read every session right now.`,
            sessionTitle,
          },
        };
      }
      return {
        ok: false,
        status: 'not_found',
        error: {
          code: 'session_not_found',
          message: `I could not find a session titled "${sessionTitle}".`,
          sessionTitle,
        },
      };
    }
    address = resolution.address;
    session = resolution.candidate;
  } else if (params.sessionId !== null) {
    const sessionId = String(params.sessionId ?? '').trim();
    if (!sessionId) return unresolvedBareTarget(sessionId, state);
    address = resolveBareTargetAddress(sessionId, state, params.serverId);
    if (!address) return unresolvedBareTarget(sessionId, state);
    session = resolveVoiceSessionRef(address, state);
  }

  await applyVoiceSessionTargetSelection({
    controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
    targetSessionAddress: address,
    updateLastFocused: params.updateLastFocused === true,
  });
  return {
    ok: true,
    status: 'ok',
    sessionId: address?.sessionId ?? null,
    serverId: address?.serverId ?? null,
    address,
    ...(session ? { session } : {}),
  };
}

export async function setTrackedSessionIds(params: Readonly<{
  sessionIds?: readonly string[];
  sessionAddresses?: readonly SessionAddress[];
  serverId?: string | null;
  corpus?: VoiceSessionCorpusOptions;
  signal?: AbortSignal;
}>): Promise<VoiceTrackedTargetsActionResultV1> {
  const state = storage.getState();
  const addresses: SessionAddress[] = [];
  for (const raw of params.sessionAddresses ?? []) {
    const address = normalizeSessionAddress(raw.serverId, raw.sessionId);
    if (address) addresses.push(address);
  }
  for (const raw of params.sessionIds ?? []) {
    const sessionId = String(raw ?? '').trim();
    if (!sessionId) continue;
    const address = resolveBareTargetAddress(sessionId, state, params.serverId);
    if (!address) return unresolvedBareTarget(sessionId, state);
    addresses.push(address);
  }

  const desiredByKey = new Map<string, SessionAddress>();
  for (const address of addresses) desiredByKey.set(sessionAddressKey(address), address);
  const desired = [...desiredByKey.values()].sort((left, right) =>
    sessionAddressKey(left).localeCompare(sessionAddressKey(right)));

  const corpus = params.corpus ?? { coverage: 'incomplete' as const };
  if (corpus.coverage !== 'complete' || corpus.addresses === undefined) {
    return {
      ok: false,
      status: 'incomplete',
      error: {
        code: 'session_lookup_incomplete',
        message: 'I cannot replace Include in Voice while the current Sessions list is incomplete.',
      },
    };
  }
  const groups = new Map<string, string[]>();
  for (const address of desired) {
    const ids = groups.get(address.serverId) ?? [];
    ids.push(address.sessionId);
    groups.set(address.serverId, ids);
  }
  const unavailable = {
    ok: false,
    status: 'unavailable',
    error: { code: 'session_follow_unavailable', message: 'Include in Voice could not be updated.' },
  } as const;
  const knownServerIds = corpus.knownServerIds ?? corpus.addresses.map(address => address.serverId);
  const omittedHomes = await Promise.all([...new Set(knownServerIds)].filter(serverId => !groups.has(serverId)).map(async serverId => {
    const account = await resolveServerCredentialAccountScope(serverId);
    if (account.kind !== 'bound') return null;
    const relations = await readAccountSessionFollowRelations(account.scope, { sourceKinds: ['session'] }, params.signal);
    if (relations.kind !== 'ok') return null;
    // The Account's private relations include selections that disappeared from the active list on archive.
    const included = relations.value.follows.find(relation => 'sessionId' in relation && relation.includeInVoice);
    const clear = included && 'sessionId' in included
      ? { accountId: account.scope.accountId, sessionId: included.sessionId }
      : null;
    return { serverId, clear };
  }));
  const clears = new Map<string, { accountId: string; sessionId: string }>();
  for (const home of omittedHomes) {
    if (!home) return unavailable;
    if (home.clear) {
      groups.set(home.serverId, []);
      clears.set(home.serverId, home.clear);
    }
  }
  const completed = new Map<string, SessionAddress>();
  let committed = false;
  for (const [serverId, sessionIds] of [...groups].sort(([left], [right]) => left.localeCompare(right))) {
    const clear = clears.get(serverId);
    const outcome = await replaceSessionVoiceInclusions(serverId, sessionIds, {
      expectedAccountId: clear?.accountId,
      signal: params.signal,
    });
    if (outcome.kind !== 'ok') {
      if (!committed) return unavailable;
      const projection = publishTrackedSessionProjection(completed, state);
      const reason = SessionFollowErrorCodeV1Schema.safeParse(outcome.error);
      return {
        ok: false,
        status: 'partial',
        ...projection,
        error: {
          code: 'session_follow_partial',
          message: 'Include in Voice was updated on only some Homes. Retry to finish the requested set.',
          operation: sessionIds.length > 0 ? 'include' : 'exclude',
          address: {
            serverId,
            sessionId: sessionIds[0] ?? clear?.sessionId ?? '',
          },
          reason: reason.success ? reason.data : 'unavailable',
        },
      };
    }
    committed = true;
    for (const sessionId of outcome.value.sessionIds) {
      const address = { serverId, sessionId };
      completed.set(sessionAddressKey(address), address);
    }
  }

  // Released `session.target.tracked.set` compatibility: Account Follow is the
  // durable owner; this attempt-local projection exists only for immediate
  // result presentation and explicit readback. It is not a disclosure,
  // catch-up, frontier, or transcript-consumption authority.
  const projection = publishTrackedSessionProjection(completed, state);
  return {
    ok: true,
    status: 'ok',
    ...projection,
  };
}
