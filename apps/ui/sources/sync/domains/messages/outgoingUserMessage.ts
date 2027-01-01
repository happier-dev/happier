import { isBundledAgentId } from '@/agents/catalog/catalog';
import { getAgentModelConfig } from '@happier-dev/agents';
import { readSessionMessageChoices } from '@happier-dev/agents/session/state/metadataWriters';
import { buildSendMessageMeta } from '@/sync/domains/messages/buildSendMessageMeta';
import { z } from 'zod/mini';
import { createTranscriptRawRecordV1Schema } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { SessionMessageMetaSchema } from '@happier-dev/protocol/sessions/messages/sessionMessageMeta';
import type { MessageMeta } from "@happier-dev/session-core/messages";
import { resolveSentFrom } from '@/sync/domains/messages/sentFrom';
import type { ModelMode, PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import { storage } from '@/sync/domains/state/storage';
import type { PendingMessage, Session } from '@/sync/domains/state/storageTypes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { TranscriptAccountActor } from "@happier-dev/session-core/messages";
import { nowServerMs } from '@/sync/runtime/time';
import type { RawRecord } from "@happier-dev/session-core/raw";
import type { SessionMessageHostAdmissionOrigin } from '@/sync/domains/session/input/types';
import { buildProtectedSessionInputTextRecordV1, buildTrustedHostSessionInputAdmissionV1, SESSION_INPUT_REQUEST_META_KEY, SESSION_MESSAGE_PROVENANCE_META_KEY, stripSessionInputProtectedMeta } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { projectSessionMessageModelSelectionToLegacyModelV1, readSessionMessageModelSelectionV1, SESSION_MESSAGE_MODEL_SELECTION_V1_META_KEY, withSessionMessageModelSelectionV1, type ProviderBoundModelRef } from '@happier-dev/protocol/providers/model-selection';
import type { SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { isModelRefGrantedV1, resolveEffectiveApiTokenModelRefV1, resolveEffectiveApiTokenPermissionModeV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { SentFrom } from '@happier-dev/protocol/sentFrom';
import { ScmGitIdentitySchema, SessionGitIdentityKeyV1Schema } from '@happier-dev/protocol/scm/gitIdentity';
import { sealSessionGitIdentityV1 } from '@happier-dev/protocol/scm/sessionGitIdentityV1';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { readSessionModelAuthoringChoice } from '@/sync/domains/models/modelOverride';
import { readAgentUniverseBackendTargetKey } from '@/agents/catalog/agentUniverse';
import { resolveSessionModelSelectionDisposition } from '@/sync/domains/models/resolveSessionModelSelectionDisposition';
import { readAccountSealedSessionStart, readSessionOwnerMetadataView, SESSION_OWNER_METADATA_PROJECTION } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import {
    resolveSessionActionDefaultBackend,
    resolveSessionActionDefaultTarget,
} from '@/sync/domains/session/resolveSessionActionDefaultBackend';

type LocalOutboundDeliveryStatus = 'queued' | 'accepted';

/** Write admission preserves producer-owned metadata; stored reads project display fields separately. */
export const OutgoingUserTextRecordSchema = createTranscriptRawRecordV1Schema(z, {
    metaSchema: SessionMessageMetaSchema,
}).check(z.refine(record => record.role === 'user'));

/** Local display only; the server admission receipt replaces this projection. */
export function buildLocalOutboundAccountActor(scope: ServerAccountScope): TranscriptAccountActor {
    return {
        v: 1,
        serverId: scope.serverId,
        accountId: scope.accountId,
        profile: { name: null, firstName: null, lastName: null, username: null, avatarUrl: null },
    };
}

export function resolveOutgoingUserMessageModel(params: Readonly<{
    agentId: string | null;
    modelMode?: ModelMode | null;
    structuredModelSelection?: SessionModelSelection | null;
}>): MessageMeta['model'] | undefined {
    if (!params.agentId || !isBundledAgentId(params.agentId)) return undefined;
    const model = getAgentModelConfig(params.agentId);
    if (params.structuredModelSelection) {
        return model?.supportsSelection !== false
            ? projectSessionMessageModelSelectionToLegacyModelV1(params.structuredModelSelection)
            : undefined;
    }
    const modelMode = params.modelMode || model?.defaultMode;
    return model?.supportsSelection !== false && modelMode !== 'default' ? modelMode : undefined;
}

function resolveOutgoingModelContext(
    sessionValue: unknown,
    fallbackAgentId: string | null,
    fallbackModelMode: ModelMode | null | undefined,
    maySendRecordedAutomatic: boolean,
) {
    const session = sessionValue && typeof sessionValue === 'object' && !Array.isArray(sessionValue)
        ? sessionValue as Session : null;
    const defaultBackend = session ? resolveSessionActionDefaultBackend({ session }) : null;
    const defaultTarget = resolveSessionActionDefaultTarget(defaultBackend);
    const agentId = (session ? readSessionPresentationAgentId(session) : null) ?? fallbackAgentId;
    const agentTargetKey = defaultTarget ? resolveBackendTargetKeyV2(defaultTarget)
        // A presentation id is not an execution selection: a custom Agent's target may still be hydrating.
        : agentId ? readAgentUniverseBackendTargetKey(agentId) : null;
    const homeRuntime = session?.runtimePlacement?.kind === 'home';
    const ownsSession = session ? isSessionAccessOwner(session.access, session.accessLevel) : false;
    const includeRecordedAutomatic = maySendRecordedAutomatic && ownsSession && !homeRuntime && session?.active === false
        && readAccountSealedSessionStart({ sessionId: session.id, start: session[SESSION_OWNER_METADATA_PROJECTION] })?.onGuestComputer === true;
    const modelChoice = session && agentTargetKey ? readSessionModelAuthoringChoice(session, agentTargetKey, includeRecordedAutomatic) : null;
    // The running Agent has another model until its next message. A computer that can't read the Session's choice learns it there.
    const waitsForNextMessage = session?.active === true && agentId !== null && agentTargetKey !== null
        && resolveSessionModelSelectionDisposition({ agentId, agentTargetKey, metadata: readSessionOwnerMetadataView(session),
            sessionActive: true, currentRunnerProcessIdentity: null }).selectionTransitionPending;
    // A caller can pass the Session's cached launch mode. Its resolved choice owns that projection.
    const modelMode = modelChoice?.modelSelection === null && (!fallbackModelMode || fallbackModelMode === session?.modelMode)
        ? 'default' : fallbackModelMode;
    return {
        agentId, agentTargetKey, selection: modelChoice?.modelSelection ?? null, modelMode,
        waitsForNextMessage, homeRuntime, ownsSession,
    };
}

/**
 * The model a message runs on when its sender may use only `allowedModels` (an embed's grant, or a
 * presentation that narrows the picker): the Session's own choice when it is allowed, else the first
 * allowed model for the current Agent (plan 04 §4.6, the same rule new chats use). The grant decision is the protocol's
 * (`resolveEffectiveApiTokenModelRefV1`); with no list the Session's choice, Automatic included, stands.
 */
function constrainOutgoingModelSelection(
    selection: SessionModelSelection | null,
    allowedModels: readonly ProviderBoundModelRef[] | null | undefined,
    agentTargetKey: string | null,
): SessionModelSelection | null {
    if (!allowedModels) return selection;
    const models = [...allowedModels];
    if (selection && selection.ref.agentTargetKey === agentTargetKey
        && isModelRefGrantedV1({ models, permissionModes: null }, selection.ref)) return selection;
    const effective = resolveEffectiveApiTokenModelRefV1({ models }, 'automatic', agentTargetKey ?? undefined);
    if (effective === null || effective === 'automatic') return selection;
    return { v: 1, updatedAt: nowServerMs(), ref: effective };
}

function stripOutgoingUserMessageProtectedMeta(
    meta: Record<string, unknown> | Partial<MessageMeta> | null | undefined,
): Record<string, unknown> {
    const next = stripSessionInputProtectedMeta(meta as Record<string, unknown> | null | undefined);
    delete next[SESSION_MESSAGE_PROVENANCE_META_KEY];
    return next;
}

/** The person's own Mode and Agent options, for a computer that can't read their Session settings. A narrowed sender has none. */
function readOutgoingSessionChoices(params: Readonly<{
    session: unknown;
    allowedModels?: unknown;
    allowedPermissionModes?: unknown;
    inheritSessionExecutionOptions?: boolean;
}>) {
    if (params.allowedModels || params.allowedPermissionModes || params.inheritSessionExecutionOptions
        || !params.session || typeof params.session !== 'object') return {};
    return readSessionMessageChoices(readSessionOwnerMetadataView(params.session));
}

function buildHostAdmissionMeta(origin: SessionMessageHostAdmissionOrigin | undefined): Record<string, unknown> {
    const admission = buildTrustedHostSessionInputAdmissionV1(origin === 'voice' ? 'voice' : 'ui');
    return {
        [SESSION_MESSAGE_PROVENANCE_META_KEY]: admission.provenance,
        [SESSION_INPUT_REQUEST_META_KEY]: admission.request,
    };
}

/**
 * `modelSelectionV1: null` in the App's own overrides names no model: the computer already holds a newer choice than
 * this copy of the Session. It is a note for the App and never leaves with the message.
 */
function saysComputerHoldsModel(meta: object | null | undefined): boolean {
    return (meta as Record<string, unknown> | null | undefined)?.[SESSION_MESSAGE_MODEL_SELECTION_V1_META_KEY] === null;
}

export function withoutComputerHeldModelNote(meta: Record<string, unknown>): Record<string, unknown> {
    if (!saysComputerHoldsModel(meta)) return meta;
    const { [SESSION_MESSAGE_MODEL_SELECTION_V1_META_KEY]: _note, ...rest } = meta;
    return rest;
}

export function buildOutgoingUserTextRecord(params: Readonly<{
    text: string;
    displayText?: string;
    agentId: string | null;
    modelMode?: ModelMode | null;
    permissionMode: PermissionMode;
    settings: Record<string, unknown>;
    session: unknown;
    metaOverrides?: Record<string, unknown> | Partial<MessageMeta> | null;
    hostAdmissionOrigin?: SessionMessageHostAdmissionOrigin;
    sentFrom?: SentFrom;
    /** The models this sender may run (an embed's grant or a narrowing presentation); `null`: any. */
    allowedModels?: readonly ProviderBoundModelRef[] | null;
    /** Per-input permission grant; absent/null retains the unrestricted sender's policy. */
    allowedPermissionModes?: readonly PermissionMode[] | null;
    inheritSessionExecutionOptions?: boolean;
}>): RawRecord {
    if (typeof params.hostAdmissionOrigin === 'object') {
        return buildProtectedSessionInputTextRecordV1({ text: params.text,
            admission: params.hostAdmissionOrigin.admission,
            meta: stripOutgoingUserMessageProtectedMeta(params.metaOverrides) });
    }
    // A model chosen for this message comes before the one the Session has saved.
    const chosenModel = readSessionMessageModelSelectionV1(params.metaOverrides);
    const callerHoldsModel = saysComputerHoldsModel(params.metaOverrides);
    const maySendRecordedAutomatic = chosenModel.status === 'absent' && !callerHoldsModel
        && params.metaOverrides?.model === undefined && params.allowedModels == null && !params.inheritSessionExecutionOptions;
    const modelContext = resolveOutgoingModelContext(params.session, params.agentId, params.modelMode, maySendRecordedAutomatic);
    const sessionModel = modelContext.selection;
    // The unambiguous per-message operand (or a caller grant) stays on the input. A
    // Session's Direct Team choice belongs to the computer, including after a restart.
    const computerHoldsModel = callerHoldsModel
        || (chosenModel.status === 'absent' && !params.allowedModels && !modelContext.waitsForNextMessage
            && sessionModel?.v === 2 && sessionModel.ref.source === 'team_resource'
            && sessionModel.ref.deliveryMode === 'direct');
    const omitModel = params.inheritSessionExecutionOptions
        || (modelContext.homeRuntime && !modelContext.ownsSession && params.allowedModels == null);
    const structuredModelSelection = omitModel ? null : constrainOutgoingModelSelection(
        chosenModel.status === 'valid' ? chosenModel.selection : computerHoldsModel ? null : modelContext.selection,
        params.allowedModels,
        modelContext.agentTargetKey,
    );
    const callerMeta = withoutComputerHeldModelNote(stripOutgoingUserMessageProtectedMeta(params.metaOverrides));
    const mergedMeta = buildSendMessageMeta({
        sentFrom: params.sentFrom ?? resolveSentFrom(),
        permissionMode: params.permissionMode || 'default',
        // Explicitly carry the vendor default so a queued Home turn keeps it.
        model: omitModel ? undefined
            : modelContext.homeRuntime && !structuredModelSelection ? null
            : computerHoldsModel && !structuredModelSelection ? undefined
            : resolveOutgoingUserMessageModel({
                agentId: modelContext.agentId,
                modelMode: modelContext.modelMode,
                structuredModelSelection,
            }),
        displayText: params.displayText,
        agentId: modelContext.agentId,
        settings: params.settings,
        session: params.session,
        metaOverrides: callerMeta as Partial<MessageMeta>,
    });
    if (params.allowedPermissionModes && !params.inheritSessionExecutionOptions) {
        const effectiveMode = resolveEffectiveApiTokenPermissionModeV1(
            { permissionModes: [...params.allowedPermissionModes] },
            mergedMeta.permissionMode ?? params.permissionMode,
        );
        if (effectiveMode === null) throw Object.assign(new Error('permission_mode_not_granted'), { code: 'permission_mode_not_granted' });
        mergedMeta.permissionMode = effectiveMode;
    }
    const meta: Record<string, unknown> = {
        ...stripOutgoingUserMessageProtectedMeta(mergedMeta),
        ...readOutgoingSessionChoices(params),
        ...buildHostAdmissionMeta(params.hostAdmissionOrigin),
    };
    if (params.inheritSessionExecutionOptions) delete meta.permissionMode;
    if (omitModel) {
        delete meta.model;
        delete meta.fallbackModel;
        delete meta[SESSION_MESSAGE_MODEL_SELECTION_V1_META_KEY];
    }
    return {
        role: 'user',
        content: {
            type: 'text',
            text: params.text,
        },
        meta: structuredModelSelection
            ? withSessionMessageModelSelectionV1(meta, structuredModelSelection)
            : meta,
    };
}

/**
 * In somebody else's Session, commits of this message's turn carry the sender's name. It goes sealed to the computer that
 * runs the Session: nobody else who reads the Session, a public link included, learns it. Without it Git refuses there.
 */
export function withSealedGitIdentity(record: RawRecord, input: Readonly<{
    session: Pick<Session, 'id' | 'access' | 'accessLevel' | 'metadata'> | null | undefined;
    accountId: string | null | undefined;
    localId: string;
    settings: Readonly<{ scmGitIdentity?: unknown }>;
    /** The same message, already waiting: it keeps the value it was sent with, so Home knows it again. */
    waiting?: RawRecord | null;
}>): RawRecord {
    if (record.role !== 'user') return record;
    // An edited or repeated message brings the value of the message it came from.
    const { sealedGitIdentityV1: previous, ...meta } = record.meta ?? {};
    const { session, accountId } = input;
    const key = SessionGitIdentityKeyV1Schema.safeParse(session?.metadata?.gitIdentityKeyV1);
    const identity = ScmGitIdentitySchema.safeParse(input.settings.scmGitIdentity);
    const sealedGitIdentityV1 = input.waiting ? input.waiting.meta?.sealedGitIdentityV1
        : session && accountId && key.success && identity.success && !isSessionAccessOwner(session.access, session.accessLevel)
            ? sealSessionGitIdentityV1({ key: key.data, sessionId: session.id, accountId, messageId: input.localId, identity: identity.data,
                randomBytes: getRandomBytes }) : null;
    return previous === undefined && !sealedGitIdentityV1 ? record : { ...record, meta: { ...meta, ...(sealedGitIdentityV1 ? { sealedGitIdentityV1 } : {}) } };
}

export function buildLocalOutboundPendingUserMessage(params: Readonly<{
    localId: string;
    text: string;
    displayText?: string;
    rawRecord: RawRecord;
    deliveryStatus?: LocalOutboundDeliveryStatus;
    createdAt?: number;
    updatedAt?: number;
    pendingOutboxScope?: ServerAccountScope;
    pendingOutboxOperation?: 'enqueue' | 'cancel';
    recipient?: PendingMessage['recipient'];
    pendingLaunch?: PendingMessage['pendingLaunch'];
    sendState?: PendingMessage['sendState'];
    /** Whose message this local row is, when no outbox owns it. */
    authorScope?: ServerAccountScope;
}>): PendingMessage {
    const createdAt = typeof params.createdAt === 'number' && Number.isFinite(params.createdAt)
        ? params.createdAt
        : nowServerMs();
    const updatedAt = typeof params.updatedAt === 'number' && Number.isFinite(params.updatedAt)
        ? params.updatedAt
        : createdAt;
    const authorScope = params.pendingOutboxScope ?? params.authorScope;
    return {
        id: params.localId,
        localId: params.localId,
        createdAt,
        updatedAt,
        source: 'local_outbound',
        deliveryStatus: params.deliveryStatus,
        pendingOutboxScope: params.pendingOutboxScope,
        ...(params.authorScope && !params.pendingOutboxScope ? { localAuthorScope: params.authorScope } : {}),
        ...(params.recipient ? { recipient: params.recipient } : {}),
        ...(authorScope && params.rawRecord.role === 'user'
            ? { accountActor: buildLocalOutboundAccountActor(authorScope) }
            : {}),
        pendingOutboxOperation: params.pendingOutboxOperation,
        ...(params.sendState ? { sendState: params.sendState } : {}),
        text: params.text,
        displayText: params.displayText,
        rawRecord: params.rawRecord,
        ...(params.pendingLaunch ? { pendingLaunch: params.pendingLaunch } : {}),
    };
}

export function projectLocalOutboundUserMessage(params: Readonly<{
    sessionId: string;
    localId: string;
    text: string;
    displayText?: string;
    rawRecord: RawRecord;
    deliveryStatus?: LocalOutboundDeliveryStatus;
    createdAt?: number;
    updatedAt?: number;
    recipient?: PendingMessage['recipient'];
    pendingLaunch?: PendingMessage['pendingLaunch'];
    sendState?: PendingMessage['sendState'];
    /** Whose message this local row is, when no outbox owns it. */
    authorScope?: ServerAccountScope;
}>): void {
    storage.getState().upsertPendingMessage(params.sessionId, buildLocalOutboundPendingUserMessage(params));
}

export function clearLocalOutboundUserMessage(params: Readonly<{
    sessionId: string;
    localId: string;
}>): void {
    storage.getState().removePendingMessage(params.sessionId, params.localId);
}
