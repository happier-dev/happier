import { useEffect, useState } from 'react';

import { isRecord, type JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { ArtifactRevisionV1Schema, type ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import type { z } from 'zod';

import { resolveDesignRenderScene } from '../render/resolveDesignRenderScene.js';
import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import { designImprovementMediaSource, designPanelVariantRevisionKey, type DesignPanelImproveInputSchema, type projectDesignImprovementRounds } from '../workflows/designPanelResults.js';
import type { DesignStudioVisitorImprovement } from './designStudioRoutes.js';
import { DesignStylesheet } from './DesignStylesheet.js';
import { designFailureWords, failureText, readableDesignMessage, type PresentDesignFailure } from './designMessages.js';
import { sameDesignRevision } from './designDisplayedRevision.js';
import { designWorkWithEffectiveViewports } from './editor/designWorkProjection.js';
import { type DesignPanelPreview, type DesignPanelReview, type DesignPanelRounds, type DesignPanelVariant } from './designPanelCard.js';
import { designPanelEngines, designPanelEnginesRequest, withDesignPanelEngine } from './designWorkIntents.js';
import { DESIGN_LIBRARY_CSS } from './editor/DesignLibrary.js';
import { DESIGN_EDITOR_CSS } from './editor/designEditorCss.js';
import {
    DESIGN_WORK_CONTROLS_CSS, DesignImproveSheet, type DesignImproveSetup, type DesignPanelModels,
} from './editor/DesignWorkControls.js';
import { designRoundTitle, say, sayCount, inSentence } from './designText.js';

type Execute = (actionId: string, input: JsonValue, options: { signal: AbortSignal }) => Promise<unknown>;
type ImproveInput = z.infer<typeof DesignPanelImproveInputSchema>;
export type DesignImprovementRound = ReturnType<typeof projectDesignImprovementRounds>['rounds'][number];

/** What one design goes on from: the exact Work revision and frame a new Keep improving run redraws. */
export type DesignImproveTarget = Readonly<{
    ref: ImproveInput['ref'];
    /** The revision to go on from, settled only when the person starts: a rejected round is saved then, not before. */
    revision(): Promise<ArtifactRevisionV1>;
    frameId: string;
    name: string;
    /** The engine that drew it, as the Panel run accepted it. */
    drewWith?: unknown;
}>;

/** Reads what the Session runs on: its Agent with the model and connection chosen for it. */
export type ReadDesignSessionEngine = (signal: AbortSignal) => Promise<unknown>;

/**
 * The models every Panel sheet offers, through one options read: the enabled Agents, the Session's own model and the
 * models a Run already used.
 */
export function designPanelEngineList(executeAction: Execute, placement: Parameters<typeof designPanelEnginesRequest>[0], signal: AbortSignal,
    known: Readonly<{ readSessionEngine?: ReadDesignSessionEngine; used?: readonly unknown[] }> = {}) {
    return async (listSignal: AbortSignal) => {
        const request = designPanelEnginesRequest(placement);
        const reading = AbortSignal.any([signal, listSignal]);
        const [options, sessionEngine] = await Promise.all([
            executeAction(request.actionId, request.input, { signal: reading }),
            // The Agents still list when the Session's own model can't be read.
            known.readSessionEngine?.(reading).catch(() => undefined),
        ]);
        const rows = (known.used ?? []).reduce<ReturnType<typeof designPanelEngines>>((listed, engine) => withDesignPanelEngine(listed, engine), designPanelEngines(options));
        return withDesignPanelEngine(rows, sessionEngine, true);
    };
}

/**
 * Keep improving starts one `panel/start` with `improve` (Plan G U10): one engine redraws, the Judge engine reviews, and
 * the Panel owner validates the rest. The brief carries on from the run the design came from.
 */
export function designImproveSetup(args: Readonly<{
    executeAction: Execute;
    sessionId: string;
    signal: AbortSignal;
    presentFailure?: PresentDesignFailure;
    target: DesignImproveTarget;
    /** Another round of a visitor test: its own frame is improved as it was drawn and goes back to the test. Any other frame is an ordinary improvement. */
    visitorImprovement?: Pick<DesignStudioVisitorImprovement, 'frameId' | 'revision' | 'visitorTest'>;
    from: Readonly<{ previous: Readonly<{ runId: string; round: number }> } | { brief: string }>;
}>): DesignImproveSetup {
    const { executeAction, sessionId, signal, target } = args;
    const round = args.visitorImprovement?.frameId === target.frameId ? args.visitorImprovement : undefined;
    return {
        name: target.name,
        ...(target.drewWith === undefined ? {} : { drewWith: target.drewWith }),
        async start({ engine, judge, rounds, engineLabels }) {
            let result: unknown;
            try {
                const revision = round?.revision ?? await target.revision();
                result = await executeAction(DESIGN_ACTION_IDS.panelStart, {
                    runId: globalThis.crypto.randomUUID(), sessionId, engines: [engine], judgeEngine: judge, ...args.from,
                    improve: { ref: target.ref, revision, frameId: target.frameId, rounds },
                    ...(engineLabels ? { engineLabels } : {}),
                    ...(round ? { visitorTest: round.visitorTest } : {}),
                } as unknown as JsonValue, { signal });
            } catch (error) {
                // The sheet shows this sentence: a refusal keeps the host's reason and next step.
                throw new Error(await failureText(error, say('plugins.design.ui.keepImprovingCouldNotBe', 'Keep improving could not be started.'), args.presentFailure, signal));
            }
            if (isPluginActionApprovalRequestCreated(result)) throw new Error(say('plugins.design.ui.approveTheRequestToKeep', 'Approve the request to keep improving this design.'));
        },
    };
}

/** The setup sheet sits outside the card, so it covers the window rather than the card's own box. */
export function DesignImproveSheetHost({ setup, models, onClose }: Readonly<{
    setup: DesignImproveSetup | undefined;
    models: DesignPanelModels;
    onClose(): void;
}>) {
    if (!setup) return null;
    return (
        <div className="dce" style={{ display: 'contents' }}>
            <DesignStylesheet css={DESIGN_EDITOR_CSS + DESIGN_LIBRARY_CSS + DESIGN_WORK_CONTROLS_CSS} />
            <DesignImproveSheet setup={setup} models={models} onClose={onClose} />
        </div>
    );
}

export type DesignImprovementView = Readonly<{
    improve: ImproveInput;
    bestRevision: ArtifactRevisionV1;
    lastStartedRound: number;
    rounds: readonly DesignImprovementRound[];
    /**
     * A saved round's notes: the Design comments the run published on that revision, read like Details reads them, so a
     * note resolved there is gone here too. None until that read arrives.
     */
    published: ReadonlyMap<string, DesignPanelReview['notes']>;
    /** The run's terminal state, once it has one. */
    ended?: 'completed' | 'cancelled' | 'failed';
    failure?: ReturnType<typeof projectDesignImprovementRounds>['failure'];
    pause?: ReturnType<typeof projectDesignImprovementRounds>['pause'];
}>;

/** The key the widget's candidate reader files a saved revision of the improved Work under. */
export const designImprovedRevisionKey = (improve: ImproveInput, revision: ArtifactRevisionV1) =>
    designPanelVariantRevisionKey({ ...improve.ref, revision });

const roundTitle = (round: number) => (round === 0 ? say('plugins.design.ui.asDrawn', 'As drawn') : designRoundTitle(round));

export type DesignImprovementPreviewFailure =
    | Readonly<{ kind: 'history-unavailable'; showDraft: boolean }>
    | Readonly<{ kind: 'retryable'; message: string }>;

/** `words`: the host's words for a failed round's code, once read; a bare code is never shown. */
export function designImprovementVariant(view: DesignImprovementView, round: DesignImprovementRound,
    words: ReadonlyMap<string, string>, showReview: boolean, preview?: DesignPanelPreview, refinement?: DesignPanelVariant['refinement'],
    previewFailure?: DesignImprovementPreviewFailure): DesignPanelVariant {
    const base = { id: String(round.round), index: round.round + 1, title: roundTitle(round.round), frameId: view.improve.frameId };
    // A saved round's notes are its published comments; a rejected round published nothing, so its notes are the review's own.
    const published = round.status === 'saved' ? view.published.get(designImprovedRevisionKey(view.improve, round.revision)) ?? [] : [];
    const unpublished = round.status === 'saved' ? round.publicationFailure ?? round.publicationPause : undefined;
    const retainedNotes = round.status === 'saved' && (unpublished || view.ended === 'cancelled')
        ? round.review?.notes.slice(unpublished?.firstNote ?? round.publishedNoteCount ?? 0)
        : round.status === 'rejected' ? round.review.notes : undefined;
    const notes = [...published, ...(retainedNotes?.map((note, at) => ({ id: `retained-${at}`, ...note })) ?? [])];
    // The design, size and theme the Judge saw as a picture. Older runs kept no size and theme for a saved round.
    const pictured = 'review' in round && (round.review?.basis === 'rendered' || round.review?.basis === 'draft-rendered');
    const drawn = !pictured ? undefined : round.status === 'rejected' ? round.draft
        : round.status === 'saved' && round.scene ? preview?.work : undefined;
    const judgedScene = 'scene' in round ? round.scene : undefined;
    const judgedWork = drawn && designWorkWithEffectiveViewports(drawn, judgedScene?.breakpointProjection);
    const judgedFrame = judgedWork?.frames[base.frameId];
    const judged = judgedWork && judgedFrame && resolveDesignRenderScene(judgedWork,
        { frameId: base.frameId, frameRevision: judgedFrame.frameRevision, ...judgedScene?.renderTarget });
    const review = showReview && 'review' in round && round.review ? {
        review: { basis: round.review.basis, verdict: round.review.reason, notes,
            ...(judgedWork && judged?.ok ? { scene: { work: judgedWork, viewportId: judged.viewportId, modeId: judged.modeId, viewport: judged.viewport, tokens: judged.tokens } } : {}) },
    } : {};
    switch (round.status) {
        case 'running': {
            const error = round.reason && (readableDesignMessage(round.reason.message) ?? words.get(round.reason.code));
            return { ...base, status: 'building', ...(error ? { error } : {}) };
        }
        case 'failed': {
            const error = readableDesignMessage(round.reason.message) ?? words.get(round.reason.code);
            return { ...base, status: 'failed', ...(round.reviewFailed ? { reviewFailed: true as const } : {}), ...(error ? { error } : {}) };
        }
        case 'rejected':
        case 'saved':
            if (previewFailure?.kind === 'history-unavailable') {
                return { ...base, ...review, status: 'history-unavailable',
                    ...(round.status === 'rejected' && previewFailure.showDraft ? { work: round.draft } : {}) };
            }
            if (previewFailure?.kind === 'retryable') return { ...base, ...review, status: 'unopenable', error: previewFailure.message };
            return preview ? { ...base, ...review, ...preview, status: 'ready', ...(refinement ? { refinement } : {}) }
                : { ...base, ...review, status: 'queued' };
    }
}

/** The run's words above and below the card (Design Lab r8 · improve). */
export function designImprovementRounds(view: DesignImprovementView, name: string,
    engines: Readonly<{ improve?: string; judge?: string }>, words: ReadonlyMap<string, string>, onStop?: () => void): DesignPanelRounds {
    const max = view.improve.rounds;
    const drawn = view.rounds.filter(({ round, status }) => round > 0 && status !== 'running').length;
    const running = view.rounds.find(round => round.status === 'running');
    const failed = view.rounds.find(round => round.status === 'failed');
    const publication = view.rounds.find(round => round.status === 'saved' && round.publicationFailure);
    const unsaved = view.rounds.find(round => round.status === 'rejected' && round.saveFailure);
    const reason = unsaved?.status === 'rejected' ? unsaved.saveFailure
        : publication?.status === 'saved' ? publication.publicationFailure?.reason : view.failure;
    const best = view.rounds.find((round) => round.status === 'saved' && sameDesignRevision(round.revision, view.bestRevision));
    const kept = inSentence(roundTitle(best?.round ?? 0));
    const upTo = engines.improve
        ? sayCount(max, ['plugins.design.ui.upTo1RoundWith', 'up to 1 round with {engine}'], ['plugins.design.ui.upToRoundsWith', 'up to {count} rounds with {engine}'], { engine: engines.improve })
        : sayCount(max, ['plugins.design.ui.upTo1Round', 'up to 1 round'], ['plugins.design.ui.upToRounds', 'up to {count} rounds']);
    const started = { text: say('plugins.design.ui.youStartedKeepImproving', 'You started Keep improving'), detail: `${name} · ${engines.judge ? say('plugins.design.ui.reviewedBy', '{plan}, reviewed by {judge}', { plan: upTo, judge: engines.judge }) : upTo}` };
    // A definite round failure ends the loop even while its Run waits for attention.
    if (!view.ended && !reason && !(failed && !running)) {
        const pausedPublication = view.rounds.find(round => round.status === 'saved' && round.publicationPause);
        const pause = view.pause ?? (pausedPublication?.status === 'saved' ? pausedPublication.publicationPause?.reason : undefined);
        if (pause) return { name, started, onStop, paused: readableDesignMessage(pause.message) ?? words.get(pause.code) ?? '' };
        const round = view.lastStartedRound;
        return { name, started, onStop, ...(onStop && round > 0 && !running?.reason ? { running: {
            text: engines.improve ? say('plugins.design.ui.roundOfImprovingWith', 'Round {round} of {max} · Improving with {engine}…', { round, max, engine: engines.improve })
                : say('plugins.design.ui.roundOfImproving', 'Round {round} of {max} · Improving…', { round, max }), onStop,
        } } : {}) };
    }
    // Putting a Run away after a round failed doesn't make the failure the person's.
    const ended: DesignPanelRounds['ended'] = view.ended === 'cancelled' && !failed && !reason
        ? { tone: 'stopped', text: view.lastStartedRound
            ? say('plugins.design.ui.youStoppedKeepImprovingDuring', 'You stopped Keep improving during round {value}', { value: view.lastStartedRound })
            : say('plugins.design.ui.keepImprovingStopped', 'Keep improving stopped'),
            detail: say('plugins.design.ui.isKept', '{kept} is kept', { kept }) }
        : failed ? { tone: 'failed', text: say('plugins.design.ui.keepImprovingStopped', 'Keep improving stopped'), detail: failed.reviewFailed
            ? engines.judge ? say('plugins.design.ui.roundCouldntBeReviewedBy', 'round {round} couldn’t be reviewed by {judge}', { round: failed.round, judge: engines.judge })
                : say('plugins.design.ui.roundCouldntBeReviewed', 'round {round} couldn’t be reviewed', { round: failed.round }) : say('plugins.design.ui.roundCouldntBeDrawn', 'round {round} couldn’t be drawn', { round: failed.round }) }
            : reason || view.ended === 'failed' ? { tone: 'failed', text: say('plugins.design.ui.keepImprovingStopped', 'Keep improving stopped'),
                ...(reason ? { detail: readableDesignMessage(reason.message) ?? words.get(reason.code) } : {}) }
            : { tone: 'done', text: drawn < max ? say('plugins.design.ui.keepImprovingFinishedAfterOf', 'Keep improving finished after {drawn} of {max} rounds', { drawn, max }) : say('plugins.design.ui.keepImprovingFinished', 'Keep improving finished'),
                ...(drawn < max ? {} : { detail: say('plugins.design.ui.ofRounds', '{count} of {count} rounds', { count: max }) }) };
    return { name, started, ended, onStop };
}

/** Failed rounds use the same host failure presenter as ordinary variants. */
export function useDesignRoundFailureWords(view: DesignImprovementView | undefined, presentFailure: PresentDesignFailure | undefined,
    signal: AbortSignal) {
    const [words, setWords] = useState<ReadonlyMap<string, string>>(new Map());
    const reasons = [view?.failure, view?.pause, ...(view?.rounds.map(round => round.status === 'failed' || round.status === 'running' ? round.reason
        : round.status === 'saved' ? (round.publicationFailure ?? round.publicationPause)?.reason : round.saveFailure) ?? [])];
    const unworded = [...new Set(reasons.flatMap(reason => reason && !readableDesignMessage(reason.message)
        && !words.has(reason.code) ? [reason.code] : []))].join('\n');
    useEffect(() => {
        if (!unworded) return;
        for (const code of unworded.split('\n')) {
            void designFailureWords({ code }, presentFailure, signal).then(text => {
                if (text && !signal.aborted) setWords(current => new Map(current).set(code, text));
            });
        }
    }, [unworded, presentFailure, signal]);
    return words;
}

/** Saves a rejected draft only when Refine or starting another Improve run commits to using it. */
export async function saveDesignImprovementRound(executeAction: Execute, improve: ImproveInput,
    round: Extract<DesignImprovementRound, { status: 'rejected' }>, basis: ArtifactRevisionV1, name: string, signal: AbortSignal) {
    const frame = round.draft.frames[improve.frameId];
    if (!frame) throw new Error(say('plugins.design.ui.thisRoundHasNoDrawn', 'This round has no drawn frame to save.'));
    const { frameRevision: _frameRevision, ...unsaved } = frame;
    const result = await executeAction(DESIGN_ACTION_IDS.frame, {
        ref: improve.ref, expectedRevision: basis, frame: unsaved,
        title: round.draft.nodes[improve.frameId]?.title ?? name,
        ...designImprovementMediaSource(round.draft, improve.frameId, { ref: improve.ref, revision: round.baseRevision }),
    } as unknown as JsonValue, { signal });
    if (isPluginActionApprovalRequestCreated(result)) throw new Error(say('plugins.design.ui.approveSavingThisRoundTo', 'Approve saving this round to use it.'));
    return ArtifactRevisionV1Schema.parse(isRecord(result) ? result.revision : undefined);
}
