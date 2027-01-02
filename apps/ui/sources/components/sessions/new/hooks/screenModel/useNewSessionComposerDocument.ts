import type {
    ComposerAttachmentDraftV1,
    ComposerAttachmentViewV1} from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import type {
    ComposerRefV1} from '@happier-dev/protocol/plugins/ui/composerRef';
import type {
    ComposerSnapshotV1,
    ComposerTransactionResultV1} from '@happier-dev/protocol/plugins/ui/composer';
import type {
    MentionRefV1} from '@happier-dev/protocol/runtime/input/mentionRefV1';
import type {
    SessionDirectoryIntentV1,
} from '@happier-dev/protocol/sessions/creation/sessionDirectoryIntentV1';
import { flushSessionDraft, isNewSessionDraftDeleted, type SessionDraftCurrentness } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { applyDictationToComposer } from '@/components/sessions/agentInput/applyDictationToComposer';
import { fireAndForget } from '@/utils/system/fireAndForget';
import type { NewSessionDraftAgentIntent, NewSessionDraftModelIntent } from '@happier-dev/protocol/actions/appShellActionFamily';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { PromptPickerOpenRequest } from '@/components/sessions/agentInput/commandMenu/promptPickerActionPort';
import type { ExpressionAttachmentHandler } from '@/components/expressions/ExpressionComposerControl';
import { composerRefsV1Equal } from '@happier-dev/protocol/plugins/ui/composerRef';
import * as React from 'react';

