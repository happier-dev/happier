import * as React from 'react';
import type { View } from 'react-native';

import { buildQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { ComposerContentHandleV1Schema, type ComposerContentHandleV1 } from '@happier-dev/protocol/runtime/input/composerContentV1';
import { ComposerInstanceIdSchema, MAX_COMPOSER_ATTACHMENT_INSTANCES_V1, type ComposerAttachmentViewV1, type PortableComposerAttachmentV1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { ComposerOperationV1Schema, ComposerTransactionV1Schema, type ComposerDecorationSetV1, type ComposerSnapshotV1, type ComposerTransactionResultV1, type ComposerInputLockRequestV1 } from '@happier-dev/protocol/plugins/ui/composer';
import type { ComposerRefV1 } from '@happier-dev/protocol/plugins/ui/composerRef';
import { CURRENT_UI_CONTEXT_ATTACHMENT_IDENTITY_V1 } from '@happier-dev/protocol/plugins/ui/currentUiContext';
import type { SessionExecutionTargetV1 } from '@happier-dev/protocol/sessions/creation/sessionExecutionTargetV1';
import type { SessionDirectoryIntentV1 } from '@happier-dev/protocol/sessions/creation/sessionDirectoryIntentV1';
import type { NewSessionDraftAgentIntent, NewSessionDraftModelIntent } from '@happier-dev/protocol/actions/appShellActionFamily';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { composerRefV1Key } from '@happier-dev/protocol/plugins/ui/composerRef';
import type {
    CurrentSessionPresentationIntentResultV1,
    CurrentSessionPresentationIntentV1,
} from '@happier-dev/protocol/sessions';
import {
    PluginUiApplyComposerRequestV1Schema,
    PluginUiAcquireComposerInputLockRequestV1Schema,
    PluginUiDisposeHostResourceRequestV1Schema,
    PluginUiFocusComposerRequestV1Schema,
    PluginUiInspectComposerContentRequestV1Schema,
    PluginUiInspectComposerContentResultV1Schema,
    PluginUiJsonValueV1Schema,
    PluginUiPickComposerMediaRequestV1Schema,
    PluginUiReadComposerRequestV1Schema,
    PluginUiReleaseComposerContentRequestV1Schema,
    PluginUiSetComposerDecorationsRequestV1Schema,
    PluginUiWatchComposerRequestV1Schema,
    type PluginUiHostApiRequestEnvelopeV1,
    type PluginUiJsonValueV1,
} from '@happier-dev/protocol/plugins/ui';

import {
    createPluginSurfaceHostApiError,
    type PluginSurfaceHostApiHandlers,
    type PluginSurfaceHostApiRequestOptions,
} from '@/components/plugins/surfaces/createPluginSurfaceHostApi';
import { projectComposerDocumentSnapshot } from '@/components/sessions/composer/composerSnapshotProjection';
import { planComposerAttachmentReferenceRemoval } from '@/components/sessions/composer/composerAttachmentReferences';
import { planComposerReferenceInsertion, recordComposerReferencePublication, snapComposerReferenceOffset } from '@/components/sessions/composer/composerReferenceInsertion';
import { planComposerAttachmentAppend, readComposerInsertionReference, type ComposerAttachmentInsertionItem } from '@/components/sessions/composer/composerAttachmentAppend';
export type { ComposerAttachmentInsertionItem } from '@/components/sessions/composer/composerAttachmentAppend';
import { buildMentionRefV1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { INLINE_REFERENCE_ATTACHMENT_SCHEME_V1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { createExistingSessionComposerDocumentOwner, type SessionComposerDocumentBinding } from '@/components/sessions/composer/existingSessionComposerDocumentOwner';
import type { ComposerPresentationDocumentMutation } from '@/components/sessions/composer/composerDocumentOwner';
export type { ComposerPresentationDocumentMutation } from '@/components/sessions/composer/composerDocumentOwner';
import { randomUUID } from '@/platform/randomUUID';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { pickAndStageComposerMedia } from '@/sync/domains/transfers/ops/pickAndStageComposerMedia';
import {
    getComposerMediaContentAvailability,
    inspectComposerContent,
    releaseComposerContent,
    claimComposerContent,
} from '@/sync/domains/transfers/runtime/transferRuntime';
import {
    areServerAccountScopesEqual,
    type ServerAccountScope,
} from '@/sync/domains/scope/serverAccountScope';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storage';
import { findSessionListLookupSession } from '@/sync/domains/session/listing/sessionListLookupState';
import { isSessionRetiredForServer } from '@/sync/store/domains/sessions';
import { flushSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { resolveWorkspaceTargetForSession } from '@/sync/domains/session/resolveWorkspaceTargetForSession';
import type { ReviewCommentDraft } from '@/sync/domains/input/reviewComments/reviewCommentTypes';
import { buildWorkspaceCacheKey, type WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { upsertWorkspaceReviewCommentDraft } from '@/components/workspaces/files/details/workspaceFileDetails/useWorkspaceReviewCommentDraftHandlers';
import type { PluginUiComposerAttachmentProjection } from '@/sync/domains/plugins/ui/projection';
import type { PluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { normalizeSessionAddress, sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { SessionCompanionMutationObserver } from '@/components/sessions/companion/presentation/sessionCompanionPresentationAdapter';
import type { AttachmentDraft } from '@/components/sessions/attachments/attachmentDraftModel';
import type { PromptPickerActionPort } from '@/components/sessions/agentInput/commandMenu/promptPickerActionPort';

type ComposerMentionRef = ComposerSnapshotV1['references'][number];

/**
 * A mounted Composer control's exact admitted identity. The presentation host
 * supplies this static fact with a transaction; it never supplies an
 * attachment resolver, attachment identity, label, or cardinality.
 */
export type ComposerPresentationAdmittedContributor = Readonly<{
    identity: PluginContributionIdentityV1;
    occurrenceId: string;
}>;

/**
 * Host-stamped identity for ephemeral Composer effects. It combines the
 * contribution, immutable generation, and physical surface instance so two
 * concurrent mounts cannot replace or retain one another's effects.
 */
export type ComposerPresentationHostOwner = Readonly<{
    identity: PluginContributionIdentityV1;
    occurrenceId: string;
    surfaceInstanceKey: string;
}>;

export type ComposerPresentationDecorationUpdate = Readonly<{
    owner: ComposerPresentationHostOwner;
    key: string;
    decorations: ComposerDecorationSetV1 | null;
}>;

export type ComposerPresentationInputLockLease = Readonly<{
    owner: ComposerPresentationHostOwner;
    /** The existing generic host-resource subscription id, never a new lease id. */
    subscriptionId: string;
    request: ComposerInputLockRequestV1;
}>;

export type ComposerPresentationTransactionRequest = Readonly<{
    ref: ComposerRefV1;
    transaction: unknown;
}>;

export type ComposerPresentationTransactionApplier = Readonly<{
    apply: (request: Readonly<{
        ref: ComposerRefV1;
        admittedContributor: ComposerPresentationAdmittedContributor;
        transaction: unknown;
        /**
         * The exact target stamped by the currently mounted host. It is not
         * part of the Plugin UI request and cannot be supplied by an author.
         */
        executionTarget?: SessionExecutionTargetV1;
    }>) => ComposerTransactionResultV1;
    /**
     * The Host API application path: after validation and before the owner's
     * final revision recheck/commit, claims transfer-store custody for every
     * staged-media handle the transaction would publish. A handle already
     * claimed by another document/attachment refuses typed; the transaction
     * never commits with partial custody.
     */
    applyWithAttachmentCustody: (request: Readonly<{
        ref: ComposerRefV1;
        admittedContributor: ComposerPresentationAdmittedContributor | null;
        transaction: unknown;
        mountedTarget?: Readonly<{
            target: ComposerPresentationTarget;
            isTargetCurrent: (target: ComposerPresentationTarget) => boolean;
        }>;
        executionTarget?: SessionExecutionTargetV1;
        signal?: AbortSignal;
        isCurrent?: () => boolean;
    }>) => Promise<ComposerTransactionResultV1>;
    /**
     * Resolves only a declaration admitted to this exact contribution and
     * generation. Media staging uses the resulting attachment identity as
     * custody owner; callers cannot supply or reconstruct it themselves.
     */
    resolveAttachmentIdentity: (request: Readonly<{
        attachmentLocalId: string;
        admittedContributor: ComposerPresentationAdmittedContributor;
    }>) => PluginContributionIdentityV1 | null;
}>;

type ComposerPresentationAttachmentAuthority = Readonly<{
    identity: PluginContributionIdentityV1;
    occurrenceId: string;
    typeLabel: string;
    cardinality: 'one' | 'many';
    valueValidator: PluginUiComposerAttachmentProjection['valueValidator'];
}>;

type ComposerPresentationAttachmentAuthorityResolver = (input: Readonly<{
    attachmentLocalId: string;
    admittedContributor: ComposerPresentationAdmittedContributor | null;
}>) => ComposerPresentationAttachmentAuthority | null;

export type ComposerPresentationAttachmentComposition = Readonly<{
    composerAttachmentsById: Readonly<Record<string, PluginUiComposerAttachmentProjection>>;
    localize?: PluginLocalizedTextResolver;
}>;

/**
 * Scope-local adapter port. This is deliberately an adapter over incumbent
 * draft owners, not another persisted composer store. The legacy revision /
 * replace pair stays until the daemon presentation command migrates through
 * the same transaction grammar.
 */
export type ComposerPickedAttachmentsPort = Readonly<{
    getDraftsSnapshot: () => readonly AttachmentDraft[];
    replaceDrafts: (drafts: readonly AttachmentDraft[]) => void;
}>;

export type ComposerPresentationTarget = Readonly<{
    /** Picked-file occurrences remain with the incumbent transfer draft manager. */
    readPickedAttachments?: () => ComposerPickedAttachmentsPort | null;
    /** Settles through this mounted composer's incumbent submission owner. */
    submitDraft?: (options?: import('@/components/sessions/agentInput').AgentInputSendOptions) => Promise<import('@happier-dev/protocol/actions/actionExecutionResult').ActionExecuteResult>;
    readRevision: () => number;
    replace: (text: string, expectedRevision: number) => number;
    /**
     * Keeps this registered adapter scoped to its incumbent mounted owner.
     * A false or throwing check makes the target unavailable before another
     * Account, replaced scope, or unmounted input can be observed or focused.
     */
    isCurrent?: () => boolean;
    /** Exact incumbent Account placement for client Actions; never inferred from a Composer id. */
    readScope?: () => ServerAccountScope | null;
    /** File-reference identities are relative to this incumbent composer workspace. */
    readReferenceWorkspace?: () => WorkspaceScopeBase | null;
    /**
     * Whether this input is visible to the viewer now. Several presentations of one Session may be
     * mounted at once (a retained hidden route surface, an embedded plugin pane); command
     * targeting prefers a presented one. Absent means presented.
     */
    isPresented?: () => boolean;
    readSnapshot?: () => ComposerSnapshotV1;
    /** Current composition from this mounted input's incumbent plugin presentation owner. */
    readAttachmentComposition?: () => ComposerPresentationAttachmentComposition | null;
    isAttachmentCompositionLoading?: () => boolean;
    commitDocument?: (input: Readonly<{
        expectedRevision: number;
        mutation: ComposerPresentationDocumentMutation;
    }>) => ComposerTransactionResultV1;
    /**
     * The incumbent document owner emits its own exact change notification.
     * The transaction grammar must not publish a duplicate observation after
     * an atomic persistence-backed commit.
     */
    commitDocumentEmitsChange?: boolean;
    /** Host-created opaque attachment ids keep drafts from inventing identity. */
    createAttachmentInstanceId?: () => string;
    /** Focuses the exact visual input; `false` means this target is not editable. */
    focusComposer?: () => boolean | void;
    /** Blurs the exact mounted input, including while its document is locked. */
    blurComposer?: () => boolean | void;
    /** Opens this mounted input's picker without reading or changing its draft. */
    openPromptPicker?: () => boolean;
    /** Current open leaf only; closed composers retain no prompt/history detail owner. */
    readPromptPicker?: () => PromptPickerActionPort | null;
    /** Opens the incumbent file picker; selection and staging remain with its attachment owner. */
    openAttachmentPicker?: () => boolean;
    /**
     * Opens one of this input's action chips (its popover) for an explicit request from another
     * surface, such as the Work tab opening the Goal control. `false` while the chip is absent or the
     * input is not on screen; the request then waits for that same input.
     */
    openActionChip?: (chipKey: string, anchorRef?: React.RefObject<View | null>) => boolean;
    /** Whether this input offers the action chip now; read by surfaces that offer to open it. */
    hasActionChip?: (chipKey: string) => boolean;
    /** The account's favourite models this Session can switch to, each applied as the model picker applies it. */
    readModelFavorites?: () => readonly SessionComposerModelFavorite[];
    /** The mounted New Session directory owner; never a launch or filesystem write. */
    applyNewSessionDirectoryIntent?: (intent: SessionDirectoryIntentV1, expectedScope?: Readonly<Partial<ServerAccountScope>>) => boolean;
    applyNewSessionModelIntent?: (intent: NewSessionDraftModelIntent, expectedScope?: Readonly<Partial<ServerAccountScope>>) => Promise<boolean>;
    applyNewSessionAgentIntent?: (intent: NewSessionDraftAgentIntent, expectedScope?: Readonly<Partial<ServerAccountScope>>) => Promise<boolean>;
    /** Mounted Session continuation picker; edits its draft without a runtime transition. */
    applyDraftModelIntent?: (intent: NewSessionDraftModelIntent, expectedScope?: Readonly<Partial<ServerAccountScope>>) => Promise<boolean>;
    applyDraftAgentIntent?: (intent: NewSessionDraftAgentIntent, expectedScope?: Readonly<Partial<ServerAccountScope>>) => Promise<boolean>;
    /**
     * Projects an ephemeral, owner-scoped decoration into the incumbent input.
     * The owner plus key is the visual identity; it must not mutate text,
     * persistence, or editor-private nodes.
     */
    setComposerDecorations?: (input: ComposerPresentationDecorationUpdate) => void;
    /**
     * Applies one bounded input-lock lease to the exact visual input and returns
     * its idempotent release. The adapter owns strictest-mode aggregation and
     * synchronously projects it into both its input affordance and snapshot.
     * The owner plus subscription id is the lease identity, so one mount cannot
     * release another mount's generic transport id.
     */
    acquireComposerInputLock?: (input: ComposerPresentationInputLockLease) => () => void;
    /**
     * Optional viewer-local Board/Companion adapter carried by the same exact
     * mounted Session registration. It does not mutate the Composer document.
     */
    applySessionPresentationIntent?: (
        intent: CurrentSessionPresentationIntentV1,
        onCompanionMutation?: SessionCompanionMutationObserver,
    ) => CurrentSessionPresentationIntentResultV1;
}>;

type CommittableComposerPresentationTarget = ComposerPresentationTarget & Required<Pick<
    ComposerPresentationTarget,
    'readSnapshot' | 'commitDocument'
>>;

function isCommittableComposerPresentationTarget(
    target: ComposerPresentationTarget | null,
): target is CommittableComposerPresentationTarget {
    return target !== null
        && typeof target.readSnapshot === 'function'
        && typeof target.commitDocument === 'function';
}

/**
 * Keeps the registered adapter identity scoped to one exact Composer ref while
 * forwarding every render's current draft/projection facts through the
 * incumbent adapter port. A projection update may rerender its mounted input;
 * that must not unregister the target and retire its own ephemeral effects.
 */
export function useStableComposerPresentationTarget(
    ref: ComposerRefV1 | null,
    target: ComposerPresentationTarget,
): ComposerPresentationTarget {
    const latestTargetRef = React.useRef(target);
    latestTargetRef.current = target;
    const targetKey = ref ? composerRefV1Key(ref) : null;
    const stableTargetRef = React.useRef<Readonly<{
        targetKey: string | null;
        target: ComposerPresentationTarget;
    }> | null>(null);
    const publishedScopeRef = React.useRef<Readonly<{
        targetKey: string | null;
        scope: ServerAccountScope | null;
    }> | null>(null);

    React.useLayoutEffect(() => {
        let scope: ServerAccountScope | null = null;
        try { scope = latestTargetRef.current.readScope?.() ?? null; }
        catch { /* Unavailable scope remains closed until the producer updates. */ }
        const previous = publishedScopeRef.current;
        if (previous?.targetKey === targetKey && (
            (previous.scope === null && scope === null)
            || areServerAccountScopesEqual(previous.scope, scope)
        )) return;
        publishedScopeRef.current = { targetKey, scope: scope ? { ...scope } : null };
        // Registration publishes the initial document. Later scope hydration
        // changes admission without editing it or replacing its stable adapter.
        if (ref && previous?.targetKey === targetKey) emit(ref);
    });

    if (stableTargetRef.current?.targetKey !== targetKey) {
        const readCurrent = () => latestTargetRef.current;
        stableTargetRef.current = {
            targetKey,
            target: {
                readRevision: () => readCurrent().readRevision(),
                replace: (text, expectedRevision) => readCurrent().replace(text, expectedRevision),
                ...(target.submitDraft ? { submitDraft: (options) => readCurrent().submitDraft!(options) } : {}),
                ...(target.isCurrent ? {
                    isCurrent: () => readCurrent().isCurrent?.() ?? true,
                } : {}),
                ...(target.readScope ? { readScope: () => readCurrent().readScope?.() ?? null } : {}),
                ...(target.readPickedAttachments ? { readPickedAttachments: () => readCurrent().readPickedAttachments?.() ?? null } : {}),
                ...(target.readReferenceWorkspace ? { readReferenceWorkspace: () => readCurrent().readReferenceWorkspace?.() ?? null } : {}),
                ...(target.isPresented ? {
                    isPresented: () => readCurrent().isPresented?.() ?? true,
                } : {}),
                ...(target.readSnapshot ? {
                    readSnapshot: () => readCurrent().readSnapshot!(),
                } : {}),
                ...(target.readAttachmentComposition ? {
                    readAttachmentComposition: () => readCurrent().readAttachmentComposition?.() ?? null,
                } : {}),
                ...(target.isAttachmentCompositionLoading ? {
                    isAttachmentCompositionLoading: () => readCurrent().isAttachmentCompositionLoading?.() === true,
                } : {}),
                ...(target.commitDocument ? {
                    commitDocument: (input) => readCurrent().commitDocument!(input),
                } : {}),
                ...(target.commitDocumentEmitsChange ? {
                    commitDocumentEmitsChange: true,
                } : {}),
                ...(target.createAttachmentInstanceId ? {
                    createAttachmentInstanceId: () => readCurrent().createAttachmentInstanceId!(),
                } : {}),
                ...(target.focusComposer ? {
                    focusComposer: () => readCurrent().focusComposer!(),
                } : {}),
                ...(target.blurComposer ? {
                    blurComposer: () => readCurrent().blurComposer!(),
                } : {}),
                ...(target.openPromptPicker ? {
                    openPromptPicker: () => readCurrent().openPromptPicker?.() ?? false,
                } : {}),
                ...(target.readPromptPicker ? {
                    readPromptPicker: () => readCurrent().readPromptPicker?.() ?? null,
                } : {}),
                ...(target.openAttachmentPicker ? {
                    openAttachmentPicker: () => readCurrent().openAttachmentPicker?.() ?? false,
                } : {}),
                ...(target.openActionChip ? {
                    openActionChip: (chipKey, anchorRef) => readCurrent().openActionChip?.(chipKey, anchorRef) ?? false,
                } : {}),
                ...(target.hasActionChip ? {
                    hasActionChip: (chipKey) => readCurrent().hasActionChip?.(chipKey) ?? false,
                } : {}),
                ...(target.readModelFavorites ? {
                    readModelFavorites: () => readCurrent().readModelFavorites?.() ?? [],
                } : {}),
                ...(target.applyNewSessionDirectoryIntent ? {
                    applyNewSessionDirectoryIntent: (intent, expectedScope) => readCurrent().applyNewSessionDirectoryIntent?.(intent, expectedScope) ?? false,
                } : {}),
                ...(target.applyNewSessionModelIntent ? {
                    applyNewSessionModelIntent: async (intent, expectedScope) => await readCurrent().applyNewSessionModelIntent?.(intent, expectedScope) ?? false,
                } : {}),
                ...(target.applyNewSessionAgentIntent ? {
                    applyNewSessionAgentIntent: async (intent, expectedScope) => await readCurrent().applyNewSessionAgentIntent?.(intent, expectedScope) ?? false,
                } : {}),
                ...(target.applyDraftAgentIntent ? {
                    applyDraftAgentIntent: async (intent, expectedScope) => await readCurrent().applyDraftAgentIntent?.(intent, expectedScope) ?? false,
                } : {}),
                ...(target.applyDraftModelIntent ? {
                    applyDraftModelIntent: async (intent, expectedScope) => await readCurrent().applyDraftModelIntent?.(intent, expectedScope) ?? false,
                } : {}),
                ...(target.setComposerDecorations ? {
                    setComposerDecorations: (input) => readCurrent().setComposerDecorations!(input),
                } : {}),
                ...(target.acquireComposerInputLock ? {
                    acquireComposerInputLock: (input) => readCurrent().acquireComposerInputLock!(input),
                } : {}),
                ...(target.applySessionPresentationIntent ? {
                    applySessionPresentationIntent: (intent, onCompanionMutation) => readCurrent().applySessionPresentationIntent!(intent, onCompanionMutation),
                } : {}),
            },
        };
    }

    return stableTargetRef.current.target;
}

export type ComposerPresentationTargetRead = Readonly<{
    revision: number;
    replace: ComposerPresentationTarget['replace'];
    readScope?: NonNullable<ComposerPresentationTarget['readScope']>;
    submitDraft?: NonNullable<ComposerPresentationTarget['submitDraft']>;
    /**
     * The adapter's own current document view, when it publishes one. A viewer-local
     * caller that must APPEND rather than overwrite needs the text it is appending
     * to, and it must read that text from the same exact-address target it is about
     * to write — not from the Session-id-keyed registry, which another Home holding
     * the same raw Session id can also occupy.
     */
    readSnapshot?: NonNullable<ComposerPresentationTarget['readSnapshot']>;
    applySessionPresentationIntent?: NonNullable<ComposerPresentationTarget['applySessionPresentationIntent']>;
}>;

/**
 * Mounted targets per key, in registration order. Every presentation of one document keeps its
 * registration; resolution picks exactly one (see {@link resolveTargetRegistration}), so removing
 * the resolved one restores the next eligible presentation instead of leaving the key empty.
 */
type ComposerPresentationFocusTarget = Pick<ComposerPresentationTarget,
    'focusComposer' | 'isCurrent' | 'isPresented' | 'readSnapshot'>;
const targets = new Map<string | symbol, ComposerPresentationFocusTarget[]>();
// Exact-address index over the same mounted targets. ComposerRefV1 remains the
// public document identity, while navigation focus must distinguish Homes that
// contain the same raw Session id.
const qualifiedSessionTargets = new Map<string, ComposerPresentationTarget[]>();
const modelFavoriteListenersByAddress = new Map<string, Set<() => void>>();
let pendingSessionComposerFocusAddressKey: string | null = null;
let pendingSessionComposerActionChip: Readonly<{ addressKey: string; chipKey: string; anchorRef?: React.RefObject<View | null> }> | null = null;
const listeners = new Set<() => void>();
const listenersByTargetKey = new Map<string, Set<() => void>>();

type SessionComposerPlacement = 'route' | 'pane';
type SessionComposerSeatPresence = Readonly<{
    placement: SessionComposerPlacement;
    presented: boolean;
    focused: boolean;
}>;
const FOCUSED_ROUTE_PRIORITY = 3;
type SessionComposerSeatClaim = Readonly<{ id: symbol; priority: number }>;
type SessionComposerSeatElection = Readonly<{
    claims: readonly SessionComposerSeatClaim[];
    owner: SessionComposerSeatClaim;
}>;

/** The elected presentation owns the visual composer and its actionable transcript prompts. */
type SessionComposerSeat = Readonly<{
    get: () => boolean;
    subscribe: (listener: () => void) => () => void;
}>;
const UNCONTESTED_SESSION_COMPOSER_SEAT: SessionComposerSeat = { get: () => true, subscribe: () => () => {} };
export const SessionComposerSeatContext = React.createContext(UNCONTESTED_SESSION_COMPOSER_SEAT);

// Claims precede the composer target registrations below: when the full route takes over,
// the duplicate overlay body must be able to withdraw before it hydrates a composer.
const sessionComposerSeats = new Map<string, SessionComposerSeatElection>();
const sessionComposerSeatListeners = new Map<string, Set<() => void>>();

function sessionComposerSeatPriority(presence: SessionComposerSeatPresence): number {
    if (!presence.presented) return 0;
    if (!presence.focused) return 1;
    return presence.placement === 'route' ? FOCUSED_ROUTE_PRIORITY : 2;
}

function setSessionComposerSeatClaims(key: string, claims: readonly SessionComposerSeatClaim[]): void {
    const previous = sessionComposerSeats.get(key)?.owner;
    // Equal-priority presenters follow the existing latest-registration rule.
    const owner = claims.reduce<SessionComposerSeatClaim | undefined>((current, claim) => (
        !current || claim.priority >= current.priority ? claim : current
    ), undefined);
    if (owner) sessionComposerSeats.set(key, { claims, owner });
    else sessionComposerSeats.delete(key);
    const sameElection = owner?.id === previous?.id
        && (owner?.priority === FOCUSED_ROUTE_PRIORITY) === (previous?.priority === FOCUSED_ROUTE_PRIORITY);
    if (!sameElection) {
        for (const listener of sessionComposerSeatListeners.get(key) ?? []) listener();
    }
}

function upsertSessionComposerSeatClaim(key: string, claim: SessionComposerSeatClaim): void {
    const existing = sessionComposerSeats.get(key)?.claims;
    if (!existing) {
        setSessionComposerSeatClaims(key, [claim]);
        return;
    }
    const index = existing.findIndex(candidate => candidate.id === claim.id);
    if (index < 0) {
        setSessionComposerSeatClaims(key, [...existing, claim]);
        return;
    }
    if (existing[index]!.priority === claim.priority) return;
    // Move the updated presenter to the end so equal-priority ties keep the latest-promotion rule,
    // without removing it first (which would transiently drop owner to undefined and emit 2 wakes).
    const next = existing.length === 1
        ? [claim]
        : [...existing.slice(0, index), ...existing.slice(index + 1), claim];
    setSessionComposerSeatClaims(key, next);
}

function removeSessionComposerSeatClaim(key: string, id: symbol): void {
    const election = sessionComposerSeats.get(key);
    if (!election) return;
    const remaining = election.claims.filter(candidate => candidate.id !== id);
    if (remaining.length !== election.claims.length) {
        setSessionComposerSeatClaims(key, remaining);
    }
}

function useSessionComposerSeatSubscription(key: string | null): SessionComposerSeat['subscribe'] {
    return React.useCallback((listener: () => void) => {
        if (key === null) return () => {};
        const listeners = sessionComposerSeatListeners.get(key) ?? new Set();
        sessionComposerSeatListeners.set(key, listeners);
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
            if (listeners.size === 0) sessionComposerSeatListeners.delete(key);
        };
    }, [key]);
}

export function useSessionComposerSeat(address: SessionAddress | null, input: SessionComposerSeatPresence): SessionComposerSeat {
    const key = address ? sessionAddressKey(address) : null;
    const priority = sessionComposerSeatPriority(input);
    const priorityRef = React.useRef(priority);
    priorityRef.current = priority;
    // Focus and visibility can change while the same input stays mounted.
    const [id] = React.useState(() => Symbol());
    React.useLayoutEffect(() => {
        if (key === null) return;
        upsertSessionComposerSeatClaim(key, { id, priority: priorityRef.current });
        return () => {
            removeSessionComposerSeatClaim(key, id);
        };
    }, [id, key]);
    React.useLayoutEffect(() => {
        if (key === null) return;
        upsertSessionComposerSeatClaim(key, { id, priority });
    }, [id, key, priority]);
    const subscribe = useSessionComposerSeatSubscription(key);
    return React.useMemo(() => key === null ? UNCONTESTED_SESSION_COMPOSER_SEAT : {
        get: () => sessionComposerSeats.get(key)?.owner.id === id,
        subscribe,
    }, [id, key, subscribe]);
}

function readSideChatBodyTakenOverByKey(key: string | null): boolean {
    return key !== null && sessionComposerSeats.get(key)?.owner.priority === FOCUSED_ROUTE_PRIORITY;
}

export function readSideChatBodyTakenOver(address: SessionAddress | null): boolean {
    return address !== null && readSideChatBodyTakenOverByKey(sessionAddressKey(address));
}

/** The shell, pane, and Actions read the same composer seat election. */
export function useSideChatBodyTakenOver(address: SessionAddress | null): boolean {
    const key = address ? sessionAddressKey(address) : null;
    const subscribe = useSessionComposerSeatSubscription(key);
    const getSnapshot = React.useCallback(() => readSideChatBodyTakenOverByKey(key), [key]);
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function emit(ref?: ComposerRefV1): void {
    for (const listener of listeners) listener();
    if (!ref) return;
    for (const listener of listenersByTargetKey.get(composerRefV1Key(ref)) ?? []) {
        listener();
    }
}

function encodePart(value: string): string {
    return `${value.length}:${value}`;
}

function readRegisteredTarget(ref: ComposerRefV1): ComposerPresentationTarget | null {
    return resolveRegisteredTarget(composerRefV1Key(ref));
}

function isComposerPresentationTargetCurrent(target: ComposerPresentationFocusTarget): boolean {
    try {
        return target.isCurrent?.() !== false;
    } catch {
        return false;
    }
}

function isComposerPresentationTargetPresented(target: ComposerPresentationFocusTarget): boolean {
    try {
        return target.isPresented?.() !== false;
    } catch {
        return false;
    }
}

/**
 * The one target that answers for a document: the most recently registered one that is current
 * and presented, else the most recently registered current one. A hidden retained presentation
 * therefore never takes commands from a visible one, whichever mounted last.
 */
function resolveTargetRegistration<T extends ComposerPresentationFocusTarget>(
    registrations: readonly T[] | undefined,
): T | null {
    if (!registrations) return null;
    let latestCurrent: T | null = null;
    for (let index = registrations.length - 1; index >= 0; index -= 1) {
        const target = registrations[index]!;
        if (!isComposerPresentationTargetCurrent(target)) continue;
        if (isComposerPresentationTargetPresented(target)) return target;
        latestCurrent ??= target;
    }
    return latestCurrent;
}

function resolveRegisteredTarget(key: string): ComposerPresentationTarget | null {
    const target = resolveTargetRegistration(targets.get(key));
    return isDocumentPresentationTarget(target) ? target : null;
}

function isDocumentPresentationTarget(target: ComposerPresentationFocusTarget | null): target is ComposerPresentationTarget {
    return target !== null && 'readRevision' in target && typeof target.readRevision === 'function'
        && 'replace' in target && typeof target.replace === 'function';
}

function resolveQualifiedSessionTarget(addressKey: string): ComposerPresentationTarget | null {
    return resolveTargetRegistration(qualifiedSessionTargets.get(addressKey));
}

function addTargetRegistration<K, T extends ComposerPresentationFocusTarget>(
    registry: Map<K, T[]>,
    key: K,
    target: T,
): () => boolean {
    registry.set(key, [...(registry.get(key) ?? []), target]);
    return () => {
        const registrations = registry.get(key);
        if (!registrations?.includes(target)) return false;
        const remaining = registrations.filter((candidate) => candidate !== target);
        if (remaining.length > 0) registry.set(key, remaining);
        else registry.delete(key);
        return true;
    };
}

const closedSessionComposers = new Set<Readonly<{ address: SessionAddress }>>();

/** A Session chat that shows its notice in place of the input says so, for a handoff waiting on that input. */
export function registerClosedSessionComposer(address: SessionAddress): () => void {
    const entry = { address };
    const ref = { kind: 'session' as const, sessionId: address.sessionId };
    closedSessionComposers.add(entry);
    emit(ref);
    return () => {
        closedSessionComposers.delete(entry);
        emit(ref);
    };
}

export function isSessionComposerClosed({ serverId, sessionId }: SessionAddress): boolean {
    return [...closedSessionComposers].some(({ address }) => address.sessionId === sessionId
        && areServerProfileIdentifiersEquivalent(address.serverId, serverId));
}

function readPersistentSessionId(ref: ComposerRefV1): string | null {
    if (ref.kind !== 'session') return null;
    const sessionId = ref.sessionId.trim();
    return sessionId.length > 0 ? sessionId : null;
}

function isPersistentSessionDraftCurrent(
    scope: ServerAccountScope,
    sessionId: string,
): boolean {
    const state = storage.getState();
    // A same-id Session retired on another Home is not this draft's Session.
    return !isSessionRetiredForServer(state.deletedSessionIds, sessionId, scope.serverId)
        && areServerAccountScopesEqual(state.sessionLocalStateScope, scope)
        && areServerAccountScopesEqual(getActiveServerAccountScope(), scope);
}

function capturePersistentSessionDraftScope(ref: ComposerRefV1): ServerAccountScope | null {
    const sessionId = readPersistentSessionId(ref);
    if (!sessionId) return null;
    const scope = storage.getState().sessionLocalStateScope;
    if (!scope || !isPersistentSessionDraftCurrent(scope, sessionId)) return null;
    return scope;
}

/**
 * The chooser offers every listed Session, and most aren't hydrated: the list row carries the same access
 * fact, so a listed Session stays writable without being opened first.
 */
function readPersistentSession(
    state: ReturnType<typeof storage.getState>,
    scope: ServerAccountScope,
    sessionId: string,
) {
    return state.sessions[sessionId]
        ?? findSessionListLookupSession(state, { serverId: scope.serverId, sessionId })?.session;
}

function persistentSessionDraftStateSignature(
    scope: ServerAccountScope,
    sessionId: string,
): string {
    const state = storage.getState();
    if (!isPersistentSessionDraftCurrent(scope, sessionId)) return 'unavailable';
    const editable = readPersistentSession(state, scope, sessionId)?.access?.capabilities.submitAgentInput === true;
    return `available:${editable}`;
}

function createPersistentSessionComposerTarget(
    ref: Extract<ComposerRefV1, Readonly<{ kind: 'session' }>>,
    binding?: SessionComposerDocumentBinding,
): ComposerPresentationTarget | null {
    const scope = binding?.scope ?? capturePersistentSessionDraftScope(ref);
    const sessionId = readPersistentSessionId(ref);
    if (!scope || !sessionId) return null;

    const isCurrent = binding?.isCurrent ?? (() => isPersistentSessionDraftCurrent(scope, sessionId));
    const owner = createExistingSessionComposerDocumentOwner({ scope, ref, isCurrent });
    const readSnapshot = (): ComposerSnapshotV1 => {
        const session = binding?.session ?? readPersistentSession(storage.getState(), scope, sessionId);
        const editable = session?.access?.capabilities.submitAgentInput === true;
        return projectComposerDocumentSnapshot({
            owner,
            attachmentCatalog: { entriesById: null },
            presentation: {
                layout: 'wrap',
                focused: false,
                editable,
                submittable: editable,
                submitting: false,
                running: session?.active === true,
            },
        });
    };

    const commitDocument: NonNullable<ComposerPresentationTarget['commitDocument']> = ({ expectedRevision, mutation }) => {
        const result = owner.apply(expectedRevision, mutation);
        // Mounted editors arm the draft save in useDraft. An explicitly scoped caller owns its own flush.
        if (!binding && result.status === 'applied' && result.revision !== expectedRevision) {
            fireAndForget(flushSessionDraft({ scope, address: ref }), { tag: 'composer.savePersistentSessionDraft' });
        }
        return result;
    };

    return Object.freeze({
        readRevision: () => owner.read().revision,
        replace: (text, expectedRevision) => {
            const snapshot = readSnapshot();
            if (snapshot.revision !== expectedRevision) return snapshot.revision;
            const result = commitDocument({ expectedRevision, mutation: {
                text,
                references: snapshot.references,
                attachments: snapshot.attachments,
            } });
            return result.status === 'applied' ? result.revision : owner.read().revision;
        },
        isCurrent,
        readScope: () => scope,
        readSnapshot,
        commitDocument,
        commitDocumentEmitsChange: true,
        createAttachmentInstanceId: randomUUID,
    });
}

function readTarget(ref: ComposerRefV1, scope?: ServerAccountScope, binding?: SessionComposerDocumentBinding): ComposerPresentationTarget | null {
    const active = !scope || areServerAccountScopesEqual(getActiveServerAccountScope(), scope);
    if (!active && !binding) return null;
    const registered = active ? (scope ? resolveScopedMountedComposerTarget(ref, scope) : readRegisteredTarget(ref)) : null;
    if (registered) return registered;
    const persistent = ref.kind === 'session' ? createPersistentSessionComposerTarget(ref, binding) : null;
    return persistent && (!scope || areServerAccountScopesEqual(persistent.readScope?.(), scope)) ? persistent : null;
}

function equalContributionIdentity(
    left: PluginContributionIdentityV1,
    right: PluginContributionIdentityV1,
): boolean {
    return left.pluginId === right.pluginId && left.localId === right.localId;
}

function invalidOperation(operationIndex: number, reason: string): ComposerTransactionResultV1 {
    return { status: 'invalidOperation', operationIndex, reason };
}

function composerAttachmentLimit(actual: number): ComposerTransactionResultV1 | null {
    return actual > MAX_COMPOSER_ATTACHMENT_INSTANCES_V1
        ? { status: 'limitExceeded', limit: 'composerAttachments', maximum: MAX_COMPOSER_ATTACHMENT_INSTANCES_V1, actual }
        : null;
}

function rangeIsWithinText(
    range: Readonly<{ start: number; end: number }>,
    text: string,
): boolean {
    return range.start >= 0 && range.end >= range.start && range.end <= text.length;
}

function clampSelection(
    selection: ComposerSnapshotV1['selection'],
    textLength: number,
): ComposerSnapshotV1['selection'] {
    if (!selection) return undefined;
    const start = Math.min(Math.max(0, selection.start), textLength);
    const end = Math.min(Math.max(start, selection.end), textLength);
    return { start, end };
}

type TextEdit = Readonly<{
    start: number;
    end: number;
    text: string;
    operationIndex: number;
}>;

function findSingleTextEdit(previousText: string, nextText: string): TextEdit | null {
    if (previousText === nextText) return null;

    let prefix = 0;
    const prefixLimit = Math.min(previousText.length, nextText.length);
    while (prefix < prefixLimit && previousText.charCodeAt(prefix) === nextText.charCodeAt(prefix)) {
        prefix += 1;
    }

    let suffix = 0;
    const previousRemaining = previousText.length - prefix;
    const nextRemaining = nextText.length - prefix;
    while (
        suffix < previousRemaining
        && suffix < nextRemaining
        && previousText.charCodeAt(previousText.length - 1 - suffix) === nextText.charCodeAt(nextText.length - 1 - suffix)
    ) {
        suffix += 1;
    }

    return {
        start: prefix,
        end: previousText.length - suffix,
        text: nextText.slice(prefix, nextText.length - suffix),
        operationIndex: 0,
    };
}

function applyTextEdits(text: string, edits: readonly TextEdit[]): string {
    let nextText = text;
    const ordered = [...edits].sort((left, right) => (
        right.start - left.start
        || right.end - left.end
        // Applying later inserts first preserves authored array order at one offset.
        || right.operationIndex - left.operationIndex
    ));
    for (const edit of ordered) {
        nextText = `${nextText.slice(0, edit.start)}${edit.text}${nextText.slice(edit.end)}`;
    }
    return nextText;
}

function rebaseExistingReference(
    reference: ComposerMentionRef,
    edits: readonly TextEdit[],
    nextText: string,
): ComposerMentionRef | null {
    let delta = 0;
    for (const edit of edits) {
        // An insertion exactly at the reference start belongs before the token;
        // one exactly at the end belongs after it. Any interior edit invalidates
        // the token-bound reference rather than silently moving a partial token.
        if (edit.end <= reference.start) {
            delta += edit.text.length - (edit.end - edit.start);
            continue;
        }
        if (edit.start >= reference.end) continue;
        return null;
    }
    const rebased = {
        ...reference,
        start: reference.start + delta,
        end: reference.end + delta,
    };
    return nextText.slice(rebased.start, rebased.end) === rebased.token ? rebased : null;
}

function readReferenceKey(reference: Pick<ComposerMentionRef, 'ref' | 'start' | 'end'>): string {
    return `${reference.ref}\u0000${reference.start}\u0000${reference.end}`;
}

function validateReferenceOrder(references: readonly ComposerMentionRef[]): number | null {
    let boundary = 0;
    for (let index = 0; index < references.length; index += 1) {
        const reference = references[index]!;
        if (reference.start < boundary) return index;
        boundary = reference.end;
    }
    return null;
}

function resolveTextMutation(input: Readonly<{
    snapshot: ComposerSnapshotV1;
    operations: readonly ReturnType<typeof ComposerOperationV1Schema.parse>[];
}>):
    | Readonly<{ ok: true; text: string; edits: readonly TextEdit[] }>
    | Readonly<{ ok: false; result: ComposerTransactionResultV1 }> {
    const textOperations = input.operations.flatMap((operation, operationIndex) => (
        operation.kind.startsWith('text.') ? [{ operation, operationIndex }] : []
    ));
    if (textOperations.length === 0) {
        return { ok: true, text: input.snapshot.text, edits: [] };
    }
    if (!input.snapshot.capabilities.text) {
        return { ok: false, result: invalidOperation(textOperations[0]!.operationIndex, 'text_unsupported') };
    }

    const exclusive = textOperations.find(({ operation }) => operation.kind === 'text.set' || operation.kind === 'text.clear');
    if (exclusive && textOperations.length > 1) {
        return { ok: false, result: invalidOperation(exclusive.operationIndex, 'exclusive_text_operation') };
    }

    if (exclusive) {
        const nextText = exclusive.operation.kind === 'text.set' ? exclusive.operation.text : '';
        const edit = findSingleTextEdit(input.snapshot.text, nextText);
        if (edit && splitsBoundReference(edit, input.snapshot)) {
            return { ok: false, result: invalidOperation(exclusive.operationIndex, 'text_range_splits_reference') };
        }
        return { ok: true, text: nextText, edits: edit ? [{ ...edit, operationIndex: exclusive.operationIndex }] : [] };
    }

    const edits: TextEdit[] = [];
    for (const { operation, operationIndex } of textOperations) {
        if (operation.kind === 'text.insert') {
            if (operation.position.offset > input.snapshot.text.length) {
                return { ok: false, result: invalidOperation(operationIndex, 'text_position_out_of_bounds') };
            }
            edits.push({
                start: operation.position.offset,
                end: operation.position.offset,
                text: operation.text,
                operationIndex,
            });
            continue;
        }
        if (operation.kind === 'text.replaceRange') {
            if (!rangeIsWithinText(operation.range, input.snapshot.text)) {
                return { ok: false, result: invalidOperation(operationIndex, 'text_range_out_of_bounds') };
            }
            edits.push({
                start: operation.range.start,
                end: operation.range.end,
                text: operation.text,
                operationIndex,
            });
        }
    }

    const partialReferenceEdit = edits.find(edit => splitsBoundReference(edit, input.snapshot));
    if (partialReferenceEdit) {
        return { ok: false, result: invalidOperation(partialReferenceEdit.operationIndex, 'text_range_splits_reference') };
    }
    const replacements = edits.filter((edit) => edit.start < edit.end).sort((left, right) => left.start - right.start);
    for (let index = 1; index < replacements.length; index += 1) {
        if (replacements[index]!.start < replacements[index - 1]!.end) {
            return { ok: false, result: invalidOperation(replacements[index]!.operationIndex, 'overlapping_text_ranges') };
        }
    }
    for (const insertion of edits.filter((edit) => edit.start === edit.end)) {
        if (replacements.some((replacement) => insertion.start > replacement.start && insertion.start < replacement.end)) {
            return { ok: false, result: invalidOperation(insertion.operationIndex, 'insert_inside_replaced_range') };
        }
    }

    return { ok: true, text: applyTextEdits(input.snapshot.text, edits), edits };
}

function splitsBoundReference(edit: Pick<TextEdit, 'start' | 'end'>, snapshot: ComposerSnapshotV1): boolean {
    const boundReferences = snapshot.references.filter(reference => snapshot.text.slice(reference.start, reference.end) === reference.token);
    return snapComposerReferenceOffset(edit.start, boundReferences) !== edit.start
        || snapComposerReferenceOffset(edit.end, boundReferences) !== edit.end;
}

function resolveReferences(input: Readonly<{
    snapshot: ComposerSnapshotV1;
    operations: readonly ReturnType<typeof ComposerOperationV1Schema.parse>[];
    nextText: string;
    edits: readonly TextEdit[];
}>):
    | Readonly<{ ok: true; references: readonly ComposerMentionRef[] }>
    | Readonly<{ ok: false; result: ComposerTransactionResultV1 }> {
    const referenceOperations = input.operations.flatMap((operation, operationIndex) => (
        operation.kind.startsWith('reference.') ? [{ operation, operationIndex }] : []
    ));
    if (referenceOperations.length === 0 && input.edits.length === 0) {
        return { ok: true, references: input.snapshot.references };
    }
    if (!input.snapshot.capabilities.references && referenceOperations.length > 0) {
        return { ok: false, result: invalidOperation(referenceOperations[0]!.operationIndex, 'references_unsupported') };
    }

    const removed = new Set<string>();
    for (const { operation, operationIndex } of referenceOperations) {
        if (operation.kind !== 'reference.remove') continue;
        const key = readReferenceKey(operation.reference);
        if (!input.snapshot.references.some((reference) => readReferenceKey(reference) === key) || removed.has(key)) {
            return { ok: false, result: invalidOperation(operationIndex, 'reference_not_found') };
        }
        removed.add(key);
    }

    const rebased = input.snapshot.references.flatMap((reference) => {
        if (removed.has(readReferenceKey(reference))) return [];
        const next = rebaseExistingReference(reference, input.edits, input.nextText);
        return next ? [next] : [];
    });
    const inserted: Array<Readonly<{ reference: ComposerMentionRef; operationIndex: number }>> = [];
    for (const { operation, operationIndex } of referenceOperations) {
        if (operation.kind !== 'reference.insert') continue;
        if (
            operation.reference.end > input.nextText.length
            || input.nextText.slice(operation.reference.start, operation.reference.end) !== operation.reference.token
        ) {
            return { ok: false, result: invalidOperation(operationIndex, 'reference_token_mismatch') };
        }
        inserted.push({ reference: operation.reference, operationIndex });
    }

    const ordered = [
        ...rebased.map((reference) => ({ reference, operationIndex: -1 })),
        ...inserted,
    ].sort((left, right) => (
        left.reference.start - right.reference.start
        || left.reference.end - right.reference.end
        || left.operationIndex - right.operationIndex
    ));
    const overlapIndex = validateReferenceOrder(ordered.map((entry) => entry.reference));
    if (overlapIndex !== null) {
        const offending = ordered[overlapIndex]!;
        return {
            ok: false,
            result: invalidOperation(offending.operationIndex >= 0 ? offending.operationIndex : 0, 'overlapping_references'),
        };
    }
    return { ok: true, references: ordered.map((entry) => entry.reference) };
}

/**
 * The attachment's type label, resolved ONCE at admission.
 *
 * 03d1 freezes this string into the persisted record deliberately: replay must
 * not depend on which plugin translations happen to be installed later. That
 * makes resolving the CURRENT locale here the whole point — persisting the raw
 * declaration fallback froze every reader's attachment into the plugin author's
 * English instead of the language they were using when they added it.
 */
function readAttachmentTypeLabel(
    entry: PluginUiComposerAttachmentProjection,
    localize: PluginLocalizedTextResolver | undefined,
): string | null {
    const title = entry.definition.title;
    const resolved = localize
        ? localize(entry.identity.pluginId, title).trim()
        : (typeof title === 'string'
            ? title.trim()
            : typeof title?.fallback === 'string'
                ? title.fallback.trim()
                : '');
    return resolved.length > 0 ? resolved : null;
}

function createAttachmentAuthorityResolver(input: ComposerPresentationAttachmentComposition): ComposerPresentationAttachmentAuthorityResolver {
    // A transaction admits one current composition before any asynchronous
    // media custody work. Address only the declarations its operations use.
    const composerAttachmentsById = input.composerAttachmentsById;
    const localize = input.localize;
    return ({ attachmentLocalId, admittedContributor }) => {
        if (!admittedContributor) return null;
        const qualifiedId = buildQualifiedPluginContributionKey({
            pluginId: admittedContributor.identity.pluginId,
            localId: attachmentLocalId,
        });
        const entry = composerAttachmentsById[qualifiedId];
        if (!entry) return null;
        const identity = entry.identity;
        const typeLabel = readAttachmentTypeLabel(entry, localize);
        if (
            entry.id !== qualifiedId
            || buildQualifiedPluginContributionKey(identity) !== qualifiedId
            || entry.pluginId !== identity.pluginId
            || entry.definition.id !== identity.localId
            || typeof entry.occurrenceId !== 'string'
            || entry.occurrenceId.trim().length === 0
            || !typeLabel
            || entry.occurrenceId !== admittedContributor.occurrenceId
        ) {
            return null;
        }
        return Object.freeze({
            identity: Object.freeze({ ...identity }),
            occurrenceId: entry.occurrenceId,
            typeLabel,
            cardinality: entry.definition.cardinality,
            valueValidator: entry.valueValidator,
        });
    };
}

function attachmentValueIsValid(
    authority: ComposerPresentationAttachmentAuthority,
    value: unknown,
): boolean {
    try {
        return authority.valueValidator?.(value) === true;
    } catch {
        return false;
    }
}

function validateAttachmentOperationValues(input: Readonly<{
    snapshot: ComposerSnapshotV1;
    operations: readonly ReturnType<typeof ComposerOperationV1Schema.parse>[];
    attachmentAuthorityResolver: ComposerPresentationAttachmentAuthorityResolver | null;
    admittedContributor: ComposerPresentationAdmittedContributor | null;
}>):
    | Readonly<{ ok: true; authoritiesByOperationIndex: ReadonlyMap<number, ComposerPresentationAttachmentAuthority> }>
    | Readonly<{ ok: false; result: ComposerTransactionResultV1 }> {
    const authoritiesByOperationIndex = new Map<number, ComposerPresentationAttachmentAuthority>();
    for (let operationIndex = 0; operationIndex < input.operations.length; operationIndex += 1) {
        const operation = input.operations[operationIndex]!;
        if (operation.kind === 'attachment.add') {
            const authority = input.attachmentAuthorityResolver?.({
                attachmentLocalId: operation.attachmentLocalId,
                admittedContributor: input.admittedContributor,
            }) ?? null;
            if (!authority || authority.identity.localId !== operation.attachmentLocalId) {
                return { ok: false, result: invalidOperation(operationIndex, 'attachment_authority_mismatch') };
            }
            if (!attachmentValueIsValid(authority, operation.value.value)) {
                return { ok: false, result: invalidOperation(operationIndex, 'attachment_value_invalid') };
            }
            authoritiesByOperationIndex.set(operationIndex, authority);
            continue;
        }
        if (operation.kind !== 'attachment.update') continue;
        const existing = input.snapshot.attachments.find((attachment) => attachment.instanceId === operation.instanceId);
        if (!existing) {
            return { ok: false, result: invalidOperation(operationIndex, 'attachment_not_found') };
        }
        const authority = input.attachmentAuthorityResolver?.({
            attachmentLocalId: existing.attachment.localId,
            admittedContributor: input.admittedContributor,
        }) ?? null;
        if (!authority || !equalContributionIdentity(existing.attachment, authority.identity)) {
            return { ok: false, result: invalidOperation(operationIndex, 'attachment_authority_mismatch') };
        }
        if (!attachmentValueIsValid(authority, operation.update.value)) {
            return { ok: false, result: invalidOperation(operationIndex, 'attachment_value_invalid') };
        }
        authoritiesByOperationIndex.set(operationIndex, authority);
    }
    return { ok: true, authoritiesByOperationIndex };
}

function readComposerAttachmentUpsert(
    attachments: readonly ComposerAttachmentViewV1[],
    value: Pick<PortableComposerAttachmentV1, 'attachment' | 'key'>,
    cardinality: 'one' | 'many',
) {
    const replacementIndexes: number[] = [];
    let sameIdentity: ComposerAttachmentViewV1 | undefined;
    for (const [index, attachment] of attachments.entries()) {
        if (!equalContributionIdentity(attachment.attachment, value.attachment)) continue;
        const sameKey = attachment.key === value.key;
        if (sameKey) sameIdentity ??= attachment;
        if (cardinality === 'one' || sameKey) replacementIndexes.push(index);
        if (sameKey && cardinality === 'many') break;
    }
    return { sameIdentity, replacementIndexes };
}

function upsertComposerAttachment(
    attachments: ComposerAttachmentViewV1[],
    next: ComposerAttachmentViewV1,
    replacementIndexes: readonly number[],
): void {
    const [replacementIndex] = replacementIndexes;
    if (replacementIndex === undefined) {
        attachments.push(next);
        return;
    }
    attachments[replacementIndex] = next;
    for (let index = replacementIndexes.length - 1; index >= 1; index -= 1) {
        attachments.splice(replacementIndexes[index]!, 1);
    }
}

function resolveAttachments(input: Readonly<{
    target: ComposerPresentationTarget;
    composer: ComposerRefV1;
    snapshot: ComposerSnapshotV1;
    operations: readonly ReturnType<typeof ComposerOperationV1Schema.parse>[];
    attachmentAuthorityResolver: ComposerPresentationAttachmentAuthorityResolver | null;
    admittedContributor: ComposerPresentationAdmittedContributor | null;
    executionTarget: SessionExecutionTargetV1 | null;
}>):
    | Readonly<{
        ok: true;
        attachments: readonly ComposerAttachmentViewV1[];
        attachmentInstanceIds: readonly string[];
        /**
         * Publication claims the transaction must admit before it may commit:
         * every `attachment.add` that supplies NEW staged-media content, keyed
         * by the exact instance id the draft will record.
         */
        stagedMediaClaims: readonly Readonly<{
            operationIndex: number;
            handle: ComposerContentHandleV1;
            claimant: Readonly<{ composer: ComposerRefV1; attachmentInstanceId: string }>;
        }>[];
    }>
    | Readonly<{ ok: false; result: ComposerTransactionResultV1 }> {
    const attachmentOperations = input.operations.flatMap((operation, operationIndex) => (
        operation.kind.startsWith('attachment.') ? [{ operation, operationIndex }] : []
    ));
    if (attachmentOperations.length === 0) {
        return {
            ok: true,
            attachments: input.snapshot.attachments,
            attachmentInstanceIds: [],
            stagedMediaClaims: [],
        };
    }
    if (!input.snapshot.capabilities.attachments) {
        const unsupported = attachmentOperations.find(({ operation }) => operation.kind !== 'attachment.remove');
        if (unsupported) {
            return { ok: false, result: invalidOperation(unsupported.operationIndex, 'attachments_unsupported') };
        }
    }

    const validatedValues = validateAttachmentOperationValues(input);
    if (!validatedValues.ok) return validatedValues;

    const attachments = input.snapshot.attachments.map((attachment) => ({ ...attachment }));
    const attachmentInstanceIds: string[] = [];
    const stagedMediaClaims: Array<Readonly<{
        operationIndex: number;
        handle: ComposerContentHandleV1;
        claimant: Readonly<{ composer: ComposerRefV1; attachmentInstanceId: string }>;
    }>> = [];
    for (const { operation, operationIndex } of attachmentOperations) {
        if (operation.kind === 'attachment.add') {
            const authority = validatedValues.authoritiesByOperationIndex.get(operationIndex)!;
            if (
                operation.content?.kind === 'stagedMedia'
                && (
                    input.executionTarget === null
                    || !equalContributionIdentity(operation.content.handle.owner, authority.identity)
                    || !equalComposerMediaExecutionTarget(
                        operation.content.handle.executionTarget,
                        input.executionTarget,
                    )
                )
            ) {
                return { ok: false, result: invalidOperation(operationIndex, 'staged_media_handle_mismatch') };
            }
            // A different key replaces the slot of a cardinality-one attachment
            // with a new instance and its own content and availability.
            const { sameIdentity, replacementIndexes } = readComposerAttachmentUpsert(
                attachments, { attachment: authority.identity, key: operation.value.key }, authority.cardinality,
            );
            if (replacementIndexes.length === 0) {
                const limit = composerAttachmentLimit(attachments.length + 1);
                if (limit) return { ok: false, result: limit };
            }
            const generatedId = sameIdentity?.instanceId ?? input.target.createAttachmentInstanceId?.();
            if (!generatedId || !ComposerInstanceIdSchema.safeParse(generatedId).success) {
                return { ok: false, result: invalidOperation(operationIndex, 'attachment_instance_id_unavailable') };
            }
            // A contentless upsert changes the attachment value only. Stage
            // custody is removed only by an explicit replacement or removal.
            const content = operation.content ?? sameIdentity?.content;
            // New staged-media content publishes only under a transfer-store
            // claim created for the exact instance id above. The sync owner
            // cannot admit claims; the attachment-capable applier claims these
            // after validation and before the owner's final revision recheck.
            if (operation.content?.kind === 'stagedMedia') {
                stagedMediaClaims.push(Object.freeze({
                    operationIndex,
                    handle: operation.content.handle,
                    claimant: { composer: input.composer, attachmentInstanceId: generatedId },
                }));
            }
            const next: ComposerAttachmentViewV1 = {
                v: 1,
                instanceId: generatedId,
                attachment: authority.identity,
                key: operation.value.key,
                value: operation.value.value,
                presentation: {
                    ...operation.value.presentation,
                    typeLabel: authority.typeLabel,
                },
                availability: sameIdentity?.availability ?? { status: 'ready' },
                ...(content === undefined ? {} : { content }),
            };
            upsertComposerAttachment(attachments, next, replacementIndexes);
            attachmentInstanceIds.push(generatedId);
            continue;
        }

        if (operation.kind !== 'attachment.update' && operation.kind !== 'attachment.remove') {
            continue;
        }

        const existingIndex = attachments.findIndex((attachment) => attachment.instanceId === operation.instanceId);
        if (existingIndex < 0) {
            return { ok: false, result: invalidOperation(operationIndex, 'attachment_not_found') };
        }
        if (operation.kind === 'attachment.remove') {
            attachments.splice(existingIndex, 1);
            continue;
        }

        const existing = attachments[existingIndex]!;
        attachments[existingIndex] = {
            ...existing,
            value: operation.update.value,
            presentation: operation.update.presentation
                ? { ...operation.update.presentation, typeLabel: existing.presentation.typeLabel }
                : existing.presentation,
        };
    }
    return { ok: true, attachments, attachmentInstanceIds, stagedMediaClaims };
}

/**
 * A completed staged-media claim is retained while any next attachment still
 * owns it. The key intentionally names only carrier ownership/identity facts,
 * never a path, URI, reader, or bytes.
 */
function composerStagedMediaHandleKey(handle: ComposerContentHandleV1): string {
    return [
        handle.executionTarget.serverId,
        handle.executionTarget.machineId,
        handle.owner.pluginId,
        handle.owner.localId,
        handle.id,
    ].map(encodePart).join('');
}

export function readReleasedComposerStagedMediaHandles(input: Readonly<{
    composer: ComposerRefV1;
    previous: readonly ComposerAttachmentViewV1[];
    next: readonly ComposerAttachmentViewV1[];
}>): readonly Readonly<{
    handle: ComposerContentHandleV1;
    claimant: Readonly<{ composer: ComposerRefV1; attachmentInstanceId: string }>;
}>[] {
    const retained = new Set(input.next.flatMap((attachment) => (
        attachment.content?.kind === 'stagedMedia'
            ? [composerStagedMediaHandleKey(attachment.content.handle)]
            : []
    )));
    const released = new Map<string, Readonly<{
        handle: ComposerContentHandleV1;
        claimant: Readonly<{ composer: ComposerRefV1; attachmentInstanceId: string }>;
    }>>();
    for (const attachment of input.previous) {
        if (attachment.content?.kind !== 'stagedMedia') continue;
        const key = composerStagedMediaHandleKey(attachment.content.handle);
        if (!retained.has(key)) {
            released.set(key, {
                handle: attachment.content.handle,
                claimant: { composer: input.composer, attachmentInstanceId: attachment.instanceId },
            });
        }
    }
    return [...released.values()];
}

export function releaseComposerStagedMedia(
    handle: ComposerContentHandleV1,
    claimant?: Readonly<{ composer: ComposerRefV1; attachmentInstanceId: string }>,
): void {
    // The carrier owns idempotence and bounded retention; the UI creates no
    // retry/cache state. Callers use this only after a committed discard or to
    // retire a late unattached pick.
    void releaseComposerContent(handle, claimant ? { claimant } : undefined).catch(() => undefined);
}

/** One validated, not-yet-committed transaction application. */
type PreparedComposerPresentationTransactionApply = Readonly<{
    target: CommittableComposerPresentationTarget;
    requiresRegisteredTargetCurrent: boolean;
    snapshot: ComposerSnapshotV1;
    expectedRevision: number;
    text: string;
    references: readonly ComposerMentionRef[];
    attachments: readonly ComposerAttachmentViewV1[];
    attachmentInstanceIds: readonly string[];
    insertedReferenceRefs: readonly string[];
    /** Publication claims the caller must admit before this plan may commit. */
    stagedMediaClaims: readonly Readonly<{
        operationIndex: number;
        handle: ComposerContentHandleV1;
        claimant: Readonly<{ composer: ComposerRefV1; attachmentInstanceId: string }>;
    }>[];
    selection: ComposerSnapshotV1['selection'];
    reviewComments: Readonly<{ workspaceScope: WorkspaceScopeBase; comments: readonly ReviewCommentDraft[] }> | null;
}>;

function readReviewCommentWorkspace(target: ComposerPresentationTarget, ref: ComposerRefV1): WorkspaceScopeBase | null {
    // The document names the Account and the Session owns placement.
    // An author cannot redirect a review chip to an arbitrary workspace.
    if (ref.kind !== 'session') return null;
    const scope = target.readScope?.();
    if (!scope || !areServerAccountScopesEqual(scope, getActiveServerAccountScope())) return null;
    return resolveWorkspaceTargetForSession({ ...scope, sessionId: ref.sessionId });
}

/**
 * Validates one transaction against its target without committing. All target
 * adapters provide is a snapshot/commit bridge to their incumbent owner;
 * validation, conflict, and reference reconciliation live here. Attachment
 * authority enters only through the controller-created resolver below, never
 * through a transaction.
 */
function prepareComposerPresentationTransactionApply(input: Readonly<{
    request: ComposerPresentationTransactionRequest;
    attachmentAuthorityResolver: ComposerPresentationAttachmentAuthorityResolver | null;
    admittedContributor: ComposerPresentationAdmittedContributor | null;
    /** The mounted host's private current target, if this call has one. */
    executionTarget?: SessionExecutionTargetV1;
    /**
     * Omitted uses the exact generic target resolution (including the
     * persisted Session fallback); explicit null is a deliberate
     * registered-only refusal.
     */
    target?: ComposerPresentationTarget | null;
    reviewDraftOnly?: boolean;
}>):
    | Readonly<{ ok: true; prepared: PreparedComposerPresentationTransactionApply }>
    | Readonly<{ ok: false; result: ComposerTransactionResultV1 }> {
    const { request } = input;
    const target = input.target === undefined ? readTarget(request.ref) : input.target;
    if (!isCommittableComposerPresentationTarget(target)) {
        return { ok: false, result: { status: 'composerUnavailable' } };
    }
    const transaction = ComposerTransactionV1Schema.safeParse(request.transaction);
    if (!transaction.success) {
        return { ok: false, result: invalidOperation(0, 'invalid_transaction') };
    }
    if (input.reviewDraftOnly && (transaction.data.operations.length === 0
        || transaction.data.operations.some(operation => operation.kind !== 'reviewComment.add'))) {
        return { ok: false, result: { status: 'composerUnavailable' } };
    }
    const snapshot = target.readSnapshot();
    if (snapshot.revision !== transaction.data.expectedRevision) {
        return { ok: false, result: { status: 'conflict', currentRevision: snapshot.revision } };
    }
    if (!snapshot.state.editable) return { ok: false, result: { status: 'notEditable' } };

    const reviewOperations = transaction.data.operations.flatMap((operation, operationIndex) => (
        operation.kind === 'reviewComment.add' ? [{ comment: operation.comment, operationIndex }] : []
    ));
    const reviewWorkspace = reviewOperations.length > 0 ? readReviewCommentWorkspace(target, request.ref) : null;
    if (reviewOperations.length > 0 && !reviewWorkspace) {
        return { ok: false, result: invalidOperation(reviewOperations[0]!.operationIndex, 'review_comment_workspace_unavailable') };
    }

    let text = resolveTextMutation({ snapshot, operations: transaction.data.operations });
    if (!text.ok) return { ok: false, result: text.result };
    let references = resolveReferences({
        snapshot,
        operations: transaction.data.operations,
        nextText: text.text,
        edits: text.edits,
    });
    if (!references.ok) return { ok: false, result: references.result };
    const insertedReferenceRefs = transaction.data.operations.flatMap(operation => operation.kind === 'reference.insert' ? [operation.reference.ref] : []);
    const attachments = resolveAttachments({
        target,
        composer: request.ref,
        snapshot,
        operations: transaction.data.operations,
        attachmentAuthorityResolver: input.attachmentAuthorityResolver,
        admittedContributor: input.admittedContributor,
        executionTarget: readComposerMediaExecutionTarget(input.executionTarget),
    });
    if (!attachments.ok) return { ok: false, result: attachments.result };
    const additions = transaction.data.operations.filter(operation => operation.kind === 'attachment.add');
    // The attachment owner mints identity first; the insertion owner then binds it
    // in this same revision, before either the tray or the text is published.
    const mentions = additions.flatMap((operation, index) => operation.mentionAt
        ? [{ range: operation.mentionAt, instanceId: attachments.attachmentInstanceIds[index]!, index }] : []);
    mentions.sort((a, b) => b.range.start - a.range.start || b.index - a.index);
    const attachmentByInstanceId = mentions.length > 0
        ? new Map(attachments.attachments.map(item => [item.instanceId, item] as const))
        : null;
    for (const mention of mentions) {
        const attachment = attachmentByInstanceId?.get(mention.instanceId);
        if (!attachment) continue;
        const insertionSnapshot = { ...snapshot, text: text.text, references: references.references, selection: mention.range };
        const operations = planComposerReferenceInsertion({ snapshot: insertionSnapshot, at: { kind: 'caret' },
            reference: { kind: INLINE_REFERENCE_ATTACHMENT_SCHEME_V1,
                ref: buildMentionRefV1(INLINE_REFERENCE_ATTACHMENT_SCHEME_V1, attachment.instanceId),
                label: attachment.presentation.label } });
        const insertedText = resolveTextMutation({ snapshot: insertionSnapshot, operations });
        if (!insertedText.ok) return { ok: false, result: insertedText.result };
        const insertedReferences = resolveReferences({ snapshot: insertionSnapshot, operations,
            nextText: insertedText.text, edits: insertedText.edits });
        if (!insertedReferences.ok) return { ok: false, result: insertedReferences.result };
        text = insertedText;
        references = insertedReferences;
        insertedReferenceRefs.push(operations[1].reference.ref);
    }
    const remainingAttachmentIds = new Set(attachments.attachments.map((attachment) => attachment.instanceId));
    const removedAttachmentIds = snapshot.attachments
        .filter((attachment) => !remainingAttachmentIds.has(attachment.instanceId))
        .map((attachment) => attachment.instanceId);
    const cleanupOperations = planComposerAttachmentReferenceRemoval({ text: text.text, references: references.references }, removedAttachmentIds);
    const cleanupSnapshot = { ...snapshot, text: text.text, references: references.references };
    const cleanedText = resolveTextMutation({ snapshot: cleanupSnapshot, operations: cleanupOperations });
    if (!cleanedText.ok) return { ok: false, result: cleanedText.result };
    const cleanedReferences = resolveReferences({ snapshot: cleanupSnapshot, operations: cleanupOperations,
        nextText: cleanedText.text, edits: cleanedText.edits });
    if (!cleanedReferences.ok) return { ok: false, result: cleanedReferences.result };
    // Unchanged text and references keep the original reference array. Leave
    // the editor's selection alone when neither was edited.
    const selection = cleanedReferences.references === snapshot.references
        ? undefined
        : clampSelection(snapshot.selection, text.text.length);
    const mapSelectionOffset = (offset: number) => offset - cleanedText.edits.reduce((removed, edit) => (
        removed + Math.max(0, Math.min(offset, edit.end) - edit.start)
    ), 0);
    return {
        ok: true,
        prepared: Object.freeze({
            target,
            requiresRegisteredTargetCurrent: input.target === undefined
                && resolveRegisteredTarget(composerRefV1Key(request.ref)) === target,
            snapshot,
            expectedRevision: transaction.data.expectedRevision,
            text: cleanedText.text,
            references: cleanedReferences.references,
            attachments: attachments.attachments,
            attachmentInstanceIds: attachments.attachmentInstanceIds,
            insertedReferenceRefs,
            stagedMediaClaims: attachments.stagedMediaClaims,
            selection: selection ? {
                start: snapComposerReferenceOffset(mapSelectionOffset(selection.start), cleanedReferences.references),
                end: snapComposerReferenceOffset(mapSelectionOffset(selection.end), cleanedReferences.references),
            } : undefined,
            reviewComments: reviewWorkspace ? { workspaceScope: reviewWorkspace, comments: reviewOperations.map(({ comment }) => comment) } : null,
        }),
    };
}

function commitComposerPresentationTransactionApply(
    prepared: PreparedComposerPresentationTransactionApply,
    ref: ComposerRefV1,
    admittedClaims: readonly Readonly<{
        handle: ComposerContentHandleV1;
        claimant: Readonly<{ composer: ComposerRefV1; attachmentInstanceId: string }>;
    }>[] = [],
    discussionSource?: ComposerPresentationDocumentMutation['sessionDiscussionSelectionSourceV1'],
): ComposerTransactionResultV1 {
    if (prepared.reviewComments) {
        const currentWorkspace = readReviewCommentWorkspace(prepared.target, ref);
        if (!currentWorkspace || buildWorkspaceCacheKey(currentWorkspace) !== buildWorkspaceCacheKey(prepared.reviewComments.workspaceScope)) {
            return { status: 'composerUnavailable' };
        }
    }
    const committed = prepared.target.commitDocument({
        expectedRevision: prepared.expectedRevision,
        mutation: {
            text: prepared.text,
            ...(prepared.selection ? { selection: prepared.selection } : {}),
            references: prepared.references,
            attachments: prepared.attachments,
            ...(discussionSource ? { sessionDiscussionSelectionSourceV1: discussionSource } : {}),
        },
    });
    if (committed.status !== 'applied') return committed;
    const scope = prepared.target.readScope?.();
    if (scope) {
        recordComposerReferencePublication({ scope, insertedRefs: prepared.insertedReferenceRefs,
            next: { text: prepared.text, references: prepared.references },
            workspace: prepared.target.readReferenceWorkspace?.()
                ?? (ref.kind === 'session' ? resolveWorkspaceTargetForSession({ ...scope, sessionId: ref.sessionId }) : null) });
    }
    // Validation and document currentness must succeed before publishing host
    // chips through the very same writer used by editor/diff/Problems Ask.
    if (prepared.reviewComments) {
        for (const comment of prepared.reviewComments.comments) {
            upsertWorkspaceReviewCommentDraft(prepared.reviewComments.workspaceScope, comment);
        }
    }
    for (const released of readReleasedComposerStagedMediaHandles({
        composer: ref,
        previous: prepared.snapshot.attachments,
        next: prepared.attachments,
    })) {
        releaseComposerStagedMedia(released.handle, released.claimant);
    }
    // A transaction may introduce a staged handle and remove it again before
    // publication (for example, an add followed by a remove of the generated
    // instance). The ordinary previous->next diff cannot see that handle, so
    // release only the claims this attempt newly acquired when no final
    // attachment retains the exact stage.
    const retainedHandles = new Set(prepared.attachments.flatMap((attachment) => (
        attachment.content?.kind === 'stagedMedia'
            ? [composerStagedMediaHandleKey(attachment.content.handle)]
            : []
    )));
    for (const admitted of admittedClaims) {
        if (!retainedHandles.has(composerStagedMediaHandleKey(admitted.handle))) {
            releaseComposerStagedMedia(admitted.handle, admitted.claimant);
        }
    }
    if (prepared.target.commitDocumentEmitsChange !== true) emit(ref);
    return {
        status: 'applied',
        revision: committed.revision,
        ...(prepared.attachmentInstanceIds.length > 0
            ? { attachmentInstanceIds: [...prepared.attachmentInstanceIds] }
            : {}),
    };
}

/**
 * The synchronous transaction executor. It cannot admit staged-media custody,
 * so a transaction that would publish new staged content refuses typed rather
 * than publishing unclaimed. Generic host text/reference transactions — and
 * every attachment value/removal flow — stay fully synchronous.
 */
function applyComposerPresentationTransactionAtOwner(input: Readonly<{
    request: ComposerPresentationTransactionRequest;
    attachmentAuthorityResolver: ComposerPresentationAttachmentAuthorityResolver | null;
    admittedContributor: ComposerPresentationAdmittedContributor | null;
    executionTarget?: SessionExecutionTargetV1;
    target?: ComposerPresentationTarget | null;
    reviewDraftOnly?: boolean;
    isTargetCurrent?: (target: ComposerPresentationTarget) => boolean;
    discussionSource?: ComposerPresentationDocumentMutation['sessionDiscussionSelectionSourceV1'];
    onAppliedReferences?: (references: readonly ComposerMentionRef[]) => void;
}>): ComposerTransactionResultV1 {
    if (input.target && input.isTargetCurrent?.(input.target) === false) {
        return { status: 'composerUnavailable' };
    }
    const prepared = prepareComposerPresentationTransactionApply(input);
    if (!prepared.ok) return prepared.result;
    if (input.isTargetCurrent?.(prepared.prepared.target) === false) {
        return { status: 'composerUnavailable' };
    }
    if (prepared.prepared.stagedMediaClaims.length > 0) {
        return invalidOperation(prepared.prepared.stagedMediaClaims[0]!.operationIndex, 'staged_media_custody_required');
    }
    const result = commitComposerPresentationTransactionApply(prepared.prepared, input.request.ref, [], input.discussionSource);
    if (result.status === 'applied') input.onAppliedReferences?.(prepared.prepared.references);
    return result;
}

/**
 * Releases publication claims this applier admitted for a transaction that
 * never committed. A claim is kept only when the exact attachment (same
 * instance id and handle) is already present in the current document — the
 * losing side of a concurrent double-apply must not strip the winner's
 * custody.
 */
async function releaseUnpublishedStagedMediaClaims(
    prepared: PreparedComposerPresentationTransactionApply,
    admittedClaims: readonly Readonly<{
        handle: ComposerContentHandleV1;
        claimant: Readonly<{ composer: ComposerRefV1; attachmentInstanceId: string }>;
    }>[],
    observerSignal?: AbortSignal,
): Promise<void> {
    if (admittedClaims.length === 0) return;
    let currentAttachments: readonly ComposerAttachmentViewV1[];
    try {
        const snapshot = prepared.target.readSnapshot?.();
        if (!snapshot) return;
        currentAttachments = snapshot.attachments;
    } catch {
        return;
    }
    await Promise.all(admittedClaims.map(async (claim) => {
        const published = currentAttachments?.some((attachment) => (
            attachment.instanceId === claim.claimant.attachmentInstanceId
            && attachment.content?.kind === 'stagedMedia'
            && composerStagedMediaHandleKey(attachment.content.handle) === composerStagedMediaHandleKey(claim.handle)
        ));
        if (!published) {
            await releaseComposerContent(claim.handle, { claimant: claim.claimant, observerSignal }).catch(() => undefined);
        }
    }));
}

/**
 * The attachment-capable application used by the mounted Host API. After all
 * validation passes and before the owner's final revision recheck/commit, it
 * claims every staged-media handle this transaction would publish at the
 * existing transfer-store claimant owner. Custody conflicts and unavailable
 * transfer paths refuse typed; nothing publishes unclaimed.
 */
function isCustodyAttemptCurrent(input: Readonly<{
    plan: PreparedComposerPresentationTransactionApply;
    ref: ComposerRefV1;
    signal?: AbortSignal;
    isCurrent?: () => boolean;
    isTargetCurrent?: (target: ComposerPresentationTarget) => boolean;
}>): boolean {
    if (input.signal?.aborted) return false;
    if (input.isCurrent?.() === false) return false;
    if (input.isTargetCurrent?.(input.plan.target) === false) return false;
    if (!isComposerPresentationTargetCurrent(input.plan.target)) return false;
    return !input.plan.requiresRegisteredTargetCurrent
        || resolveRegisteredTarget(composerRefV1Key(input.ref)) === input.plan.target;
}

async function applyComposerPresentationTransactionWithAttachmentCustody(input: Readonly<{
    request: ComposerPresentationTransactionRequest;
    attachmentAuthorityResolver: ComposerPresentationAttachmentAuthorityResolver | null;
    admittedContributor: ComposerPresentationAdmittedContributor | null;
    executionTarget?: SessionExecutionTargetV1;
    signal?: AbortSignal;
    isCurrent?: () => boolean;
    target?: ComposerPresentationTarget | null;
    isTargetCurrent?: (target: ComposerPresentationTarget) => boolean;
}>): Promise<ComposerTransactionResultV1> {
    const prepared = prepareComposerPresentationTransactionApply(input);
    if (!prepared.ok) return prepared.result;
    const plan = prepared.prepared;
    const remainsCurrent = (): boolean => isCustodyAttemptCurrent({
        plan,
        ref: input.request.ref,
        signal: input.signal,
        isCurrent: input.isCurrent,
        isTargetCurrent: input.isTargetCurrent,
    });
    if (plan.stagedMediaClaims.length === 0) {
        if (!remainsCurrent()) {
            return { status: 'composerUnavailable' };
        }
        return commitComposerPresentationTransactionApply(plan, input.request.ref);
    }
    if (!remainsCurrent()) {
        return { status: 'composerUnavailable' };
    }
    const admittedClaims: Array<Readonly<{
        handle: ComposerContentHandleV1;
        claimant: Readonly<{ composer: ComposerRefV1; attachmentInstanceId: string }>;
    }>> = [];
    for (const claim of plan.stagedMediaClaims) {
        const outcome = input.signal
            ? await claimComposerContent(claim.handle, claim.claimant, { signal: input.signal })
            : await claimComposerContent(claim.handle, claim.claimant);
        if (!remainsCurrent()) {
            if (outcome.status === 'claimed' && outcome.newlyAcquired) {
                admittedClaims.push(claim);
            }
            await releaseUnpublishedStagedMediaClaims(plan, admittedClaims, input.signal);
            return { status: 'composerUnavailable' };
        }
        if (outcome.status === 'claimed') {
            // A restart/retry rejoin does not belong to this attempt, so a
            // later revision conflict must not release it. Only the atomic
            // first claimant is eligible for rollback cleanup.
            if (outcome.newlyAcquired) admittedClaims.push(claim);
            continue;
        }
        // The transaction must not commit with partial custody. Only the
        // claims this attempt admitted are released, and even those only when
        // the exact attachment did not already win a concurrent publication.
        await releaseUnpublishedStagedMediaClaims(plan, admittedClaims, input.signal);
        return outcome.status === 'claimedElsewhere'
            ? invalidOperation(claim.operationIndex, 'staged_media_custody_conflict')
            : { status: 'composerUnavailable' };
    }
    if (!remainsCurrent()) {
        await releaseUnpublishedStagedMediaClaims(plan, admittedClaims, input.signal);
        return { status: 'composerUnavailable' };
    }
    const committed = commitComposerPresentationTransactionApply(plan, input.request.ref, admittedClaims);
    if (committed.status !== 'applied') {
        await releaseUnpublishedStagedMediaClaims(plan, admittedClaims, input.signal);
    }
    return committed;
}

/**
 * Creates the one attachment-capable document applier for a mounted Composer
 * composition. The composition owner supplies its current daemon-admitted
 * attachment projection at admission; individual control calls carry only their own
 * exact admitted contributor and an intact transaction.
 */
export function createComposerPresentationTransactionApplier(input: Readonly<{
    composerAttachmentsById: Readonly<Record<string, PluginUiComposerAttachmentProjection>>;
    /** Captured Account document scope, independent of a plugin's execution Machine. */
    scope?: ServerAccountScope | null;
    /**
     * Binds a mounted Session composition to its exact Home. When supplied,
     * every commit refuses rather than falling back to the Session-id-only
     * generic Composer registry.
     */
    sessionAddress?: SessionAddress | null;
    /**
     * Resolves declared attachment titles for the current locale before they are
     * frozen into the persisted record. A composition that cannot reach the
     * translation projection keeps the author's declared fallback.
     */
    localize?: PluginLocalizedTextResolver;
}>): ComposerPresentationTransactionApplier {
    const address = input.sessionAddress
        ? normalizeSessionAddress(input.sessionAddress.serverId, input.sessionAddress.sessionId)
        : null;
    const resolveExactOwner = (ref: ComposerRefV1): Readonly<{
        target: ComposerPresentationTarget | null;
        isTargetCurrent: (target: ComposerPresentationTarget) => boolean;
    }> | undefined => {
        if (ref.kind !== 'session' && input.scope !== undefined) {
            const scope = input.scope;
            const target = scope ? resolveScopedMountedComposerTarget(ref, scope) : null;
            return {
                target,
                isTargetCurrent: candidate => target !== null && candidate === target
                    && scope !== null && resolveScopedMountedComposerTarget(ref, scope) === target,
            };
        }
        if (input.sessionAddress === undefined) return undefined;
        if (!address || ref.kind !== 'session' || ref.sessionId !== address.sessionId) {
            return Object.freeze({ target: null, isTargetCurrent: () => false });
        }
        const addressKey = sessionAddressKey(address);
        const readExactTarget = (): ComposerPresentationTarget | null => input.scope === undefined
            ? resolveQualifiedSessionTarget(addressKey)
            : input.scope && sessionAddressKey({ serverId: input.scope.serverId, sessionId: ref.sessionId }) === addressKey
                ? resolveScopedMountedComposerTarget(ref, input.scope)
                : null;
        const target = readExactTarget();
        return Object.freeze({
            target,
            isTargetCurrent: (candidate) => (
                target !== null
                && candidate === target
                && readExactTarget() === target
                && isComposerPresentationTargetCurrent(target)
            ),
        });
    };
    return Object.freeze({
        apply: (request) => {
            const exactOwner = resolveExactOwner(request.ref);
            return applyComposerPresentationTransactionAtOwner({
                request,
                attachmentAuthorityResolver: createAttachmentAuthorityResolver(input),
                admittedContributor: request.admittedContributor,
                ...(request.executionTarget ? { executionTarget: request.executionTarget } : {}),
                ...(exactOwner === undefined
                    ? {}
                    : {
                        target: exactOwner.target,
                        isTargetCurrent: exactOwner.isTargetCurrent,
                    }),
            });
        },
        applyWithAttachmentCustody: (request) => {
            const exactOwner = request.mountedTarget ?? resolveExactOwner(request.ref);
            return applyComposerPresentationTransactionWithAttachmentCustody({
                request,
                attachmentAuthorityResolver: createAttachmentAuthorityResolver(input),
                admittedContributor: request.admittedContributor,
                ...(request.executionTarget ? { executionTarget: request.executionTarget } : {}),
                ...(request.signal ? { signal: request.signal } : {}),
                ...(request.isCurrent ? { isCurrent: request.isCurrent } : {}),
                ...(exactOwner === undefined
                    ? {}
                    : {
                        target: exactOwner.target,
                        isTargetCurrent: exactOwner.isTargetCurrent,
                    }),
            });
        },
        resolveAttachmentIdentity: (request) => (
            createAttachmentAuthorityResolver(input)(request)?.identity ?? null
        ),
    });
}

/**
 * The public direct entry point remains unprivileged for incumbent host paths
 * such as daemon text/reference transactions and host-owned attachment removal.
 * Attachment add/update requires a composition-bound applier above.
 */
export function applyComposerPresentationTransaction(
    request: ComposerPresentationTransactionRequest,
): ComposerTransactionResultV1 {
    return applyComposerPresentationTransactionAtOwner({
        request,
        attachmentAuthorityResolver: null,
        admittedContributor: null,
    });
}

function resolveScopedMountedComposerTarget(
    ref: ComposerRefV1,
    scope: ServerAccountScope,
    requirePresented = true,
): ComposerPresentationTarget | null {
    const registrations = ref.kind === 'session'
        ? qualifiedSessionTargets.get(sessionAddressKey({ serverId: scope.serverId, sessionId: ref.sessionId }))
        : targets.get(composerRefV1Key(ref));
    const target = resolveTargetRegistration(registrations?.filter(isDocumentPresentationTarget).filter(candidate => {
        if (!candidate.readScope) return ref.kind === 'session';
        try { return areServerAccountScopesEqual(candidate.readScope(), scope); }
        catch { return false; }
    }));
    return target && (!requirePresented || isComposerPresentationTargetPresented(target)) ? target : null;
}

/** Snapshot reads retain exact New Session documents across navigation; effects still require presentation. */
function resolveScopedMountedComposerSnapshotTarget(ref: ComposerRefV1, scope: ServerAccountScope): ComposerPresentationTarget | null {
    return resolveScopedMountedComposerTarget(ref, scope, ref.kind !== 'newSession');
}

/** Scope-ready physical retention is independent of visibility; document operations keep their presented-only fences. */
export function isScopedMountedComposerPresentationTargetReady(
    ref: ComposerRefV1,
    scope: ServerAccountScope | null | undefined,
): boolean {
    return scope != null && resolveScopedMountedComposerTarget(ref, scope, false) !== null;
}

function readScopedMountedComposerTarget(ref: ComposerRefV1, scope: ServerAccountScope, snapshot = false): ComposerPresentationTarget | null {
    if (!areServerAccountScopesEqual(getActiveServerAccountScope(), scope)) return null;
    return snapshot ? resolveScopedMountedComposerSnapshotTarget(ref, scope) : resolveScopedMountedComposerTarget(ref, scope);
}

/** Reads the exact live document without treating a retained New Session opener as closed. */
export function readMountedComposerPresentationSnapshot(request: Readonly<{
    ref: ComposerRefV1;
    scope: ServerAccountScope;
}>): ComposerSnapshotV1 | null {
    return readScopedMountedComposerTarget(request.ref, request.scope, true)?.readSnapshot?.() ?? null;
}

/** Annotation resolves through the same scoped mounted registration as composer transactions. */
export function readMountedComposerPickedAttachments(request: Readonly<{
    ref: ComposerRefV1;
    scope: ServerAccountScope;
    editable: boolean;
}>): ComposerPickedAttachmentsPort | null {
    const target = readScopedMountedComposerTarget(request.ref, request.scope);
    if (!target || (request.editable && target.readSnapshot?.().state.editable !== true)) return null;
    return target.readPickedAttachments?.() ?? null;
}

export function readMountedComposerAttachmentComposition(request: Readonly<{
    ref: ComposerRefV1;
    scope: ServerAccountScope;
}>): ComposerPresentationAttachmentComposition | null {
    try { return readScopedMountedComposerTarget(request.ref, request.scope)?.readAttachmentComposition?.() ?? null; }
    catch { return null; }
}

export function isMountedComposerAttachmentCompositionLoading(request: Readonly<{
    ref: ComposerRefV1;
    scope: ServerAccountScope;
}>): boolean {
    return readScopedMountedComposerTarget(request.ref, request.scope)?.isAttachmentCompositionLoading?.() === true;
}

/** Placement needs a mounted composer; review drafts also use the retained Session document. */
export function applyMountedComposerPresentationTransaction(request: ComposerPresentationTransactionRequest & Readonly<{
    scope: ServerAccountScope;
    signal?: AbortSignal;
    attachmentContributor?: PluginContributionIdentityV1;
}>): ComposerTransactionResultV1 {
    const mounted = readScopedMountedComposerTarget(request.ref, request.scope);
    const target = mounted ?? (request.ref.kind === 'session' ? readTarget(request.ref, request.scope) : null);
    if (!target || request.signal?.aborted) return { status: 'composerUnavailable' };
    const composition = readMountedComposerAttachmentComposition(request);
    const selected = request.attachmentContributor;
    const entry = selected ? composition?.composerAttachmentsById[buildQualifiedPluginContributionKey(selected)] : null;
    // The request selects a current declaration only. Generation and authority
    // come from the mounted composition, never from the caller or carry.
    const admitted = entry && selected && entry.identity.pluginId === selected.pluginId && entry.identity.localId === selected.localId
        ? { identity: entry.identity, occurrenceId: entry.occurrenceId } : null;
    const attachmentAuthorityResolver = admitted && composition && entry
        ? createAttachmentAuthorityResolver({ ...composition, composerAttachmentsById: { [entry.id]: entry } }) : null;
    return applyComposerPresentationTransactionAtOwner({
        request, target, attachmentAuthorityResolver, admittedContributor: admitted, reviewDraftOnly: !mounted,
        isTargetCurrent: candidate => !request.signal?.aborted && (mounted
            ? readScopedMountedComposerTarget(request.ref, request.scope) === candidate
            : isComposerPresentationTargetCurrent(candidate)),
    });
}

/** Direct person input edits the retained Session draft even when no composer is mounted. */
export function applySessionDraftComposerTransaction(request: ComposerPresentationTransactionRequest & Readonly<{
    ref: Extract<ComposerRefV1, { kind: 'session' }>;
    scope: ServerAccountScope;
    sessionBinding?: SessionComposerDocumentBinding;
}>): ComposerTransactionResultV1 {
    return applyComposerPresentationTransactionAtOwner({
        request, target: readTarget(request.ref, request.scope, request.sessionBinding),
        attachmentAuthorityResolver: null, admittedContributor: null,
        isTargetCurrent: isComposerPresentationTargetCurrent,
    });
}

/** Writes admitted host content through the same revisioned composer as text and plugin attachments. */
export function appendHostComposerAttachment(input: Readonly<{
    ref: ComposerRefV1;
    scope: ServerAccountScope;
    attachment: PortableComposerAttachmentV1;
    sessionBinding?: SessionComposerDocumentBinding;
}>): ComposerTransactionResultV1 {
    const target = readTarget(input.ref, input.scope, input.sessionBinding);
    if (!isCommittableComposerPresentationTarget(target)) return { status: 'composerUnavailable' };
    const snapshot = target.readSnapshot();
    if (!snapshot.state.editable) return { status: 'notEditable' };
    if (!snapshot.capabilities.attachments) return { status: 'composerUnavailable' };
    const isCurrentScreen = equalContributionIdentity(input.attachment.attachment, CURRENT_UI_CONTEXT_ATTACHMENT_IDENTITY_V1);
    const { sameIdentity, replacementIndexes } = readComposerAttachmentUpsert(
        snapshot.attachments, input.attachment, isCurrentScreen ? 'one' : 'many',
    );
    if (sameIdentity && !isCurrentScreen) return { status: 'applied', revision: snapshot.revision };
    if (replacementIndexes.length === 0) {
        const limit = composerAttachmentLimit(snapshot.attachments.length + 1);
        if (limit) return limit;
    }
    const attachments = [...snapshot.attachments];
    upsertComposerAttachment(attachments, {
        ...input.attachment,
        instanceId: sameIdentity?.instanceId ?? input.attachment.instanceId,
        availability: { status: 'ready' },
    }, replacementIndexes);
    const result = target.commitDocument({ expectedRevision: snapshot.revision, mutation: {
        text: snapshot.text,
        selection: snapshot.selection,
        references: snapshot.references,
        attachments,
    } });
    if (result.status === 'applied' && target.commitDocumentEmitsChange !== true) emit(input.ref);
    return result;
}

export function insertComposerAttachmentReferences(input: Readonly<{
    ref: ComposerRefV1;
    scope: ServerAccountScope;
    items: readonly ComposerAttachmentInsertionItem[];
    placement?: 'caret' | 'appendParagraph';
    sessionBinding?: SessionComposerDocumentBinding;
    discussionSource?: ComposerPresentationDocumentMutation['sessionDiscussionSelectionSourceV1'];
    onAppliedReferences?: (references: readonly ComposerMentionRef[]) => void;
}>): ComposerTransactionResultV1 {
    const target = readTarget(input.ref, input.scope, input.sessionBinding);
    const snapshot = target?.readSnapshot?.();
    if (!snapshot) return { status: 'composerUnavailable' };
    const noChanges = () => {
        input.onAppliedReferences?.(snapshot.references);
        return { status: 'applied' as const, revision: snapshot.revision };
    };
    if (input.items.length === 0) return noChanges();
    if (input.placement === 'appendParagraph') {
        const next = planComposerAttachmentAppend({ snapshot, items: input.items });
        const text = next.text.slice(snapshot.text.length);
        const inserted = next.references.slice(snapshot.references.length);
        if (!text && inserted.length === 0) return noChanges();
        return applyComposerPresentationTransactionAtOwner({
            request: { ref: input.ref, transaction: { expectedRevision: snapshot.revision,
                operations: [{ kind: 'text.insert', position: { offset: snapshot.text.length }, text },
                    ...inserted.map(reference => ({ kind: 'reference.insert' as const, reference }))] } },
            target, attachmentAuthorityResolver: null, admittedContributor: null,
            discussionSource: input.discussionSource, onAppliedReferences: input.onAppliedReferences,
        });
    }
    let working = snapshot;
    let firstEdit: ReturnType<typeof planComposerReferenceInsertion>[0] | undefined;
    const inserted: ComposerMentionRef[] = [];
    const insertText = (value: string): ComposerTransactionResultV1 | null => {
        if (!value) return null;
        const range = working.selection ?? { start: working.text.length, end: working.text.length };
        const edit = { kind: 'text.replaceRange' as const, range, text: value };
        const text = resolveTextMutation({ snapshot: working, operations: [edit] });
        if (!text.ok) return text.result;
        const references = resolveReferences({ snapshot: working, operations: [edit], nextText: text.text, edits: text.edits });
        if (!references.ok) return references.result;
        firstEdit ??= edit;
        const cursor = range.start + value.length;
        working = { ...working, text: text.text, references: [...references.references], selection: { start: cursor, end: cursor } };
        return null;
    };
    // Compose all receipts against one private working snapshot, then publish once. The
    // insertion planner and transaction validator still own boundaries, spacing and rebasing.
    for (const [index, item] of input.items.entries()) {
        if ('text' in item) {
            const refusal = insertText(item.text);
            if (refusal) return refusal;
            if (item.text && index < input.items.length - 1) {
                const separatorRefusal = insertText('\n\n');
                if (separatorRefusal) return separatorRefusal;
            }
            continue;
        }
        const operations = planComposerReferenceInsertion({ snapshot: working, at: { kind: 'caret' },
            reference: readComposerInsertionReference(item) });
        const text = resolveTextMutation({ snapshot: working, operations });
        if (!text.ok) return text.result;
        const references = resolveReferences({ snapshot: working, operations, nextText: text.text, edits: text.edits });
        if (!references.ok) return references.result;
        const edit = operations[0];
        firstEdit ??= edit;
        const start = edit.kind === 'text.insert' ? edit.position.offset : edit.range.start;
        const cursor = start + edit.text.length;
        working = { ...working, text: text.text, references: [...references.references], selection: { start: cursor, end: cursor } };
        inserted.push(operations[1].reference);
        if (item.note) {
            const refusal = insertText(item.note + (index < input.items.length - 1 ? '\n\n' : ''));
            if (refusal) return refusal;
        }
    }
    if (!firstEdit) return noChanges();
    const range = firstEdit.kind === 'text.insert'
        ? { start: firstEdit.position.offset, end: firstEdit.position.offset } : firstEdit.range;
    const text = working.text.slice(range.start, working.text.length - (snapshot.text.length - range.end));
    const edit = { ...firstEdit, text };
    const result = applyComposerPresentationTransactionAtOwner({
        request: { ref: input.ref, transaction: { expectedRevision: snapshot.revision,
            operations: [edit, ...inserted.map(reference => ({ kind: 'reference.insert' as const, reference }))] } },
        target, attachmentAuthorityResolver: null, admittedContributor: null,
        discussionSource: input.discussionSource, onAppliedReferences: input.onAppliedReferences,
    });
    if (result.status === 'applied') {
        tryFocusVisualSessionComposer(target);
    }
    return result;
}

/** Upload drafts live outside the portable document; their chips still use its transaction owner. */
export function removeMountedComposerAttachmentReferences(input: Readonly<{
    ref: ComposerRefV1;
    scope: ServerAccountScope;
    attachmentId: string;
}>): void {
    const snapshot = readMountedComposerPresentationSnapshot(input);
    if (!snapshot) return;
    const operations = planComposerAttachmentReferenceRemoval(snapshot, [input.attachmentId]);
    if (operations.length === 0) return;
    applyMountedComposerPresentationTransaction({ ref: input.ref, scope: input.scope,
        transaction: { expectedRevision: snapshot.revision, operations } });
}

export function requestRegisteredComposerAttachmentPicker(request: Readonly<{
    ref: ComposerRefV1;
    scope: ServerAccountScope;
    signal?: AbortSignal;
}>): Readonly<{ status: 'opened' | 'notEditable' | 'unavailable' }> {
    const target = readScopedMountedComposerTarget(request.ref, request.scope);
    if (!target || request.signal?.aborted) return { status: 'unavailable' };
    const snapshot = target.readSnapshot?.();
    if (!snapshot) return { status: 'unavailable' };
    if (!snapshot.state.editable || snapshot.state.submitting || snapshot.state.inputLock?.mode === 'editAndSubmit') {
        return { status: 'notEditable' };
    }
    if (!snapshot.capabilities.attachments || !target.openAttachmentPicker) return { status: 'unavailable' };
    return { status: target.openAttachmentPicker() ? 'opened' : 'unavailable' };
}

export function registerComposerPresentationTarget(
    ref: ComposerRefV1,
    target: ComposerPresentationTarget,
): () => void {
    const remove = addTargetRegistration(targets, composerRefV1Key(ref), target);
    emit(ref);
    return () => {
        if (!remove()) return;
        emit(ref);
    };
}

export function readComposerPresentationTarget(ref: ComposerRefV1): ComposerPresentationTargetRead | null {
    const target = readTarget(ref);
    return target ? Object.freeze({ revision: target.readRevision(), replace: target.replace }) : null;
}

/** Focuses one exact mounted composer ref through the incumbent presentation registry. */
export function registerLocalDraftComposerFocus(key: string, target: ComposerPresentationFocusTarget): () => void {
    return addTargetRegistration(targets, `local-draft:${key}`, target);
}

export function requestLocalDraftComposerFocus(key: string): boolean {
    return tryFocusVisualSessionComposer(resolveTargetRegistration(targets.get(`local-draft:${key}`)));
}

export function requestRegisteredComposerFocus(ref: ComposerRefV1 | symbol): boolean {
    return tryFocusVisualSessionComposer(typeof ref === 'symbol'
        ? resolveTargetRegistration(targets.get(ref)) : readRegisteredTarget(ref));
}

/**
 * Sends one exact mounted composer's draft through that composer's own submission owner, for a host whose
 * primary sits outside the input (a sheet footer's Start). Null when no current composer can submit.
 * The host retains that composer's Account scope even when another Home has global focus.
 */
export function requestRegisteredComposerSubmit(request: Readonly<{
    ref: ComposerRefV1;
    scope: ServerAccountScope;
    /** The send's own options (a host that draws the input itself names the text it sends). */
    options?: Parameters<NonNullable<ComposerPresentationTarget['submitDraft']>>[0];
}>): ReturnType<NonNullable<ComposerPresentationTarget['submitDraft']>> | null {
    return resolveScopedMountedComposerTarget(request.ref, request.scope)?.submitDraft?.(request.options) ?? null;
}

/** Dismisses the keyboard through the exact incumbent input's own native command. */
export function requestRegisteredComposerBlur(ref: ComposerRefV1): boolean {
    const target = readRegisteredTarget(ref);
    return target?.blurComposer ? target.blurComposer() !== false : false;
}

/**
 * A host-local caller-input field has no addressable Composer document. Keep its
 * exact mounted focus target in the same registry without inventing a protocol
 * ref or exposing document/transaction authority for it.
 */
export function registerComposerFocusTarget(ref: symbol, target: ComposerPresentationFocusTarget): () => void {
    const remove = addTargetRegistration(targets, ref, target);
    return () => { remove(); };
}

/** Resolve exact Account and visual identity using the existing document registry. */
export function readRegisteredComposerPromptPickerTarget(options: Readonly<{
    ref?: ComposerRefV1;
    scope: ServerAccountScope;
}>): Readonly<{ composerRef: ComposerRefV1; target: ComposerPresentationTarget }> | null {
    const read = (target: ComposerPresentationTarget | null, focusedOnly: boolean) => {
        if (!target || !isComposerPresentationTargetCurrent(target) || !isComposerPresentationTargetPresented(target)
            || !areServerAccountScopesEqual(target.readScope?.(), options.scope)) return null;
        const snapshot = target.readSnapshot?.();
        return snapshot && (!focusedOnly || snapshot.state.focused)
            ? { composerRef: snapshot.ref, target } : null;
    };
    if (options.ref) return read(readScopedMountedComposerTarget(options.ref, options.scope), false);
    for (const registrations of Array.from(targets.values()).reverse()) {
        for (let index = registrations.length - 1; index >= 0; index -= 1) {
            const target = registrations[index]!;
            if (!isDocumentPresentationTarget(target)) continue;
            const found = read(target, true);
            if (found) return found;
        }
    }
    return null;
}

/** Prompt display uses the same mounted document/address owner as focus and edits. */
export function requestRegisteredComposerPromptPicker(options: Readonly<{
    ref?: ComposerRefV1;
    serverId?: string | null;
}>): ComposerRefV1 | null {
    const tryOpen = (target: ComposerPresentationTarget | null, focusedOnly: boolean): ComposerRefV1 | null => {
        if (!target?.openPromptPicker || !isComposerPresentationTargetCurrent(target)
            || !isComposerPresentationTargetPresented(target)) return null;
        try {
            const snapshot = target.readSnapshot?.();
            if (!snapshot?.state.editable || (focusedOnly && !snapshot.state.focused)) return null;
            return target.openPromptPicker() ? snapshot.ref : null;
        } catch {
            return null;
        }
    };
    if (options.ref) {
        if (options.ref.kind !== 'session') return tryOpen(readRegisteredTarget(options.ref), false);
        const address = normalizeSessionAddress(options.serverId ?? getActiveServerAccountScope()?.serverId, options.ref.sessionId);
        return address ? tryOpen(resolveQualifiedSessionTarget(sessionAddressKey(address)), false) : null;
    }
    for (const registrations of Array.from(targets.values()).reverse()) {
        for (let index = registrations.length - 1; index >= 0; index -= 1) {
            const target = registrations[index]!;
            if (!isDocumentPresentationTarget(target)) continue;
            const opened = tryOpen(target, true);
            if (opened) return opened;
        }
    }
    return null;
}

export function applyRegisteredNewSessionDirectoryIntent(ref: ComposerRefV1, intent: SessionDirectoryIntentV1, expectedScope?: Readonly<Partial<ServerAccountScope>>): boolean {
    if (ref.kind !== 'newSession') return false;
    const target = readRegisteredTarget(ref);
    if (!target || !isComposerPresentationTargetPresented(target)) return false;
    return target.applyNewSessionDirectoryIntent?.(intent, expectedScope) === true;
}

export async function applyRegisteredNewSessionModelIntent(ref: ComposerRefV1, intent: NewSessionDraftModelIntent, expectedScope?: Readonly<Partial<ServerAccountScope>>): Promise<boolean> {
    if (ref.kind !== 'newSession' && ref.kind !== 'session') return false;
    const target = expectedScope?.serverId && expectedScope.accountId
        ? resolveScopedMountedComposerTarget(ref, { serverId: expectedScope.serverId, accountId: expectedScope.accountId })
        : readRegisteredTarget(ref);
    if (!target || !isComposerPresentationTargetPresented(target)) return false;
    if (ref.kind === 'session') return await target.applyDraftModelIntent?.(intent, expectedScope) === true;
    return await target.applyNewSessionModelIntent?.(intent, expectedScope) === true;
}

export async function applyRegisteredNewSessionAgentIntent(ref: ComposerRefV1, intent: NewSessionDraftAgentIntent, expectedScope?: Readonly<Partial<ServerAccountScope>>): Promise<boolean> {
    if (ref.kind !== 'newSession' && ref.kind !== 'session') return false;
    const target = expectedScope?.serverId && expectedScope.accountId
        ? resolveScopedMountedComposerTarget(ref, { serverId: expectedScope.serverId, accountId: expectedScope.accountId })
        : readRegisteredTarget(ref);
    if (!target || !isComposerPresentationTargetPresented(target)) return false;
    if (ref.kind === 'session') return await target.applyDraftAgentIntent?.(intent, expectedScope) === true;
    return await target.applyNewSessionAgentIntent?.(intent, expectedScope) === true;
}

/**
 * Returns the exact live document, or the current-account persisted Session
 * draft when that Session has no mounted visual owner.
 */
export function readComposerPresentationSnapshot(ref: ComposerRefV1, scope?: ServerAccountScope | null): ComposerSnapshotV1 | null {
    const target = scope === undefined ? readTarget(ref) : scope ? resolveScopedMountedComposerSnapshotTarget(ref, scope) : null;
    return target?.readSnapshot?.() ?? null;
}

/** Exact-account draft observation uses the same mounted-or-persisted Session target as document Actions. */
export function readSessionDraftComposerSnapshot(ref: Extract<ComposerRefV1, { kind: 'session' }>, scope: ServerAccountScope,
    binding?: SessionComposerDocumentBinding): ComposerSnapshotV1 | null {
    return readTarget(ref, scope, binding)?.readSnapshot?.() ?? null;
}

/**
 * Scope adapters call this after their incumbent local draft owner advances
 * outside a registry transaction. Observation remains exact-ref scoped; this
 * is not a second document store or global invalidation channel.
 */
export function notifyComposerPresentationTargetChanged(ref?: ComposerRefV1): void {
    emit(ref);
}

function subscribePersistentSessionComposerTarget(
    ref: ComposerRefV1,
    listener: () => void,
): () => void {
    const sessionId = readPersistentSessionId(ref);
    const scope = capturePersistentSessionDraftScope(ref);
    if (!sessionId || !scope) return () => undefined;

    let signature = persistentSessionDraftStateSignature(scope, sessionId);
    const owner = createExistingSessionComposerDocumentOwner({ scope, ref: { kind: 'session', sessionId } });
    const unsubscribeSemanticRevision = owner.observe(() => {
        // A mounted target owns its current visual document. Its registration
        // and retirement already emit through this module's one target map.
        if (readRegisteredTarget(ref)) return;
        listener();
    });
    const unsubscribeStorage = storage.subscribe(() => {
        const nextSignature = persistentSessionDraftStateSignature(scope, sessionId);
        if (nextSignature === signature) return;
        signature = nextSignature;
        if (readRegisteredTarget(ref)) return;
        listener();
    }, { sessions: [sessionId], deletedSessionIds: [sessionId], sessionLocalStateScope: true });
    return () => {
        unsubscribeSemanticRevision();
        unsubscribeStorage();
    };
}

/**
 * Scoped observation remains part of the one document registry. It never
 * subscribes the Session screen to every plugin surface: an observer receives
 * only a change for its exact `ComposerRefV1` and disposal removes that local
 * listener without touching the target or another observer.
 */
export function subscribeComposerPresentationTarget(
    ref: ComposerRefV1,
    listener: () => void,
    options?: Readonly<{ includePersistentSession?: boolean }>,
): () => void {
    const key = composerRefV1Key(ref);
    const scopedListeners = listenersByTargetKey.get(key) ?? new Set<() => void>();
    scopedListeners.add(listener);
    listenersByTargetKey.set(key, scopedListeners);
    const unsubscribePersistentSession = ref.kind === 'session' && options?.includePersistentSession !== false
        ? subscribePersistentSessionComposerTarget(ref, listener)
        : () => undefined;
    return () => {
        unsubscribePersistentSession();
        const current = listenersByTargetKey.get(key);
        if (!current) return;
        current.delete(listener);
        if (current.size === 0) listenersByTargetKey.delete(key);
    };
}

export type ComposerPresentationHostHandlers = Pick<
    PluginSurfaceHostApiHandlers,
    | 'activeComposer'
    | 'readComposer'
    | 'readDiscussionComposer'
    | 'watchComposer'
    | 'applyComposer'
    | 'focusComposer'
    | 'setComposerDecorations'
    | 'acquireComposerInputLock'
    | 'disposeHostResource'
    | 'pickComposerMedia'
    | 'inspectComposerContent'
    | 'releaseComposerContent'
> & Readonly<{
    /** Retires this mounted surface's ephemeral decorations and lock leases. */
    dispose: () => void;
}>;

export type CreateComposerPresentationHostHandlersInput = Readonly<{
    /** Captured by the mounted connection, never accepted from guest payloads. */
    scope?: ServerAccountScope | null;
    /** The admitted Composer surface's opener, independent of DOM focus. */
    mountedComposer?: ComposerRefV1;
    /**
     * This must come from the mounted surface's admitted contribution and
     * generation, never an author payload. Invalid source facts install no
     * Composer methods so capability negotiation stays factual.
     */
    owner: ComposerPresentationHostOwner;
    /**
     * The current Composer composition's closed attachment authority. The
     * mount derives it once from its admitted projection; this factory never
     * reconstructs a catalog or accepts it from a Host API request.
     */
    transactionApplier?: ComposerPresentationTransactionApplier;
    /**
     * The mount's exact daemon target. Without a real target-bound transfer
     * port the media methods remain uninstalled rather than simulating a
     * capability against an arbitrary active machine.
     */
    executionTarget?: SessionExecutionTargetV1;
    /** The bound surface controller's one mount-currentness predicate. */
    isCurrent?: () => boolean;
    /**
     * The physical transport supplies its one existing subscription sink. The
     * document owner never owns a second wire registry or event queue.
     */
    publishComposerSnapshot?: (event: Readonly<{
        subscriptionId: string;
        snapshot: ComposerSnapshotV1;
    }>) => void;
}>;

type ActiveComposerDecoration = Readonly<{
    entryKey: string;
    targetKey: string;
    ref: ComposerRefV1;
    target: ComposerPresentationTarget;
    key: string;
    decorations: ComposerDecorationSetV1;
}>;

type ActiveComposerInputLock = Readonly<{
    subscriptionId: string;
    targetKey: string;
    ref: ComposerRefV1;
    target: ComposerPresentationTarget;
    release: () => void;
}>;

type ActiveComposerObservation = Readonly<{
    subscriptionId: string;
    ref: ComposerRefV1;
    dispose: () => void;
}>;

function composerHostUnavailable(reason: string): PluginUiJsonValueV1 {
    return createPluginSurfaceHostApiError('unavailable', [reason]);
}

function composerHostInvalidPayload(reason: string): PluginUiJsonValueV1 {
    return createPluginSurfaceHostApiError('invalid_payload', [reason]);
}

function composerHostStaleSurface(): PluginUiJsonValueV1 {
    return createPluginSurfaceHostApiError('stale_surface', ['plugin_surface_retired']);
}

function composerHostRequestRefusal(
    input: CreateComposerPresentationHostHandlersInput,
    options: PluginSurfaceHostApiRequestOptions | undefined,
    cancellationReason: string,
): PluginUiJsonValueV1 | null {
    if (options?.signal?.aborted) return composerHostUnavailable(cancellationReason);
    if (input.isCurrent?.() === false) return composerHostStaleSurface();
    return null;
}

function normalizeComposerPresentationHostOwner(
    raw: ComposerPresentationHostOwner,
): ComposerPresentationHostOwner | null {
    const pluginId = typeof raw?.identity?.pluginId === 'string' ? raw.identity.pluginId.trim() : '';
    const localId = typeof raw?.identity?.localId === 'string' ? raw.identity.localId.trim() : '';
    const occurrenceId = typeof raw?.occurrenceId === 'string'
        ? raw.occurrenceId.trim()
        : '';
    const surfaceInstanceKey = typeof raw?.surfaceInstanceKey === 'string'
        ? raw.surfaceInstanceKey.trim()
        : '';
    if (!pluginId || !localId || !occurrenceId || !surfaceInstanceKey) return null;
    return Object.freeze({
        identity: Object.freeze({ pluginId, localId }),
        occurrenceId,
        surfaceInstanceKey,
    });
}

function readComposerMediaExecutionTarget(
    raw: SessionExecutionTargetV1 | undefined,
): SessionExecutionTargetV1 | null {
    const serverId = raw?.serverId;
    const machineId = raw?.machineId;
    if (
        typeof serverId !== 'string'
        || typeof machineId !== 'string'
        || serverId.trim().length === 0
        || machineId.trim().length === 0
        || serverId !== serverId.trim()
        || machineId !== machineId.trim()
    ) {
        return null;
    }
    return Object.freeze({ serverId, machineId });
}

function equalComposerMediaExecutionTarget(
    left: SessionExecutionTargetV1,
    right: SessionExecutionTargetV1,
): boolean {
    return left.serverId === right.serverId && left.machineId === right.machineId;
}

function readComposerHostPayload(
    value: PluginUiJsonValueV1 | undefined,
): Readonly<Record<string, PluginUiJsonValueV1>> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Readonly<Record<string, PluginUiJsonValueV1>>;
}

function readComposerSnapshot(target: ComposerPresentationTarget): ComposerSnapshotV1 | null {
    try {
        return target.readSnapshot?.() ?? null;
    } catch {
        return null;
    }
}

function decorationsFitSnapshot(
    decorations: ComposerDecorationSetV1,
    snapshot: ComposerSnapshotV1,
): boolean {
    return decorations.ranges.every(({ range }) => (
        range.start >= 0
        && range.end >= range.start
        && range.end <= snapshot.text.length
    ));
}

function decorationEntryKey(targetKey: string, key: string): string {
    return `${targetKey}${encodePart(key)}`;
}

/**
 * The composer-side portion of the one mounted Host API. This is deliberately
 * a handler bundle, not another Host API factory or transport: the bound
 * controller retains factual method negotiation, request routing, and the one
 * generic `disposeHostResource` operation.
 */
export function createComposerPresentationHostHandlers(
    input: CreateComposerPresentationHostHandlersInput,
): ComposerPresentationHostHandlers {
    const owner = normalizeComposerPresentationHostOwner(input.owner);
    if (!owner) {
        return Object.freeze({
            dispose: () => {},
        } satisfies ComposerPresentationHostHandlers);
    }
    const activeOwner = owner;
    const capturedScope = input.scope ?? getActiveServerAccountScope();
    const readHostTarget = (ref: ComposerRefV1, snapshot = false): ComposerPresentationTarget | null => {
        if (input.mountedComposer) {
            if (composerRefV1Key(ref) !== composerRefV1Key(input.mountedComposer)) return null;
            if (!capturedScope) return null;
            return snapshot ? resolveScopedMountedComposerSnapshotTarget(ref, capturedScope)
                : resolveScopedMountedComposerTarget(ref, capturedScope);
        }
        return ref.kind === 'discussion'
            ? capturedScope ? resolveScopedMountedComposerTarget(ref, capturedScope) : null
            : readTarget(ref);
    };
    const readHostSnapshot = (ref: ComposerRefV1): ComposerSnapshotV1 | null => {
        const target = readHostTarget(ref, true);
        return target ? readComposerSnapshot(target) : null;
    };

    const decorations = new Map<string, ActiveComposerDecoration>();
    const locks = new Map<string, ActiveComposerInputLock>();
    const observations = new Map<string, ActiveComposerObservation>();
    const targetObservers = new Map<string, Readonly<{ dispose: () => void }>>();
    const admittedContributor: ComposerPresentationAdmittedContributor = Object.freeze({
        identity: activeOwner.identity,
        occurrenceId: activeOwner.occurrenceId,
    });
    const composerMediaExecutionTarget = readComposerMediaExecutionTarget(input.executionTarget);
    const composerMediaTransactionApplier = input.transactionApplier;
    let disposed = false;

    function requestRefusal(
        options: PluginSurfaceHostApiRequestOptions | undefined,
        cancellationReason: string,
    ): PluginUiJsonValueV1 | null {
        if (disposed) return composerHostStaleSurface();
        return composerHostRequestRefusal(input, options, cancellationReason);
    }

    function readAdmittedComposerMediaAttachmentOwner(attachmentLocalId: string): PluginContributionIdentityV1 | null {
        return composerMediaTransactionApplier?.resolveAttachmentIdentity({
            attachmentLocalId,
            admittedContributor,
        }) ?? null;
    }

    function isMountedComposerMediaHandle(handle: ComposerContentHandleV1): boolean {
        if (
            !composerMediaExecutionTarget
            || !composerMediaTransactionApplier
            || !equalComposerMediaExecutionTarget(handle.executionTarget, composerMediaExecutionTarget)
        ) {
            return false;
        }
        const ownerForAttachment = readAdmittedComposerMediaAttachmentOwner(handle.owner.localId);
        return ownerForAttachment !== null && equalContributionIdentity(handle.owner, ownerForAttachment);
    }

    function refHasActiveEffects(targetKey: string): boolean {
        for (const decoration of decorations.values()) {
            if (decoration.targetKey === targetKey) return true;
        }
        for (const lock of locks.values()) {
            if (lock.targetKey === targetKey) return true;
        }
        return false;
    }

    function clearDecoration(decoration: ActiveComposerDecoration): void {
        try {
            decoration.target.setComposerDecorations?.({
                owner: activeOwner,
                key: decoration.key,
                decorations: null,
            });
        } catch {
            // Retirement is final even when an incumbent visual adapter has
            // already unmounted; stale visual state must not keep a lease alive.
        }
    }

    function stopObservingIfUnused(ref: ComposerRefV1): void {
        const targetKey = composerRefV1Key(ref);
        if (refHasActiveEffects(targetKey)) return;
        targetObservers.get(targetKey)?.dispose();
        targetObservers.delete(targetKey);
    }

    function releaseInputLock(subscriptionId: string, notify: boolean): void {
        const lock = locks.get(subscriptionId);
        if (!lock) return;
        locks.delete(subscriptionId);
        try {
            lock.release();
        } catch {
            // The host has retired this lease regardless of a stale adapter's
            // cleanup result; no later disposer may revive it.
        }
        stopObservingIfUnused(lock.ref);
        if (notify && readTarget(lock.ref) === lock.target) emit(lock.ref);
    }

    function releaseComposerObservation(
        subscriptionId: string,
        expected?: ActiveComposerObservation,
    ): void {
        const observation = observations.get(subscriptionId);
        if (!observation || (expected && observation !== expected)) return;
        observations.delete(subscriptionId);
        observation.dispose();
    }

    function publishComposerObservation(subscriptionId: string, ref: ComposerRefV1): void {
        if (disposed || input.isCurrent?.() === false) {
            releaseComposerObservation(subscriptionId);
            return;
        }
        const snapshot = readHostSnapshot(ref);
        if (!snapshot) {
            // A mounted page's own composer is only out of sight: it speaks again when it is back.
            if (!input.mountedComposer) releaseComposerObservation(subscriptionId);
            return;
        }
        try {
            input.publishComposerSnapshot?.({ subscriptionId, snapshot });
        } catch {
            // A transport delivery failure cannot keep a stale semantic
            // observer attached to the document registry.
            releaseComposerObservation(subscriptionId);
        }
    }

    function reconcileTargetEffects(ref: ComposerRefV1): void {
        const targetKey = composerRefV1Key(ref);
        const currentTarget = readHostTarget(ref);
        const currentSnapshot = currentTarget ? readComposerSnapshot(currentTarget) : null;

        for (const [entryKey, decoration] of [...decorations]) {
            if (decoration.targetKey !== targetKey) continue;
            if (
                currentTarget !== decoration.target
                || !currentSnapshot
                || currentSnapshot.revision !== decoration.decorations.revision
            ) {
                decorations.delete(entryKey);
                clearDecoration(decoration);
            }
        }
        for (const [subscriptionId, lock] of [...locks]) {
            if (lock.targetKey !== targetKey || currentTarget === lock.target) continue;
            releaseInputLock(subscriptionId, false);
        }
        stopObservingIfUnused(ref);
    }

    function ensureObserving(ref: ComposerRefV1): void {
        const targetKey = composerRefV1Key(ref);
        if (targetObservers.has(targetKey)) return;
        targetObservers.set(targetKey, Object.freeze({
            dispose: subscribeComposerPresentationTarget(ref, () => {
                reconcileTargetEffects(ref);
            }),
        }));
    }

    const readComposer = (
        request: PluginUiHostApiRequestEnvelopeV1,
        options?: PluginSurfaceHostApiRequestOptions,
    ): PluginUiJsonValueV1 => {
        const refusal = requestRefusal(options, 'composer_read_cancelled');
        if (refusal) return refusal;
        const parsed = PluginUiReadComposerRequestV1Schema.safeParse(request.payload);
        if (!parsed.success || (request.method === 'readDiscussionComposer' && parsed.data.ref.kind !== 'discussion')) {
            return composerHostInvalidPayload('composer_read_payload_invalid');
        }
        const snapshot = readHostSnapshot(parsed.data.ref);
        return PluginUiJsonValueV1Schema.parse(snapshot
            ? { status: 'ready', snapshot }
            : { status: 'unavailable', reason: 'scopeClosed', requestId: request.requestId });
    };
    const handlers = {
        activeComposer: (
            _request: PluginUiHostApiRequestEnvelopeV1,
            options?: PluginSurfaceHostApiRequestOptions,
        ): PluginUiJsonValueV1 => {
            const refusal = requestRefusal(options, 'composer_active_cancelled');
            if (refusal) return refusal;
            if (input.mountedComposer) return readHostSnapshot(input.mountedComposer)?.ref ?? null;
            let active: ComposerRefV1 | null = null;
            for (const targetKey of Array.from(targets.keys())) {
                if (typeof targetKey !== 'string') continue;
                const target = resolveRegisteredTarget(targetKey);
                if (!target) continue;
                const snapshot = readComposerSnapshot(target);
                if (!snapshot?.state.focused) continue;
                if (snapshot.ref.kind === 'discussion' && readHostTarget(snapshot.ref) !== target) continue;
                // A snapshot reader can synchronously cause a scope replacement.
                // Never let the just-retired target participate in active lookup.
                if (resolveRegisteredTarget(targetKey) !== target) continue;
                if (active !== null) return null;
                active = snapshot.ref;
            }
            return active;
        },
        readComposer,
        readDiscussionComposer: readComposer,
        ...(input.publishComposerSnapshot
            ? {
                watchComposer: (
                    request: PluginUiHostApiRequestEnvelopeV1,
                    options?: PluginSurfaceHostApiRequestOptions,
                ): PluginUiJsonValueV1 => {
                    const refusal = requestRefusal(options, 'composer_watch_cancelled');
                    if (refusal) return refusal;
                    const rawPayload = readComposerHostPayload(request.payload);
                    if (!rawPayload || typeof rawPayload.subscriptionId !== 'string' || !rawPayload.subscriptionId.trim()) {
                        return composerHostInvalidPayload('composer_watch_subscription_invalid');
                    }
                    const { subscriptionId: rawSubscriptionId, ...watchPayload } = rawPayload;
                    const subscriptionId = rawSubscriptionId.trim();
                    const parsed = PluginUiWatchComposerRequestV1Schema.safeParse(watchPayload);
                    if (!parsed.success) return composerHostInvalidPayload('composer_watch_payload_invalid');
                    if (observations.has(subscriptionId)) {
                        return composerHostInvalidPayload('composer_watch_subscription_reused');
                    }
                    if (!readHostSnapshot(parsed.data.ref)) {
                        return composerHostUnavailable('composer_watch_unavailable');
                    }
                    let observation: ActiveComposerObservation | null = null;
                    const onAbort = (): void => {
                        if (observation) releaseComposerObservation(subscriptionId, observation);
                    };
                    const unsubscribe = subscribeComposerPresentationTarget(parsed.data.ref, () => {
                        publishComposerObservation(subscriptionId, parsed.data.ref);
                    });
                    observation = Object.freeze({
                        subscriptionId,
                        ref: parsed.data.ref,
                        dispose: () => {
                            options?.signal?.removeEventListener('abort', onAbort);
                            unsubscribe();
                        },
                    });
                    observations.set(subscriptionId, observation);
                    options?.signal?.addEventListener('abort', onAbort, { once: true });
                    if (options?.signal?.aborted || input.isCurrent?.() === false) {
                        releaseComposerObservation(subscriptionId, observation);
                        return options?.signal?.aborted
                            ? composerHostUnavailable('composer_watch_cancelled')
                            : composerHostStaleSurface();
                    }
                    return null;
                },
            }
            : {}),
        applyComposer: (
            request: PluginUiHostApiRequestEnvelopeV1,
            options?: PluginSurfaceHostApiRequestOptions,
        ): Promise<PluginUiJsonValueV1> => {
            const refusal = requestRefusal(options, 'composer_apply_cancelled');
            if (refusal) return Promise.resolve(refusal);
            const parsed = PluginUiApplyComposerRequestV1Schema.safeParse(request.payload);
            if (!parsed.success) return Promise.resolve(composerHostInvalidPayload('composer_apply_payload_invalid'));
            const ref = parsed.data.ref;
            const target = ref.kind === 'discussion' || input.mountedComposer ? readHostTarget(ref) : null;
            if (input.mountedComposer && !target) {
                return Promise.resolve({ status: 'composerUnavailable' });
            }
            const isCurrent = () => requestRefusal(options, 'composer_apply_cancelled') === null;
            const isTargetCurrent = (candidate: ComposerPresentationTarget) => readHostTarget(ref) === candidate;
            const apply = async (): Promise<PluginUiJsonValueV1> => {
                const result = ref.kind === 'discussion' || (input.mountedComposer && !input.transactionApplier)
                    ? target ? applyComposerPresentationTransactionAtOwner({
                        request: parsed.data, target, attachmentAuthorityResolver: null, admittedContributor,
                        isTargetCurrent: candidate => isCurrent() && isTargetCurrent(candidate),
                    }) : { status: 'composerUnavailable' as const }
                    : input.transactionApplier
                    ? await input.transactionApplier.applyWithAttachmentCustody({
                        ref: parsed.data.ref,
                        admittedContributor,
                        transaction: parsed.data.transaction,
                        ...(composerMediaExecutionTarget
                            ? { executionTarget: composerMediaExecutionTarget }
                            : {}),
                        ...(options?.signal ? { signal: options.signal } : {}),
                        ...(target ? { mountedTarget: { target, isTargetCurrent } } : {}),
                        isCurrent,
                    })
                    : applyComposerPresentationTransaction(parsed.data);
                const lateRefusal = requestRefusal(options, 'composer_apply_cancelled');
                return result.status === 'composerUnavailable' && lateRefusal
                    ? lateRefusal
                    : PluginUiJsonValueV1Schema.parse(result);
            };
            return apply();
        },
        ...(composerMediaExecutionTarget && composerMediaTransactionApplier
            ? {
                pickComposerMedia: async (
                    request: PluginUiHostApiRequestEnvelopeV1,
                    options?: PluginSurfaceHostApiRequestOptions,
                ): Promise<PluginUiJsonValueV1> => {
                    const refusal = requestRefusal(options, 'composer_media_pick_cancelled');
                    if (refusal) return refusal;
                    const parsed = PluginUiPickComposerMediaRequestV1Schema.safeParse(request.payload);
                    if (!parsed.success) return composerHostInvalidPayload('composer_media_pick_payload_invalid');
                    const target = input.mountedComposer ? readHostTarget(parsed.data.ref) : null;
                    if (input.mountedComposer && (!target || !readComposerSnapshot(target))) {
                        return composerHostUnavailable('composer_media_pick_unavailable');
                    }
                    const attachmentOwner = readAdmittedComposerMediaAttachmentOwner(
                        parsed.data.request.attachmentLocalId,
                    );
                    if (!attachmentOwner) return composerHostUnavailable('composer_media_attachment_unavailable');

                    // The document can retire while its containing route stays
                    // mounted. Reuse the registry's push edge to cancel the
                    // host capability check and the picker/transfer pipeline.
                    const targetRetirement = input.mountedComposer ? new AbortController() : null;
                    const unsubscribeTarget = targetRetirement
                        ? subscribeComposerPresentationTarget(parsed.data.ref, () => {
                            if (readHostTarget(parsed.data.ref) !== target) targetRetirement.abort();
                        })
                        : undefined;
                    const mergedSignal = targetRetirement
                        ? mergeAbortSignals([targetRetirement.signal, options?.signal])
                        : null;
                    const mediaOptions = mergedSignal ? { ...options, signal: mergedSignal.signal } : options;
                    try {
                        try {
                            const availability = await getComposerMediaContentAvailability({
                                executionTarget: composerMediaExecutionTarget,
                                signal: mediaOptions?.signal ?? null,
                            });
                            if (!availability.available) {
                                return composerHostUnavailable('composer_media_capability_unavailable');
                            }
                        } catch {
                            return composerHostUnavailable('composer_media_capability_unavailable');
                        }
                        // Capability negotiation is asynchronous. Recheck the same
                        // mount before selection so a retired host cannot open its
                        // picker after the target daemon answered.
                        const capabilityRefusal = requestRefusal(mediaOptions, 'composer_media_pick_cancelled');
                        if (capabilityRefusal) return capabilityRefusal;
                        if (input.mountedComposer && readHostTarget(parsed.data.ref) !== target) {
                            return composerHostUnavailable('composer_media_pick_unavailable');
                        }

                        let staged: ComposerContentHandleV1 | null;
                        try {
                            staged = await pickAndStageComposerMedia({
                                executionTarget: composerMediaExecutionTarget,
                                owner: attachmentOwner,
                                kinds: parsed.data.request.kinds,
                                signal: mediaOptions?.signal ?? null,
                            });
                        } catch {
                            return composerHostUnavailable('composer_media_stage_unavailable');
                        }
                        if (!staged) return composerHostUnavailable('composer_media_stage_unavailable');

                        const canonicalStage = ComposerContentHandleV1Schema.safeParse(staged);
                        if (!canonicalStage.success || !isMountedComposerMediaHandle(canonicalStage.data)) {
                            return composerHostUnavailable('composer_media_stage_unavailable');
                        }
                        if (!parsed.data.request.kinds.includes(canonicalStage.data.mediaKind)) {
                            releaseComposerStagedMedia(canonicalStage.data);
                            return composerHostUnavailable('composer_media_stage_unavailable');
                        }
                        const lateRefusal = requestRefusal(mediaOptions, 'composer_media_pick_cancelled');
                        if (lateRefusal || (input.mountedComposer && readHostTarget(parsed.data.ref) !== target)) {
                            releaseComposerStagedMedia(canonicalStage.data);
                            return lateRefusal ?? composerHostUnavailable('composer_media_pick_unavailable');
                        }
                        return PluginUiJsonValueV1Schema.parse(canonicalStage.data);
                    } finally {
                        unsubscribeTarget?.();
                        mergedSignal?.dispose();
                    }
                },
                inspectComposerContent: async (
                    request: PluginUiHostApiRequestEnvelopeV1,
                    options?: PluginSurfaceHostApiRequestOptions,
                ): Promise<PluginUiJsonValueV1> => {
                    const refusal = requestRefusal(options, 'composer_media_inspect_cancelled');
                    if (refusal) return refusal;
                    const parsed = PluginUiInspectComposerContentRequestV1Schema.safeParse(request.payload);
                    if (!parsed.success) return composerHostInvalidPayload('composer_media_inspect_payload_invalid');
                    if (!isMountedComposerMediaHandle(parsed.data.handle)) {
                        return composerHostUnavailable('composer_media_inspect_unavailable');
                    }
                    let inspection: Awaited<ReturnType<typeof inspectComposerContent>>;
                    try {
                        inspection = await inspectComposerContent(
                            parsed.data.handle,
                            parsed.data.request,
                            options?.signal ? { signal: options.signal } : undefined,
                        );
                    } catch {
                        return composerHostUnavailable('composer_media_inspect_unavailable');
                    }
                    if (!inspection.success) return composerHostUnavailable('composer_media_inspect_unavailable');
                    const result = PluginUiInspectComposerContentResultV1Schema.safeParse(inspection.result);
                    if (!result.success) return composerHostUnavailable('composer_media_inspect_unavailable');
                    const lateRefusal = requestRefusal(options, 'composer_media_inspect_cancelled');
                    if (lateRefusal) return lateRefusal;
                    return PluginUiJsonValueV1Schema.parse(result.data);
                },
                releaseComposerContent: async (
                    request: PluginUiHostApiRequestEnvelopeV1,
                    options?: PluginSurfaceHostApiRequestOptions,
                ): Promise<PluginUiJsonValueV1> => {
                    const refusal = requestRefusal(options, 'composer_media_release_cancelled');
                    if (refusal) return refusal;
                    const parsed = PluginUiReleaseComposerContentRequestV1Schema.safeParse(request.payload);
                    if (!parsed.success) return composerHostInvalidPayload('composer_media_release_payload_invalid');
                    if (!isMountedComposerMediaHandle(parsed.data.handle)) {
                        return composerHostUnavailable('composer_media_release_unavailable');
                    }
                    try {
                        const released = await releaseComposerContent(
                            parsed.data.handle,
                            options?.signal ? { signal: options.signal } : undefined,
                        );
                        return released.success
                            ? null
                            : composerHostUnavailable('composer_media_release_unavailable');
                    } catch {
                        return composerHostUnavailable('composer_media_release_unavailable');
                    }
                },
            }
            : {}),
        focusComposer: (
            request: PluginUiHostApiRequestEnvelopeV1,
            options?: PluginSurfaceHostApiRequestOptions,
        ): PluginUiJsonValueV1 => {
            const refusal = requestRefusal(
                options,
                'composer_focus_cancelled',
            );
            if (refusal) return refusal;
            const parsed = PluginUiFocusComposerRequestV1Schema.safeParse(request.payload);
            if (!parsed.success) return composerHostInvalidPayload('composer_focus_payload_invalid');
            const ref = parsed.data.ref;
            const target = readHostTarget(ref);
            if (target && readComposerSnapshot(target)?.state.editable === false) {
                return { status: 'notEditable' };
            }
            try {
                // On a phone another surface of the Session can stand in the composer's place: it hands over to Chat,
                // which takes the retained focus once it is on screen.
                const address = target && ref.kind === 'session' && capturedScope
                    ? { serverId: capturedScope.serverId, sessionId: ref.sessionId } : null;
                const covering = address ? readSessionPresentationAdapterAtAddress(address) : null;
                if (address && covering?.kind === 'presentedSurface'
                    && (!input.mountedComposer || target?.isPresented?.() !== true)) {
                    const { status } = covering.apply({ kind: 'chat.return' });
                    if (status === 'applied' || status === 'unchanged') {
                        requestRegisteredSessionComposerFocus(address);
                        return { status: 'focused' };
                    }
                }
                if (!target?.focusComposer) return { status: 'unavailable', reason: 'scopeClosed' };
                const focused = target.focusComposer();
                // Focus can synchronously trigger an unmount, account retirement,
                // or target replacement. Its success is not valid for a scope that
                // no longer owns the exact requested ref.
                if (readHostTarget(parsed.data.ref) !== target) {
                    return { status: 'unavailable', reason: 'scopeClosed' };
                }
                return focused === false
                    ? { status: 'notEditable' }
                    : { status: 'focused' };
            } catch {
                return composerHostUnavailable('composer_focus_unavailable');
            }
        },
        setComposerDecorations: (
            request: PluginUiHostApiRequestEnvelopeV1,
            options?: PluginSurfaceHostApiRequestOptions,
        ): PluginUiJsonValueV1 => {
            const refusal = requestRefusal(
                options,
                'composer_decoration_cancelled',
            );
            if (refusal) return refusal;
            const parsed = PluginUiSetComposerDecorationsRequestV1Schema.safeParse(request.payload);
            if (!parsed.success) return composerHostInvalidPayload('composer_decoration_payload_invalid');
            const target = readHostTarget(parsed.data.ref);
            if (!target?.setComposerDecorations) return { status: 'unavailable', reason: 'scopeClosed' };
            const targetKey = composerRefV1Key(parsed.data.ref);
            const entryKey = decorationEntryKey(targetKey, parsed.data.key);
            const previous = decorations.get(entryKey);

            if (parsed.data.decorations === null) {
                try {
                    target.setComposerDecorations({
                        owner: activeOwner,
                        key: parsed.data.key,
                        decorations: null,
                    });
                } catch {
                    return composerHostUnavailable('composer_decoration_unavailable');
                }
                decorations.delete(entryKey);
                if (previous && previous.target !== target) clearDecoration(previous);
                stopObservingIfUnused(parsed.data.ref);
                return { status: 'cleared' };
            }

            const snapshot = readComposerSnapshot(target);
            if (!snapshot) return { status: 'unavailable', reason: 'scopeClosed' };
            if (snapshot.revision !== parsed.data.decorations.revision) {
                return { status: 'staleRevision', currentRevision: snapshot.revision };
            }
            if (!decorationsFitSnapshot(parsed.data.decorations, snapshot)) return { status: 'invalid' };

            decorations.set(entryKey, {
                entryKey,
                targetKey,
                ref: parsed.data.ref,
                target,
                key: parsed.data.key,
                decorations: parsed.data.decorations,
            });
            try {
                target.setComposerDecorations({
                    owner: activeOwner,
                    key: parsed.data.key,
                    decorations: parsed.data.decorations,
                });
            } catch {
                decorations.delete(entryKey);
                if (previous) clearDecoration(previous);
                stopObservingIfUnused(parsed.data.ref);
                return composerHostUnavailable('composer_decoration_unavailable');
            }
            if (previous && previous.target !== target) clearDecoration(previous);
            ensureObserving(parsed.data.ref);
            return { status: 'set' };
        },
        acquireComposerInputLock: (
            request: PluginUiHostApiRequestEnvelopeV1,
            options?: PluginSurfaceHostApiRequestOptions,
        ): PluginUiJsonValueV1 => {
            const refusal = requestRefusal(
                options,
                'composer_input_lock_cancelled',
            );
            if (refusal) return refusal;
            const rawPayload = readComposerHostPayload(request.payload);
            if (!rawPayload || typeof rawPayload.subscriptionId !== 'string' || !rawPayload.subscriptionId.trim()) {
                return composerHostInvalidPayload('composer_input_lock_subscription_invalid');
            }
            const { subscriptionId: rawSubscriptionId, ...leasePayload } = rawPayload;
            const subscriptionId = rawSubscriptionId.trim();
            const parsed = PluginUiAcquireComposerInputLockRequestV1Schema.safeParse(leasePayload);
            if (!parsed.success) return composerHostInvalidPayload('composer_input_lock_payload_invalid');
            if (locks.has(subscriptionId)) {
                return composerHostInvalidPayload('composer_input_lock_subscription_reused');
            }
            const target = readHostTarget(parsed.data.ref);
            if (!target?.acquireComposerInputLock) return composerHostUnavailable('composer_input_lock_unavailable');
            let release: (() => void) | null = null;
            try {
                release = target.acquireComposerInputLock({
                    owner: activeOwner,
                    subscriptionId,
                    request: parsed.data.request,
                });
            } catch {
                return composerHostUnavailable('composer_input_lock_unavailable');
            }
            if (typeof release !== 'function') return composerHostUnavailable('composer_input_lock_unavailable');

            const lock: ActiveComposerInputLock = {
                subscriptionId,
                targetKey: composerRefV1Key(parsed.data.ref),
                ref: parsed.data.ref,
                target,
                release,
            };
            locks.set(subscriptionId, lock);
            ensureObserving(parsed.data.ref);
            const lateRefusal = requestRefusal(
                options,
                'composer_input_lock_cancelled',
            );
            if (lateRefusal || readHostTarget(parsed.data.ref) !== target) {
                releaseInputLock(subscriptionId, false);
                return lateRefusal ?? composerHostUnavailable('composer_input_lock_unavailable');
            }
            emit(parsed.data.ref);
            // Input locks use the established subscription acknowledgement; no
            // composer event or bespoke lock result is emitted here.
            return null;
        },
        disposeHostResource: (
            request: PluginUiHostApiRequestEnvelopeV1,
        ): PluginUiJsonValueV1 => {
            if (disposed || input.isCurrent?.() === false) return composerHostStaleSurface();
            const parsed = PluginUiDisposeHostResourceRequestV1Schema.safeParse(request.payload);
            if (!parsed.success) {
                return composerHostInvalidPayload('composer_input_lock_dispose_payload_invalid');
            }
            releaseComposerObservation(parsed.data.subscriptionId);
            releaseInputLock(parsed.data.subscriptionId, true);
            // Unknown ids belong to another installed disposer (or were already
            // retired); generic disposal is intentionally idempotent.
            return null;
        },
    } satisfies Pick<
        PluginSurfaceHostApiHandlers,
        | 'activeComposer'
        | 'readComposer'
        | 'readDiscussionComposer'
        | 'watchComposer'
        | 'applyComposer'
        | 'focusComposer'
        | 'setComposerDecorations'
        | 'acquireComposerInputLock'
        | 'disposeHostResource'
        | 'pickComposerMedia'
        | 'inspectComposerContent'
        | 'releaseComposerContent'
    >;

    return Object.freeze({
        ...handlers,
        dispose: () => {
            if (disposed) return;
            disposed = true;
            const refsToNotify = new Map<string, ComposerRefV1>();
            for (const lock of [...locks.values()]) {
                if (readTarget(lock.ref) === lock.target) refsToNotify.set(lock.targetKey, lock.ref);
                releaseInputLock(lock.subscriptionId, false);
            }
            for (const observation of [...observations.values()]) {
                releaseComposerObservation(observation.subscriptionId);
            }
            for (const [entryKey, decoration] of [...decorations]) {
                decorations.delete(entryKey);
                clearDecoration(decoration);
                stopObservingIfUnused(decoration.ref);
            }
            for (const observer of targetObservers.values()) observer.dispose();
            targetObservers.clear();
            for (const ref of refsToNotify.values()) emit(ref);
        },
    } satisfies ComposerPresentationHostHandlers);
}

/**
 * Registers the exact mounted Session target used by qualified viewer effects.
 * The generic ComposerRef registration remains available to generic host APIs,
 * but it is never the authority for a current-Session presentation command.
 */
export function registerSessionComposerPresentationTarget(
    addressRaw: SessionAddress,
    target: ComposerPresentationTarget,
): () => void {
    const address = normalizeSessionAddress(addressRaw.serverId, addressRaw.sessionId);
    if (!address) return () => undefined;
    const addressKey = sessionAddressKey(address);
    const removeQualified = addTargetRegistration(qualifiedSessionTargets, addressKey, target);
    const unregister = registerComposerPresentationTarget({ kind: 'session', sessionId: address.sessionId }, target);
    deliverPendingSessionComposerFocus(addressKey, target);
    deliverPendingSessionComposerActionChip(addressKey, target);
    if (target.readModelFavorites) notifySessionComposerModelFavoritesChanged(address);
    return () => {
        // Remove the qualified entry first so the generic observers woken by `unregister` already
        // resolve to the restored presentation.
        removeQualified();
        unregister();
        if (target.readModelFavorites) notifySessionComposerModelFavoritesChanged(address);
    };
}

/**
 * Reads the mounted visual target for one exact Home/Session address.
 *
 * The daemon command runtime must use this qualified form: the legacy
 * Session-id-only registry can be replaced by another Home mounting the same
 * Session id, and therefore is not an authority boundary for viewer-local
 * presentation effects.
 */
export function readSessionComposerPresentationTargetAtAddress(
    addressRaw: SessionAddress,
    options?: Readonly<{ presentedOnly?: boolean }>,
): (ComposerPresentationTargetRead & Readonly<{
    applyTransaction: (transaction: unknown) => ComposerTransactionResultV1;
}>) | null {
    const address = normalizeSessionAddress(addressRaw.serverId, addressRaw.sessionId);
    if (!address) return null;
    const addressKey = sessionAddressKey(address);
    const target = resolveQualifiedSessionTarget(addressKey);
    if (!target || (options?.presentedOnly && !isComposerPresentationTargetPresented(target))) return null;
    const isExactTargetCurrent = (candidate: ComposerPresentationTarget = target): boolean => (
        candidate === target
        && resolveQualifiedSessionTarget(addressKey) === target
        && isComposerPresentationTargetCurrent(target)
        && (!options?.presentedOnly || isComposerPresentationTargetPresented(target))
    );
    return Object.freeze({
        revision: target.readRevision(),
        replace: (text: string, expectedRevision: number) => (
            isExactTargetCurrent()
                ? target.replace(text, expectedRevision)
                : expectedRevision
        ),
        ...(target.readScope ? { readScope: target.readScope } : {}),
        ...(target.submitDraft ? { submitDraft: (options: Parameters<NonNullable<ComposerPresentationTarget['submitDraft']>>[0]) => (
            isExactTargetCurrent() ? target.submitDraft!(options) : Promise.resolve({ ok: false as const,
                errorCode: 'session_input_target_unavailable', error: 'session_input_target_unavailable' })
        ) } : {}),
        ...(target.readSnapshot ? { readSnapshot: target.readSnapshot } : {}),
        ...(target.applySessionPresentationIntent
            ? {
                applySessionPresentationIntent: (intent: CurrentSessionPresentationIntentV1, onCompanionMutation?: SessionCompanionMutationObserver) => (
                    isExactTargetCurrent()
                        ? target.applySessionPresentationIntent!(intent, onCompanionMutation)
                        : { status: 'notCurrent' as const }
                ),
            }
            : {}),
        applyTransaction: (transaction: unknown) => applyComposerPresentationTransactionAtOwner({
            request: {
                ref: { kind: 'session', sessionId: address.sessionId },
                transaction,
            },
            attachmentAuthorityResolver: null,
            admittedContributor: null,
            target,
            isTargetCurrent: isExactTargetCurrent,
        }),
    });
}

function tryFocusVisualSessionComposer(target: ComposerPresentationFocusTarget | null): boolean {
    if (!target?.focusComposer || target.isCurrent?.() === false || target.readSnapshot?.().state.editable === false) return false;
    try {
        return target.focusComposer() !== false;
    } catch {
        return false;
    }
}

function deliverPendingSessionComposerFocus(addressKey: string, target: ComposerPresentationTarget): boolean {
    if (pendingSessionComposerFocusAddressKey !== addressKey) return false;
    if (resolveQualifiedSessionTarget(addressKey) !== target) return false;
    if (!tryFocusVisualSessionComposer(target)) return false;
    pendingSessionComposerFocusAddressKey = null;
    return true;
}

/**
 * Focuses the exact mounted visual Session composer, or retains one qualified
 * intent until that same Home/Session surface registers. This is presentation
 * state only: it neither persists a draft nor creates a navigation owner.
 */
export function requestRegisteredSessionComposerFocus(addressRaw: SessionAddress): boolean {
    const address = normalizeSessionAddress(addressRaw.serverId, addressRaw.sessionId);
    if (!address) return false;
    const addressKey = sessionAddressKey(address);
    const target = resolveQualifiedSessionTarget(addressKey);
    if (target && tryFocusVisualSessionComposer(target)) {
        pendingSessionComposerFocusAddressKey = null;
        return true;
    }
    pendingSessionComposerFocusAddressKey = addressKey;
    return false;
}

/** Retries only an already-pending exact-address intent as its visual surface becomes ready. */
export function flushPendingRegisteredSessionComposerFocus(addressRaw: SessionAddress): boolean {
    const address = normalizeSessionAddress(addressRaw.serverId, addressRaw.sessionId);
    if (!address) return false;
    const addressKey = sessionAddressKey(address);
    if (pendingSessionComposerFocusAddressKey !== addressKey) return false;
    const target = resolveQualifiedSessionTarget(addressKey);
    return target ? deliverPendingSessionComposerFocus(addressKey, target) : false;
}

function tryOpenSessionComposerActionChip(target: ComposerPresentationTarget | null, chipKey: string, anchorRef?: React.RefObject<View | null>): boolean {
    if (!target?.openActionChip || target.isCurrent?.() === false) return false;
    try {
        return target.openActionChip(chipKey, anchorRef) === true;
    } catch {
        return false;
    }
}

function deliverPendingSessionComposerActionChip(addressKey: string, target: ComposerPresentationTarget): boolean {
    const pending = pendingSessionComposerActionChip;
    if (pending?.addressKey !== addressKey) return false;
    if (resolveQualifiedSessionTarget(addressKey) !== target) return false;
    if (!tryOpenSessionComposerActionChip(target, pending.chipKey, pending.anchorRef)) return false;
    pendingSessionComposerActionChip = null;
    return true;
}

/**
 * Opens an action chip of the exact mounted visual Session composer (the Goal control is the
 * composer's goal chip), or retains one qualified request until that same Home/Session composer can
 * open it. Like focus, this is presentation state only: no navigation owner and no persistence.
 */
export function requestRegisteredSessionComposerActionChip(addressRaw: SessionAddress, chipKey: string, anchorRef?: React.RefObject<View | null>): boolean {
    const address = normalizeSessionAddress(addressRaw.serverId, addressRaw.sessionId);
    if (!address) return false;
    const addressKey = sessionAddressKey(address);
    if (tryOpenSessionComposerActionChip(resolveQualifiedSessionTarget(addressKey), chipKey, anchorRef)) {
        pendingSessionComposerActionChip = null;
        return true;
    }
    pendingSessionComposerActionChip = { addressKey, chipKey, ...(anchorRef ? { anchorRef } : {}) };
    return false;
}

/** Retries only an already-pending exact-address chip request as its visual surface becomes ready. */
export function flushPendingRegisteredSessionComposerActionChip(addressRaw: SessionAddress): boolean {
    const address = normalizeSessionAddress(addressRaw.serverId, addressRaw.sessionId);
    if (!address) return false;
    const addressKey = sessionAddressKey(address);
    const target = resolveQualifiedSessionTarget(addressKey);
    return target ? deliverPendingSessionComposerActionChip(addressKey, target) : false;
}

/**
 * What the exact Session composer says about an action chip (subscribe with
 * `subscribeSessionComposerPresentationTargets`): `offered`, `not_offered`, or `no_composer` while none
 * is mounted for that Home/Session (a phone's Work page stands apart from the Chat surface).
 */
export type SessionComposerActionChipOffer = 'offered' | 'not_offered' | 'no_composer';

/** A favourite model as an open Session's composer offers it (Search lists these by name). */
export type SessionComposerModelFavorite = Readonly<{
    key: string;
    label: string;
    reasoningEffort?: string;
    /** The Provider connection the favourite saved; null for the Agent's own models. */
    sourceLabel: string | null;
    /** The Session already runs on it. */
    current: boolean;
    requiresRestart?: boolean;
    unavailableReason?: string;
    /** What choosing it means for the Session, in the model picker's words. */
    consequence?: string;
    /** Switches the Session to this model through the composer's model selection (`session.model.set`). */
    apply: () => Promise<boolean>;
    invokeAction?: (context: ActionExecutorContext) => Promise<ActionExecuteResult>;
}>;

/** The exact Session composer's favourite models; none without a composer. */
export function readSessionComposerModelFavorites(addressRaw: SessionAddress): readonly SessionComposerModelFavorite[] {
    const address = normalizeSessionAddress(addressRaw.serverId, addressRaw.sessionId);
    if (!address) return [];
    const target = resolveQualifiedSessionTarget(sessionAddressKey(address));
    if (!target?.readModelFavorites || target.isCurrent?.() === false) return [];
    return target.readModelFavorites();
}

/** Keep an open Search on this Home and Session in step with its composer. */
export function subscribeSessionComposerModelFavorites(address: SessionAddress, listener: () => void): () => void {
    const key = sessionAddressKey(address);
    const scopedListeners = modelFavoriteListenersByAddress.get(key) ?? new Set<() => void>();
    scopedListeners.add(listener);
    modelFavoriteListenersByAddress.set(key, scopedListeners);
    return () => {
        scopedListeners.delete(listener);
        if (scopedListeners.size === 0) modelFavoriteListenersByAddress.delete(key);
    };
}

export function notifySessionComposerModelFavoritesChanged(address: SessionAddress): void {
    modelFavoriteListenersByAddress.get(sessionAddressKey(address))?.forEach(listener => listener());
}

export function readSessionComposerActionChipOffer(addressRaw: SessionAddress, chipKey: string): SessionComposerActionChipOffer {
    const address = normalizeSessionAddress(addressRaw.serverId, addressRaw.sessionId);
    if (!address) return 'no_composer';
    const target = resolveQualifiedSessionTarget(sessionAddressKey(address));
    if (!target?.hasActionChip || target.isCurrent?.() === false) return 'no_composer';
    try {
        return target.hasActionChip(chipKey) === true ? 'offered' : 'not_offered';
    } catch {
        return 'not_offered';
    }
}

/**
 * The viewer-local Board/Companion adapter of a Session surface that is presented
 * WITHOUT a Chat composer — the full-screen Cockpit Board or Companion. It carries
 * only presentation availability, never composer editability: nothing here can
 * read or mutate a draft, so no hidden composer is fabricated for it.
 */
export type SessionPresentationOnlyTarget = Readonly<{
    applySessionPresentationIntent: (
        intent: CurrentSessionPresentationIntentV1,
        onCompanionMutation?: SessionCompanionMutationObserver,
    ) => CurrentSessionPresentationIntentResultV1;
    /** The surface is mounted AND presented; a retained hidden surface is not current. */
    isCurrent: () => boolean;
}>;

const qualifiedSessionPresentationOnlyTargetByAddress = new Map<string, SessionPresentationOnlyTarget>();

/** Registers a presented composer-less Session surface under its exact Home/Session address. */
export function registerSessionPresentationOnlyTarget(
    addressRaw: SessionAddress,
    target: SessionPresentationOnlyTarget,
): () => void {
    const address = normalizeSessionAddress(addressRaw.serverId, addressRaw.sessionId);
    if (!address) return () => undefined;
    const addressKey = sessionAddressKey(address);
    qualifiedSessionPresentationOnlyTargetByAddress.set(addressKey, target);
    emit();
    return () => {
        if (qualifiedSessionPresentationOnlyTargetByAddress.get(addressKey) !== target) return;
        qualifiedSessionPresentationOnlyTargetByAddress.delete(addressKey);
        emit();
    };
}

/**
 * The exact-address presentation adapter the current-UI runtime applies intents
 * through. A presented composer-less surface is the one the viewer is looking at,
 * so it answers first; otherwise the mounted Chat composer's own adapter answers.
 */
export function readSessionPresentationAdapterAtAddress(
    addressRaw: SessionAddress,
): Readonly<{
    /** Whether a composer-less surface stands in Chat's place, or the composer itself answers. */
    kind: 'presentedSurface' | 'composer';
    apply: SessionPresentationOnlyTarget['applySessionPresentationIntent'];
}> | null {
    const address = normalizeSessionAddress(addressRaw.serverId, addressRaw.sessionId);
    if (!address) return null;
    const addressKey = sessionAddressKey(address);
    const presented = qualifiedSessionPresentationOnlyTargetByAddress.get(addressKey) ?? null;
    if (presented && isSessionPresentationOnlyTargetCurrent(presented)) {
        return Object.freeze({
            kind: 'presentedSurface' as const,
            apply: (intent: CurrentSessionPresentationIntentV1, onCompanionMutation?: SessionCompanionMutationObserver) => (
                qualifiedSessionPresentationOnlyTargetByAddress.get(addressKey) === presented
                    && isSessionPresentationOnlyTargetCurrent(presented)
                    ? presented.applySessionPresentationIntent(intent, onCompanionMutation)
                    : { status: 'notCurrent' as const }
            ),
        });
    }
    const composer = readSessionComposerPresentationTargetAtAddress(address);
    return composer?.applySessionPresentationIntent
        ? Object.freeze({ kind: 'composer' as const, apply: composer.applySessionPresentationIntent })
        : null;
}

function isSessionPresentationOnlyTargetCurrent(target: SessionPresentationOnlyTarget): boolean {
    try {
        return target.isCurrent();
    } catch {
        return false;
    }
}

export function notifySessionComposerPresentationTargetChanged(sessionIdRaw?: string): void {
    // This compatibility invalidation carries no mutation/effect authority. It
    // wakes generic ComposerRef observers only; every current-Session read,
    // focus, document mutation, and presentation effect resolves through the
    // qualified SessionAddress index above.
    const sessionId = sessionIdRaw?.trim();
    notifyComposerPresentationTargetChanged(sessionId ? { kind: 'session', sessionId } : undefined);
}

export function subscribeSessionComposerPresentationTargets(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}
