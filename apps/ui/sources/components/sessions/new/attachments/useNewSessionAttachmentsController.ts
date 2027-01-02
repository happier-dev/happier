import type { AgentUiCloudDeclarationV1 } from '@happier-dev/protocol/plugins/contributions/agentUiGrammar';
import * as React from 'react';
import { z } from 'zod/mini';

import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { createReviewCommentsActionChip } from '@/components/sessions/agentInput/definitions/createReviewCommentsActionChip';
import { resolveReviewCommentDraftAnchorsForPrompt } from '@/components/sessions/reviews/comments/resolveReviewCommentDraftAnchorsForPrompt';
import { createAttachmentActionChip } from '@/components/sessions/agentInput/sessionActions/createAttachmentActionChip';
import { readFirstMessageTitle } from '@happier-dev/protocol/sessions/metadata/sessionTitle';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1, RawIngressStructuredInputV1Schema } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { ReviewCommentDraftMessageV1Schema } from '@happier-dev/protocol/messages/structured/reviewCommentsV1';
import { composerRefsV1Equal } from '@happier-dev/protocol/plugins/ui/composerRef';
import type { NewSessionAutomationSubmit } from '../hooks/screenModel/useNewSessionAutomationCreation';

import type {
    AgentInputAttachmentsRowItem,
    AgentInputExtraActionChip,
    AgentInputExtraActionPresentation,
} from '@/components/sessions/agentInput/agentInputContracts';
import type { AgentInputSendOptions } from '@/components/sessions/agentInput/agentInputSendOptions';
import {
    mergeMessageMetaOverrides,
} from '@/components/sessions/agentInput/structuredInputMentions';
import {
    buildComposerSnapshotStructuredInputMetaOverrides,
    composerAttachmentViewToDraft,
    hydrateComposerDraftReferencesFromMessage,
} from '@/components/sessions/composer/composerScopeAdapters';
import {
    prepareComposerSubmissionSnapshot,
    submitComposerSnapshot,
    type ComposerSubmissionResult,
    type ComposerSubmissionSnapshot,
} from '@/components/sessions/composer/composerSubmissionCoordinator';
import { presentComposerSubmissionBlockedAlert } from '@/components/sessions/composer/presentComposerSubmissionBlockedAlert';
import type { AttachmentDraft } from '@/components/sessions/attachments/attachmentDraftModel';
import { openAttachmentFilePickerFiles, openAttachmentFilePickerImages, takeAttachmentPhoto } from '@/components/sessions/attachments/attachmentFilePickerActions';
import { attachRecoverableAttachmentDrafts } from '@/components/sessions/attachments/recoverableAttachmentDrafts';
import { useWorkspaceReviewCommentDraftHandlers } from '@/components/workspaces/files/details/workspaceFileDetails/useWorkspaceReviewCommentDraftHandlers';
import { assertAttachmentDraftSourcesAvailable, selectComposerAttachmentDrafts } from '@/components/sessions/attachments/attachmentDraftModel';
import { useAttachmentDraftManager } from '@/components/sessions/attachments/useAttachmentDraftManager';
import { insertComposerAttachmentReferences, removeMountedComposerAttachmentReferences } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { useAttachmentsUploadConfig } from '@/components/sessions/attachments/useAttachmentsUploadConfig';
import {
    buildSessionAttachmentIngressMeta,
    recoverRejectedAttachmentDrafts,
    uploadAttachmentDraftsToSession,
    type IssuedUploadedAttachment,
} from '@/components/sessions/attachments/uploadAttachmentDraftsToSession';
import { appendPictureStepNotes } from '@/components/sessions/attachments/pictureStepNotes';
import { blurActiveElementOnWeb, deferOnWeb } from '@/utils/platform/deferOnWeb';
import { Modal } from '@/modal';
import { t } from '@/text';
import { addTaskTakeToFirstTurn } from '@/sync/ops/sessionDrafts/retainedTaskFirstTurn';
import { followUpSpawnedSessionWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/followUpSpawnedSession';
import type { HandleCreateSessionOptions } from '@/components/sessions/new/hooks/useCreateNewSession';
import { buildReviewCommentsOutboundMessage } from '@/sync/domains/input/reviewComments/buildReviewCommentsOutboundMessage';
import {
    filterReviewCommentDraftsIncludedInPrompt,
    buildReviewCommentsDisplayText,
    buildReviewCommentsPromptText,
} from '@/sync/domains/input/reviewComments/reviewCommentPrompt';
import type { ReviewCommentDraft } from '@/sync/domains/input/reviewComments/reviewCommentTypes';
import { normalizeReviewCommentDrafts } from '@/sync/domains/input/reviewComments/reviewCommentDraftBody';
import { useWorkspaceReviewCommentsDrafts } from '@/sync/domains/state/storage';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { admitRunnerAttachmentSource } from '@/sync/domains/ephemeralRunner/runnerAttachmentSourceAdmission';

import {
    newSessionAttachmentDraftKey,
    subscribeNewSessionAttachmentDraftRemoval,
} from './newSessionAttachmentDraftStore';
import { resolveNewSessionReviewCommentsScope } from './resolveNewSessionReviewCommentsScope';
import type { NewSessionComposerDocument } from '@/components/sessions/new/hooks/screenModel/useNewSessionComposerDocument';
import type { NewSessionPromptStore } from '@/components/sessions/new/hooks/screenModel/newSessionPromptStore';
import { useNewSessionHostSpawnExecutor } from '@/components/sessions/new/navigation/newSessionHost';

type NewSessionAgentInputSendOptions = AgentInputSendOptions;

type HandleCreateSession = (opts?: HandleCreateSessionOptions) => void | Promise<void>;

/** Names which fact refused the Send; Technical details shows it as `Reason: <cause>`. */
type ComposerSubmissionRefusalCause =
    | 'document_changed'
    | 'snapshot_unavailable'
    | 'document_unavailable'
    | 'not_submittable'
    | 'invalid_snapshot'
    | 'not_sendable'
    | 'scope_mismatch';

function showComposerSubmissionUnavailable(cause: ComposerSubmissionRefusalCause): void {
    alertActionFailure({
        code: 'composer_submission_unavailable',
        reason: t('newSession.failedToStart'),
        context: { reason: cause },
    });
}

const COMPOSER_UNAVAILABLE_REASON_CAUSE = {
    documentUnavailable: 'document_unavailable',
    notSubmittable: 'not_submittable',
    invalidSnapshot: 'invalid_snapshot',
} as const satisfies Record<Extract<ComposerSubmissionResult, { status: 'unavailable' }>['reason'], ComposerSubmissionRefusalCause>;

function buildDetachedComposerSnapshotMetaOverrides(input: Readonly<{
    snapshot: ComposerSubmissionSnapshot;
    options?: Record<string, unknown>;
}>): Record<string, unknown> | undefined {
    const snapshotMetaOverrides = buildComposerSnapshotStructuredInputMetaOverrides(input.snapshot);
    const {
        // A mounted Composer document is the only authority for generic
        // references and attachments. Retaining this live envelope would
        // duplicate or stale the exact detached submission snapshot.
        happierStructuredInputV1: _liveComposerSemanticMeta,
        ...preservedOptionMetaOverrides
    } = input.options ?? {};
    return mergeMessageMetaOverrides(
        Object.keys(preservedOptionMetaOverrides).length > 0 ? preservedOptionMetaOverrides : undefined,
        Object.keys(snapshotMetaOverrides).length > 0 ? snapshotMetaOverrides : undefined,
    );
}

export function useNewSessionAttachmentsController(params: Readonly<{
    /** `false` removes the attachment affordance (a host's creation profile). Default `true`. */
    attachmentsAllowed?: boolean;
    firstMessageRequiresSession?: boolean;
    textOnlyReason?: string;
    flowId?: string | null;
    isCreating: boolean;
    promptStore: NewSessionPromptStore;
    handleCreateSession: HandleCreateSession;
    requestMachineForSend?: () => void;
    automationSubmit?: NewSessionAutomationSubmit;
    selectedProfileId: string | null;
    targetServerId?: string | null;
    selectedMachineId?: string | null;
    hostedByHome?: boolean;
    homePictureLimits?: AgentUiCloudDeclarationV1['inputPictures'];
    isTemporaryComputer?: boolean;
    selectedMachineHomeDir?: string | null;
    selectedPath?: string | null;
    baseActionChips?: readonly AgentInputExtraActionChip[];
    /**
     * The removable "continue from this Session" chip, when this draft was
     * seeded from another Session. Both halves arrive together so the composer
     * chip and its attachment row never drift apart.
     */
    sourceContextPresentation?: AgentInputExtraActionPresentation | null;
    /** The canonical New Session semantic document and exact-snapshot clear owner. */
    composerDocument?: NewSessionComposerDocument;
}>): Readonly<{
    attachmentsUploadsEnabled: boolean;
    filePickerRef: ReturnType<typeof useAttachmentDraftManager>['filePickerRef'];
    drafts: ReturnType<typeof useAttachmentDraftManager>['drafts'];
    attachmentDraftIds: ReturnType<typeof useAttachmentDraftManager>['attachmentDraftIds'];
    hasSendableAttachments: boolean;
    attachmentsLoading: boolean;
    agentInputAttachments: ReturnType<typeof useAttachmentDraftManager>['agentInputAttachments'];
    addWebFiles: ReturnType<typeof useAttachmentDraftManager>['addWebFiles'];
    attachmentDropHint?: string;
    addPickedAttachments: ReturnType<typeof useAttachmentDraftManager>['addPickedAttachments'];
    actionChips: readonly AgentInputExtraActionChip[];
    attachmentRowItems: readonly AgentInputAttachmentsRowItem[];
    handleSend: (options?: NewSessionAgentInputSendOptions) => void;
}> {
    const hostCreatesSession = useNewSessionHostSpawnExecutor() !== undefined;
    // A creation profile can only remove attachments, never enable them past the feature.
    const machineAttachmentsEnabled = useFeatureEnabled('attachments.uploads');
    const homePictureLimits = params.hostedByHome === true ? params.homePictureLimits : undefined;
    const homePicturesAvailable = homePictureLimits !== undefined;
    const attachmentsUploadsEnabled = params.attachmentsAllowed !== false
        && (params.hostedByHome ? homePicturesAvailable : machineAttachmentsEnabled && !params.textOnlyReason);
    const reviewCommentsFeatureEnabled = useFeatureEnabled('files.reviewComments');
    const attachmentsUploadConfig = useAttachmentsUploadConfig();
    const normalizedFlowId = React.useMemo(() => {
        if (typeof params.flowId !== 'string') return null;
        const trimmed = params.flowId.trim();
        return trimmed.length > 0 ? trimmed : null;
    }, [params.flowId]);
    const draftScope = params.composerDocument
        ? params.composerDocument.readScope()
        : getActiveServerAccountScope();
    const removedFlowRef = React.useRef<string | null>(null);
    const attachmentDraftManager = useAttachmentDraftManager({
        references: params.composerDocument?.structuredInputMentions,
        pictureEditAddress: () => {
            const document = params.composerDocument;
            const scope = draftScope;
            return document?.isCurrent() && scope ? { scope, ref: document.ref } : null;
        },
        enabled: attachmentsUploadsEnabled,
        maxFileBytes: homePictureLimits?.maxFileBytes ?? attachmentsUploadConfig.maxFileBytes,
        imagesOnly: homePicturesAvailable,
        memoryKey: normalizedFlowId ? newSessionAttachmentDraftKey(normalizedFlowId, draftScope) : null,
        isCurrent: () => !normalizedFlowId || removedFlowRef.current !== normalizedFlowId,
        onPickedDrafts: (drafts) => {
            const document = params.composerDocument;
            const scope = draftScope;
            if (!document?.isCurrent() || !scope) return;
            return insertComposerAttachmentReferences({ ref: document.ref, scope, items: drafts.map(draft => ({ draft })) }).status === 'applied';
        },
        onRemoveDraft: (attachmentId) => {
            const document = params.composerDocument;
            const scope = draftScope;
            if (!document?.isCurrent() || !scope) return;
            removeMountedComposerAttachmentReferences({ ref: document.ref, scope, attachmentId });
        },
    });
    const {
        filePickerRef,
        drafts,
        attachmentDraftIds,
        draftsLoading,
        hasSendableAttachments,
        agentInputAttachments,
        addWebFiles: addWebFilesToDrafts,
        addPickedAttachments,
        applyDraftPatch,
        removeSubmittedDrafts,
        getDraftsSnapshot,
    } = attachmentDraftManager;
    const attachmentDropHint = params.isTemporaryComputer ? t('entityDragDrop.runner.filesOnly') : undefined;
    const addWebFiles = React.useCallback<ReturnType<typeof useAttachmentDraftManager>['addWebFiles']>((files, options) => {
        if (!params.isTemporaryComputer) return addWebFilesToDrafts(files, options);
        const sources = options?.sources ?? files.map(file => ({ kind: 'web' as const, file }));
        const admissions = sources.map(admitRunnerAttachmentSource);
        if (admissions.some(admission => !admission.ok)) {
            Modal.alert(t('common.error'), attachmentDropHint);
        }
        return addWebFilesToDrafts([], { ...options, sources: admissions.flatMap(admission => admission.ok ? [admission.source] : []) });
    }, [addWebFilesToDrafts, params.isTemporaryComputer, attachmentDropHint]);
    const bindAttachmentPicker = params.composerDocument?.bindAttachmentPicker;
    const bindPickedAttachments = params.composerDocument?.bindPickedAttachments;
    const { replaceDrafts } = attachmentDraftManager;
    React.useEffect(() => bindPickedAttachments?.({ getDraftsSnapshot, replaceDrafts }), [bindPickedAttachments, getDraftsSnapshot, replaceDrafts]);
    React.useEffect(() => bindAttachmentPicker?.(() => {
        if (!attachmentsUploadsEnabled || params.isCreating || !filePickerRef.current) return false;
        (homePicturesAvailable ? openAttachmentFilePickerImages : openAttachmentFilePickerFiles)(filePickerRef.current);
        return true;
    }), [attachmentsUploadsEnabled, bindAttachmentPicker, filePickerRef, homePicturesAvailable, params.isCreating]);
    const discoverableReviewCommentsScope = React.useMemo<WorkspaceScopeBase | null>(() => {
        return resolveNewSessionReviewCommentsScope({
            targetServerId: params.targetServerId,
            selectedMachineId: params.selectedMachineId,
            selectedMachineHomeDir: params.selectedMachineHomeDir,
            selectedPath: params.selectedPath,
        });
    }, [params.selectedMachineHomeDir, params.selectedMachineId, params.selectedPath, params.targetServerId]);
    const discoverableReviewCommentDrafts = useWorkspaceReviewCommentsDrafts(discoverableReviewCommentsScope);
    const reviewDraftHandlers = useWorkspaceReviewCommentDraftHandlers(discoverableReviewCommentsScope);
    const hasDiscoverableReviewCommentDrafts = reviewCommentsFeatureEnabled && discoverableReviewCommentDrafts.length > 0;
    const includedReviewCommentDrafts = React.useMemo(
        () => filterReviewCommentDraftsIncludedInPrompt(discoverableReviewCommentDrafts),
        [discoverableReviewCommentDrafts],
    );
    const hasReviewCommentDrafts = hasDiscoverableReviewCommentDrafts && includedReviewCommentDrafts.length > 0;

    React.useLayoutEffect(() => {
        removedFlowRef.current = null;
        if (!normalizedFlowId) return;
        return subscribeNewSessionAttachmentDraftRemoval(normalizedFlowId, () => {
            removedFlowRef.current = normalizedFlowId;
        }, draftScope);
    }, [normalizedFlowId, draftScope]);

    const clearDraftsForFlow = React.useCallback((accepted: readonly AttachmentDraft[]) => {
        removeSubmittedDrafts(accepted);
    }, [removeSubmittedDrafts]);

    const setReviewCommentDraftIncluded = React.useCallback((draftId: string, included: boolean) => {
        const draft = discoverableReviewCommentDrafts.find((candidate) => candidate.id === draftId);
        if (!draft) return;
        reviewDraftHandlers.onUpsertReviewCommentDraft({
            ...draft,
            includeInPrompt: included,
        });
    }, [discoverableReviewCommentDrafts, reviewDraftHandlers]);

    const updateReviewCommentDraft = React.useCallback((draft: ReviewCommentDraft) => {
        reviewDraftHandlers.onUpsertReviewCommentDraft(draft);
    }, [reviewDraftHandlers]);

    const deleteReviewCommentDraft = React.useCallback((draftId: string) => {
        reviewDraftHandlers.onDeleteReviewCommentDraft(draftId);
    }, [reviewDraftHandlers]);

    const clearReviewCommentsForFlow = React.useCallback(() => {
        for (const draft of includedReviewCommentDrafts) {
            reviewDraftHandlers.onDeleteReviewCommentDraft(draft.id, draft);
        }
    }, [includedReviewCommentDrafts, reviewDraftHandlers]);

    const pasteAttachmentImage = attachmentDraftManager.pasteClipboardImage;

    const actionPresentation = React.useMemo(() => {
        const chips: AgentInputExtraActionChip[] = [];
        const attachmentRowItems: AgentInputAttachmentsRowItem[] = [];

        if (attachmentsUploadsEnabled) {
            chips.push(createAttachmentActionChip({
                onPickFile: homePicturesAvailable ? undefined : () => openAttachmentFilePickerFiles(filePickerRef.current),
                onPickImage: () => openAttachmentFilePickerImages(filePickerRef.current),
                onTakePhoto: () => takeAttachmentPhoto(filePickerRef.current),
                onPasteImage: pasteAttachmentImage,
                disabled: params.isCreating,
            }));
        }

        if (hasDiscoverableReviewCommentDrafts) {
            const reviewCommentsPresentation = createReviewCommentsActionChip({
                reviewScope: discoverableReviewCommentsScope,
                reviewCommentDrafts: discoverableReviewCommentDrafts,
                onSetDraftIncluded: setReviewCommentDraftIncluded,
                onUpdateDraft: updateReviewCommentDraft,
                onDeleteDraft: deleteReviewCommentDraft,
                disabled: params.isCreating,
            });
            if (reviewCommentsPresentation) {
                chips.push(reviewCommentsPresentation.actionChip);
                if (reviewCommentsPresentation.attachmentRowItem) {
                    attachmentRowItems.push(reviewCommentsPresentation.attachmentRowItem);
                }
            }
        }

        const sourceContextPresentation = params.sourceContextPresentation ?? null;
        if (sourceContextPresentation) {
            chips.push(sourceContextPresentation.actionChip);
            if (sourceContextPresentation.attachmentRowItem) {
                attachmentRowItems.push(sourceContextPresentation.attachmentRowItem);
            }
        }

        return {
            actionChips: [...chips, ...(params.baseActionChips ?? [])],
            attachmentRowItems,
        };
    }, [
        attachmentsUploadsEnabled,
        discoverableReviewCommentDrafts,
        filePickerRef,
        hasDiscoverableReviewCommentDrafts,
        homePicturesAvailable,
        params.baseActionChips,
        params.sourceContextPresentation,
        params.isCreating,
        pasteAttachmentImage,
        setReviewCommentDraftIncluded,
        updateReviewCommentDraft,
        deleteReviewCommentDraft,
    ]);

    const latestParamsRef = React.useRef(params);
    latestParamsRef.current = params;
    const handleSend = React.useCallback((options?: NewSessionAgentInputSendOptions) => {
        const readStagedDrafts = () => selectComposerAttachmentDrafts(getDraftsSnapshot(), params.composerDocument?.structuredInputMentions);
        const automation = params.automationSubmit;
        if (automation) {
            if (automation.disabled || automation.pending) return;
            const hasStagedAttachments = readStagedDrafts().length > 0 || hasReviewCommentDrafts;
            blurActiveElementOnWeb();
            deferOnWeb(() => {
                if (latestParamsRef.current.automationSubmit?.submit !== automation.submit) return;
                fireAndForget(automation.submit({ textOverride: options?.inputTextOverride, hasStagedAttachments }), {
                    tag: 'NewSessionAttachmentsController.createAutomation',
                });
            });
            return;
        }
        if (params.requestMachineForSend) {
            // Connecting a Machine lets the draft resolve its attachment projections on the next Send.
            params.requestMachineForSend();
            return;
        }
        if ((!homePicturesAvailable && params.textOnlyReason && (readStagedDrafts().length > 0 || hasReviewCommentDrafts))
            || (params.hostedByHome && !attachmentsUploadsEnabled && readStagedDrafts().length > 0)) {
            Modal.alert(t('common.error'), params.textOnlyReason ?? t('files.transfers.uploadUnavailable'));
            return;
        }
        const releaseAttachmentDrafts = attachmentDraftManager.retainDraftsForSubmit();
        let launchOwnsAttachmentDrafts = false;
        fireAndForget((async () => {
        const promptText = options?.inputTextOverride ?? params.promptStore.getPrompt();
        const submit = (opts?: HandleCreateSessionOptions) => {
            blurActiveElementOnWeb();
            // A detached launch can transfer settlement to the canonical operation.
            // Its local draft reader ends when the create call returns.
            launchOwnsAttachmentDrafts = true;
            deferOnWeb(() => {
                fireAndForget((async () => {
                    try {
                        await params.handleCreateSession(options?.afterSend ? { ...opts, afterSend: options.afterSend } : opts);
                    } finally { releaseAttachmentDrafts(); }
                })(), { tag: 'NewSessionAttachmentsController.createSession' });
            });
        };

        const documentAtPress = params.composerDocument;
        const templateSnapshotAtPress = params.firstMessageRequiresSession
            ? documentAtPress?.captureSubmissionSnapshot(options?.inputTextOverride)
            : undefined;
        const loadedDrafts = await attachmentDraftManager.loadDraftsForSubmit();
        const latest = latestParamsRef.current;
        const composerDocument = documentAtPress ? latest.composerDocument : undefined;
        // Preparation can yield while the plugin projection refreshes. Borrow
        // the current presentation only for the same draft and launch target.
        if (documentAtPress && (!documentAtPress.isCurrent() || !composerDocument
            || !composerRefsV1Equal(documentAtPress.ref, composerDocument.ref)
            || latest.textOnlyReason !== params.textOnlyReason
            || latest.selectedMachineId !== params.selectedMachineId
            || latest.hostedByHome !== params.hostedByHome
            || latest.homePictureLimits !== params.homePictureLimits
            || latest.targetServerId !== params.targetServerId)) {
            if (documentAtPress.isCurrent()) showComposerSubmissionUnavailable('document_changed');
            return;
        }
        const composerSnapshot = composerDocument && (params.firstMessageRequiresSession
            ? templateSnapshotAtPress
            : composerDocument.captureSubmissionSnapshot(options?.inputTextOverride));
        if (composerDocument && (!composerSnapshot || composerSnapshot.ref.kind !== 'newSession')) {
            showComposerSubmissionUnavailable('snapshot_unavailable');
            return;
        }
        const draftSnapshot = selectComposerAttachmentDrafts(loadedDrafts, composerSnapshot?.references);
        assertAttachmentDraftSourcesAvailable(draftSnapshot);
        const hasAttachments = attachmentsUploadsEnabled && draftSnapshot.length > 0;
        // A replayed Start owns its first pictures even when the edited text no longer shows them.
        const heldHomePictures = homePicturesAvailable ? loadedDrafts : [];
        // One freeze at Send for both launch targets. The ordinary Machine path
        // still settles while this owner is mounted and rebuilds from the live
        // drafts; the Temporary-computer path may settle after a remount, so it
        // carries this exact set in its prepared submission instead.
        const frozenReviewComments = hasReviewCommentDrafts && discoverableReviewCommentsScope
            ? {
                workspace: discoverableReviewCommentsScope,
                comments: z.array(ReviewCommentDraftMessageV1Schema).parse(includedReviewCommentDrafts),
            }
            : null;
        const submitAfterCreated = async (submission: Readonly<{
            initialPrompt: string;
            structuredInputMetaOverrides?: Record<string, unknown>;
            onAfterCreatedSettled?: HandleCreateSessionOptions['onAfterCreatedSettled'];
            deferAcceptedDraftClearToDocument?: boolean;
            submittedComposerCurrentness?: HandleCreateSessionOptions['submittedComposerCurrentness'];
            composerSnapshot?: import('@happier-dev/protocol/plugins/ui/composer').ComposerSnapshotV1;
        }>) => {
            const prepareAttachmentText = (text: string) => hasAttachments ? appendPictureStepNotes(text, draftSnapshot) : text;
            const outboundText = prepareAttachmentText(submission.initialPrompt);
            // Review comments and a post-create first turn wrap or defer the prompt, which hides a
            // first-line TITLE from Session admission. Read it here, before either, and carry the title.
            const titleDirective = readFirstMessageTitle(outboundText);
            const input = { ...submission, initialPrompt: titleDirective?.body ?? outboundText };
            const initialTitle = titleDirective ? { initialTitle: titleDirective.title } : {};
            const temporaryComputerSubmission = input.composerSnapshot ? {
                composer: { ...input.composerSnapshot, text: outboundText },
                reviewComments: frozenReviewComments,
                attachmentDrafts: draftSnapshot,
                attachmentDestination: {
                    uploadLocation: attachmentsUploadConfig.uploadLocation,
                    workspaceRelativeDir: attachmentsUploadConfig.workspaceRelativeDir,
                    vcsIgnoreStrategy: attachmentsUploadConfig.vcsIgnoreStrategy,
                    vcsIgnoreWritesEnabled: attachmentsUploadConfig.vcsIgnoreWritesEnabled,
                },
                maxFileBytes: attachmentsUploadConfig.maxFileBytes,
            } : undefined;
            const rawStructuredInput = input.structuredInputMetaOverrides?.happierStructuredInputV1;
            const structuredInput = rawStructuredInput === undefined
                ? undefined
                : RawIngressStructuredInputV1Schema.parse(rawStructuredInput);
            // Text travels with the start: a computer still to be made outlives this page. Files need the page to upload them.
            if (!hostCreatesSession && !params.firstMessageRequiresSession && !params.isTemporaryComputer && (!hasAttachments || homePicturesAvailable)) {
                const resolvedReviewCommentDrafts = frozenReviewComments
                    ? await resolveReviewCommentDraftAnchorsForPrompt({
                        drafts: frozenReviewComments.comments,
                        reviewScope: frozenReviewComments.workspace,
                        signal: composerDocument?.scopeSignal,
                    })
                    : [];
                const reviewComments = resolvedReviewCommentDrafts.length > 0
                    ? {
                        comments: z.array(ReviewCommentDraftMessageV1Schema).parse(normalizeReviewCommentDrafts(resolvedReviewCommentDrafts)),
                        displayText: buildReviewCommentsDisplayText({ drafts: resolvedReviewCommentDrafts }),
                    }
                    : undefined;
                const formatReview = (text: string) => reviewComments
                    ? buildReviewCommentsPromptText({ drafts: resolvedReviewCommentDrafts, additionalMessage: text })
                    : text;
                const initialPrompt = reviewComments || (homePicturesAvailable && hasAttachments)
                    ? formatReview(input.initialPrompt)
                    : submission.initialPrompt;
                submit({
                    inputTextOverride: initialPrompt,
                    firstTurnComposerInput: {
                        text: submission.initialPrompt,
                        prepareText: (text) => formatReview(prepareAttachmentText(text)),
                    },
                    ...(homePicturesAvailable && hasAttachments ? { homePictureDrafts: draftSnapshot, ...initialTitle } : {}),
                    ...(heldHomePictures.length > 0 ? { heldHomePictureDrafts: heldHomePictures } : {}),
                    ...(structuredInput ? { initialInputStructuredInput: structuredInput } : {}),
                    ...(reviewComments ? { initialInputReviewComments: reviewComments, ...initialTitle } : {}),
                    ...(input.onAfterCreatedSettled || reviewComments || heldHomePictures.length > 0 ? {
                        onAfterCreatedSettled: (settlement: import('@/components/sessions/new/hooks/useCreateNewSession').NewSessionAfterCreatedSettlement) => {
                            const replayPictureIds = settlement.settledReplayPictureDraftIds;
                            if (!replayPictureIds && settlement.status === 'accepted' && reviewComments) clearReviewCommentsForFlow();
                            if (heldHomePictures.length > 0
                                && (settlement.status === 'accepted' || settlement.transferredPictureDrafts)) {
                                clearDraftsForFlow(replayPictureIds
                                    ? heldHomePictures.filter(draft => replayPictureIds.includes(draft.id))
                                    : draftSnapshot);
                            }
                            input.onAfterCreatedSettled?.(settlement);
                        },
                    } : {}),
                    ...(input.deferAcceptedDraftClearToDocument ? { deferAcceptedDraftClearToDocument: true } : {}),
                });
                return;
            }
            const retryComposer = params.firstMessageRequiresSession ? hydrateComposerDraftReferencesFromMessage({
                text: input.initialPrompt.trim(),
                meta: input.structuredInputMetaOverrides,
                ...(input.composerSnapshot ? { attachments: input.composerSnapshot.attachments.map(composerAttachmentViewToDraft) } : {}),
            }) : null;
            submit({
                initialMessage: 'skip',
                firstTurnComposerInput: { text: submission.initialPrompt, prepareText: prepareAttachmentText },
                ...(structuredInput?.composerAttachments ? { deferredIssueReviewerAttachments: structuredInput.composerAttachments } : {}),
                ...initialTitle,
                ...(input.submittedComposerCurrentness ? { submittedComposerCurrentness: input.submittedComposerCurrentness } : {}),
                ...(retryComposer ? {
                    deferredTemplateFirstMessage: {
                        text: retryComposer.text,
                        mentions: retryComposer.mentions.map(value => StrictJsonValueSchema.parse(value)),
                        attachments: retryComposer.attachments.map(value => StrictJsonValueSchema.parse(value)),
                        reviewComments: frozenReviewComments?.comments,
                        drafts: hasAttachments ? draftSnapshot : [],
                    },
                } : {}),
                ...(input.onAfterCreatedSettled || params.firstMessageRequiresSession ? {
                    onAfterCreatedSettled: (settlement: import('@/components/sessions/new/hooks/useCreateNewSession').NewSessionAfterCreatedSettlement) => {
                        if (settlement.status === 'rejected' && settlement.transferredFirstMessageDrafts) {
                            clearDraftsForFlow(draftSnapshot);
                            if (frozenReviewComments) clearReviewCommentsForFlow();
                        }
                        input.onAfterCreatedSettled?.(settlement);
                    },
                } : {}),
                ...(input.deferAcceptedDraftClearToDocument
                    ? { deferAcceptedDraftClearToDocument: true }
                    : {}),
                ...(temporaryComputerSubmission ? { temporaryComputerSubmission } : {}),
                // Generic file upload and Temporary Computer need an existing
                // Session ID; their prepared first turn still enters Message admission.
                afterCreated: async ({ taskTakeReceipt, sessionId, sessionTarget, effectiveSpawnServerId, launchAttempt, planFirstText, preuploadedAttachments, signal, onFirstTurnAccepted, firstMessageLocalId }) => {
                    const attachmentMessageLocalId = params.firstMessageRequiresSession
                        ? launchAttempt.firstTurnLocalId : launchAttempt.attachmentMessageLocalId;
                    // Temporary Computer persists this first-turn id before
                    // materialization; its mounted send and recovery must agree
                    // even when files use a separate upload id. The coordinator
                    // route also reuses its launch attempt id on retry.
                    const messageLocalId = firstMessageLocalId ?? (
                        params.isTemporaryComputer || hostCreatesSession || params.firstMessageRequiresSession
                            ? launchAttempt.firstTurnLocalId
                            : input.deferAcceptedDraftClearToDocument && !hasAttachments && !hasReviewCommentDrafts
                                ? launchAttempt.firstTurnLocalId
                                : (hasAttachments || hasReviewCommentDrafts ? attachmentMessageLocalId : undefined)
                    );
                    const prompt = planFirstText ?? input.initialPrompt.trim();
                    let attachmentsMetaOverrides: Record<string, unknown> | undefined;

                    let uploaded: readonly IssuedUploadedAttachment[] = [];
                    if (hasAttachments) {
                        uploaded = preuploadedAttachments ?? (await uploadAttachmentDraftsToSession({
                            sessionId,
                            sessionTarget,
                            signal,
                            drafts: draftSnapshot,
                            config: attachmentsUploadConfig,
                            applyDraftPatch,
                            messageLocalId: attachmentMessageLocalId,
                        })).uploaded;
                        attachmentsMetaOverrides = buildSessionAttachmentIngressMeta(uploaded);
                    }

                    const resolvedReviewCommentDrafts = hasReviewCommentDrafts
                        ? await resolveReviewCommentDraftAnchorsForPrompt({
                            drafts: includedReviewCommentDrafts,
                            reviewScope: discoverableReviewCommentsScope,
                            signal,
                        })
                        : [];

                    const firstTurnInput = addTaskTakeToFirstTurn(structuredInput, launchAttempt.firstTurnLocalId, taskTakeReceipt);
                    const metaOverrides = mergeMessageMetaOverrides(
                        attachmentsMetaOverrides,
                        firstTurnInput === structuredInput ? input.structuredInputMetaOverrides : {
                            ...input.structuredInputMetaOverrides,
                            [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: firstTurnInput,
                        },
                    );
                    const outbound = hasReviewCommentDrafts
                        ? buildReviewCommentsOutboundMessage({
                            sessionId,
                            drafts: resolvedReviewCommentDrafts,
                            additionalMessage: prompt,
                            metaOverrides,
                        })
                        : {
                            text: prompt,
                            displayText: undefined,
                            metaOverrides,
                        };

                    try {
                        await followUpSpawnedSessionWithServerScope({
                            sessionId,
                            targetServerId: effectiveSpawnServerId ?? params.targetServerId,
                            initialMessageText: outbound.text,
                            displayText: outbound.displayText,
                            profileId: params.selectedProfileId,
                            metaOverrides: outbound.metaOverrides,
                            ...(onFirstTurnAccepted ? { onFirstTurnAccepted } : {}),
                            ...(messageLocalId
                                ? { messageLocalId }
                                : {}),
                        });
                        if (hasAttachments) {
                            clearDraftsForFlow(draftSnapshot);
                        }
                        if (hasReviewCommentDrafts) {
                            clearReviewCommentsForFlow();
                        }
                    } catch (error) {
                        if (!hasAttachments) {
                            throw error;
                        }
                        let recoverableDrafts = draftSnapshot;
                        if (params.firstMessageRequiresSession) {
                            // A lost reply can follow an accepted Send. Its replay must carry the
                            // same issued selections even if the source composer has since changed.
                            const byId = new Map(uploaded.map(attachment => [attachment.id, attachment]));
                            const withIssuedSelections = draftSnapshot.map(draft => {
                                const issued = byId.get(draft.id);
                                return issued ? {
                                    ...draft,
                                    status: 'uploaded' as const,
                                    uploadedPath: issued.path,
                                    uploadedSizeBytes: issued.sizeBytes,
                                    uploadedMimeType: issued.mimeType,
                                    sha256: issued.sha256,
                                    attachmentHandle: issued.attachmentHandle,
                                } : draft;
                            });
                            const recoverStaleSelections = recoverRejectedAttachmentDrafts(error, draftSnapshot, uploaded);
                            recoverableDrafts = recoverStaleSelections?.(withIssuedSelections) ?? withIssuedSelections;
                        }
                        throw attachRecoverableAttachmentDrafts(error, {
                            draftText: outbound.text,
                            displayText: outbound.displayText,
                            profileId: params.selectedProfileId,
                            metaOverrides: outbound.metaOverrides,
                            attachmentDrafts: recoverableDrafts,
                        });
                    }
                },
            });
        };

        if (composerDocument && composerSnapshot?.ref.kind === 'newSession') {
            let replayedStart = false;
            const submissionOwner = params.firstMessageRequiresSession && documentAtPress ? documentAtPress : composerDocument;
            await submitComposerSnapshot({
                snapshot: composerSnapshot,
                additionalSendableContent: hasAttachments || frozenReviewComments !== null,
                attachmentDraftIds: draftSnapshot.map(draft => draft.id),
                signal: composerDocument.scopeSignal,
                route: {
                    kind: 'newSession',
                    ref: composerSnapshot.ref,
                    readCurrentExecutionTarget: () => composerDocument.readCurrentExecutionTarget?.() ?? null,
                    admit: (submittedSnapshot) => new Promise((resolve) => {
                        const authoredSnapshot = homePicturesAvailable && hasAttachments
                            ? prepareComposerSubmissionSnapshot(submittedSnapshot)
                            : submittedSnapshot;
                        const structuredInputMetaOverrides = buildDetachedComposerSnapshotMetaOverrides({
                            snapshot: authoredSnapshot,
                            options: options?.structuredInputMetaOverrides,
                        });
                        void submitAfterCreated({
                            initialPrompt: authoredSnapshot.text,
                            ...(structuredInputMetaOverrides ? { structuredInputMetaOverrides } : {}),
                            deferAcceptedDraftClearToDocument: true,
                            composerSnapshot: { ...composerSnapshot, ...authoredSnapshot },
                            ...(params.firstMessageRequiresSession ? {
                                submittedComposerCurrentness: documentAtPress?.readSubmissionRepositoryCurrentness?.(composerSnapshot) ?? undefined,
                            } : {}),
                            onAfterCreatedSettled: (settlement) => {
                                replayedStart = settlement.settledReplayPictureDraftIds !== undefined;
                                resolve(settlement.status === 'accepted' || settlement.transferredFirstMessageDrafts
                                    ? { status: 'accepted' }
                                    : { status: 'rejected' });
                            },
                        }).catch(() => resolve({ status: 'rejected' }));
                    }),
                },
                clearAcceptedSnapshot: snapshot => !replayedStart && submissionOwner.clearAcceptedSnapshot(snapshot),
            }).then((result) => {
                if (
                    result.status === 'blocked'
                    && (result.reason === 'attachmentUnavailable' || result.reason === 'mediaContentUnavailable')
                ) {
                    presentComposerSubmissionBlockedAlert(result);
                } else if (composerDocument.isCurrent()) {
                    if (result.status === 'unavailable') {
                        showComposerSubmissionUnavailable(COMPOSER_UNAVAILABLE_REASON_CAUSE[result.reason]);
                    } else if (result.status === 'notSendable') {
                        showComposerSubmissionUnavailable('not_sendable');
                    } else if (result.status === 'blocked') {
                        showComposerSubmissionUnavailable('scope_mismatch');
                    }
                }
            });
            return;
        }

        const structuredInputMetaOverrides = options?.structuredInputMetaOverrides;
        const hasStructuredInputMetaOverrides = Boolean(
            structuredInputMetaOverrides && Object.keys(structuredInputMetaOverrides).length > 0,
        );
        if (!hostCreatesSession && !params.firstMessageRequiresSession && !hasAttachments && !hasReviewCommentDrafts && !hasStructuredInputMetaOverrides) {
            submit(promptText ? { inputTextOverride: promptText } : undefined);
            return;
        }

        await submitAfterCreated({
            initialPrompt: promptText,
            structuredInputMetaOverrides,
        });
        })().finally(() => {
            if (!launchOwnsAttachmentDrafts) releaseAttachmentDrafts();
        }), { onError: error => Modal.alert(t('common.error'), error instanceof Error ? error.message : t('attachments.alerts.recoveryFailedBody')) });
    }, [
        hostCreatesSession,
        params.firstMessageRequiresSession,
        applyDraftPatch,
        attachmentsUploadConfig,
        attachmentsUploadsEnabled,
        clearReviewCommentsForFlow,
        clearDraftsForFlow,
        discoverableReviewCommentsScope,
        getDraftsSnapshot,
        attachmentDraftManager.retainDraftsForSubmit,
        attachmentDraftManager.loadDraftsForSubmit,
        hasReviewCommentDrafts,
        homePicturesAvailable,
        includedReviewCommentDrafts,
        params.composerDocument,
        params.handleCreateSession,
        params.requestMachineForSend,
        params.automationSubmit,
        params.selectedProfileId,
        params.promptStore,
        params.selectedMachineId,
        params.hostedByHome,
        params.homePictureLimits,
        params.isTemporaryComputer,
        params.targetServerId,
        params.textOnlyReason,
    ]);

    return {
        attachmentsUploadsEnabled,
        filePickerRef,
        drafts,
        attachmentDraftIds,
        hasSendableAttachments,
        attachmentsLoading: draftsLoading,
        agentInputAttachments,
        addWebFiles,
        attachmentDropHint,
        addPickedAttachments,
        actionChips: actionPresentation.actionChips,
        attachmentRowItems: actionPresentation.attachmentRowItems,
        handleSend,
    };
}