import type {
    AgentInputAttachmentsRowItem,
    AgentInputComposerDecoration,
    AgentInputComposerInputLock,
    AgentInputExtraActionChip,
    AgentInputStatusRegion,
} from '@/components/sessions/agentInput/agentInputContracts';
import {
    isNewSessionComposerAttachmentSeedAdmitted,
    useNewSessionSeededComposerAttachments,
} from '@/components/sessions/new/attachments/useNewSessionSeededComposerAttachments';
import { resolveCurrentUiContextAttachmentSeed } from '@/components/sessions/new/attachments/currentUiContextAttachmentSeed';
import { projectComposerAttachmentRowItems } from '@/components/sessions/composer/composerAttachmentProjection';
import { createEphemeralComposerDocumentOwner } from '@/components/sessions/composer/composerDocumentOwner';
import { createNewSessionComposerDocumentOwner } from '@/components/sessions/composer/newSessionComposerDocumentOwner';
import { clearNewSessionComposerAttachmentSeedsFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import {
    composerAttachmentDraftToView,
    composerReferencesFromStructuredMentions,
    composerStructuredMentionsFromReferences,
    placePositionlessComposerReferences,
    type ComposerAttachmentAvailabilityCatalog,
} from '@/components/sessions/composer/composerScopeAdapters';
import type { ComposerDraftFieldCurrentness } from '@/components/sessions/composer/composerDocumentOwner';
import {
    applyComposerPresentationTransaction,
    notifyComposerPresentationTargetChanged,
    registerComposerPresentationTarget,
    useStableComposerPresentationTarget,
    type ComposerPresentationDocumentMutation,
    type ComposerPresentationTarget,
    type ComposerPickedAttachmentsPort,
} from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { useComposerPresentationInputEffects } from '@/components/sessions/presentation/useComposerPresentationInputEffects';
import {
    useComposerScopePluginPresentation,
    type ComposerScopeProjectionInputs,
} from '@/components/sessions/presentation/useComposerScopePluginPresentation';
import type { DaemonMergedProjectionPhase } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { ComposerStructuredInputMention } from '@/sync/domains/input/draftValues/sessionDraftValueTypes';
import {
    patchAgentInputLocalUiState,
    readAgentInputLocalUiState,
} from '@/sync/domains/input/draftValues/agentInputLocalUiStateStore';
import type { NewSessionComposerAttachmentSeedV1 } from '@/sync/domains/state/persistence';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

import type { NewSessionPromptStore } from './newSessionPromptStore';

type NewSessionComposerDocumentState = Readonly<{
    attachments: readonly ComposerAttachmentDraftV1[];
    mentions: readonly ComposerStructuredInputMention[];
}>;

const EMPTY_PENDING_ATTACHMENT_IDS: ReadonlySet<string> = new Set();

function projectPendingAttachmentSeed(
    seed: NewSessionComposerAttachmentSeedV1,
): ComposerAttachmentViewV1 {
    return {
        v: 1,
        instanceId: seed.instanceId,
        attachment: { pluginId: seed.pluginId, localId: seed.attachmentLocalId },
        key: seed.value.key,
        value: seed.value.value,
        // Not admitted yet, so its type is unknown: no type label rather than "Unavailable", which the chip never shows.
        presentation: { ...seed.value.presentation, typeLabel: '' },
        availability: { status: 'unavailable' },
    };
}

/**
 * Whether every attachment (admitted or still waiting for its Machine's
 * projection) can be sent. The snapshot's `submittable` and the screen's
 * Start admission both read this one rule.
 */
export type NewSessionAttachmentReadiness =
    | Readonly<{ status: 'ready' }>
    /** An attachment waits for the selected Machine's projection, which has not settled. */
    | Readonly<{ status: 'loading' }>
    /** The projection settled without making this attachment sendable. */
    | Readonly<{ status: 'unavailable'; label: string }>;

const ATTACHMENTS_READY: NewSessionAttachmentReadiness = { status: 'ready' };
const ATTACHMENTS_LOADING: NewSessionAttachmentReadiness = { status: 'loading' };

function firstUnreadyAttachment(views: readonly ComposerAttachmentViewV1[]): ComposerAttachmentViewV1 | undefined {
    return views.find((attachment) => attachment.availability.status !== 'ready');
}

function resolveAttachmentReadiness(
    views: readonly ComposerAttachmentViewV1[],
    phase: DaemonMergedProjectionPhase | undefined,
): NewSessionAttachmentReadiness {
    const unready = firstUnreadyAttachment(views);
    if (!unready) return ATTACHMENTS_READY;
    // A projection that is absent or still arriving may yet offer it; one that settled (ready, unsupported or
    // failed) is the Machine's answer, and waiting longer would never end.
    return phase === 'ready' || phase === 'unsupported' || phase === 'error'
        ? { status: 'unavailable', label: unready.presentation.label }
        : ATTACHMENTS_LOADING;
}

function isUnadmittedPendingAttachmentView(
    seed: NewSessionComposerAttachmentSeedV1,
    attachment: ComposerAttachmentViewV1,
): boolean {
    const pending = projectPendingAttachmentSeed(seed);
    return attachment.instanceId === pending.instanceId
        && attachment.attachment.pluginId === pending.attachment.pluginId
        && attachment.attachment.localId === pending.attachment.localId
        && attachment.key === pending.key
        && sameStrictJsonValue(attachment.value, pending.value)
        && sameStrictJsonValue(attachment.presentation, pending.presentation);
}

export type NewSessionComposerDocument = Readonly<{
    ref: Extract<ComposerRefV1, Readonly<{ kind: 'newSession' }>>;
    /** Account/Home owning this draft, independent of its execution target. */
    readScope: () => ServerAccountScope | null;
    /** Exact live-scope/account currentness for host adapters; no global focus registry. */
    isCurrent: () => boolean;
    /** Lifetime of this exact mounted composer and its execution target. */
    scopeSignal?: AbortSignal;
    /** Reference search additionally retires when this concrete input loses focus. */
    isReferenceSearchCurrent: () => boolean;
    /** Semantic draft revision for persistence/currentness consumers. */
    revision: number;
    attachments: readonly ComposerAttachmentDraftV1[];
    structuredInputMentions: readonly ComposerStructuredInputMention[];
    onStructuredInputMentionsChange: (mentions: readonly ComposerStructuredInputMention[]) => void;
    onExpressionAttachment: ExpressionAttachmentHandler;
    onDictationHandback: (text: string) => boolean;
    /** The Account the Session starts in: it receives the picked pack references. */
    expressionAccountLifetime?: ServerAccountScopeLifetime | null;
    /** Bound by the mounted New Session input; never a global focus registry. */
    onComposerFocusChange: (focused: boolean) => void;
    onComposerFocusRequestChange: (request: (() => void) | null) => void;
    onComposerBlurRequestChange: (request: (() => void) | null) => void;
    onPromptPickerOpenRequestChange: (request: PromptPickerOpenRequest | null) => void;
    /** The existing transfer controller binds its OS picker after this document owner mounts. */
    bindAttachmentPicker?: (request: () => boolean) => () => void;
    bindPickedAttachments?: (port: ComposerPickedAttachmentsPort) => () => void;
    onComposerInputFlushRequestChange: (request: (() => void) | null) => void;
    flushComposerInput: () => void;
    onComposerActionBarLayoutChange: (layout: ComposerSnapshotV1['layout']) => void;
    /**
     * The mounted input's own caret/selection seam, the same one an existing
     * Session composer uses. The input is the only owner of where the caret
     * is, so the document reads it from here rather than keeping a second
     * idea of it; the snapshot below then carries the caret that is on screen.
     */
    inputPersistence: Readonly<{
        initialSelection?: NonNullable<ComposerSnapshotV1['selection']>;
        restoreToken: string;
        onSelectionChangePersist: (
            selection: NonNullable<ComposerSnapshotV1['selection']>,
            textLength: number,
        ) => void;
    }>;
    composerDecorations: readonly AgentInputComposerDecoration[];
    composerInputLock: AgentInputComposerInputLock | null;
    attachmentRowItems: readonly AgentInputAttachmentsRowItem[];
    hasSendableAttachments: boolean;
    /** The one answer to "can these attachments be sent yet", for Start and for the Send snapshot alike. */
    attachmentReadiness: NewSessionAttachmentReadiness;
    extraActionChips: readonly AgentInputExtraActionChip[];
    beforeComposer: React.ReactNode;
    afterComposer: React.ReactNode;
    statusRegions: readonly AgentInputStatusRegion[];
    /** Reads the live target only while this exact projection scope remains current. */
    readCurrentExecutionTarget?: () => Readonly<{ serverId: string; machineId: string }> | null;
    captureSubmissionSnapshot: (inputTextOverride?: string) => ComposerSnapshotV1 | null;
    readSubmissionRepositoryCurrentness?: (snapshot: ComposerSnapshotV1) => SessionDraftCurrentness | null;
    clearAcceptedSnapshot: (snapshot: ComposerSnapshotV1) => boolean;
    /**
     * What is on screen right now — exact text, placed references and attachment
     * availability — without claiming it is being submitted.
     *
     * The screen model does not rerender per keystroke, so anything derived from
     * the last render can lag the input. An action that hands this document
     * somewhere else reads it here instead, which is the same document owner
     * submission reads and therefore not a second store.
     */
    readCurrentDocumentSnapshot: () => ComposerSnapshotV1 | null;
}>;

function sameDocumentState(
    left: NewSessionComposerDocumentState,
    right: NewSessionComposerDocumentState,
): boolean {
    return sameStrictJsonValue(left.attachments, right.attachments)
        && sameStrictJsonValue(left.mentions, right.mentions);
}

/**
 * Adapts New Session's incumbent prompt store and persisted contentless attachment
 * drafts to the one Composer presentation document. Once a repository scope exists,
 * its Composer document owner is canonical; the prompt store mirrors live input for
 * the mounted control rather than becoming another persistence writer.
 */
/**
 * The New Session composer's one authoring rule: a submitted draft and an
 * edit-and-submit lock both freeze the text and attachments. The snapshot,
 * the attachment row, and the mounted input all read this.
 */
export function isNewSessionComposerEditable(input: Readonly<{
    isSubmitting: boolean;
    inputLock: AgentInputComposerInputLock | null | undefined;
}>): boolean {
    return !input.isSubmitting && input.inputLock?.mode !== 'editAndSubmit';
}

export function useNewSessionComposerDocument(params: Readonly<{
    /** The seeded attachment the page's own field head already names: it keeps its row only when it can't be sent. */
    headAttachmentKey?: string;
    /** Required by the routed New Session owner; optional only for isolated legacy harnesses. */
    draftId?: string;
    draftScope?: ServerAccountScope | null;
    /** The execution target's Account. Omitted: the focused Account. */
    targetAccountLifetime?: ServerAccountScopeLifetime | null;
    promptStore: NewSessionPromptStore;
    setSessionPrompt?: (text: string) => void;
    referenceWorkspace?: WorkspaceScopeBase | null;
    persistedAttachments: readonly ComposerAttachmentDraftV1[];
    /** Draft-local attachment requests waiting for current catalog admission. */
    persistedAttachmentSeeds?: readonly NewSessionComposerAttachmentSeedV1[];
    /** Exact current daemon projection for this new-session machine/account scope. */
    composerAttachmentEntriesById: ComposerAttachmentAvailabilityCatalog['entriesById'];
    /** Raw daemon projection remains the one controls/regions/catalog owner. */
    composerPluginProjection?: Readonly<{
        machineId: string | null;
        serverId?: string | null;
        phase: DaemonMergedProjectionPhase;
        inputs: ComposerScopeProjectionInputs | null;
    }>;
    /**
     * References already persisted with the seeded prompt — today the Automation
     * edit seed's stored template. They are placed through the same scope adapter
     * a live transaction uses, so an untouched composer resubmits exactly what it
     * read and an edited one drops whatever token the user removed.
     */
    initialStructuredInputReferences?: readonly MentionRefV1[];
    /** Changes only when the incumbent account-scoped New Session draft changes owner. */
    scopeKey: string | null;
    /** Derived by the New Session authoring owner after this adapter is mounted. */
    canSubmitRef: React.RefObject<boolean>;
    isSubmitting: boolean;
    setDirectoryIntent?: (intent: SessionDirectoryIntentV1) => void;
    applyModelIntent?: (intent: NewSessionDraftModelIntent) => Promise<boolean>;
    applyAgentIntent?: (intent: NewSessionDraftAgentIntent) => Promise<boolean>;
    isPresented?: boolean;
    documentActive?: boolean;
}>): NewSessionComposerDocument {
    const layoutPresented = useLayoutPresentationActive() && params.isPresented !== false;
    const [legacyHarnessDraftId] = React.useState(randomUUID);
    const draftId = params.draftId ?? legacyHarnessDraftId;
    const draftScope = params.draftScope ?? null;
    const composerAccountLifetime = captureActiveServerAccountScopeLifetime();
    const documentOwnerKey = `${params.scopeKey ?? 'ephemeral'}\u0000${draftId}`;
    // One live document identity per document owner. A durable owner is
    // addressed by its draft id, so the ref keeps that address; an ephemeral
    // owner carries no address, so its identity is minted per owner key and
    // rotates when the owner does — the replaced scope's target, decorations,
    // locks and focus retire with the old ref instead of leaking into the
    // replacement.
    const ephemeralIdentityRef = React.useRef<Readonly<{ ownerKey: string; instanceId: string }> | null>(null);
    if (draftScope === null && ephemeralIdentityRef.current?.ownerKey !== documentOwnerKey) {
        ephemeralIdentityRef.current = { ownerKey: documentOwnerKey, instanceId: randomUUID() };
    }
    const instanceId = draftScope !== null ? draftId : ephemeralIdentityRef.current!.instanceId;
    const ref = React.useMemo<Extract<ComposerRefV1, Readonly<{ kind: 'newSession' }>>>(() => ({
        kind: 'newSession',
        instanceId,
    }), [instanceId]);
    const refRef = React.useRef<ComposerRefV1>(ref);
    refRef.current = ref;
    const mountedRef = React.useRef(true);
    const composerInputFocusedRef = React.useRef(false);
    // The existing device-local input owner retains the caret for this exact
    // Account/draft when responsive presentation replaces the mounted input.
    const inputStateScope = draftScope ?? composerAccountLifetime?.scope ?? null;
    const inputStateOwner = React.useMemo(() => ({ kind: 'newSession' as const, flowId: ref.instanceId }), [ref.instanceId]);
    const composerActionBarLayoutRef = React.useRef<ComposerSnapshotV1['layout']>('wrap');
    const composerFocusRequestRef = React.useRef<(() => void) | null>(null);
    const composerBlurRequestRef = React.useRef<(() => void) | null>(null);
    const promptPickerOpenRequestRef = React.useRef<PromptPickerOpenRequest | null>(null);
    const attachmentPickerOpenRequestRef = React.useRef<(() => boolean) | null>(null);
    const pickedAttachmentsRef = React.useRef<ComposerPickedAttachmentsPort | null>(null);
    const bindPickedAttachments = React.useCallback((port: ComposerPickedAttachmentsPort) => {
        pickedAttachmentsRef.current = port;
        return () => { if (pickedAttachmentsRef.current === port) pickedAttachmentsRef.current = null; };
    }, []);
    const bindAttachmentPicker = React.useCallback((request: () => boolean) => {
        attachmentPickerOpenRequestRef.current = request;
        return () => {
            if (attachmentPickerOpenRequestRef.current === request) attachmentPickerOpenRequestRef.current = null;
        };
    }, []);
    const composerInputFlushRequestRef = React.useRef<(() => void) | null>(null);
    const isSubmittingRef = React.useRef(params.isSubmitting);
    isSubmittingRef.current = params.isSubmitting;
    const suppressPromptNotificationRef = React.useRef(false);
    const localDocumentChangeRef = React.useRef(false);
    // A local apply publishes its owner notification synchronously from inside
    // `documentOwner.apply`. This latch marks that window so the observe listener
    // below stays a no-op for a document this mount just wrote and reconciles
    // itself; genuinely external (repository-side) writes still observe normally.
    // Without it, the listener observes the half-applied transaction — the prompt
    // store has not been reconciled yet — and duplicates the store write and the
    // React state commit for every local edit.
    const localApplyInFlightRef = React.useRef(false);
    const hydratedScopeKeyRef = React.useRef<string | null>(params.scopeKey);
    const hydratedAttachmentsRef = React.useRef(params.persistedAttachments);

    const isNewSessionComposerCurrent = React.useCallback(() => (
        mountedRef.current
        && composerRefsV1Equal(refRef.current, ref)
        && (composerAccountLifetime === null || composerAccountLifetime.isCurrent())
    ), [composerAccountLifetime, ref]);
    const isNewSessionReferenceSearchCurrent = React.useCallback(() => (
        isNewSessionComposerCurrent() && composerInputFocusedRef.current
    ), [isNewSessionComposerCurrent]);
    const isCurrentCallbackRef = React.useRef(isNewSessionComposerCurrent);
    isCurrentCallbackRef.current = isNewSessionComposerCurrent;
    // Positionless seed references (an Automation edit template's stored
    // message-level refs) are placed into the current prompt exactly once,
    // here at the seed boundary: after this the document's exact-range
    // custody owns every occurrence, and a token the seed text does not
    // contain is dropped instead of being silently relocated.
    const initialSeedReferences = placePositionlessComposerReferences({
        text: params.promptStore.getPrompt(),
        references: params.initialStructuredInputReferences ?? [],
    });
    const documentOwnerRef = React.useRef<Readonly<{
        key: string;
        lifetime: typeof composerAccountLifetime;
        owner: ReturnType<typeof createNewSessionComposerDocumentOwner> | ReturnType<typeof createEphemeralComposerDocumentOwner>;
    }> | null>(null);
    if (documentOwnerRef.current?.key !== documentOwnerKey || documentOwnerRef.current?.lifetime !== composerAccountLifetime) {
        documentOwnerRef.current = {
            key: documentOwnerKey,
            lifetime: composerAccountLifetime,
            owner: draftScope
                ? createNewSessionComposerDocumentOwner({
                    scope: draftScope,
                    ...(composerAccountLifetime ? { scopeLifetime: composerAccountLifetime } : {}),
                    ref,
                    isCurrent: () => isCurrentCallbackRef.current(),
                })
                : createEphemeralComposerDocumentOwner({
                    ref,
                    capabilities: { text: true, references: true, attachments: true, submit: true },
                    isCurrent: () => isCurrentCallbackRef.current(),
                    initialDocument: {
                        text: params.promptStore.getPrompt(),
                        structuredInputMentions: composerStructuredMentionsFromReferences({
                            references: initialSeedReferences,
                            existing: [],
                        }),
                        composerAttachments: params.persistedAttachments,
                    },
                }),
        };
    }
    const documentOwner = documentOwnerRef.current.owner;
    const initialOwnerDocument = documentOwner.read().document;
    const initialStateRef = React.useRef<NewSessionComposerDocumentState | null>(null);
    initialStateRef.current ??= {
        attachments: initialOwnerDocument.composerAttachments.length > 0
            ? initialOwnerDocument.composerAttachments
            : params.persistedAttachments,
        mentions: initialOwnerDocument.structuredInputMentions.length > 0
            ? initialOwnerDocument.structuredInputMentions
            : composerStructuredMentionsFromReferences({
                references: initialSeedReferences,
                existing: [],
            }),
    };
    const documentRef = React.useRef<NewSessionComposerDocumentState>(initialStateRef.current);
    const [documentState, setDocumentState] = React.useState<NewSessionComposerDocumentState>(initialStateRef.current);
    // Pending requests remain presentation-only until the mounted catalog
    // admits them through the canonical transaction applier (the host's own
    // page request needs no catalog: `admitHostSeed`). Keeping them out
    // of the document prevents a request and its eventual canonical record
    // from becoming two attachments (especially for cardinality-one entries).
    const [pendingAttachmentRetirements, setPendingAttachmentRetirements] = React.useState<Readonly<{
        ownerKey: string;
        instanceIds: ReadonlySet<string>;
    }>>({
        ownerKey: documentOwnerKey,
        instanceIds: EMPTY_PENDING_ATTACHMENT_IDS,
    });
    const retiredPendingAttachmentIds = pendingAttachmentRetirements.ownerKey === documentOwnerKey
        ? pendingAttachmentRetirements.instanceIds
        : EMPTY_PENDING_ATTACHMENT_IDS;
    const pendingAttachmentSeeds = React.useMemo(
        () => (params.persistedAttachmentSeeds ?? []).filter(
            (seed) => !retiredPendingAttachmentIds.has(seed.instanceId),
        ),
        [params.persistedAttachmentSeeds, retiredPendingAttachmentIds],
    );
    const [submissionCurrentnessRef] = React.useState(() => ({ current: new WeakMap<object, ComposerDraftFieldCurrentness>() }));
    const composerInputEffects = useComposerPresentationInputEffects({
        ref,
    });
    const composerPluginPresentation = useComposerScopePluginPresentation({
        composer: ref,
        physicalTarget: { kind: 'app' },
        resourceContext: { kind: 'global' },
        machineId: params.composerPluginProjection?.machineId ?? null,
        serverId: params.composerPluginProjection?.serverId,
        projectionPhase: params.composerPluginProjection?.phase ?? 'idle',
        projectionInputs: params.composerPluginProjection?.inputs ?? null,
        accountLifetime: composerAccountLifetime,
        isScopeCurrent: isNewSessionComposerCurrent,
        attachmentsEnabled: true,
        includeSessionActions: false,
    });
    const readCurrentExecutionTarget = React.useCallback((): Readonly<{
        serverId: string;
        machineId: string;
    }> | null => {
        if (!isNewSessionComposerCurrent() || composerPluginPresentation.scopeSignal.aborted) return null;
        const projection = params.composerPluginProjection;
        if (!projection?.serverId || !projection.machineId) return null;
        return {
            serverId: projection.serverId,
            machineId: projection.machineId,
        };
    }, [composerPluginPresentation.scopeSignal, isNewSessionComposerCurrent, params.composerPluginProjection]);

    // Suspense may disconnect layout effects for a hidden retained composer. Its draft
    // lifetime remains mounted until passive cleanup, just like its document subscriptions.
    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    React.useEffect(() => {
        const retirement = composerAccountLifetime?.onRetire(() => {
            composerInputEffects.retire();
        });
        return () => retirement?.dispose();
    }, [composerAccountLifetime, composerInputEffects.retire]);

    const onComposerFocusChange = React.useCallback((focused: boolean) => {
        if (!mountedRef.current || !composerRefsV1Equal(refRef.current, ref)) return;
        if (composerInputFocusedRef.current === focused) return;
        composerInputFocusedRef.current = focused;
        notifyComposerPresentationTargetChanged(ref);
    }, [ref]);

    const onComposerFocusRequestChange = React.useCallback((request: (() => void) | null) => {
        composerFocusRequestRef.current = request;
    }, []);
    const onComposerBlurRequestChange = React.useCallback((request: (() => void) | null) => {
        composerBlurRequestRef.current = request;
    }, []);
    const onPromptPickerOpenRequestChange = React.useCallback((request: PromptPickerOpenRequest | null) => {
        promptPickerOpenRequestRef.current = request;
    }, []);
    const onComposerInputFlushRequestChange = React.useCallback((request: (() => void) | null) => {
        composerInputFlushRequestRef.current = request;
    }, []);
    const flushComposerInput = React.useCallback(() => {
        composerInputFlushRequestRef.current?.();
    }, []);

    const onSelectionChangePersist = React.useCallback((
        selection: NonNullable<ComposerSnapshotV1['selection']>,
        textLength: number,
    ) => {
        if (!mountedRef.current || !composerRefsV1Equal(refRef.current, ref)) return;
        patchAgentInputLocalUiState(inputStateScope, inputStateOwner, { selection, textLength });
    }, [inputStateOwner, inputStateScope, ref]);
    const readSelection = React.useCallback(() => {
        const selection = readAgentInputLocalUiState(inputStateScope, inputStateOwner)?.selection;
        return selection && selection.end <= params.promptStore.getPrompt().length ? selection : undefined;
    }, [inputStateOwner, inputStateScope, params.promptStore]);
    const inputPersistence = React.useMemo(() => ({
        get initialSelection() { return readSelection(); },
        restoreToken: ref.instanceId,
        onSelectionChangePersist,
    }), [onSelectionChangePersist, readSelection, ref.instanceId]);

    const onComposerActionBarLayoutChange = React.useCallback((layout: ComposerSnapshotV1['layout']) => {
        if (!mountedRef.current || !composerRefsV1Equal(refRef.current, ref)) return;
        if (composerActionBarLayoutRef.current === layout) return;
        composerActionBarLayoutRef.current = layout;
        notifyComposerPresentationTargetChanged(ref);
    }, [ref]);

    const updateDocument = React.useCallback((input: Readonly<{
        text: string;
        state: NewSessionComposerDocumentState;
        notify: boolean;
        local: boolean;
    }>): ComposerTransactionResultV1 => {
        const textChanged = params.promptStore.getPrompt() !== input.text;
        const stateChanged = !sameDocumentState(documentRef.current, input.state);
        const current = documentOwner.read();
        const ownerState = {
            attachments: current.document.composerAttachments,
            mentions: current.document.structuredInputMentions,
        };
        const ownerChanged = current.document.text !== input.text
            || !sameDocumentState(ownerState, input.state);
        if (!textChanged && !stateChanged && !ownerChanged) {
            return { status: 'applied', revision: current.revision };
        }

        localApplyInFlightRef.current = true;
        try {
            const result = documentOwner.apply(current.revision, {
                text: input.text,
                references: composerReferencesFromStructuredMentions({
                    text: input.text,
                    mentions: input.state.mentions,
                }),
                attachments: input.state.attachments.map((attachment) => composerAttachmentDraftToView(attachment, {
                    entriesById: params.composerAttachmentEntriesById,
                })),
            });
            if (result.status !== 'applied') return result;

            if (textChanged) {
                suppressPromptNotificationRef.current = true;
                try {
                    params.promptStore.setPrompt(input.text);
                } finally {
                    suppressPromptNotificationRef.current = false;
                }
            }
            if (stateChanged) {
                documentRef.current = input.state;
                setDocumentState(input.state);
            }
            if (input.local) {
                localDocumentChangeRef.current = true;
            }
            if (input.notify) {
                notifyComposerPresentationTargetChanged(ref);
            }
            return result;
        } finally {
            localApplyInFlightRef.current = false;
        }
    }, [documentOwner, params.composerAttachmentEntriesById, params.promptStore, ref]);

    const readSnapshot = React.useCallback((): ComposerSnapshotV1 => {
        const state = documentRef.current;
        const text = params.promptStore.getPrompt();
        const attachmentViews = state.attachments.map((attachment) => composerAttachmentDraftToView(attachment, {
            entriesById: params.composerAttachmentEntriesById,
        }));
        const pendingViews = pendingAttachmentSeeds
            .filter((seed) => !state.attachments.some((attachment) => (
                isNewSessionComposerAttachmentSeedAdmitted(seed, attachment)
            )))
            .map(projectPendingAttachmentSeed);
        const attachmentsReady = firstUnreadyAttachment([...attachmentViews, ...pendingViews]) === undefined;
        const canSubmit = params.canSubmitRef.current === true
            && !isSubmittingRef.current
            && attachmentsReady;
        const inputLock = composerInputEffects.readComposerInputLock();
        // A caret is only reported while it still describes the live text: a
        // programmatic write can shorten the document between two input
        // events, and an offset into text that no longer exists would restore
        // a selection over bytes the person never chose.
        const selection = readSelection();
        // Readiness gates submission, not authoring. In particular an
        // unavailable seeded attachment must remain removable so the user can
        // clear the canonical placeholder and its pending seed custody.
        const editable = isNewSessionComposerEditable({ isSubmitting: isSubmittingRef.current, inputLock });
        const submittable = canSubmit && inputLock === null;
        return {
            revision: documentOwner.read().revision,
            ref,
            text,
            ...(selection ? { selection } : {}),
            // The scope adapter exposes immutable normalized references. The
            // Protocol snapshot is the wire-shaped mutable-array boundary.
            references: [...composerReferencesFromStructuredMentions({ text, mentions: state.mentions })],
            attachments: [...attachmentViews, ...pendingViews],
            layout: composerActionBarLayoutRef.current,
            capabilities: {
                text: true,
                references: true,
                attachments: true,
                submit: true,
            },
            state: {
                focused: layoutPresented && composerInputFocusedRef.current,
                editable,
                submittable,
                submitting: isSubmittingRef.current,
                running: false,
                ...(inputLock ? { inputLock } : {}),
            },
        };
    }, [composerInputEffects.readComposerInputLock, documentOwner, layoutPresented, params.composerAttachmentEntriesById, params.promptStore, pendingAttachmentSeeds, readSelection, ref]);

    const commitDocument = React.useCallback((input: Readonly<{
        expectedRevision: number;
        mutation: ComposerPresentationDocumentMutation;
    }>): ComposerTransactionResultV1 => {
        if (!composerRefsV1Equal(refRef.current, ref)) return { status: 'composerUnavailable' };
        localApplyInFlightRef.current = true;
        try {
            // Pending seed rows participate in visible submit truth but are not
            // admitted records. A transaction starts from that public snapshot;
            // exclude only untouched pending rows while retaining the row the
            // canonical attachment applier actually resolved (its host-owned
            // presentation differs from the pending projection).
            const attachments = input.mutation.attachments.filter((attachment) => !pendingAttachmentSeeds.some(
                (seed) => isUnadmittedPendingAttachmentView(seed, attachment),
            ));
            const result = documentOwner.apply(input.expectedRevision, {
                ...input.mutation,
                attachments,
            });
            if (result.status !== 'applied') return result;
            const next = documentOwner.read().document;
            suppressPromptNotificationRef.current = true;
            try {
                params.promptStore.setPrompt(next.text);
            } finally {
                suppressPromptNotificationRef.current = false;
            }
            const nextState = {
                attachments: next.composerAttachments,
                mentions: next.structuredInputMentions,
            };
            documentRef.current = nextState;
            setDocumentState(nextState);
            localDocumentChangeRef.current = true;
            return result;
        } finally {
            localApplyInFlightRef.current = false;
        }
    }, [documentOwner, params.promptStore, pendingAttachmentSeeds, ref]);

    const onDictationHandback = React.useCallback((spoken: string): boolean => {
        if (!isNewSessionComposerCurrent() || !isNewSessionComposerEditable({
            isSubmitting: isSubmittingRef.current,
            inputLock: composerInputEffects.readComposerInputLock(),
        })) return false;

        const address = { kind: 'newSession', draftId } as const;
        if (draftScope && isNewSessionDraftDeleted(draftScope, draftId)) return false;

        const { document } = documentOwner.read();
        const end = document.text.length;
        const { text } = applyDictationToComposer({
            input: null,
            state: { text: document.text, selection: { start: end, end } },
            text: spoken,
        });
        // The editor can attach before the prompt-store observers. Commit the
        // handback through the document owner before acknowledging delivery.
        const result = updateDocument({
            text,
            state: {
                attachments: document.composerAttachments,
                mentions: document.structuredInputMentions,
            },
            notify: true,
            local: true,
        });
        if (result.status !== 'applied') return false;
        // Preserve the same hydration guard as typing in this mount.
        params.setSessionPrompt?.(text);
        if (draftScope) {
            fireAndForget(flushSessionDraft({ scope: draftScope, address }), { tag: 'newSessionDictationHandback.flush' });
        }
        return true;
    }, [
        composerInputEffects.readComposerInputLock, documentOwner, draftId, draftScope,
        isNewSessionComposerCurrent, params.setSessionPrompt, updateDocument,
    ]);

    const readScope = React.useCallback(() => draftScope ?? composerAccountLifetime?.scope ?? null,
        [draftScope, composerAccountLifetime]);
    const target = useStableComposerPresentationTarget(ref, {
        readPickedAttachments: () => pickedAttachmentsRef.current,
        readRevision: () => documentOwner.read().revision,
        replace: (text, expectedRevision) => {
            if (documentOwner.read().revision !== expectedRevision) return documentOwner.read().revision;
            const result = updateDocument({
                text,
                state: documentRef.current,
                notify: true,
                local: true,
            });
            return result.status === 'applied' ? result.revision : documentOwner.read().revision;
        },
        readSnapshot,
        readScope,
        readReferenceWorkspace: () => params.referenceWorkspace ?? null,
        readAttachmentComposition: () => !composerPluginPresentation.scopeSignal.aborted && composerPluginPresentation.attachmentEntriesById
            ? { composerAttachmentsById: composerPluginPresentation.attachmentEntriesById, localize: composerPluginPresentation.localizePluginText } : null,
        isPresented: () => layoutPresented,
        applyNewSessionDirectoryIntent: (intent, expectedScope) => {
            if (!params.setDirectoryIntent || !readSnapshot().state.editable) return false;
            const ownerScope = readScope();
            if (expectedScope?.serverId && (!ownerScope || !areServerProfileIdentifiersEquivalent(ownerScope.serverId, expectedScope.serverId))) return false;
            if (expectedScope?.accountId && ownerScope?.accountId !== expectedScope.accountId) return false;
            params.setDirectoryIntent(intent);
            return true;
        },
        applyNewSessionModelIntent: async (intent, expectedScope) => {
            if (!params.applyModelIntent || !readSnapshot().state.editable) return false;
            const ownerScope = readScope();
            if (expectedScope?.serverId && (!ownerScope || !areServerProfileIdentifiersEquivalent(ownerScope.serverId, expectedScope.serverId))) return false;
            if (expectedScope?.accountId && ownerScope?.accountId !== expectedScope.accountId) return false;
            return await params.applyModelIntent(intent);
        },
        applyNewSessionAgentIntent: async (intent, expectedScope) => {
            if (!params.applyAgentIntent || !readSnapshot().state.editable) return false;
            const ownerScope = readScope();
            if (expectedScope?.serverId && (!ownerScope || !areServerProfileIdentifiersEquivalent(ownerScope.serverId, expectedScope.serverId))) return false;
            if (expectedScope?.accountId && ownerScope?.accountId !== expectedScope.accountId) return false;
            return await params.applyAgentIntent(intent);
        },
        commitDocument,
        createAttachmentInstanceId: randomUUID,
        setComposerDecorations: composerInputEffects.setComposerDecorations,
        acquireComposerInputLock: composerInputEffects.acquireComposerInputLock,
        isCurrent: () => (
            mountedRef.current
            && composerRefsV1Equal(refRef.current, ref)
            && (composerAccountLifetime === null || composerAccountLifetime.isCurrent())
        ),
        focusComposer: () => {
            if (
                !layoutPresented
                || !mountedRef.current
                || !composerRefsV1Equal(refRef.current, ref)
                || (composerAccountLifetime !== null && !composerAccountLifetime.isCurrent())
            ) {
                return false;
            }
            const focus = composerFocusRequestRef.current;
            if (!focus) return false;
            focus();
            return true;
        },
        blurComposer: () => {
            const blur = composerBlurRequestRef.current;
            if (!blur) return false;
            blur();
            return true;
        },
        openPromptPicker: () => promptPickerOpenRequestRef.current?.() ?? false,
        readPromptPicker: () => promptPickerOpenRequestRef.current?.read() ?? null,
        openAttachmentPicker: () => attachmentPickerOpenRequestRef.current?.() ?? false,
    } satisfies ComposerPresentationTarget);

    React.useEffect(() => {
        if (params.documentActive === false) return;
        return registerComposerPresentationTarget(ref, target);
    }, [params.documentActive, ref, target]);

    // The other half of a plugin-seeded New Session. The seed could state the
    // attachment REQUEST and nothing more; this mount is the first place the
    // contribution authority and the host-minted instance id exist, so it is
    // where the request becomes a record — through the same applier a live
    // plugin composer control uses.
    const onSeedsApplied = React.useCallback((seeds: readonly NewSessionComposerAttachmentSeedV1[]) => {
        if (!isNewSessionComposerCurrent()) return;
        const admittedIds = new Set(seeds.map((seed) => seed.instanceId));
        setPendingAttachmentRetirements((current) => ({
            ownerKey: documentOwnerKey,
            instanceIds: new Set([
                ...(current.ownerKey === documentOwnerKey ? current.instanceIds : []),
                ...admittedIds,
            ]),
        }));
        if (!draftScope || !params.draftId) return;
        clearNewSessionComposerAttachmentSeedsFromRepository({
            scope: draftScope,
            draftId: params.draftId,
            seeds,
        });
    }, [documentOwnerKey, draftScope, isNewSessionComposerCurrent, params.draftId]);
    const isSeedAdmitted = React.useCallback(
        (seed: NewSessionComposerAttachmentSeedV1) => documentOwner.read().document.composerAttachments.some(
            (attachment) => isNewSessionComposerAttachmentSeedAdmitted(seed, attachment),
        ),
        [documentOwner],
    );
    const admitHostSeed = React.useCallback((seed: NewSessionComposerAttachmentSeedV1): boolean => {
        const page = resolveCurrentUiContextAttachmentSeed(seed);
        if (!page) return false;
        const document = documentRef.current;
        updateDocument({
            text: params.promptStore.getPrompt(),
            state: { ...document, attachments: [...document.attachments, page] },
            notify: true,
            local: true,
        });
        return isSeedAdmitted(seed);
    }, [isSeedAdmitted, params.promptStore, updateDocument]);
    useNewSessionSeededComposerAttachments({
        scope: params.draftScope,
        draftId,
        ref,
        seeds: pendingAttachmentSeeds,
        entriesById: params.composerAttachmentEntriesById,
        localize: composerPluginPresentation.localizePluginText,
        isCurrent: isNewSessionComposerCurrent,
        isSeedAdmitted,
        admitHostSeed,
        onSeedsApplied,
    });

    React.useEffect(() => documentOwner.observe(() => {
        if (localApplyInFlightRef.current) return;
        const next = documentOwner.read().document;
        const nextState = {
            attachments: next.composerAttachments,
            mentions: next.structuredInputMentions,
        };
        const stateChanged = !sameDocumentState(documentRef.current, nextState);
        if (
            params.promptStore.getPrompt() === next.text
            && sameDocumentState(documentRef.current, nextState)
        ) {
            return;
        }
        if (
            hydratedScopeKeyRef.current !== params.scopeKey
            && localDocumentChangeRef.current
            && (
                params.promptStore.getPrompt() !== next.text
                || !sameDocumentState(documentRef.current, nextState)
            )
        ) {
            return;
        }
        suppressPromptNotificationRef.current = true;
        try {
            params.promptStore.setPrompt(next.text);
        } finally {
            suppressPromptNotificationRef.current = false;
        }
        if (stateChanged) {
            documentRef.current = nextState;
            setDocumentState(nextState);
        }
        notifyComposerPresentationTargetChanged(ref);
    }), [documentOwner, params.promptStore, ref]);

    React.useEffect(() => {
        notifyComposerPresentationTargetChanged(ref);
    }, [layoutPresented, params.composerAttachmentEntriesById, ref]);

    React.useEffect(() => params.promptStore.subscribe(() => {
        if (suppressPromptNotificationRef.current) return;
        localDocumentChangeRef.current = true;
        updateDocument({
            text: params.promptStore.getPrompt(),
            state: documentRef.current,
            notify: true,
            local: true,
        });
    }), [params.promptStore, updateDocument]);

    React.useEffect(() => {
        const scopeChanged = hydratedScopeKeyRef.current !== params.scopeKey;
        if (!scopeChanged && localDocumentChangeRef.current) {
            return;
        }
        if (!scopeChanged && sameStrictJsonValue(hydratedAttachmentsRef.current, params.persistedAttachments)) {
            return;
        }

        hydratedScopeKeyRef.current = params.scopeKey;
        hydratedAttachmentsRef.current = params.persistedAttachments;
        if (scopeChanged && localDocumentChangeRef.current) {
            updateDocument({
                text: params.promptStore.getPrompt(),
                state: documentRef.current,
                notify: true,
                local: false,
            });
            return;
        }
        const ownedDocument = documentOwner.read().document;
        if (
            ownedDocument.text.length > 0
            || ownedDocument.structuredInputMentions.length > 0
            || ownedDocument.composerAttachments.length > 0
        ) {
            suppressPromptNotificationRef.current = true;
            try {
                params.promptStore.setPrompt(ownedDocument.text);
            } finally {
                suppressPromptNotificationRef.current = false;
            }
            const ownedState = {
                attachments: ownedDocument.composerAttachments,
                mentions: ownedDocument.structuredInputMentions,
            };
            documentRef.current = ownedState;
            setDocumentState(ownedState);
            notifyComposerPresentationTargetChanged(ref);
            return;
        }
        updateDocument({
            text: params.promptStore.getPrompt(),
            state: {
                attachments: params.persistedAttachments,
                mentions: scopeChanged ? [] : documentRef.current.mentions,
            },
            notify: true,
            local: false,
        });
    }, [
        params.persistedAttachments,
        params.promptStore,
        params.scopeKey,
        documentOwner,
        params.persistedAttachments,
        ref,
        updateDocument,
    ]);

    React.useEffect(() => {
        notifyComposerPresentationTargetChanged(ref);
    }, [params.isSubmitting, ref]);

    const captureSubmissionSnapshot = React.useCallback((inputTextOverride?: string): ComposerSnapshotV1 | null => {
        if (!mountedRef.current) return null;
        if (typeof inputTextOverride === 'string' && inputTextOverride !== params.promptStore.getPrompt()) {
            updateDocument({
                text: inputTextOverride,
                state: documentRef.current,
                notify: true,
                local: true,
            });
        }
        const snapshot = readSnapshot();
        submissionCurrentnessRef.current.set(snapshot, documentOwner.captureCurrentness());
        return snapshot;
    }, [documentOwner, params.promptStore, readSnapshot, updateDocument]);

    const readCurrentDocumentSnapshot = React.useCallback((): ComposerSnapshotV1 | null => (
        mountedRef.current ? readSnapshot() : null
    ), [readSnapshot]);

    const readSubmissionRepositoryCurrentness = React.useCallback((snapshot: ComposerSnapshotV1) => {
        const currentness = submissionCurrentnessRef.current.get(snapshot);
        return currentness && 'readAcceptedCurrentness' in documentOwner
            ? documentOwner.readAcceptedCurrentness(currentness)
            : null;
    }, [documentOwner, submissionCurrentnessRef]);

    const clearAcceptedSnapshot = React.useCallback((snapshot: ComposerSnapshotV1): boolean => {
        if (!composerRefsV1Equal(refRef.current, snapshot.ref)) return false;
        const currentness = submissionCurrentnessRef.current.get(snapshot);
        if (!currentness || !documentOwner.clearAccepted(currentness).changed) return false;
        if (!mountedRef.current) return true;
        const next = documentOwner.read().document;
        suppressPromptNotificationRef.current = true;
        try {
            params.promptStore.setPrompt(next.text);
        } finally {
            suppressPromptNotificationRef.current = false;
        }
        const nextState = {
            attachments: next.composerAttachments,
            mentions: next.structuredInputMentions,
        };
        documentRef.current = nextState;
        setDocumentState(nextState);
        notifyComposerPresentationTargetChanged(ref);
        return true;
    }, [documentOwner, params.promptStore, ref]);

    const onStructuredInputMentionsChange = React.useCallback((mentions: readonly ComposerStructuredInputMention[]) => {
        updateDocument({
            text: params.promptStore.getPrompt(),
            state: {
                ...documentRef.current,
                mentions,
            },
            notify: true,
            local: true,
        });
    }, [params.promptStore, updateDocument]);

    const onExpressionAttachment = React.useCallback<ExpressionAttachmentHandler>((attachment) => {
        if (!isNewSessionComposerCurrent() || !isNewSessionComposerEditable({
            isSubmitting: isSubmittingRef.current,
            inputLock: composerInputEffects.readComposerInputLock(),
        })) return;

        const document = documentRef.current;
        // A Session's first Send owns birth and carries the attached expression.
        updateDocument({
            text: params.promptStore.getPrompt(),
            state: { ...document, attachments: [...document.attachments, attachment] },
            notify: true,
            local: true,
        });
    }, [composerInputEffects.readComposerInputLock, isNewSessionComposerCurrent, params.promptStore, updateDocument]);

    const removeAttachment = React.useCallback((instanceId: string) => {
        const snapshot = readSnapshot();
        const pending = pendingAttachmentSeeds.find((seed) => seed.instanceId === instanceId);
        if (pending) {
            setPendingAttachmentRetirements((current) => ({
                ownerKey: documentOwnerKey,
                instanceIds: new Set([
                    ...(current.ownerKey === documentOwnerKey ? current.instanceIds : []),
                    instanceId,
                ]),
            }));
            if (draftScope && params.draftId) {
                clearNewSessionComposerAttachmentSeedsFromRepository({
                    scope: draftScope,
                    draftId: params.draftId,
                    seeds: [pending],
                });
            }
            notifyComposerPresentationTargetChanged(ref);
            return;
        }
        const result = applyComposerPresentationTransaction({
            ref,
            transaction: {
                expectedRevision: snapshot.revision,
                operations: [{ kind: 'attachment.remove', instanceId }],
            },
        });
        if (result.status !== 'applied') return;
        // The commit path retires the exact pending seed for every removed
        // canonical attachment, including removals issued by Host API callers.
        // Keep this callback a thin canonical transaction launcher.
    }, [draftScope, params.draftId, pendingAttachmentSeeds, readSnapshot, ref]);
    const attachmentViews = React.useMemo(() => documentState.attachments.map((attachment) => (
        composerAttachmentDraftToView(attachment, {
            entriesById: params.composerAttachmentEntriesById,
        })
    )), [documentState.attachments, params.composerAttachmentEntriesById]);
    const pendingAttachmentViews = React.useMemo(
        () => pendingAttachmentSeeds
            .filter((seed) => !documentState.attachments.some((attachment) => (
                isNewSessionComposerAttachmentSeedAdmitted(seed, attachment)
            )))
            .map(projectPendingAttachmentSeed),
        [documentState.attachments, pendingAttachmentSeeds],
    );
    const projectionPhase = params.composerPluginProjection?.phase;
    const attachmentReadiness = React.useMemo(
        () => resolveAttachmentReadiness([...attachmentViews, ...pendingAttachmentViews], projectionPhase),
        [attachmentViews, pendingAttachmentViews, projectionPhase],
    );
    const attachmentRowItems = React.useMemo(() => projectComposerAttachmentRowItems({
        attachments: [...attachmentViews, ...pendingAttachmentViews].filter(view => params.headAttachmentKey === undefined
            || view.key !== params.headAttachmentKey
            || (attachmentReadiness.status === 'unavailable' && view.availability.status !== 'ready')),
        // Mirrors this scope's `ComposerSnapshotV1.state.editable`: readiness
        // only gates submit, so an unavailable pending seed remains removable.
        ...(isNewSessionComposerEditable({
            isSubmitting: isSubmittingRef.current,
            inputLock: composerInputEffects.composerInputLock,
        })
            ? { onRemove: removeAttachment }
            : {}),
        entriesById: params.composerAttachmentEntriesById ?? undefined,
        renderSurface: composerPluginPresentation.renderAttachmentSurface,
        resolveInteraction: composerPluginPresentation.resolveAttachmentInteraction,
    }), [
        attachmentViews,
        pendingAttachmentViews,
        composerInputEffects.composerInputLock,
        composerPluginPresentation.renderAttachmentSurface,
        composerPluginPresentation.resolveAttachmentInteraction,
        params.composerAttachmentEntriesById,
        params.headAttachmentKey,
        attachmentReadiness.status,
        removeAttachment,
    ]);

    return React.useMemo(() => ({
        ref,
        readScope,
        isCurrent: isNewSessionComposerCurrent,
        scopeSignal: composerPluginPresentation.scopeSignal,
        isReferenceSearchCurrent: isNewSessionReferenceSearchCurrent,
        revision: documentOwner.read().revision,
        attachments: documentState.attachments,
        structuredInputMentions: documentState.mentions,
        onStructuredInputMentionsChange,
        onExpressionAttachment,
        onDictationHandback,
        expressionAccountLifetime: params.targetAccountLifetime,
        onComposerFocusChange,
        onComposerFocusRequestChange,
        onComposerBlurRequestChange,
        onPromptPickerOpenRequestChange,
        bindAttachmentPicker,
        bindPickedAttachments,
        onComposerInputFlushRequestChange,
        flushComposerInput,
        onComposerActionBarLayoutChange,
        inputPersistence,
        composerDecorations: composerInputEffects.composerDecorations,
        composerInputLock: composerInputEffects.composerInputLock,
        attachmentRowItems,
        hasSendableAttachments: attachmentViews.some((attachment) => attachment.availability.status === 'ready'),
        attachmentReadiness,
        extraActionChips: composerPluginPresentation.extraActionChips,
        beforeComposer: composerPluginPresentation.beforeComposer,
        afterComposer: composerPluginPresentation.afterComposer,
        statusRegions: composerPluginPresentation.statusRegions,
        readCurrentExecutionTarget,
        captureSubmissionSnapshot,
        readSubmissionRepositoryCurrentness,
        clearAcceptedSnapshot,
        readCurrentDocumentSnapshot,
    }), [
        attachmentReadiness,
        attachmentRowItems,
        attachmentViews,
        captureSubmissionSnapshot,
        readSubmissionRepositoryCurrentness,
        clearAcceptedSnapshot,
        readCurrentDocumentSnapshot,
        composerInputEffects.composerDecorations,
        composerInputEffects.composerInputLock,
        composerPluginPresentation.afterComposer,
        composerPluginPresentation.beforeComposer,
        composerPluginPresentation.extraActionChips,
        composerPluginPresentation.statusRegions,
        composerPluginPresentation.scopeSignal,
        documentState.attachments,
        documentState.mentions,
        onComposerActionBarLayoutChange,
        onComposerFocusChange,
        onComposerFocusRequestChange,
        onComposerBlurRequestChange,
        onPromptPickerOpenRequestChange,
        bindAttachmentPicker,
        bindPickedAttachments,
        onComposerInputFlushRequestChange,
        flushComposerInput,
        onStructuredInputMentionsChange,
        onExpressionAttachment,
        onDictationHandback,
        params.targetAccountLifetime,
        inputPersistence,
        isNewSessionComposerCurrent,
        isNewSessionReferenceSearchCurrent,
        readCurrentExecutionTarget,
        ref,
        readScope,
        documentOwner,
    ]);
}
