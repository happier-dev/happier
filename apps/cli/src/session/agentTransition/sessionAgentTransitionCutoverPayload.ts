import { createHash } from 'node:crypto';

import {
  MULTI_PROVIDER_POOL_SWITCH_SIDECAR_KEY,
  SESSION_AGENT_TRANSITION_DIVIDER_MESSAGE,
  SESSION_AGENT_TRANSITION_DIVIDER_SIDECAR_KEY,
  SESSION_NATIVE_STATE_MISSING_TRANSITION_DIVIDER_MESSAGE,
  SESSION_ROUTE_MODEL_TRANSITION_DIVIDER_MESSAGE,
  SessionAgentTransitionDividerV1Schema,
  SessionRouteModelTransitionDividerV2Schema,
  buildSessionAgentTransitionDividerLocalId,
  type SessionAgentTransitionDividerV1,
  type SessionRouteModelTransitionDividerV2,
} from '@happier-dev/protocol/sessions/agentTransitionDivider';
import type { MultiProviderPoolSwitchV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { projectSessionMetadataForWire } from '@happier-dev/protocol/sessions/metadata/terminalMetadata';
import { projectUsageSessionTimingV1, projectUsageSessionMessageTimingV1,
  type UsageTimingBoundsV1 } from '@happier-dev/protocol/usage/usageWorkEvidence';
import type { AccountEncryptionCurrentnessResponse, SessionStoredMessageContent } from '@happier-dev/protocol';

import type { StoredCredentials } from '@/persistence';
import {
  prepareSessionMetadataTuplePatchForTransaction,
  readSessionMetadataTupleWriterSnapshot,
} from '@/session/metadata/updateSessionMetadataWithRetry';
import {
  encryptStoredSessionPayload,
  sealSessionMessageContent,
  type SessionStoredContentCryptoContext,
} from '@/session/transport/encryption/sessionEncryptionContext';
import type {
  RawSessionRecord,
  SessionAgentTransitionCurrentViewWriteV1,
} from '@/session/transport/http/sessionsHttp';

/**
 * Sealing for the two cutover payloads the server command accepts.
 *
 * Both are built from the SAME already-projected target current view, so the
 * layout difference never reaches the transition coordinator's decision logic
 * and no second metadata mutator exists. Layout 1 reuses the shipped
 * `owner_inactive_model_intent` owner patch — including its inactive predicate
 * — rather than introducing a cutover-specific patch mode.
 */

export type SealSessionAgentTransitionCurrentViewResult =
  | Readonly<{ ok: true; currentView: SessionAgentTransitionCurrentViewWriteV1 }>
  | Readonly<{ ok: false }>;

export async function sealSessionAgentTransitionCurrentView(
  params: Readonly<{
    credentials: StoredCredentials;
    accountEncryptionCurrentness: AccountEncryptionCurrentnessResponse;
    rawSession: RawSessionRecord;
    projectTargetView: (
      metadata: Record<string, unknown>,
    ) => Record<string, unknown> | Promise<Record<string, unknown>>;
  }> & SessionStoredContentCryptoContext,
): Promise<SealSessionAgentTransitionCurrentViewResult> {
  const cryptoContext: SessionStoredContentCryptoContext = params;
  const layoutAwareRawSession = params.rawSession as unknown as Parameters<
    typeof readSessionMetadataTupleWriterSnapshot
  >[0]['rawSession'];
  try {
    const snapshot = await readSessionMetadataTupleWriterSnapshot({
      credentials: params.credentials,
      accountEncryptionCurrentness: params.accountEncryptionCurrentness,
      rawSession: layoutAwareRawSession,
    });

    if (snapshot.mode === 'legacy_owner') {
      const targetMetadata = await params.projectTargetView(
        snapshot.value.metadata as Record<string, unknown>,
      );
      return {
        ok: true,
        currentView: {
          kind: 'legacy_v0',
          usageTimingV1: projectUsageSessionTimingV1({ metadata: targetMetadata, agentState: {} }),
          expectedMetadataVersion: snapshot.metadataVersion,
          metadataCiphertext: encryptStoredSessionPayload({
            ...cryptoContext,
            payload: projectSessionMetadataForWire(targetMetadata),
          }),
          expectedAgentStateVersion: snapshot.agentStateVersion,
          // The target republishes its own AgentState; the transition never
          // carries the source runtime's projection forward.
          agentStateCiphertext: null,
        },
      };
    }

    const ownerPatch = await prepareSessionMetadataTuplePatchForTransaction({
      credentials: params.credentials,
      accountEncryptionCurrentness: params.accountEncryptionCurrentness,
      rawSession: layoutAwareRawSession,
      updater: params.projectTargetView,
      clearAgentState: true,
    });
    return {
      ok: true,
      currentView: {
        kind: 'envelope_tuple_v1',
        ownerPatch: {
          ...ownerPatch,
          mode: 'owner_inactive_model_intent',
          sessionExpectation: { kind: 'inactive_model_intent' },
        },
      },
    };
  } catch {
    return { ok: false };
  }
}

export type SessionAgentTransitionDividerPayload = Readonly<{
  localId: string;
  content: SessionStoredMessageContent;
  usageTimingV1: UsageTimingBoundsV1 | null;
}>;

/**
 * The divider is an ordinary `role:'agent'` / `content.type:'event'` transcript
 * record. Its payload rides the already-shipped `type:'message'` passthrough
 * arm with the strict `sessionAgentTransitionV1` sidecar, so a released older
 * reader still renders truthful prose.
 *
 * The canonical sealer binds this full payload together with the encryption
 * variant and stable reserved localId. An exact retry is therefore
 * byte-identical, while any changed payload seals differently.
 */
export function buildSessionAgentTransitionDividerPayload(
  params: Readonly<{
    sessionId: string;
    submittedLocalId: string;
  }> & (Readonly<{
    fromAgentId: string;
    toAgentId: string;
    /**
     * The post-stop transcript cutoff U the activation pass observed. It stays
     * U when the pass produces no dialog; `0` is valid only when U itself is
     * zero.
     *
     * Required at the schema too, not just here: nothing else records the pass's
     * upper bound once the cutover lands — `replaySeedV1.seedText` is blanked
     * the instant the target accepts it — so a writer that may omit it is a
     * writer that can silently make the boundary unexplainable. A sidecar
     * without it does not read as a divider at all.
     */
    sourceCutoffSeqInclusive: number;
    /**
     * The native-return departure bound this transition replayed FROM, or
     * `null` for a fresh target that had none.
     *
     * The cutoff above is the pass's upper bound; on a native return the pass
     * also had a lower one, and the delta between them is the whole handoff.
     * That bound lives only in this machine's departure record, which the next
     * departure overwrites, so recording it on the boundary it bounded is what
     * keeps the handoff reconstructable at all.
     *
     * `null` is written as an ABSENT key, not as a stored null: absence is
     * already the fresh target's meaning at the schema, and a second spelling
     * for the same fact is a state every reader would have to collapse.
     */
    returningAgentLastSeenSeqInclusive: number | null;
    reason?: SessionAgentTransitionDividerV1['reason'];
    poolSwitch?: MultiProviderPoolSwitchV1;
  }> | Readonly<{ routeModel: SessionRouteModelTransitionDividerV2 }>) & SessionStoredContentCryptoContext,
): SessionAgentTransitionDividerPayload {
  const sidecar = 'routeModel' in params
    ? SessionRouteModelTransitionDividerV2Schema.parse(params.routeModel)
    : SessionAgentTransitionDividerV1Schema.parse({
        v: 1,
        fromAgentId: params.fromAgentId,
        toAgentId: params.toAgentId,
        ...(params.reason === undefined ? {} : { reason: params.reason }),
        sourceCutoffSeqInclusive: params.sourceCutoffSeqInclusive,
        ...(params.returningAgentLastSeenSeqInclusive === null
          ? {}
          : { returningAgentLastSeenSeqInclusive: params.returningAgentLastSeenSeqInclusive }),
      });
  // A refused message can be sent again after another model change; that change is a line of its own.
  const localId = buildSessionAgentTransitionDividerLocalId(sidecar.v === 1 ? params.submittedLocalId
    : `${params.submittedLocalId}:${createHash('sha256').update(JSON.stringify([sidecar.from, sidecar.to])).digest('hex').slice(0, 16)}`);
  const message = sidecar.v === 2 ? SESSION_ROUTE_MODEL_TRANSITION_DIVIDER_MESSAGE
    : sidecar.reason === 'native_state_missing' ? SESSION_NATIVE_STATE_MISSING_TRANSITION_DIVIDER_MESSAGE
    : SESSION_AGENT_TRANSITION_DIVIDER_MESSAGE;
  const payload = {
    role: 'agent',
    content: {
      type: 'event',
      id: localId,
      data: {
        type: 'message',
        message,
        [SESSION_AGENT_TRANSITION_DIVIDER_SIDECAR_KEY]: sidecar,
        ...('poolSwitch' in params && params.poolSwitch ? { [MULTI_PROVIDER_POOL_SWITCH_SIDECAR_KEY]: params.poolSwitch } : {}),
      },
    },
  };
  const content = SessionStoredMessageContentSchema.parse(sealSessionMessageContent({
    ...params,
    payload,
    idempotencyKey: localId,
  }));
  return { localId, content, usageTimingV1: projectUsageSessionMessageTimingV1({
    sessionId: params.sessionId, message: { id: localId, localId, content: payload },
  }) };
}
