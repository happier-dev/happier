import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { isPluginError, isRecord, type JsonValue } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { WORKFLOW_RUN_GET_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import { DiscussionCreateResultV1Schema, WorkflowInvocationListResultV1Schema, WorkflowRunWaitResultV1Schema } from '@happier-dev/plugin-sdk/actions';
import { WorkflowRunIdV1Schema } from '@happier-dev/plugin-sdk/automations';
import { designBrowserMedia } from '../render/designBrowserMedia.js';
import type { ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import type { WorkflowRunSummaryV1 } from '@happier-dev/plugin-sdk/automations';
import type { z } from 'zod';

import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../actions/designActionIds.js';
import { projectDesignDiscussionMessage, readDesignCanvasDiscussions } from '../actions/designCommentProjection.js';
import { designPanelRegenerationInput, readDesignPanelAcceptedInput, readDesignPanelGeneration, readDesignPanelRunResult } from '../actions/designPanelInput.js';
import { DESIGN_PANEL_WORKFLOW, designPanelDirection } from '../workflows/designPanel.js';
import { DesignExploreAttachmentValueSchema, DesignPinnedFrameSchema, type DesignExploreAttachmentValue } from '../artifacts/designExplore.js';
import {
    DEFAULT_DESIGN_EXPLORATION_MODE, DesignExplorationModeSchema, DesignPanelCandidateSchema, DesignPanelImproveEngineLabelsSchema, DesignPanelImproveInputSchema, DesignPanelPreviousSchema,
    DesignPanelSummarySchema, designPanelPublishJudgeNoteBlockId, designPanelVariantRevisionKey, projectDesignImprovementFacts,
    readDesignImprovementFact, type DesignExplorationMode, type DesignPanelImproveEngineLabels, type DesignPanelPrevious,
    type DesignPanelVariantRef,
} from '../workflows/designPanelResults.js';
import { DesignImproveSheetHost, designImprovementRounds, designImprovementVariant, designImproveSetup, designPanelEngineList, saveDesignImprovementRound, useDesignRoundFailureWords, type DesignImprovementPreviewFailure, type DesignImprovementView, type ReadDesignSessionEngine } from './designImproveResults.js';
import { useDesignPanelEngines, type DesignImproveSetup } from './editor/DesignWorkControls.js';
import { DesignPanelCard, DesignPanelCardStatus, type DesignPanelMix, type DesignPanelNotice, type DesignPanelPreview, type DesignPanelReview, type DesignPanelVariant } from './designPanelCard.js';
import { designMixPart, designMixPartKey, toggleDesignMixPart } from './editor/designNavigation.js';
import { sameDesignRevision, writeDisplayedDesignChoice, type DesignImprovementRoundIdentity, type DesignRevisionReadOptions,
    type DisplayedDesignRevision, type ReportDisplayedDesignChoiceFailure } from './designDisplayedRevision.js';
import { createDesignPanelStartControl } from './designPanelStartControl.js';
import { readDesignPanelVisitorTest, type DesignPanelVisitorReach, type DesignPanelVisitorTest } from '../workflows/designPanelVisitorTest.js';
import { pageVersionIds } from '../actions/designVisitorTest.js';
import { designPanelEngineFor } from './designWorkIntents.js';
import { designWorkWithEffectiveViewports } from './editor/designWorkProjection.js';
import type { DesignMixPart } from './editor/designNavigation.js';
import { designFailureWords, errorMessage, failureText, readableDesignMessage, type PresentDesignFailure } from './designMessages.js';
import { designFrameBuildKey, designMixDraftSaveFailure, type DesignPanelMixDraft } from './designPanelMixDraft.js';
import { DesignFeedbackSheet, type DesignFeedbackSubject } from './designFeedback.js';
import type { DesignArtifactEditorOpened } from './mountDesignEditor.js';
import { say } from './designText.js';

export type { DesignPanelVariantRef } from '../workflows/designPanelResults.js';
export type DesignPanelCandidateSelection = Readonly<{
    index: number;
    ref: DesignPanelVariantRef;
    frameId: string;
    opened: DesignArtifactEditorOpened;
    original?: ArtifactRevisionV1;
    round?: DesignImprovementRoundIdentity;
    retainedDraft?: Readonly<{ round: number; baseFrameRevision: number }>;
    refinement?: DisplayedDesignRevision['refinement'];
}>;

type OpenCandidates = (candidate: DesignPanelCandidateSelection, candidates: readonly DesignPanelCandidateSelection[]) => boolean | void | Promise<boolean | void>;
type OpenLatest = (show?: (opened: DesignArtifactEditorOpened) => void) => Promise<void>;
type MountInput = Readonly<{
    element: HTMLElement;
    signal: AbortSignal;
    session: Readonly<{ serverId: string; sessionId: string }>;
    /** Who is looking, so their own comments read as theirs. */
    selfAccountId?: string | null;
    launchInput: unknown;
    executeAction: (actionId: string, input: JsonValue, options: { signal: AbortSignal }) => Promise<unknown>;
    readCandidate: (ref: DesignPanelVariantRef, options: { signal: AbortSignal; latest?: true }) => Promise<DesignArtifactEditorOpened>;
    readInvocations?: (runId: string, options: { signal: AbortSignal }) => Promise<unknown>;
    observeInvocations?: (runId: string, receive: (result: unknown) => void, options: { signal: AbortSignal; onInterrupted: (cause?: unknown) => void }) => Promise<{ dispose: () => void }>;
    onOpenInDetails: OpenCandidates;
    /**
     * The card selecting parts over a design open in Details: it starts selecting, at that design, and `onDone` gives
     * Details back when the selection ends, or with why the run could not be read.
     */
    inDetails?: Readonly<{ artifactId: string; round?: DesignImprovementRoundIdentity; onDone: (failure?: unknown) => void }>;
    onImplement: (candidate: DesignPanelCandidateSelection) => void | Promise<void>;
    onResumeBuild?: (candidate: DesignPanelCandidateSelection, signal: AbortSignal) => void;
    onResumeVisitorBuild?: (runId: string, visitorTest: DesignPanelVisitorTest, candidates: readonly DesignPanelCandidateSelection[],
        signal: AbortSignal, onDelivered: () => void) => void;
    onBuildVersions?: (runId: string, visitorTest: DesignPanelVisitorTest, candidates: readonly DesignPanelCandidateSelection[]) => boolean | void | Promise<boolean | void>;
    prepareMix?: (parts: readonly DesignMixPart[], candidates: readonly DesignPanelCandidateSelection[], controls: {
        preview: (preview: DesignPanelMix | undefined, back: DesignPanelMix['onBack']) => void;
        clearSelection: () => Promise<void>;
        notice: (notice: DesignPanelNotice, scope?: 'composition') => void;
        refuse: (failure: unknown) => void;
        readPinned: (source: NonNullable<DesignMixPart['source']>) => Promise<DesignArtifactEditorOpened>;
        refresh: (candidate: DesignPanelCandidateSelection, revision: ArtifactRevisionV1) => Promise<void>;
    }) => Promise<void>;
    readSessionEngine?: ReadDesignSessionEngine;
    displayedRound?: Pick<ReturnType<typeof import('./designDisplayedRevision.js').designDisplayedRevision>, 'readRun' | 'writeRound' | 'write' | 'clear'>;
    readDisplayedRevision?: (ref: DesignPanelVariantRef, options: DesignRevisionReadOptions) => Promise<DisplayedDesignRevision>;
    mixDraft?: DesignPanelMixDraft;
    onActivity?: (onActive: () => void) => () => void;
    onFeedbackPart?: (candidate: DesignPanelCandidateSelection, part: DesignMixPart, audience: 'agent' | 'discussion') => void;
    /** The page's presentation for the card's Feedback sheet, the host's flow sheet; without it the card offers no Feedback. */
    feedbackPresentation?: Parameters<typeof DesignFeedbackSheet>[0]['presentation'];
    waitForMarkupApproval?: Parameters<typeof DesignFeedbackSheet>[0]['waitForMarkupApproval'];
    waitForHandoffApproval?: Parameters<typeof DesignFeedbackSheet>[0]['waitForHandoffApproval'];
    /** Shows a Work that was never saved (a Keep improving round the review rejected) read-only, at its frame. */
    onPreviewDraft?: (opened: DesignArtifactEditorOpened, frameId: string) => void;
    /** The host's words for a refused Action (the page's one presenter); without it a refusal reads as Design's own sentence. */
    presentFailure?: PresentDesignFailure;
    reportDisplayedChoiceFailure?: ReportDisplayedDesignChoiceFailure;
    onRefine?: (candidate: DesignPanelCandidateSelection, protection?: { part: DesignMixPart; locked: boolean }) => Promise<OpenLatest | void>;
    onShowDrawn?: (candidate: DesignPanelCandidateSelection, drawn: boolean) => Promise<DisplayedDesignRevision | undefined>;
    onRestoreTurn?: (candidate: DesignPanelCandidateSelection) => Promise<ArtifactRevisionV1 | undefined>;
    /** Shows the exploration this round grew from, on the same Session's Board. */
    onOpenPrevious?: (boardItemId: string) => Promise<void>;
    onOpenSession?: () => Promise<void>;
    explore?: {
        active: (previous: DesignPanelPrevious) => Promise<boolean>;
        open: (value: DesignExploreAttachmentValue) => Promise<DesignExploreAttachmentValue | undefined>;
        restore: (value: DesignExploreAttachmentValue, note: string) => Promise<DesignExploreAttachmentValue | undefined>;
    };
}>;

type PanelOutcome = z.infer<typeof DesignPanelSummarySchema>['variants'][number];

function exactRun(sessionId: string, runId: string, run: WorkflowRunSummaryV1) {
    return run.id === runId && run.origin.kind === 'direct' && run.origin.originSessionId === sessionId;
}

async function readDesignPanelRun(executeAction: MountInput['executeAction'], runId: string, sessionId: string, options: { signal: AbortSignal }) {
    const result = await executeAction(WORKFLOW_RUN_GET_ACTION_ID_V1, { runId, includeUsage: false }, options);
    options.signal.throwIfAborted();
    return readDesignPanelRunResult(result, runId, sessionId, DESIGN_PLUGIN_ID);
}

export async function regenerateDesignPanel(executeAction: MountInput['executeAction'], runId: string, sessionId: string, options: { signal: AbortSignal }) {
    const { acceptedContext } = await readDesignPanelRun(executeAction, runId, sessionId, options);
    const input = designPanelRegenerationInput(acceptedContext.inputs, sessionId);
    return executeAction(DESIGN_ACTION_IDS.panelStart, input, options);
}

type JudgeThread = Pick<NonNullable<Awaited<ReturnType<typeof readDesignCanvasDiscussions>>>['threads'][number], 'canvas' | 'first'>;
type JudgeNote = DesignPanelReview['notes'][number];

function judgeNote(first: JudgeThread['first']): JudgeNote | undefined {
    const text = projectDesignDiscussionMessage(first).comment?.text;
    if (!text) return undefined;
    const content = first.content;
    const node = content && 'kind' in content && content.kind === 'canvas_node_comment' ? content.node : undefined;
    return { id: first.discussionId, text, ...(node ? { anchor: { frameId: node.frameId, nodeId: node.nodeId } } : {}) };
}

function groupJudgeNotes(threads: JudgeThread[]) {
    const notes = new Map<string, JudgeNote[]>();
    for (const { canvas, first } of threads.sort((left, right) => left.first.createdAt - right.first.createdAt)) {
        const note = judgeNote(first);
        if (!note) continue;
        const key = designPanelVariantRevisionKey({ ...canvas.ref, revision: canvas.revision });
        const group = notes.get(key);
        if (group) group.push(note);
        else notes.set(key, [note]);
    }
    return notes;
}

/** The active discussions on one Work: all of them, or the ones one Run wrote. */
async function readActiveThreads(executeAction: MountInput['executeAction'], ref: JudgeThread['canvas']['ref'],
    producerRunId: string | undefined, signal: AbortSignal) {
    const threads: JudgeThread[] = [];
    let incomplete = false;
    let cursor: string | null = null;
    do {
        const page = await readDesignCanvasDiscussions(executeAction, ref, { state: 'active', cursor, producerRunId }, signal);
        if (!page) throw new PluginError({ code: 'discussion_content_unavailable' });
        threads.push(...page.threads);
        incomplete ||= page.incomplete || page.locked;
        cursor = page.next;
    } while (cursor !== null);
    return { threads, incomplete };
}

/** Read the active Judge notes on one Work, in publication order and grouped by their canvas revision. */
async function readJudgeNotes(executeAction: MountInput['executeAction'], runId: string,
    ref: JudgeThread['canvas']['ref'], signal: AbortSignal) {
    const { threads, incomplete } = await readActiveThreads(executeAction, ref, runId, signal);
    return { notes: groupJudgeNotes(threads), incomplete };
}

/** What people and their agents wrote on one Work; a design review's notes stand in the review. */
async function readCardComments(executeAction: MountInput['executeAction'], ref: JudgeThread['canvas']['ref'],
    selfAccountId: string | null | undefined, signal: AbortSignal): Promise<DesignPanelVariant['comments']> {
    const { threads } = await readActiveThreads(executeAction, ref, undefined, signal);
    const written = threads.filter(({ first }) => first.producerV1?.kind !== 'workflow')
        .sort((left, right) => right.first.createdAt - left.first.createdAt)
        .flatMap(({ first }) => projectDesignDiscussionMessage(first, selfAccountId).comment ?? []);
    return written[0] && { count: written.length, author: written[0].author.name, text: written[0].text };
}

function candidatePreview(opened: DesignPanelCandidateSelection['opened']): DesignPanelPreview {
    const { media } = opened;
    const work = designWorkWithEffectiveViewports(opened.work, opened.breakpointProjection);
    return { work, ...(media ? designBrowserMedia(media) : {}) };
}

type PanelSizeRecovery = Readonly<{ value: DesignExploreAttachmentValue; note: string; mixed: boolean }>;

type PanelRow = Readonly<{
    index: number;
    variant: DesignPanelVariant;
    selection?: DesignPanelCandidateSelection;
    unavailableRevision?: ArtifactRevisionV1;
    stopReason?: string;
}>;

type RevisionRefresh = { refresh?: Promise<DesignPanelCandidateSelection | undefined>; reopening?: Promise<void> };

function matchesDisplayedRevision(selection: DesignPanelCandidateSelection, next: DisplayedDesignRevision) {
    const prior = selection.refinement;
    return sameDesignRevision(selection.ref.revision, next.revision)
        && prior?.showing === next.refinement?.showing
        && (!prior || !next.refinement || sameDesignRevision(prior.revision, next.refinement.revision));
}

async function currentMatchingSelection(next: DisplayedDesignRevision,
    current: () => (RevisionRefresh & { selection?: DesignPanelCandidateSelection }) | undefined) {
    // Only the latest refresh may paint. An earlier caller can still act on the same displayed choice.
    let latest = current();
    while (latest?.refresh) {
        await latest.refresh;
        latest = current();
    }
    const selection = latest?.selection;
    return selection && matchesDisplayedRevision(selection, next) ? selection : undefined;
}

type CandidateRefresh = Readonly<{
    saved?: DisplayedDesignRevision;
    opened?: DesignArtifactEditorOpened;
    requireReadable?: boolean;
}>;

type OpenedPreview = { opened: DesignPanelCandidateSelection['opened']; preview: DesignPanelPreview };

async function openCandidate(outcome: PanelOutcome, home: string, signal: AbortSignal,
    readPreview: (ref: DesignPanelVariantRef) => Promise<OpenedPreview>,
    readDisplayed: (ref: DesignPanelVariantRef) => Promise<DisplayedDesignRevision>,
    presentFailure: PresentDesignFailure | undefined,
    recover?: (original: DesignPanelVariantRef, displayed: DisplayedDesignRevision) => Promise<OpenedPreview | undefined>): Promise<PanelRow> {
    const { index } = outcome;
    const variant = { id: String(index), index: index + 1, title: say('plugins.design.ui.variant3', 'Variant {value}', { value: index + 1 }) };
    let unavailableRevision: ArtifactRevisionV1 | undefined;
    const failed = (error: string): PanelRow => ({ index, variant: { ...variant, status: 'unopenable', error }, unavailableRevision });
    if (outcome.status === 'failed') {
        const error = await designFailureWords({ code: outcome.reason }, presentFailure, signal);
        return { index, variant: { ...variant, status: 'failed', ...(error ? { error } : {}) } };
    }
    const { variant: originalRef, frameIds: [frameId], hypothesis } = outcome.results.variant;
    if (originalRef.serverId !== home) return failed(say('plugins.design.ui.thisVariantBelongsToAnother', 'This variant belongs to another Home.'));
    try {
        signal.throwIfAborted();
        const displayed = await readDisplayed(originalRef);
        let revision = displayed.revision;
        let read: OpenedPreview;
        let refinement = displayed.refinement;
        try {
            read = await readPreview({ ...originalRef, revision: displayed.revision });
        } catch (error) {
            if (!isPluginError(error) || error.code !== 'artifact_revision_unavailable') throw error;
            signal.throwIfAborted();
            unavailableRevision = revision;
            const recovered = await recover?.(originalRef, displayed);
            if (!recovered) throw error;
            read = recovered;
            revision = read.opened.revision;
            refinement = undefined;
        }
        const { opened, preview } = read;
        const ref = { ...originalRef, revision };
        signal.throwIfAborted();
        if (!frameId || !Object.hasOwn(opened.work.frames, frameId)) return failed(say('plugins.design.ui.theSavedFrameIsUnavailable', 'The saved frame is unavailable.'));
        return {
            index,
            variant: { ...variant, ...preview, title: opened.title || variant.title, status: 'ready', frameId, ...(hypothesis ? { hypothesis } : {}),
                ...(refinement ? { refinement: { revision: refinement.revision.bodyVersion, showing: refinement.showing } } : {}) },
            selection: { index, ref, frameId, opened, refinement,
                ...(refinement || sameDesignRevision(revision, originalRef.revision) ? { original: originalRef.revision } : {}) },
        };
    } catch (error) {
        signal.throwIfAborted();
        return failed(errorMessage(error, say('plugins.design.ui.theSavedVariantCouldNot', 'The saved variant could not be opened.')));
    }
}

type ImprovementCard = Readonly<{
    view: DesignImprovementView;
    candidates: ReadonlyMap<number, { selection: DesignPanelCandidateSelection; preview: DesignPanelPreview }>;
    focus: number;
    previewFailure(round: number): DesignImprovementPreviewFailure | undefined;
    select(round: number): void;
    refreshReview(): void;
    name: string;
    engines: { improve?: unknown; judge?: unknown; labels?: DesignPanelImproveEngineLabels };
    settle(candidate: DesignPanelCandidateSelection, report: ReportDisplayedDesignChoiceFailure): Promise<DesignPanelCandidateSelection>;
}>;

type VariantReviewTarget = Readonly<{
    variant: DesignPanelVariantRef;
    basis: DesignPanelReview['basis'];
    review?: DesignPanelReview;
} & ({ state: 'unread' | 'reading' | 'ready' } | { state: 'failed'; message: string })>;

function PanelResults({ input, signal, visitorTest, rows: panelRows, improvement, readFocusedReview, refreshFocusedReview, reviewTargetFor, reviewFailure, retry, reopen, regenerate, current, previousBoardItemId, mode, tooLarge, refreshSelected, readPinned, stop, observationFailure, improveSetup, listEngines }: {
    input: MountInput;
    signal: AbortSignal;
    visitorTest?: DesignPanelVisitorTest;
    /** Keep improving one design of this panel, drawn by the engine the panel accepted for it. */
    improveSetup: (candidate: DesignPanelCandidateSelection, report: ReportDisplayedDesignChoiceFailure) => DesignImproveSetup;
    /** The widget's one model-list request. */
    listEngines: NonNullable<Parameters<typeof useDesignPanelEngines>[0]>;
    rows?: readonly PanelRow[];
    improvement?: ImprovementCard;
    readFocusedReview(index: number, expectedState?: 'unread' | 'failed'): void;
    refreshFocusedReview(index: number | undefined): void;
    reviewTargetFor(row: Pick<PanelRow, 'index' | 'selection'>): VariantReviewTarget | undefined;
    /** Why the design review did not run, in the host's words. */
    reviewFailure?: string;
    retry?: (index: number) => Promise<void>;
    reopen?: (index: number) => void;
    refreshSelected: (index: number, refresh?: CandidateRefresh) => Promise<DesignPanelCandidateSelection | undefined>;
    readPinned: (source: NonNullable<DesignMixPart['source']>) => Promise<DesignArtifactEditorOpened>;
    stop?: () => Promise<void>;
    regenerate?: () => Promise<void>;
    current: DesignPanelPrevious;
    /** The Board item of the round before this one, when that round has one. */
    previousBoardItemId?: string;
    mode: DesignExplorationMode;
    tooLarge?: PanelSizeRecovery;
    observationFailure?: { message: string; reload?: () => void };
}) {
    const roundWords = useDesignRoundFailureWords(improvement?.view, input.presentFailure, signal);
    const rows = improvement ? improvement.view.rounds.map(round => {
        const candidate = improvement.candidates.get(round.round);
        const selection = candidate?.selection;
        const refinement = selection?.refinement;
        const reviewedRevision = round.status === 'saved' ? round.revision
            : round.status === 'rejected' ? selection?.original ?? round.baseRevision : undefined;
        const showReview = !selection || !reviewedRevision || sameDesignRevision(selection.ref.revision, reviewedRevision);
        return { index: round.round, selection, variant: designImprovementVariant(
            improvement.view, round, roundWords, showReview, candidate?.preview, refinement && {
                revision: refinement.revision.bodyVersion, showing: refinement.showing,
            }, improvement.previewFailure(round.round)) };
    }) : panelRows ?? [];
    const [panelFocus, setPanelFocus] = useState(() => (rows.find(row => row.selection) ?? rows[0])?.variant.id ?? '');
    const { inDetails } = input;
    const [chosen, setChosen] = useState(!inDetails);
    const openRow = chosen ? undefined : rows.find(row => row.selection?.ref.artifactId === inDetails?.artifactId);
    const focus = improvement ? String(rows.some(row => row.index === improvement.focus) ? improvement.focus : 0) : openRow?.variant.id ?? panelFocus;
    function setFocus(id: string) {
        if (focus !== id) {
            setCardAction(current => current.improving instanceof Promise ? { ...current, improving: undefined } : current);
        }
        if (improvement) return improvement.select(Number(id));
        setChosen(true);
        setPanelFocus(id);
    }
    const focusedRow = rows.find(row => row.variant.id === focus);
    const focusedReview = focusedRow?.variant.status === 'ready' ? reviewTargetFor(focusedRow) : undefined;
    const focusedReviewIndex = focusedReview?.state === 'unread' ? focusedRow?.index : undefined;
    const focusedReviewFailure = focusedRow && focusedReview?.state === 'failed' ? {
        message: focusedReview.message,
        reload: () => readFocusedReview(focusedRow.index, 'failed'),
    } : undefined;
    useEffect(() => {
        if (focusedReviewIndex !== undefined) readFocusedReview(focusedReviewIndex);
    }, [focusedReviewIndex, readFocusedReview]);
    const [comments, setComments] = useState<ReadonlyMap<string, DesignPanelVariant['comments']>>(new Map());
    const focusedRef = focusedRow?.selection?.ref;
    // The comments add to the card: when they can't be read, it stays as it is and Details says why.
    const commentReads = useRef(new Map<string, ReturnType<typeof readCardComments>>());
    function readComments(ref: JudgeThread['canvas']['ref'], refresh = false) {
        const { artifactId } = ref;
        const reads = commentReads.current;
        if (!refresh && reads.has(artifactId)) return;
        const reading = readCardComments(input.executeAction, ref, input.selfAccountId, signal);
        reads.set(artifactId, reading);
        void reading.then(read => {
            if (!signal.aborted && reads.get(artifactId) === reading) {
                setComments(known => new Map(known).set(artifactId, read));
            }
        }, () => {
            if (reads.get(artifactId) === reading) reads.delete(artifactId);
        });
    }
    const readFocusedComments = useEffectEvent((refresh = false) => {
        if (focusedRef) readComments(focusedRef, refresh);
    });
    useEffect(() => { readFocusedComments(); }, [focusedRef?.artifactId]);
    const [mixOpen, setMixOpen] = useState(Boolean(inDetails));
    const [mixParts, setMixParts] = useState<readonly DesignMixPart[]>([]);
    type PartGesture = { added?: string; settled?: true };
    const latestSelection = useRef({ parts: mixParts, gestures: [] as PartGesture[] });
    const draftWrites = useRef<{
        unsettled: boolean;
        pending?: ReturnType<DesignPanelMixDraft['update']>;
        baseParts?: readonly DesignMixPart[];
        onRetry?: () => Promise<void>;
    }>({ unsettled: false });
    const [draftNotice, setDraftNotice] = useState<DesignPanelNotice>();
    const [mixPreview, setMixPreview] = useState<{ composition: readonly DesignMixPart[]; view: DesignPanelMix }>();
    const [activeExplore, setActiveExplore] = useState(false);
    const [notice, setNotice] = useState<DesignPanelNotice & { isCurrent?: () => boolean }>();
    const [refusal, setRefusal] = useState<{ part: string; reason: string; onRemove: () => void }>();
    const [staleByIndex, setStaleByIndex] = useState<ReadonlyMap<number, { candidate: DesignPanelCandidateSelection; run: OpenLatest }>>(() => new Map());
    const stale = focusedRow && staleByIndex.get(focusedRow.index);
    const focusedStale = stale
        && stale.candidate.ref.artifactId === focusedRef?.artifactId ? stale : undefined;
    const [cardAction, setCardAction] = useState<{
        failure: string | null;
        improving?: DesignImproveSetup | ReturnType<typeof refreshSelected>;
        wantsModels: boolean;
    }>({ failure: null, wantsModels: false });
    const improving = cardAction.improving instanceof Promise ? undefined : cardAction.improving;
    const [feedbackOn, setFeedbackOn] = useState<DesignFeedbackSubject>();
    // The models are read the first time Keep improving opens, then kept for every later opening of it on this card.
    const models = useDesignPanelEngines(cardAction.wantsModels ? listEngines : undefined);
    if (focusedStale && !matchesRefineBasis(focusedRef, focusedStale.candidate.ref)) setStale(undefined);
    const namedEngine = (accepted: unknown) =>
        models.engines && accepted !== undefined ? designPanelEngineFor(models.engines, accepted)?.label : undefined;
    const roundLabels = improvement?.engines.labels ?? {
        improve: namedEngine(improvement?.engines.improve), judge: namedEngine(improvement?.engines.judge),
    };
    const results = {
        candidates: rows.flatMap(row => row.selection ? [row.selection] : []),
        byId: new Map(rows.map(row => [row.variant.id, row.selection])),
        variants: rows.map(row => {
            if (!row.selection) return row.variant;
            const { revision, ...ref } = row.selection.ref;
            const written = comments.get(ref.artifactId);
            const review = row === focusedRow ? focusedReview?.review : undefined;
            return { ...row.variant, selectionPin: { ref, revision }, ...(written ? { comments: written } : {}), ...(review ? { review } : {}) };
        }),
    };
    const { onRestoreTurn } = input;
    const find = (id: string) => results.byId.get(id);
    const implement = (candidate: DesignPanelCandidateSelection) => input.onImplement(candidate);
    const canPick = focusedRow?.variant.status !== 'history-unavailable' && !find(focus)?.retainedDraft;

    function matchesRefineBasis(
        ref: DesignPanelCandidateSelection['ref'] | undefined,
        basis: DesignPanelCandidateSelection['ref'],
    ): boolean {
        return ref !== undefined && designPanelVariantRevisionKey(ref) === designPanelVariantRevisionKey(basis);
    }

    function details(candidate: DesignPanelCandidateSelection, candidates: readonly DesignPanelCandidateSelection[]) {
        if (candidate.retainedDraft) return input.onPreviewDraft?.(candidate.opened, candidate.frameId);
        return input.onOpenInDetails(candidate, candidates);
    }

    function openInDetails(id: string) {
        const candidate = find(id);
        if (!candidate) return;
        setFocus(id);
        void actOn(candidate, details);
    }

    function setFailure(failure: string | null) {
        setCardAction(current => current.failure === failure ? current : { ...current, failure });
    }

    function variantOpenFailure(error: unknown) {
        return failureText(error, say('plugins.design.ui.theDesignVariantCouldNot', 'The Design variant could not be opened.'), input.presentFailure, signal);
    }

    async function refreshBuildSelection(shown: DesignPanelCandidateSelection) {
        const current = await refreshSelected(shown.index, { requireReadable: true });
        if (current && !sameDesignRevision(current.ref.revision, shown.ref.revision)) {
            throw new Error(say('plugins.design.ui.thisDesignChangedSinceYou', 'This design changed since you reviewed it'));
        }
        return current;
    }

    async function actOn(candidate: DesignPanelCandidateSelection | undefined, action: OpenCandidates, building = false) {
        if (!candidate) return;
        setFailure(null);
        try {
            const requireReadable = !candidate.original || !sameDesignRevision(candidate.original, candidate.ref.revision);
            const fresh = await (building ? refreshBuildSelection(candidate) : refreshSelected(candidate.index, { requireReadable }));
            if (!fresh) return;
            await action(fresh, results.candidates);
        } catch (error) {
            const message = await variantOpenFailure(error);
            if (!signal.aborted) setFailure(message);
        }
    }

    async function openImprovement(id: string) {
        const candidate = find(id);
        if (!candidate || improving) return;
        const opening = refreshSelected(candidate.index);
        setCardAction(current => ({ ...current, improving: opening, failure: null }));
        let setup: DesignImproveSetup | undefined;
        let failure: string | undefined;
        try {
            const fresh = await opening;
            if (fresh) setup = improveSetup(fresh, reportDisplayedChoiceFailure);
        } catch (error) {
            failure = await variantOpenFailure(error);
        }
        if (signal.aborted) return;
        setCardAction(current => current.improving === opening ? {
            improving: setup,
            failure: failure ?? current.failure,
            wantsModels: current.wantsModels || setup !== undefined,
        } : current);
    }

    async function runControl(action: () => Promise<void>) {
        setFailure(null);
        try { await action(); }
        catch (error) {
            if (signal.aborted) return;
            const message = await failureText(error, say('plugins.design.ui.theDesignPanelActionCould', 'The Design panel action could not be completed.'), input.presentFailure, signal);
            if (!signal.aborted) setFailure(message);
        }
    }

    const { onBuildVersions, mixDraft: draft } = input;
    const [visitorDraft, setVisitorDraft] = useState<Awaited<ReturnType<DesignPanelMixDraft['read']>>>();
    const onReach = visitorTest && draft && visitorDraft && !visitorDraft.visitorHandedOff
        ? (selected: DesignPanelVisitorReach) => { void runControl(async () => {
            const saved = await draft.changeReach(selected);
            if (saved) setVisitorDraft(saved);
            else {
                const current = await draft.read();
                if (current?.visitorHandedOff) setVisitorDraft(current);
                else throw new Error(designMixDraftSaveFailure());
            }
        }); }
        : undefined;
    const buildRows = visitorTest && onBuildVersions && !rows.some(({ variant }) => variant.status === 'queued' || variant.status === 'building')
        ? rows.flatMap(({ variant, selection }) => (!improvement || variant.id === focus)
            && variant.status === 'ready' && selection && !selection.retainedDraft ? [selection] : [])
        : [];
    const pagePlaces = visitorTest ? pageVersionIds(visitorTest.comparisonVersionId).length : 0;
    const tooManyForPage = buildRows.length > pagePlaces;
    /** More designs than the page has places for all go with the release; none is left behind. */
    const fitting = (way: DesignPanelVisitorReach | undefined) => way === 'page' && tooManyForPage ? 'release' : way;
    const chosenReach = visitorDraft?.visitorReach ?? visitorTest?.reach;
    const reach = visitorTest ? fitting(chosenReach) ?? 'release' : undefined;
    const buildCandidate = !visitorTest && !mixPreview ? focusedRow?.selection : undefined;
    const frameBuildKey = (candidate: DesignPanelCandidateSelection) =>
        designFrameBuildKey(candidate.ref.artifactId, candidate.ref.revision, candidate.frameId, candidate.retainedDraft?.round);
    const watchedBuild = buildCandidate ? frameBuildKey(buildCandidate) : undefined;
    const watchedVisitorBuild = buildRows.length ? JSON.stringify(buildRows.map(frameBuildKey)) : undefined;
    const resumeBuild = useEffectEvent((buildSignal: AbortSignal) => {
        if (buildCandidate) input.onResumeBuild?.(buildCandidate, buildSignal);
        if (visitorTest && buildRows.length) {
            input.onResumeVisitorBuild?.(current.runId, visitorTest, buildRows, buildSignal, () => {
                void draft?.read().then(current => {
                    if (!buildSignal.aborted) setVisitorDraft(current);
                });
            });
        }
    });
    useEffect(() => {
        if (!draft || signal.aborted || (!watchedBuild && !watchedVisitorBuild)) return;
        const visits = new AbortController();
        const retire = () => visits.abort();
        signal.addEventListener('abort', retire, { once: true });
        resumeBuild(visits.signal);
        return () => {
            signal.removeEventListener('abort', retire);
            retire();
        };
    }, [draft, signal, watchedBuild, watchedVisitorBuild]);
    const onBuildThese = visitorTest && onBuildVersions && buildRows.length ? () => {
        return runControl(async () => {
            const candidates = await Promise.all(buildRows.map(async shown => {
                const candidate = await refreshBuildSelection(shown);
                if (!candidate || candidate.retainedDraft) {
                    throw new Error(say('plugins.design.ui.theDesignVariantCouldNot', 'The Design variant could not be opened.'));
                }
                return candidate;
            }));
            if (signal.aborted) return;
            const { reachReason: _said, ...test } = visitorTest;
            const handOver = async (selected: DesignPanelVisitorReach | undefined) => {
                const way = fitting(selected);
                return onBuildVersions(current.runId, way ? { ...test, reach: way } : test, candidates);
            };
            if (draft && reach) {
                const saved = await draft.handoffVisitorTest(chosenReach, async selected => await handOver(selected) !== false);
                if (saved && !signal.aborted) setVisitorDraft(saved);
            } else await handOver(chosenReach);
        });
    } : undefined;

    const reportDisplayedChoiceFailure: ReportDisplayedDesignChoiceFailure = input.reportDisplayedChoiceFailure ?? (retry => {
        setNotice({
            text: say('plugins.design.ui.theDesignPanelActionCould', 'The Design panel action could not be completed.'),
            tone: 'failed',
            action: { label: say('plugins.design.ui.retry', 'Retry'), onPress() {
                setNotice(undefined);
                void runControl(retry);
            } },
        });
    });

    async function refine(candidate: DesignPanelCandidateSelection, protection?: { part: DesignMixPart; locked: boolean }) {
        const target = improvement && candidate.retainedDraft ? await improvement.settle(candidate, reportDisplayedChoiceFailure) : candidate;
        const run = await input.onRefine?.(target, protection);
        setStale(run ? { candidate: target, run } : undefined, target.index);
    }

    function setStale(value: typeof stale, index = focusedRow?.index) {
        if (index === undefined) return;
        setStaleByIndex(previous => {
            if (!value && !previous.has(index)) return previous;
            const next = new Map(previous);
            if (value) next.set(index, value);
            else next.delete(index);
            return next;
        });
    }

    function refreshExplore() {
        if (input.explore) void input.explore.active(current).then(setActiveExplore, () => setActiveExplore(false));
    }
    function refreshVisible() {
        refreshExplore();
        if (focus && (!improvement || find(focus))) void refreshSelected(Number(focus), { requireReadable: true }).catch(() => undefined);
        if (improvement) improvement.refreshReview();
        else refreshFocusedReview(focusedReview ? focusedRow?.index : undefined);
    }
    const refreshOnActivity = useEffectEvent(refreshVisible);
    const refreshExploreOnMount = useEffectEvent(refreshExplore);

    function reconcileDraft(value: { selecting: boolean; parts: readonly DesignMixPart[] }) {
        if (!value.selecting || !sameMixParts(latestSelection.current.parts, value.parts)) {
            setMixPreview(preview => preview?.view.outcome ? preview : undefined);
            setRefusal(undefined);
            latestSelection.current.parts = value.parts;
        }
        setMixParts(latestSelection.current.parts);
        setMixOpen(value.selecting);
    }
    useEffect(() => {
        let retired = false;
        let latestRead: ReturnType<DesignPanelMixDraft['read']> | undefined;
        function readDraft() {
            const written = draftWrites.current;
            if (written.unsettled || !draft) return;
            // An edit made before this read settles applies to the visible picks.
            written.baseParts ??= latestSelection.current.parts;
            const read = draft.read();
            latestRead = read;
            void read.then(value => {
                if (!value || retired || latestRead !== read || written !== draftWrites.current) return;
                delete written.baseParts;
                reconcileDraft(value);
                if (visitorTest) setVisitorDraft(value);
            });
        }
        readDraft();
        refreshExploreOnMount();
        const cleanup = input.onActivity?.(() => {
            refreshOnActivity();
            readFocusedComments(true);
            readDraft();
        });
        const visits = new AbortController();
        draft?.onReturn(readDraft, visits.signal);
        return () => { retired = true; visits.abort(); cleanup?.(); };
    }, [input, draft, visitorTest]);
    const selectionEnded = !mixOpen && !mixPreview;
    useEffect(() => { if (selectionEnded) inDetails?.onDone(); }, [selectionEnded, inDetails]);

    function showDraftRetry(retry: () => Promise<void>) {
        setDraftNotice({ tone: 'failed', text: designMixDraftSaveFailure(), action: {
            label: say('plugins.design.ui.retry', 'Retry'), onPress: () => { void retry(); },
        } });
    }

    async function saveDraft(change: Parameters<DesignPanelMixDraft['update']>[0], {
        onSaved, onRetry, baseParts = draftWrites.current.baseParts,
    }: { onSaved?: () => void; onRetry?: () => Promise<void>; baseParts?: readonly DesignMixPart[] } = {}) {
        if (draft) {
            // Keep the optimistic selection visible until the person can recover a refused write.
            const pending = draft.update(change);
            const write: typeof draftWrites.current = {
                unsettled: true, pending, ...(baseParts ? { baseParts } : {}),
            };
            draftWrites.current = write;
            setDraftNotice(undefined);
            const result = await pending;
            delete write.pending;
            if (signal.aborted || draftWrites.current !== write) return;
            if (result.status === 'unavailable') {
                // Cancel can retry a refused clear. A refused part edit has its own Retry button.
                if (!change.selecting) write.onRetry = onRetry;
                showDraftRetry(onRetry ?? (() => saveDraft(change, { onSaved })));
                return;
            }
            write.unsettled = false;
            if (change.parts) delete write.baseParts;
        }
        onSaved?.();
    }

    async function reconcilePartEdit() {
        const written = draftWrites.current;
        const baseParts = written.baseParts;
        if (!baseParts) return;
        const parts = latestSelection.current.parts;
        const current = await draft?.read();
        if (signal.aborted || written !== draftWrites.current || parts !== latestSelection.current.parts) return;
        if (!current) {
            showDraftRetry(reconcilePartEdit);
            return;
        }
        const merged = sameMixParts(current.parts, baseParts) ? parts : mergeMixPartEdit(baseParts, parts, current.parts);
        if (sameMixParts(current.parts, merged)) {
            draftWrites.current = { unsettled: false };
            setDraftNotice(undefined);
            reconcileDraft(current);
        } else {
            reconcileDraft({ selecting: true, parts: merged });
            void saveDraft({ selecting: true, parts: merged }, { baseParts: current.parts, onRetry: reconcilePartEdit });
        }
    }

    function setParts(parts: readonly DesignMixPart[]) {
        const write = draftWrites.current;
        const baseParts = write.baseParts ?? latestSelection.current.parts;
        latestSelection.current.parts = parts;
        setMixParts(parts);
        if (write.baseParts && !write.pending) {
            draftWrites.current = { unsettled: true, baseParts };
            void reconcilePartEdit();
        } else void saveDraft({ selecting: true, parts }, { baseParts, onRetry: reconcilePartEdit });
    }

    function removePart(part: DesignMixPart) {
        const key = designMixPartKey(part);
        setParts(latestSelection.current.parts.filter(pick => designMixPartKey(pick) !== key));
        setRefusal(undefined);
    }

    function clearSelection(onSaved?: () => void, onRetry?: () => Promise<void>,
        baseParts = draftWrites.current.baseParts ?? latestSelection.current.parts) {
        // Retire pending gestures at the clear request, including when its write needs Retry.
        latestSelection.current = { parts: latestSelection.current.parts, gestures: [] };
        return saveDraft({ selecting: false, parts: [] }, { baseParts, onRetry, onSaved() {
            setMixOpen(false);
            latestSelection.current.parts = [];
            setMixParts([]);
            setRefusal(undefined);
            onSaved?.();
        } });
    }

    async function clearCurrentSelection(parts: readonly DesignMixPart[], onSaved?: () => void,
        failedBase?: readonly DesignMixPart[]) {
        if (!sameMixParts(latestSelection.current.parts, parts)) return;
        if (!draft) return clearSelection(onSaved);
        const written = draftWrites.current;
        await written.pending;
        if (signal.aborted || written !== draftWrites.current || !sameMixParts(latestSelection.current.parts, parts)) return;
        const current = await draft.read();
        if (signal.aborted || written !== draftWrites.current || !sameMixParts(latestSelection.current.parts, parts)) return;
        const base = failedBase ?? written.baseParts;
        const retry = () => clearCurrentSelection(parts, onSaved, base);
        if (!current) {
            draftWrites.current = { unsettled: true, baseParts: base ?? parts, onRetry: retry };
            showDraftRetry(retry);
            return;
        }
        if (current.selecting && (sameMixParts(current.parts, parts) || (base && sameMixParts(current.parts, base)))) {
            await clearSelection(onSaved, retry, current.parts);
        } else {
            draftWrites.current = { unsettled: false };
            setDraftNotice(undefined);
            reconcileDraft(current);
        }
    }

    function cancelSelection() {
        const retry = draftWrites.current.onRetry;
        if (retry) {
            void retry();
            return;
        }
        const parts = latestSelection.current.parts;
        const close = () => setMixPreview(undefined);
        void clearSelection(close, () => clearCurrentSelection(parts, close));
    }

    function finishExplore(value: DesignExploreAttachmentValue | undefined) {
        if (signal.aborted) return false;
        if (!value) {
            const openSession = input.onOpenSession;
            setNotice({
                tone: 'failed',
                text: say('plugins.design.ui.openTheSessionComposerTo', 'Open the Session composer to explore again.'),
                ...(openSession ? { action: { label: say('plugins.design.ui.openSession', 'Open Session'),
                    onPress: () => { void runControl(openSession); },
                } } : {}),
            });
            return false;
        }
        setActiveExplore(value.previous.runId === current.runId);
        return true;
    }

    async function explore(parts: DesignExploreAttachmentValue['parts']) {
        setNotice(undefined);
        const selection = latestSelection.current.parts;
        const value = await input.explore?.open({ intent: 'explore', previous: current, mode, parts });
        if (finishExplore(value) && parts.length) {
            await clearCurrentSelection(selection, () => setMixPreview(undefined));
        }
    }

    function actOnPart(candidate: DesignPanelCandidateSelection | undefined, part: DesignMixPart,
        action: (candidate: DesignPanelCandidateSelection, part: DesignMixPart) => void | Promise<void>,
        selection?: typeof latestSelection.current) {
        if (!candidate) return;
        return runControl(async () => {
            const fresh = await refreshSelected(candidate.index);
            if (selection && selection !== latestSelection.current) return;
            const frame = fresh?.opened.work.frames[part.frameId];
            if (fresh && !fresh.retainedDraft && frame && Object.hasOwn(frame.layerTree.nodes, part.layerId)) {
                const { revision, ...ref } = fresh.ref;
                const pinned = designMixPart(fresh.opened.work, part.frameId, part.layerId, part.variantIndex, { ref, revision });
                if (designMixPartKey(pinned) === designMixPartKey(part)) {
                    await action(fresh, pinned);
                    return;
                }
            }
            throw new Error(say('plugins.design.ui.thisDesignChangedSelectThe', 'This design changed. Select the part in the current version.'));
        });
    }

    function togglePart(part: DesignMixPart, openSelection = false) {
        const candidate = find(focus);
        if (!candidate) return;
        const selection = latestSelection.current;
        const { gestures } = selection;
        const gesture: PartGesture = {};
        gestures.push(gesture);
        void actOnPart(candidate, part, (_candidate, pinned) => {
            setRefusal(undefined);
            // Show a ready pick immediately, with earlier gestures taking their place when ready.
            const following = new Set(gestures.slice(gestures.indexOf(gesture) + 1).map(item => item.added));
            const before = selection.parts.find(item => following.has(designMixPartKey(item)));
            const next = toggleDesignMixPart(selection.parts, pinned, before);
            if (next.length > selection.parts.length) gesture.added = designMixPartKey(pinned);
            setParts(next);
            if (openSelection) setMixOpen(true);
        }, selection)?.finally(() => {
            gesture.settled = true;
            while (gestures[0]?.settled) gestures.shift();
        });
    }

    async function previewMix() {
        setRefusal(undefined);
        setNotice(undefined);
        const selection = latestSelection.current;
        const isCurrent = () => latestSelection.current === selection && selection.parts === mixParts;
        try {
            await input.prepareMix?.(mixParts, results.candidates, {
                preview(view, back) {
                    const current = isCurrent();
                    setMixPreview(shown => {
                        if (!view) return shown?.view.onBack === back ? undefined : shown;
                        if (shown?.view.onBack === back
                            || (view.outcome === 'applied' && shown && sameMixParts(shown.composition, mixParts))
                            || (!shown && !view.outcome && current)) return { composition: mixParts, view };
                        return shown;
                    });
                },
                clearSelection: () => clearCurrentSelection(mixParts),
                notice(value, scope) {
                    if (!scope) setNotice(value);
                    else if (isCurrent() && value.action) {
                        const { action } = value;
                        setNotice({ ...value, isCurrent, action: { ...action, onPress() {
                            if (isCurrent()) action.onPress();
                        } } });
                    }
                },
                refuse: presentRefusal,
                readPinned,
                async refresh(candidate, revision) {
                    const original = candidate.original;
                    await refreshSelected(candidate.index, { saved: { revision, original,
                        ...(original ? { refinement: { revision, showing: 'refined' as const } } : {}) } });
                },
            });
        } catch (error) {
            presentRefusal(error);
        }

        function presentRefusal(error: unknown) {
            if (!sameMixParts(latestSelection.current.parts, mixParts)) return;
            const details = isPluginError(error) ? error.details : undefined;
            const source = isRecord(details) ? DesignPinnedFrameSchema.safeParse(details.source).data : undefined;
            const layerId = isRecord(details) && typeof details.nodeId === 'string' ? details.nodeId : undefined;
            const part = source && layerId ? mixParts.find(part =>
                designMixPartKey(part) === designMixPartKey({ ...part, layerId, source })) : undefined;
            const reason = errorMessage(error, say('plugins.design.ui.theMixPreviewCouldNot', 'The Mix preview could not be made.'));
            if (part) {
                setNotice(undefined);
                setRefusal({ part: part.name, reason, onRemove: () => removePart(part) });
            }
            else setNotice({ text: reason, tone: 'failed' });
        }
    }

    const rounds = improvement ? designImprovementRounds(improvement.view, improvement.name, roundLabels, roundWords,
        stop ? () => { void runControl(stop); } : undefined) : undefined;
    return <div className={inDetails ? 'dpc-pane' : undefined}>
        <DesignPanelCard inDetails={Boolean(inDetails)} title={improvement ? say('plugins.design.ui.keepImproving3', 'Keep improving {name}', { name: improvement.name }) : say('plugin.design.workflows.panel.title', 'Design panel')} variants={results.variants}
            density="B" focusVariantId={focus} partPresentation={input.feedbackPresentation}
            onFocusVariant={id => { setFocus(id); if (focusedStale) setStale(undefined); }}
            onOpenInDetails={openInDetails}
            onImplement={id => actOn(find(id), implement, true)}
            visitorTest={Boolean(visitorTest)} onBuildThese={onBuildThese} reach={reach} reachReason={visitorDraft?.visitorReach || reach !== (visitorTest?.reach ?? 'release') ? undefined : visitorTest?.reachReason} pagePlaces={tooManyForPage ? pagePlaces : undefined} onReach={onReach}
            onRefine={input.onRefine ? id => { void actOn(find(id), candidate => refine(candidate)); } : undefined}
            onFeedbackPart={input.onFeedbackPart && canPick ? (id, part, audience) => {
                actOnPart(find(id), part, (candidate, pinned) => input.onFeedbackPart?.(candidate, pinned, audience));
            } : undefined}
            onFeedback={input.feedbackPresentation && canPick ? id => { void actOn(find(id), ({ ref, frameId, opened }) => {
                setFeedbackOn({ ref: { serverId: ref.serverId, artifactId: ref.artifactId }, revision: ref.revision, frameId, title: opened.title,
                    work: designWorkWithEffectiveViewports(opened.work, opened.breakpointProjection), rasterMedia: opened.media, storageMode: opened.storageMode });
            }); } : undefined}
            onLockPart={input.onRefine && canPick ? (id, part, locked) => { actOnPart(find(id), part, (candidate, pinned) => refine(candidate, { part: pinned, locked })); } : undefined}
            onShowDrawn={input.onShowDrawn ? (id, drawn) => {
                void actOn(find(id), async candidate => {
                    const shown = await input.onShowDrawn?.(candidate, drawn);
                    if (shown) await refreshSelected(candidate.index, { saved: shown });
                });
            } : undefined}
            stale={focusedStale ? { onCancel: () => setStale(undefined), onRefineLatest() {
                void runControl(async () => {
                    const fresh = await refreshSelected(focusedStale.candidate.index);
                    if (!matchesRefineBasis(fresh?.ref, focusedStale.candidate.ref)) {
                        setStale(undefined);
                        return;
                    }
                    await focusedStale.run(opened => { void refreshSelected(focusedStale.candidate.index, {
                        saved: { revision: opened.revision, original: focusedStale.candidate.original, refinement: { revision: opened.revision, showing: 'refined' } },
                        opened,
                    }).catch(error => setFailure(errorMessage(error, say('plugins.design.ui.theLatestDesignCouldNot', 'The latest Design could not be opened.')))); });
                    setStale(undefined);
                });
            } } : undefined}
            mixParts={mixParts}
            mix={mixPreview?.view}
            rounds={rounds}
            round={improvement ? undefined : { number: current.round,
                ...(previousBoardItemId && input.onOpenPrevious ? { onOpenPrevious: () => { void runControl(async () => {
                    try { await input.onOpenPrevious!(previousBoardItemId); }
                    catch { throw new Error(say('plugins.design.ui.thePreviousExplorationCouldNot', 'The previous exploration could not be shown. It may no longer be on this Board.')); }
                }); } } : {}) }}
            explore={input.explore || input.onOpenSession ? { active: activeExplore, onOpen: () => { void runControl(() => explore([])); } } : undefined}
            tooLarge={tooLarge && input.explore ? { mixed: tooLarge.mixed, editBrief: tooLarge.value.previous.editBrief === true, onEdit: () => { void runControl(async () => {
                setNotice(undefined);
                finishExplore(await input.explore!.restore(tooLarge.value, tooLarge.note));
            }); } } : undefined}
            onRegenerate={regenerate ? () => { void runControl(regenerate); } : undefined}
            onRetry={retry ? id => { void runControl(() => retry(Number(id))); } : undefined}
            onOpenAgain={reopen ? id => reopen(Number(id)) : undefined}
            onRestoreTurn={onRestoreTurn && find(focus)?.refinement?.showing === 'refined' ? () => {
                const candidate = find(focus)!;
                void runControl(async () => {
                    const revision = await onRestoreTurn(candidate);
                    if (revision) await refreshSelected(candidate.index, { saved: { revision, original: candidate.original, refinement: { revision, showing: 'refined' } } });
                });
            } : undefined}
            onStop={stop && !improvement ? () => { void runControl(stop); } : undefined}
            onKeepImproving={!rounds || rounds.ended ? id => { void openImprovement(id); } : undefined}
            onSelectToMix={input.prepareMix && canPick && !mixOpen ? part => {
                if (part) togglePart(part, true);
                else void actOn(find(focus), () => {
                    setMixOpen(true);
                    return saveDraft({ selecting: true });
                });
            } : undefined}
            selecting={mixOpen && !mixPreview ? {
                onToggle: canPick ? togglePart : undefined,
                onRemove: removePart,
                onCancel: cancelSelection,
                onMix: () => { void previewMix(); },
                onExplore() {
                    void runControl(() => explore(mixParts.map(part => {
                        if (!part.source) throw new Error(say('plugins.design.ui.thisDesignPartIsUnavailable2', 'This Design part is unavailable.'));
                        const candidate = results.candidates.find(row => row.index + 1 === part.variantIndex);
                        return { ...part.source, nodeId: part.layerId, name: part.name, designName: candidate?.opened.title || say('plugin.design.name', 'Design') };
                    })));
                },
                refusal,
            } : undefined}
            notice={panelNotice(cardAction.failure, draftNotice ?? (notice?.isCurrent?.() === false ? undefined : notice), observationFailure?.reload ? observationFailure : focusedReviewFailure ?? observationFailure, reviewFailure)} />
        <DesignImproveSheetHost setup={improving} models={models} onClose={() => {
            setCardAction(current => current.improving === improving ? { ...current, improving: undefined } : current);
        }} />
        {input.feedbackPresentation && feedbackOn ? <DesignFeedbackSheet presentation={input.feedbackPresentation} sessionId={input.session.sessionId}
            subject={feedbackOn} waitForMarkupApproval={input.waitForMarkupApproval} waitForHandoffApproval={input.waitForHandoffApproval}
            executeAction={input.executeAction} signal={input.signal} onPosted={() => readComments(feedbackOn.ref, true)} onClose={() => setFeedbackOn(undefined)}
            {...(input.presentFailure ? { presentFailure: input.presentFailure } : {})} /> : null}
    </div>;
}

function mergeMixPartEdit(base: readonly DesignMixPart[], local: readonly DesignMixPart[], saved: readonly DesignMixPart[]) {
    const before = new Set(base.map(designMixPartKey));
    const after = new Set(local.map(designMixPartKey));
    const kept = saved.filter(part => {
        const key = designMixPartKey(part);
        return !before.has(key) || after.has(key);
    });
    const keptKeys = new Set(kept.map(designMixPartKey));
    // Keep the other view's order and insert new picks before the next surviving local pick.
    const insertBefore = new Map<string, DesignMixPart[]>();
    let added: DesignMixPart[] = [];
    for (const part of local) {
        const key = designMixPartKey(part);
        if (keptKeys.has(key)) {
            if (added.length) {
                insertBefore.set(key, added);
                added = [];
            }
        } else if (!before.has(key)) {
            added.push(part);
        }
    }
    return [...kept.flatMap(part => {
        const earlier = insertBefore.get(designMixPartKey(part));
        return earlier ? [...earlier, part] : [part];
    }), ...added];
}

function sameMixParts(left: readonly DesignMixPart[], right: readonly DesignMixPart[]) {
    return left === right || (left.length === right.length
        && left.every((part, index) => designMixPartKey(part) === designMixPartKey(right[index]!)));
}

/**
 * Show the relevant failure and its recovery in the card’s existing notice. The person's own refused press is the
 * newest thing to say, so it comes first. Keep an interrupted observation's recovery reachable after a saved result.
 */
function panelNotice(actionFailure: string | null, actionNotice: DesignPanelNotice | undefined, observation: { message: string; reload?: () => void } | undefined,
    reviewFailure: string | undefined): DesignPanelNotice | undefined {
    if (actionFailure) return { tone: 'failed', text: actionFailure };
    if (actionNotice && (!observation?.reload || actionNotice.tone !== 'done' || actionNotice.action)) return actionNotice;
    if (observation) return { tone: 'failed', text: observation.message,
        ...(observation.reload ? { action: { label: say('plugins.design.ui.loadAgain', 'Load again'), onPress: observation.reload } } : {}) };
    return reviewFailure ? { tone: 'failed', text: reviewFailure } : undefined;
}

export function mountDesignPanelWidget(input: MountInput): () => void {
    const { element, signal, session, launchInput } = input;
    if (signal.aborted) return () => {};
    const root = createRoot(element);
    const lifetime = new AbortController();
    const options = { signal: lifetime.signal };
    function dispose() {
        if (lifetime.signal.aborted) return;
        lifetime.abort();
        signal.removeEventListener('abort', dispose);
        root.unmount();
    }
    signal.addEventListener('abort', dispose, { once: true });
    const status = (message: string, failure = false) =>
        root.render(<DesignPanelCardStatus title={say('plugin.design.workflows.panel.title', 'Design panel')} tone={failure ? 'failed' : 'loading'} text={message} />);

    async function load() {
        const launch = isRecord(launchInput) ? launchInput : undefined;
        const id = WorkflowRunIdV1Schema.safeParse(launch?.panelRunId);
        if (!id.success || !isRecord(launch?.session) || launch.session.serverId !== session.serverId
            || launch.session.sessionId !== session.sessionId) {
            status(say('plugins.design.ui.thisDesignPanelDoesNot', 'This Design panel does not belong to this Session.'), true);
            return;
        }
        const runId = id.data;
        status(say('plugins.design.ui.loadingDesignPanel', 'Loading Design panel…'));
        const read = await readDesignPanelRun(input.executeAction, runId, session.sessionId, options);
        const { run } = read;
        const accepted = read.acceptedContext.inputs;
        const visitorTest = readDesignPanelVisitorTest(accepted);
        const previous = DesignPanelPreviousSchema.safeParse(accepted.previous).data;
        const current = { runId, round: previous ? previous.round + 1 : 1 };
        const mode = DesignExplorationModeSchema.safeParse(accepted.mode).data ?? DEFAULT_DESIGN_EXPLORATION_MODE;
        let tooLarge: PanelSizeRecovery | undefined;
        const engines = Array.isArray(accepted.engines) ? accepted.engines : [];
        const rows = new Map<number, PanelRow & RevisionRefresh>(engines.map((_engine, index) => [index, {
            index, variant: { id: String(index), index: index + 1, title: say('plugins.design.ui.variant3', 'Variant {value}', { value: index + 1 }), status: 'queued' },
        }]));
        const outcomes = new Map<number, PanelOutcome>();
        const previews = new Map<string, Promise<OpenedPreview>>();
        let pendingRun = run.finishedAt === null;
        let observationFailure: { message: string; reload?: () => void } | undefined;
        // Only a focused, ready row reads. Failed targets stay with that variant until retried.
        const reviewTargets = new Map<number, VariantReviewTarget>();
        let reviewFailure: { text: string; unreviewed: readonly number[] } | undefined;
        // Live notes come from successful publications. At settlement the Work's active threads replace that view.
        let improvePublished = new Map<string, JudgeNote[]>();
        // A Keep improving run (Plan G U10): its rounds come from the retained Workflow rows through the Panel owner's projection.
        const improvement = DesignPanelImproveInputSchema.safeParse(accepted.improve).data;
        const improveEngineLabels = improvement && DesignPanelImproveEngineLabelsSchema.safeParse(accepted.engineLabels).data;
        const initialRoundState = improvement ? await input.displayedRound?.readRun(improvement.ref, runId, options) : undefined;
        const details = input.inDetails;
        const pinnedRound = details?.round?.runId === runId && details.artifactId === improvement?.ref.artifactId
            ? details.round.round : undefined;
        let selectedRound = pinnedRound ?? initialRoundState?.selectedRound ?? 0;
        function selectRound(round: number) {
            if (!improvement || selectedRound === round) return;
            selectedRound = round;
            render();
            if (improveCandidates.has(round)) {
                void refreshImproved(round).catch(error => retainCard(errorMessage(error, say('plugins.design.ui.aSavedRoundCouldNot', 'A saved round could not be opened.'))));
            }
            void input.displayedRound?.writeRound(improvement.ref, runId, round, options);
        }
        let improveRounds = improvement && projectDesignImprovementFacts(improvement.revision, []);
        const improveDetails = new Map<string, {
            contentRevision: bigint;
            fact: ReturnType<typeof readDesignImprovementFact>;
            publication: JudgeThread | undefined;
        }>();
        const improveCandidates = new Map<number, { selection: DesignPanelCandidateSelection; preview: DesignPanelPreview }>();
        // Membership records the initial read attempt. Open again retries transient read failures.
        const improvePreviewAttempts = new Map<number, RevisionRefresh & { failure?: DesignImprovementPreviewFailure }>();
        const roundSaves = new Map<number, Promise<DesignPanelCandidateSelection>>();
        let lastRoundSave: Promise<ArtifactRevisionV1 | undefined> = Promise.resolve(undefined);
        let improveTerminal: Pick<DesignImprovementView, 'ended' | 'failure'> | undefined;
        const listEngines = designPanelEngineList(input.executeAction, { sessionId: session.sessionId }, lifetime.signal, {
            readSessionEngine: input.readSessionEngine, used: [...engines, accepted.judgeEngine],
        });
        function improveSetup(target: Parameters<typeof designImproveSetup>[0]['target']) {
            return designImproveSetup({ executeAction: input.executeAction, sessionId: session.sessionId, signal: lifetime.signal, target,
                ...(input.presentFailure ? { presentFailure: input.presentFailure } : {}),
                from: { previous: current } });
        }
        async function readDisplayed(ref: DesignPanelVariantRef, choice: Omit<DesignRevisionReadOptions, 'signal'> = {}): Promise<DisplayedDesignRevision> {
            return await input.readDisplayedRevision?.(ref, { ...options, ...choice }) ?? { revision: ref.revision };
        }
        async function readPreview(ref: DesignPanelVariantRef) {
            const key = designPanelVariantRevisionKey(ref);
            let pending = previews.get(key);
            if (!pending) {
                const reading = input.readCandidate(ref, options).then(opened => {
                    lifetime.signal.throwIfAborted();
                    return { opened, preview: candidatePreview(opened) };
                }).catch(error => {
                    if (previews.get(key) === reading) previews.delete(key);
                    throw error;
                });
                previews.set(key, reading);
                pending = reading;
            }
            return pending;
        }
        const startControl = createDesignPanelStartControl();
        async function start(value: JsonValue) {
            const result = await input.executeAction(DESIGN_ACTION_IDS.panelStart, value, options);
            if (isPluginActionApprovalRequestCreated(result)) throw new Error(say('plugins.design.ui.approveTheNewDesignPanel', 'Approve the new Design panel to start it.'));
        }
        async function retry(index: number) {
            const engine = engines[index];
            if (engine === undefined) return;
            const source = readDesignPanelAcceptedInput(accepted);
            if (typeof source.brief !== 'string') throw new Error(say('plugins.design.ui.theOriginalDesignPanelInputs', 'The original Design panel inputs are unavailable.'));
            const titles: string[] = [];
            for (const [index, row] of rows) {
                const outcome = outcomes.get(index);
                if (outcome?.status !== 'completed') continue;
                titles.push(row.selection ? row.variant.title : outcome.results.variant.hypothesis || row.variant.title);
            }
            const { directions, retryContext } = readDesignPanelGeneration(accepted);
            const idea = directions ? directions[index % directions.length] : engines.length > 1 ? designPanelDirection(mode, index) : undefined;
            const generation = {
                ...(idea ? { directions: [idea] } : {}),
                ...(titles.length ? { retryContext: `Designs already drawn: ${titles.join(', ')}.` }
                    : retryContext ? { retryContext } : {}),
            };
            await start({ runId: globalThis.crypto.randomUUID(), sessionId: session.sessionId, generation, engines: [engine], previous: current,
                judgeEngine: null, ...(source.note === undefined ? {} : { note: source.note }), ...(Array.isArray(source.keep) ? { keep: source.keep } : {}) });
        }
        async function readPinned(source: NonNullable<DesignMixPart['source']>) {
            const { opened } = await readPreview({ ...source.ref, revision: source.revision });
            return opened;
        }
        async function refreshSelected(index: number, { saved, opened, requireReadable }: CandidateRefresh = {}) {
            const old = rows.get(index);
            const outcome = outcomes.get(index);
            if (!input.readDisplayedRevision || !old?.selection || outcome?.status !== 'completed') return old?.selection;
            const selection = old.selection;
            const refresh = async (): Promise<DesignPanelCandidateSelection | undefined> => {
                const next = await (saved ?? readDisplayed(outcome.results.variant.variant, { requireReadable }));
                const latest = () => outcomes.get(index) === outcome ? rows.get(index) : undefined;
                if (latest() !== reading) return currentMatchingSelection(next, latest);
                if (matchesDisplayedRevision(selection, next)) return selection;
                if (opened) previews.set(designPanelVariantRevisionKey({ ...selection.ref, revision: next.revision }),
                    Promise.resolve({ opened, preview: candidatePreview(opened) }));
                const row = await openCandidate(outcome, session.serverId, lifetime.signal, readPreview, async () => next, input.presentFailure);
                if (latest() !== reading) return currentMatchingSelection(next, latest);
                rows.set(row.index, row);
                render();
                return row.selection;
            };
            const pending = refresh().finally(() => { delete reading.refresh; });
            const reading: PanelRow & RevisionRefresh = { ...old, refresh: pending };
            rows.set(index, reading);
            return pending;
        }
        async function stop() {
            const { run: active } = await readDesignPanelRun(input.executeAction, runId, session.sessionId, options);
            if (!active.availability.cancel) return;
            const result = await input.executeAction('workflow.run.cancel', { runId, expectedRevision: active.revision }, options);
            if (isPluginActionApprovalRequestCreated(result)) throw new Error(say('plugins.design.ui.approveTheRequestToStop', 'Approve the request to stop drawing.'));
        }
        async function refreshImproved(index: number, { saved, opened, requireReadable }: CandidateRefresh = {}) {
            const round = improveRounds?.rounds.find(row => row.round === index);
            if (!improvement || (round?.status !== 'saved' && round?.status !== 'rejected')) return;
            const old = improveCandidates.get(index)?.selection;
            const identity = { runId, round: index };
            const original = round.status === 'saved' ? round.revision : old?.original;
            const basis = round.status === 'saved' ? round.revision : round.baseRevision;
            const current = () => !lifetime.signal.aborted && improvePreviewAttempts.get(index) === reading;
            const latest = () => lifetime.signal.aborted ? undefined : {
                refresh: improvePreviewAttempts.get(index)?.refresh,
                selection: improveCandidates.get(index)?.selection,
            };
            const refresh = async (): Promise<DesignPanelCandidateSelection | undefined> => {
                const next = await (saved ?? readDisplayed({ ...improvement.ref, revision: original ?? basis },
                    { round: identity, requireReadable }));
                if (!current()) return currentMatchingSelection(next, latest);
                if (old && matchesDisplayedRevision(old, next)) return old;
                const ref = { ...improvement.ref, revision: next.revision };
                if (opened) previews.set(designPanelVariantRevisionKey(ref), Promise.resolve({ opened, preview: candidatePreview(opened) }));
                const retainedOriginal = next.original ?? original;
                let read: OpenedPreview;
                try {
                    read = await readPreview(ref);
                } catch (error) {
                    if (!current()) return currentMatchingSelection(next, latest);
                    if (!isPluginError(error) || error.code !== 'artifact_revision_unavailable') throw error;
                    improveCandidates.delete(index);
                    reading.failure = {
                        kind: 'history-unavailable',
                        showDraft: round.status === 'rejected' && !retainedOriginal && sameDesignRevision(ref.revision, basis),
                    };
                    render();
                    return;
                }
                if (!current()) return currentMatchingSelection(next, latest);
                const frameId = improvement.frameId;
                const frame = read.opened.work.frames[frameId];
                if (!frame) throw new Error(say('plugins.design.ui.theSavedDesignFrameIs', 'The saved Design frame is unavailable.'));
                const retainedDraft = round.status === 'rejected' && !retainedOriginal
                    ? { round: index, baseFrameRevision: frame.frameRevision } : undefined;
                if (retainedDraft && round.status === 'rejected') {
                    const frozen = { ...read.opened, work: round.draft, canEdit: false };
                    read = { opened: frozen, preview: candidatePreview(frozen) };
                }
                const selection: DesignPanelCandidateSelection = {
                    index, ref, frameId, opened: read.opened, round: identity, original: retainedOriginal, retainedDraft, refinement: next.refinement,
                };
                improveCandidates.set(index, { selection, preview: read.preview });
                reading.failure = undefined;
                render();
                return selection;
            };
            const pending = refresh().finally(() => { delete reading.refresh; });
            const reading: RevisionRefresh & { failure?: DesignImprovementPreviewFailure } = {
                failure: improvePreviewAttempts.get(index)?.failure, refresh: pending,
            };
            improvePreviewAttempts.set(index, reading);
            return pending;
        }
        async function settleImproved(candidate: DesignPanelCandidateSelection, report: ReportDisplayedDesignChoiceFailure) {
            const fresh = await refreshImproved(candidate.index, { requireReadable: true });
            if (!fresh) throw new Error(say('plugins.design.ui.thisRoundHasNothingSaved', 'This round has nothing saved to go on from.'));
            if (!fresh.retainedDraft) return fresh;
            const pending = roundSaves.get(candidate.index);
            if (pending) return pending;
            const projected = improveRounds;
            const round = projected?.rounds.find(row => row.round === candidate.index);
            if (!improvement || !projected || round?.status !== 'rejected') throw new Error(say('plugins.design.ui.thisRoundHasNoDraft', 'This round has no draft to save.'));
            const after = lastRoundSave;
            const saving = after.then(previouslySaved => {
                let basis = projected.saveRevision;
                const includePromotion = (revision: ArtifactRevisionV1 | undefined) => {
                    if (revision && (revision.bodyVersion > basis.bodyVersion
                        || (revision.bodyVersion === basis.bodyVersion && revision.headerVersion > basis.headerVersion))) {
                        basis = revision;
                    }
                };
                // A rejected round's saved original records its promotion. A newer manual edit still conflicts.
                includePromotion(previouslySaved);
                for (const prior of projected.rounds) {
                    if (prior.status === 'rejected') {
                        includePromotion(initialRoundState?.displayed(prior.round, prior.baseRevision).original);
                    }
                }
                return saveDesignImprovementRound(input.executeAction, improvement, round, basis, fresh.opened.title, lifetime.signal);
            });
            lastRoundSave = saving.catch(() => after);
            const settling = saving.then(async revision => {
                const displayed = input.displayedRound;
                if (displayed) await writeDisplayedDesignChoice(
                    () => displayed.write(fresh.ref, revision, { ...options, round: fresh.round }, 'drawn', revision),
                    report,
                );
                const settled = await refreshImproved(candidate.index, { saved: { revision, original: revision } });
                if (!settled) throw new Error(say('plugins.design.ui.theSavedDesignFrameIs', 'The saved Design frame is unavailable.'));
                return settled;
            }).finally(() => roundSaves.delete(candidate.index));
            roundSaves.set(candidate.index, settling);
            return settling;
        }
        function openImprovementPreview(round: number, saved?: DisplayedDesignRevision) {
            const opening = refreshImproved(round, { saved });
            const reading = improvePreviewAttempts.get(round);
            void opening.catch(error => {
                if (lifetime.signal.aborted || !reading || improvePreviewAttempts.get(round) !== reading) return;
                reading.failure = {
                    kind: 'retryable',
                    message: errorMessage(error, say('plugins.design.ui.aSavedRoundCouldNot', 'A saved round could not be opened.')),
                };
                render();
            });
        }
        function renderImprovement(improve: NonNullable<typeof improvement>, { bestRevision, lastStartedRound, rounds, failure, pause }: NonNullable<typeof improveRounds>) {
            for (const round of rounds) {
                if ((round.status !== 'saved' && round.status !== 'rejected') || improvePreviewAttempts.has(round.round)) continue;
                const basis = round.status === 'saved' ? round.revision : round.baseRevision;
                openImprovementPreview(round.round, initialRoundState?.displayed(round.round, basis));
            }
            const asDrawn = improveCandidates.get(0)?.selection.opened;
            const name = asDrawn?.work.nodes[improve.frameId]?.title || asDrawn?.title || say('plugin.design.name', 'Design');
            const view: DesignImprovementView = { improve, bestRevision, lastStartedRound, rounds, published: improvePublished,
                ended: improveTerminal?.ended, failure: failure ?? improveTerminal?.failure, pause };
            root.render(<PanelResults input={input} signal={lifetime.signal} visitorTest={visitorTest}
                improvement={{ view, candidates: improveCandidates, focus: selectedRound, select: selectRound, name,
                    previewFailure: round => improvePreviewAttempts.get(round)?.failure, engines: { improve: engines[0], judge: accepted.judgeEngine, labels: improveEngineLabels },
                    settle: settleImproved, refreshReview: refreshImprovementReview }}
                refreshSelected={refreshImproved} readPinned={readPinned} reopen={reopen}
                readFocusedReview={readFocusedReview} refreshFocusedReview={refreshFocusedReview} reviewTargetFor={reviewTargetFor}
                current={current} mode={mode} observationFailure={observationFailure}
                stop={pendingRun && run.availability.cancel ? stop : undefined}
                listEngines={listEngines}
                improveSetup={(candidate, report) => improveSetup({ ref: improve.ref,
                    revision: async () => (await settleImproved(candidate, report)).ref.revision,
                    frameId: improve.frameId, name, ...(candidate.index === 0 ? {} : { drewWith: engines[0] }) })} />);
        }
        function render() {
            if (lifetime.signal.aborted) return;
            if (improvement && improveRounds) return renderImprovement(improvement, improveRounds);
            if (rows.size === 0) return;
            const missed = reviewFailure?.unreviewed.map(index => rows.get(index)?.variant.title
                || say('plugins.design.ui.variant3', 'Variant {value}', { value: index + 1 }));
            const reviewNotice = missed?.length
                ? say('plugins.design.ui.designsNotReviewed', 'Not reviewed: {designs}.', { designs: missed.join(', ') })
                : reviewFailure?.text;
            root.render(<PanelResults input={input} signal={lifetime.signal} visitorTest={visitorTest} rows={[...rows.values()].sort((a, b) => a.index - b.index)}
                readFocusedReview={readFocusedReview} refreshFocusedReview={refreshFocusedReview} reviewTargetFor={reviewTargetFor} reviewFailure={reviewNotice}
                current={current} mode={mode}
                previousBoardItemId={typeof accepted.previousBoardItemId === 'string' ? accepted.previousBoardItemId : undefined}
                tooLarge={tooLarge} refreshSelected={refreshSelected} readPinned={readPinned}
                stop={pendingRun && run.availability.cancel ? stop : undefined} observationFailure={observationFailure}
                retry={engines.length ? index => startControl(index, () => retry(index)) : undefined} reopen={reopen}
                listEngines={listEngines}
                improveSetup={candidate => improveSetup({ ref: { serverId: candidate.ref.serverId, artifactId: candidate.ref.artifactId },
                    revision: async () => {
                        const fresh = await refreshSelected(candidate.index, { requireReadable: true });
                        if (!fresh) throw new Error(say('plugins.design.ui.thisDesignChangedSinceYou', 'This design changed since you reviewed it'));
                        return fresh.ref.revision;
                    },
                    frameId: candidate.frameId, name: candidate.opened.title || `Variant ${candidate.index + 1}`,
                    ...(engines[candidate.index] === undefined ? {} : { drewWith: engines[candidate.index] }) })}
                regenerate={() => startControl('regenerate', () => start(designPanelRegenerationInput(accepted, session.sessionId)))} />);
        }
        async function recoverCandidate(original: DesignPanelVariantRef, displayed: DisplayedDesignRevision) {
            if (!sameDesignRevision(original.revision, displayed.revision)) {
                try {
                    return await readPreview(original);
                } catch (error) {
                    if (!isPluginError(error) || error.code !== 'artifact_revision_unavailable') throw error;
                }
            }
            const opened = await input.readCandidate(original, { ...options, latest: true });
            return { opened, preview: candidatePreview(opened) };
        }
        async function open(outcome: PanelOutcome, displayed?: DisplayedDesignRevision, retryRow?: PanelRow) {
            const isCurrent = () => !lifetime.signal.aborted && outcomes.get(outcome.index) === outcome
                && (!retryRow || rows.get(outcome.index) === retryRow);
            try {
                const unavailable = rows.get(outcome.index)?.unavailableRevision;
                const recover = displayed && unavailable && sameDesignRevision(displayed.revision, unavailable)
                    ? recoverCandidate : undefined;
                const row = await openCandidate(outcome, session.serverId, lifetime.signal, readPreview,
                    displayed ? async () => displayed : readDisplayed, input.presentFailure, recover);
                if (!isCurrent()) return;
                const selection = row.selection;
                if (displayed && selection && !sameDesignRevision(displayed.revision, selection.ref.revision)) {
                    const { ref } = selection;
                    if (selection.original) await input.displayedRound?.clear(ref, options);
                    else await input.displayedRound?.write(ref, ref.revision, options, null);
                    if (!isCurrent()) return;
                }
                rows.set(row.index, row);
                render();
            } catch (error) {
                if (isCurrent()) retainCard(errorMessage(error, say('plugins.design.ui.theSavedDesignCouldNot', 'The saved Design could not be opened.')));
            }
        }
        function reopen(index: number) {
            if (improvement) {
                if (improvePreviewAttempts.get(index)?.failure?.kind === 'retryable') openImprovementPreview(index);
                return;
            }
            const outcome = outcomes.get(index);
            const row = rows.get(index);
            if (outcome?.status !== 'completed' || !row || row.reopening) return;
            row.reopening = readDisplayed(outcome.results.variant.variant).then(displayed => {
                if (rows.get(index) === row && outcomes.get(index) === outcome) return open(outcome, displayed, row);
            }).catch(error => {
                if (rows.get(index) === row && outcomes.get(index) === outcome) {
                    retainCard(errorMessage(error, say('plugins.design.ui.theSavedDesignCouldNot', 'The saved Design could not be opened.')));
                }
            }).finally(() => { delete row.reopening; });
        }
        async function observe(outcome: PanelOutcome) {
            const old = outcomes.get(outcome.index);
            if (old?.status === 'completed' && outcome.status === 'completed'
                && designPanelVariantRevisionKey(old.results.variant.variant) === designPanelVariantRevisionKey(outcome.results.variant.variant)) return;
            if (old?.status === 'failed' && outcome.status === 'failed' && old.reason === outcome.reason) return;
            outcomes.set(outcome.index, outcome);
            return open(outcome);
        }
        function ingestImprovement(result: unknown, improve: NonNullable<typeof improvement>) {
            const page = WorkflowInvocationListResultV1Schema.safeParse(result);
            if (!page.success) return false;
            let changed = false;
            for (const detail of page.data.invocationDetails ?? []) {
                const { index, progress } = detail;
                const known = improveDetails.get(index.id);
                if (index.runId !== runId) continue;
                const contentRevision = BigInt(index.contentRevision);
                const newer = !known || known.contentRevision < contentRevision;
                if (!newer) continue;
                const fact = readDesignImprovementFact(runId, detail);
                let publication: JudgeThread | undefined;
                if (index.lifecycle === 'completed' && progress.invocationPath.blockId === designPanelPublishJudgeNoteBlockId) {
                    const written = DiscussionCreateResultV1Schema.safeParse(progress.result);
                    const anchor = written.data?.discussion.anchor;
                    if (written.success && anchor?.kind === 'canvas' && anchor.canvas.ref.serverId === improve.ref.serverId
                        && anchor.canvas.ref.artifactId === improve.ref.artifactId) {
                        publication = { canvas: anchor.canvas, first: written.data.firstMessage };
                    }
                }
                improveDetails.set(index.id, { contentRevision, fact, publication });
                changed ||= Boolean(fact || publication || known?.fact || known?.publication);
            }
            if (!changed) return false;
            const facts = [...improveDetails.values()];
            improveRounds = projectDesignImprovementFacts(improve.revision, facts.map(row => row.fact));
            improvePublished = groupJudgeNotes(facts.flatMap(row => row.publication ? [row.publication] : []));
            return true;
        }

        /** Why each design stopped, once the host has put its code in words. */
        const stopWords = new Map<string, string>();
        /** Why a stopped design stopped. A code's words arrive a moment later and then replace the plain sentence. */
        function readStop(index: number, reason: Readonly<{ code: string; message?: string }> | undefined) {
            const plain = say('plugins.design.ui.theVariantCouldNotBe', 'The variant could not be drawn.');
            if (!reason) return plain;
            const known = readableDesignMessage(reason.message) ?? stopWords.get(reason.code);
            if (known) return known;
            void designFailureWords(reason, input.presentFailure, lifetime.signal).then(words => {
                const row = rows.get(index);
                if (!words || lifetime.signal.aborted) return;
                stopWords.set(reason.code, words);
                if (outcomes.has(index) || row?.stopReason !== reason.code || row.variant.status !== 'building' || row.variant.error !== plain) return;
                rows.set(index, { ...row, variant: { ...row.variant, error: words } });
                render();
            });
            return plain;
        }

        async function receive(result: unknown, reviewSummaryBlockId?: string) {
            if (lifetime.signal.aborted) return;
            const page = WorkflowInvocationListResultV1Schema.safeParse(result);
            if (!page.success) return;
            const openings: Promise<void>[] = [];
            let changed = false;
            // The latest step each variant reached: a card can open after its design was drawn.
            const reached = new Map<number, Pick<PanelRow['variant'], 'status' | 'awaitingApproval' | 'error'> & Pick<PanelRow, 'stopReason'>>();
            for (const { index: record, progress } of page.data.invocationDetails ?? []) {
                if (record.runId !== runId) continue;
                const { blockId, scope: [iteration] } = progress.invocationPath;
                if (!iteration && blockId === reviewSummaryBlockId && record.lifecycle === 'completed') {
                    const summary = DesignPanelSummarySchema.safeParse(progress.result);
                    if (summary.success) {
                        prepareReviews(summary.data);
                        changed = true;
                    }
                }
                if (iteration?.kind !== 'iteration' || iteration.blockId !== 'variants') continue;
                const { index } = iteration;
                if (blockId === 'variant' && record.lifecycle === 'completed') {
                    const variant = DesignPanelCandidateSchema.safeParse(progress.result);
                    if (variant.success) openings.push(observe({ index, status: 'completed', results: { variant: variant.data } }));
                } else if ((blockId === 'draft' || blockId === 'variant')
                    && ['admitting', 'running', 'waiting_for_approval', 'completed'].includes(record.lifecycle)) {
                    reached.set(index, { status: 'building',
                        awaitingApproval: record.lifecycle === 'waiting_for_approval' ? blockId === 'draft' ? 'start' : 'save' : undefined });
                } else if ((blockId === 'draft' || blockId === 'variant') && record.lifecycle === 'failed' && !outcomes.has(index)) {
                    openings.push(observe({ index, status: 'failed', reason: progress.reason?.message ?? progress.reason?.code ?? say('plugins.design.ui.theVariantCouldNotBe', 'The variant could not be drawn.') }));
                } else if ((blockId === 'draft' || blockId === 'variant') && ['needs_attention', 'outcome_uncertain'].includes(record.lifecycle)) {
                    // The Run still waits for the person: the design has stopped, and goes on if they resume that step.
                    reached.set(index, { status: 'building', stopReason: progress.reason?.code, error: readStop(index, progress.reason) });
                }
            }
            for (const [index, { status, awaitingApproval, error, stopReason }] of reached) {
                const row = rows.get(index);
                if (outcomes.has(index) || !row || row.variant.status === status
                    && row.variant.awaitingApproval === awaitingApproval && row.variant.error === error && row.stopReason === stopReason) continue;
                rows.set(index, { ...row, stopReason, variant: { ...row.variant, status, awaitingApproval, error } });
                changed = true;
            }
            if (changed) render();
            await Promise.all(openings);
        }

        function retainCard(message: string, reload?: () => void) {
            if (lifetime.signal.aborted) return;
            observationFailure = { message, reload };
            if (rows.size || improvement) render();
            else status(message, true);
        }

        function retryObservation(error: unknown) {
            retainCard(`${errorMessage(error, say('plugins.design.ui.followingThisDesignPanelWas', 'Following this Design panel was interrupted.'))} ${say('plugins.design.ui.theRunMayStillBe', 'The run may still be drawing.')}`, () => {
                void follow().catch(retryObservation);
            });
        }

        async function follow() {
            observationFailure = undefined;
            render();
            const settled = new AbortController();
            const watchSignal = AbortSignal.any([lifetime.signal, settled.signal]);
            const { observeInvocations } = input;
            const interrupted = observeInvocations && new Promise<never>((_resolve, reject) => {
                void observeInvocations(runId, result => {
                    if (watchSignal.aborted) return;
                    if (improvement) {
                        if (ingestImprovement(result, improvement)) render();
                    } else {
                        void receive(result);
                    }
                }, { signal: watchSignal, onInterrupted: reject }).then(subscription => {
                    if (watchSignal.aborted) subscription.dispose();
                    else watchSignal.addEventListener('abort', () => subscription.dispose(), { once: true });
                }).catch(reject);
            });
            let observation: { run: WorkflowRunSummaryV1; result?: unknown };
            try {
                const wait = input.executeAction('workflow.run.wait', { runId, conditions: ['terminal'] }, { signal: watchSignal });
                const waited = await (interrupted ? Promise.race([wait, interrupted]) : wait);
                lifetime.signal.throwIfAborted();
                if (isPluginActionApprovalRequestCreated(waited)) throw new Error(say('plugins.design.ui.followingThisDesignPanelRequires', 'Following this Design panel requires approval.'));
                const observed = WorkflowRunWaitResultV1Schema.safeParse(waited);
                if (!observed.success) throw new Error(say('plugins.design.ui.theWorkflowResultCouldNot', 'The Workflow result could not be read.'));
                if (!exactRun(session.sessionId, runId, observed.data.run)) throw new Error(say('plugins.design.ui.theWorkflowObservationDoesNot', 'The Workflow observation does not belong to this Design panel.'));
                if (observed.data.observation !== 'terminal') {
                    throw new Error(observed.data.run.errorCode ?? say('plugins.design.ui.aFinishedDesignPanelResult', 'A finished Design panel result is unavailable.'));
                }
                observation = observed.data;
            } finally { settled.abort(); }
            await settle(observation);
        }
        function restoreAcceptedParts(mixed: boolean) {
            const request = accepted.request;
            if (!isRecord(request) || !Array.isArray(request.references) || !Array.isArray(request.partLines)
                || typeof request.brief !== 'string') return;
            let index = 0;
            const parts = request.references.flatMap(reference => {
                if (!isRecord(reference) || !Array.isArray(reference.nodeIds)) return [];
                const { nodeIds, ...address } = reference;
                return nodeIds.map(nodeId => {
                    const line = request.partLines as unknown[];
                    const part = line[index++];
                    return { ...address, nodeId, name: isRecord(part) ? part.name : undefined,
                        designName: isRecord(part) ? part.designName : undefined };
                });
            });
            const editBrief = parts.length === 0;
            const restored = DesignExploreAttachmentValueSchema.safeParse({
                intent: 'explore', mode, previous: { ...(previous ?? current), recoveryRunId: runId, ...(editBrief ? { editBrief } : {}) }, parts,
            });
            if (restored.success) {
                const note = typeof accepted.note === 'string' ? accepted.note : '';
                tooLarge = { value: restored.data, mixed, note: editBrief ? [request.brief, note].filter(Boolean).join('\n\n') : note };
            }
        }
        async function readReview(
            ref: JudgeThread['canvas']['ref'],
            onRead: (notes: Map<string, JudgeNote[]>, warning?: string) => void,
            onFailure: (message: string) => void,
        ) {
            const signal = lifetime.signal;
            const describe = (error: unknown) => failureText(error,
                say('plugins.design.ui.theDesignReviewCouldNot', 'The design review could not be read.'), input.presentFailure, signal);
            try {
                const { notes, incomplete } = await readJudgeNotes(input.executeAction, runId, ref, signal);
                if (signal.aborted) return;
                const warning = incomplete ? await describe(new PluginError({ code: 'discussion_content_unavailable' })) : undefined;
                if (!signal.aborted) onRead(notes, warning);
            } catch (error) {
                if (signal.aborted) return;
                const text = await describe(error);
                if (!signal.aborted) onFailure(text);
            }
        }
        function readImprovementReview(ref: JudgeThread['canvas']['ref'], onRead: (notes: Map<string, JudgeNote[]>) => void) {
            const fail = (text: string) => retainCard(text, retry);
            const load = () => {
                readingImprovementReview = true;
                void readReview(ref, (notes, warning) => {
                    onRead(notes);
                    if (warning !== undefined) fail(warning);
                }, fail).finally(() => { readingImprovementReview = false; });
            };
            const retry = () => {
                if (lifetime.signal.aborted || observationFailure?.reload !== retry) return;
                observationFailure = undefined;
                render();
                load();
            };
            load();
        }
        let readingImprovementReview = false;
        function refreshImprovementReview() {
            if (pendingRun || !improvement || lifetime.signal.aborted || observationFailure?.reload || readingImprovementReview
                || !improveRounds?.rounds.some(round => round.status === 'saved' && round.review)) return;
            readImprovementReview(improvement.ref, notes => {
                improvePublished = notes;
                render();
            });
        }
        function prepareReviews(summary: z.infer<typeof DesignPanelSummarySchema>) {
            const critique = summary.critique;
            // A review that did not run says why, in the host's words for its cause.
            if (critique?.status === 'failed') {
                void designFailureWords({ code: critique.reason }, input.presentFailure, lifetime.signal)
                    .then((text = say('plugins.design.ui.theDesignReviewCouldNotRun', 'The design review could not run.')) => {
                        if (lifetime.signal.aborted) return;
                        reviewFailure = { text, unreviewed: critique.unreviewed ?? [] };
                        render();
                    });
            }
            for (const { variant: judged, basis } of critique?.reviews ?? []) {
                const outcome = summary.variants.find(row => row.status === 'completed'
                    && designPanelVariantRevisionKey(row.results.variant.variant) === designPanelVariantRevisionKey(judged));
                if (outcome) reviewTargets.set(outcome.index, { variant: judged, basis, state: 'unread' });
            }
        }
        function reviewTargetFor(row: Pick<PanelRow, 'index' | 'selection'>) {
            const target = reviewTargets.get(row.index);
            return target && row.selection && designPanelVariantRevisionKey(target.variant) === designPanelVariantRevisionKey(row.selection.ref)
                ? target : undefined;
        }
        function refreshFocusedReview(index: number | undefined) {
            for (const [reviewIndex, target] of reviewTargets) {
                if (target.state === 'ready' || target.state === 'reading') {
                    reviewTargets.set(reviewIndex, { ...target, state: 'unread' });
                }
            }
            if (index !== undefined) readFocusedReview(index);
        }
        function readFocusedReview(index: number, expectedState: 'unread' | 'failed' = 'unread') {
            const row = rows.get(index);
            const target = row && reviewTargetFor(row);
            if (!target || target.state !== expectedState || lifetime.signal.aborted) return;
            const { variant, basis } = target;
            const reading: VariantReviewTarget = { ...target, state: 'reading' };
            reviewTargets.set(index, reading);
            if (expectedState === 'failed') render();
            void readReview(variant, (grouped, warning) => {
                if (reviewTargets.get(index) !== reading) return;
                const notes = grouped.get(designPanelVariantRevisionKey(variant)) ?? [];
                const review = warning && !notes.length ? undefined : { basis, notes };
                reviewTargets.set(index, warning === undefined ? { variant, basis, state: 'ready', review }
                    : { variant, basis, state: 'failed', message: warning, review });
                render();
            }, message => {
                if (reviewTargets.get(index) !== reading) return;
                reviewTargets.set(index, { ...reading, state: 'failed', message });
                render();
            });
        }
        async function settle(observation: { run: WorkflowRunSummaryV1; result?: unknown }) {
            pendingRun = false;
            const summary = DesignPanelSummarySchema.safeParse(observation.result);
            if (improvement) {
                const { state, errorCode } = observation.run;
                const ended = state === 'cancelled' ? 'cancelled' : state === 'succeeded' ? 'completed' : 'failed';
                improveTerminal = { ended, ...(ended === 'failed' && errorCode ? { failure: { code: errorCode } } : {}) };
            }
            let historyFailure: { message: string; reload: () => void } | undefined;
            if (input.readInvocations && (improvement || !summary.success)) {
                const fallback = improvement
                    ? say('plugins.design.ui.theRoundsCouldNotBe', 'The rounds could not be read.')
                    : say('plugins.design.ui.theSavedDesignVariantsCould', 'The saved Design variants could not be read.');
                try {
                    const result = await input.readInvocations(runId, options);
                    lifetime.signal.throwIfAborted();
                    if (improvement) ingestImprovement(result, improvement);
                    else await receive(result, DESIGN_PANEL_WORKFLOW.definition.finalOutput?.producer.blockId);
                } catch (error) {
                    const message = errorMessage(error, fallback);
                    const reload = () => {
                        if (lifetime.signal.aborted || observationFailure?.reload !== reload) return;
                        retainCard(message);
                        void settle(observation);
                    };
                    historyFailure = { message, reload };
                }
                observationFailure = undefined;
            }
            if (!improvement && !summary.success && observation.run.errorCode === 'workflow_input_too_large'
                && ![...outcomes.values()].some(outcome => outcome.status === 'completed')) {
                restoreAcceptedParts(false);
            }
            if (historyFailure) {
                retainCard(historyFailure.message, historyFailure.reload);
                return;
            }
            if (improvement) {
                render();
                refreshImprovementReview();
                return;
            }
            if (!summary.success) {
                const reason = observation.run.errorCode ?? (observation.run.state === 'cancelled'
                    ? say('plugins.design.ui.drawingStopped', 'Drawing stopped.') : say('plugins.design.ui.noDesignPanelResultIs', 'No Design panel result is available.'));
                const unsettled = [...rows.keys()].filter(index => !outcomes.has(index));
                await Promise.all(unsettled.map(index => observe({ index, status: 'failed', reason })));
                // Each variant the run left undrawn already says why; the card repeats it only when none can.
                if (observationFailure || unsettled.length) render();
                else void designFailureWords({ code: reason }, input.presentFailure, lifetime.signal)
                    .then(text => retainCard(text ?? say('plugins.design.ui.noDesignPanelResultIs', 'No Design panel result is available.')));
                return;
            }
            if (summary.data.variants.length === 0) {
                retainCard(say('plugins.design.ui.noDesignVariantsWereDrawn', 'No Design variants were drawn.'));
                return;
            }
            prepareReviews(summary.data);
            const variants = summary.data.variants;
            const oversized = variants.filter(row => row.status === 'failed' && row.reason === 'workflow_input_too_large').length;
            if (oversized && variants.every(row => row.status === 'failed')) {
                restoreAcceptedParts(oversized !== variants.length);
            }
            render();
            await Promise.all(summary.data.variants.map(observe));
        }
        if (pendingRun) {
            if (improvement) render();
            else status(say('plugins.design.ui.drawingDesignVariants', 'Drawing Design variants…'));
            await follow().catch(retryObservation);
        } else await settle(read);
    }
    void load().catch(error => {
        if (lifetime.signal.aborted) return;
        if (input.inDetails) input.inDetails.onDone(error);
        else status(errorMessage(error, say('plugins.design.ui.theDesignPanelCouldNotBe', 'The Design panel could not be opened.')), true);
    });
    return dispose;
}
