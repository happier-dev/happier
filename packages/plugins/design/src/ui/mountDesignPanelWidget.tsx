import { useState } from 'react';
import { createRoot } from 'react-dom/client';

import { isRecord, type JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { WORKFLOW_RUN_GET_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import { WorkflowRunGetResultV1Schema, WorkflowRunWaitResultV1Schema } from '@happier-dev/plugin-sdk/actions';
import { formatWorkflowDefinitionRefV1 } from '@happier-dev/plugin-sdk/automations';
import { WorkflowRunIdV1Schema } from '@happier-dev/plugin-sdk/automations';
import type { WorkflowRunSummaryV1 } from '@happier-dev/plugin-sdk/automations';
import type { z } from 'zod/v4';

import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../actions/designActionIds.js';
import { designPanelRegenerationInput } from '../actions/designPanelActions.js';
import { DESIGN_PANEL_WORKFLOW } from '../workflows/designPanel.js';
import {
    DesignPanelSummarySchema, designPanelVariantRevisionKey, type DesignPanelVariantRef,
} from '../workflows/designPanelResults.js';
import { DesignJudgeBoard, designJudgeView } from './designJudgeBoard.js';
import { DesignPanelCard, type DesignPanelPreview, type DesignPanelVariant } from './designPanelCard.js';
import { designPanelCardDensity } from './editor/designNavigation.js';
import { designWorkWithEffectiveViewports } from './editor/designWorkProjection.js';
import type { DesignEditorMountInput } from './mountDesignEditor.js';

export type { DesignPanelVariantRef } from '../workflows/designPanelResults.js';
export type DesignPanelCandidateSelection = Readonly<{
    index: number;
    ref: DesignPanelVariantRef;
    frameId: string;
    opened: DesignEditorMountInput['opened'];
}>;

type OpenCandidates = (candidate: DesignPanelCandidateSelection, candidates: readonly DesignPanelCandidateSelection[]) => void | Promise<void>;
type MountInput = Readonly<{
    element: HTMLElement;
    signal: AbortSignal;
    session: Readonly<{ serverId: string; sessionId: string }>;
    launchInput: unknown;
    executeAction: (actionId: string, input: JsonValue, options: { signal: AbortSignal }) => Promise<unknown>;
    readCandidate: (ref: DesignPanelVariantRef, options: { signal: AbortSignal }) => Promise<DesignEditorMountInput['opened']>;
    onOpenInDetails: OpenCandidates;
    onImplement: (candidate: DesignPanelCandidateSelection) => void | Promise<void>;
    onSelectToMix?: (candidate: DesignPanelCandidateSelection, candidates: readonly DesignPanelCandidateSelection[], onClose: () => void) => void;
    onFocusVariant?: OpenCandidates;
}>;

const panelWorkflowRef = formatWorkflowDefinitionRefV1({
    kind: 'plugin', contribution: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_PANEL_WORKFLOW.id },
});
type PanelOutcome = z.infer<typeof DesignPanelSummarySchema>['variants'][number];

function exactRun(sessionId: string, runId: string, run: WorkflowRunSummaryV1) {
    return run.id === runId && run.origin.kind === 'direct' && run.origin.originSessionId === sessionId;
}

async function readDesignPanelRun(executeAction: MountInput['executeAction'], runId: string, sessionId: string, options: { signal: AbortSignal }) {
    const result = await executeAction(WORKFLOW_RUN_GET_ACTION_ID_V1, { runId, includeUsage: false }, options);
    options.signal.throwIfAborted();
    if (isPluginActionApprovalRequestCreated(result)) throw new Error('Opening this Design panel requires approval.');
    const read = WorkflowRunGetResultV1Schema.safeParse(result);
    if (!read.success) throw new Error('The Workflow result could not be read.');
    const { run, acceptedContext: { source } } = read.data;
    if (!exactRun(sessionId, runId, run) || source.kind !== 'catalog' || source.ref !== panelWorkflowRef) {
        throw new Error('This Design panel does not belong to this Session.');
    }
    return read.data;
}

export async function regenerateDesignPanel(executeAction: MountInput['executeAction'], runId: string, sessionId: string, options: { signal: AbortSignal }) {
    const { acceptedContext } = await readDesignPanelRun(executeAction, runId, sessionId, options);
    const input = designPanelRegenerationInput(acceptedContext.inputs, sessionId);
    return executeAction(DESIGN_ACTION_IDS.panelStart, input, options);
}

function errorMessage(error: unknown, fallback: string) {
    return error instanceof Error && error.message ? error.message : fallback;
}

function candidatePreview(opened: DesignPanelCandidateSelection['opened'], urls: Set<string>): DesignPanelPreview {
    const { media } = opened;
    const work = designWorkWithEffectiveViewports(opened.work, opened.breakpointProjection);
    if (!media) return { work };
    const byAsset = new Map<string, string>();
    return {
        work,
        resolveAsset: assetId => {
            const asset = media.assets.get(assetId);
            if (!asset?.mime.startsWith('image/')) return null;
            const cached = byAsset.get(assetId);
            if (cached) return cached;
            const url = URL.createObjectURL(new Blob([asset.bytes.slice().buffer], { type: asset.mime }));
            byAsset.set(assetId, url);
            urls.add(url);
            return url;
        },
        fonts: media.fontFaces.flatMap(face => {
            const asset = media.assets.get(face.assetId);
            return asset ? [{ ...face, bytes: asset.bytes }] : [];
        }),
    };
}

type PanelRow = Readonly<{ index: number; variant: DesignPanelVariant; selection?: DesignPanelCandidateSelection }>;

type OpenedPreview = { opened: DesignPanelCandidateSelection['opened']; preview: DesignPanelPreview };

async function openCandidate(outcome: PanelOutcome, home: string, signal: AbortSignal,
    readPreview: (ref: DesignPanelVariantRef) => Promise<OpenedPreview>): Promise<PanelRow> {
    const { index } = outcome;
    const variant = { id: String(index), index: index + 1, title: `Variant ${index + 1}` };
    const failed = (error: string): PanelRow => ({ index, variant: { ...variant, status: 'failed', error } });
    if (outcome.status === 'failed') return failed(outcome.reason);
    const { variant: ref, frameIds: [frameId] } = outcome.results.variant;
    if (ref.serverId !== home) return failed('This variant belongs to another Home.');
    try {
        signal.throwIfAborted();
        const { opened, preview } = await readPreview(ref);
        signal.throwIfAborted();
        if (!frameId || !Object.hasOwn(opened.work.frames, frameId)) return failed('The saved frame is unavailable.');
        return {
            index,
            variant: { ...variant, ...preview, title: opened.title || variant.title, status: 'ready', frameId },
            selection: { index, ref, frameId, opened },
        };
    } catch (error) {
        signal.throwIfAborted();
        return failed(errorMessage(error, 'The saved variant could not be opened.'));
    }
}

function PanelResults({ input, rows, judge }: {
    input: MountInput;
    rows: readonly PanelRow[];
    judge: ReturnType<typeof designJudgeView>;
}) {
    const [focus, setFocus] = useState(() => (rows.find(row => row.selection) ?? rows[0])?.variant.id ?? '');
    const [inDetails, setInDetails] = useState(false);
    const [mixOpen, setMixOpen] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);
    const [results] = useState(() => ({
        candidates: rows.flatMap(row => row.selection ? [row.selection] : []),
        byId: new Map(rows.map(row => [row.variant.id, row.selection])),
        variants: rows.map(row => row.variant),
        byIndex: new Map(rows.map(row => [row.index, row.variant])),
    }));
    const { onSelectToMix } = input;
    const find = (id: string) => results.byId.get(id);
    const implement = (candidate: DesignPanelCandidateSelection) => input.onImplement(candidate);

    async function actOn(candidate: DesignPanelCandidateSelection | undefined, action: OpenCandidates, opensDetails = false) {
        if (!candidate) return;
        setFailure(null);
        try {
            await action(candidate, results.candidates);
            if (opensDetails) {
                setFocus(String(candidate.index));
                setInDetails(true);
            }
        } catch (error) {
            setFailure(errorMessage(error, 'The Design variant could not be opened.'));
        }
    }

    return <>
        <DesignPanelCard title="Design panel" variants={results.variants}
            density={designPanelCardDensity({ newest: true, inDetails: inDetails || mixOpen })} inDetails={inDetails || mixOpen} focusVariantId={focus}
            onFocusVariant={id => {
                setFocus(id);
                if (input.onFocusVariant) void actOn(find(id), input.onFocusVariant);
            }}
            onOpenInDetails={id => { void actOn(find(id), input.onOpenInDetails, true); }}
            onImplement={id => { void actOn(find(id), implement); }}
            onSelectToMix={onSelectToMix ? () => {
                void actOn(find(focus), (candidate, candidates) => {
                    onSelectToMix(candidate, candidates, () => setMixOpen(false));
                    setMixOpen(true);
                });
            } : undefined} />
        <DesignJudgeBoard view={judge} variants={results.byIndex} judgeName="Judge"
            onOpenInDetails={entry => { void actOn(find(String(entry.index)), input.onOpenInDetails, true); }}
            onImplement={entry => { void actOn(find(String(entry.index)), implement); }} />
        {failure ? <p role="alert">{failure}</p> : null}
    </>;
}

export function mountDesignPanelWidget(input: MountInput): () => void {
    const { element, signal, session, launchInput } = input;
    if (signal.aborted) return () => {};
    const root = createRoot(element);
    const lifetime = new AbortController();
    const options = { signal: lifetime.signal };
    const urls = new Set<string>();
    function dispose() {
        if (lifetime.signal.aborted) return;
        lifetime.abort();
        signal.removeEventListener('abort', dispose);
        root.unmount();
        for (const url of urls) URL.revokeObjectURL(url);
    }
    signal.addEventListener('abort', dispose, { once: true });
    const status = (message: string, failure = false) => root.render(<p role={failure ? 'alert' : 'status'}>{message}</p>);

    async function load() {
        const launch = isRecord(launchInput) ? launchInput : undefined;
        const id = WorkflowRunIdV1Schema.safeParse(launch?.panelRunId);
        if (!id.success || !isRecord(launch?.session) || launch.session.serverId !== session.serverId
            || launch.session.sessionId !== session.sessionId) {
            status('This Design panel does not belong to this Session.', true);
            return;
        }
        const runId = id.data;
        status('Loading Design panel…');
        const read = await readDesignPanelRun(input.executeAction, runId, session.sessionId, options);
        const { run } = read;
        let observation: { run: WorkflowRunSummaryV1; result?: unknown } = read;
        if (run.finishedAt === null) {
            status('Drawing Design variants…');
            const waited = await input.executeAction('workflow.run.wait', { runId, conditions: ['terminal'] }, options);
            lifetime.signal.throwIfAborted();
            if (isPluginActionApprovalRequestCreated(waited)) {
                status('Following this Design panel requires approval.', true);
                return;
            }
            const observed = WorkflowRunWaitResultV1Schema.safeParse(waited);
            if (!observed.success) throw new Error('The Workflow result could not be read.');
            if (!exactRun(session.sessionId, runId, observed.data.run)) throw new Error('The Workflow observation does not belong to this Design panel.');
            if (observed.data.observation !== 'terminal') {
                throw new Error(observed.data.run.errorCode ?? 'A finished Design panel result is unavailable.');
            }
            observation = observed.data;
        }
        const summary = DesignPanelSummarySchema.safeParse(observation.result);
        if (!summary.success) throw new Error(observation.run.errorCode ?? 'No Design panel result is available.');
        if (summary.data.variants.length === 0) {
            status('No Design variants were drawn.');
            return;
        }
        const previews = new Map<string, Promise<OpenedPreview>>();
        function readPreview(ref: DesignPanelVariantRef) {
            const key = designPanelVariantRevisionKey(ref);
            let pending = previews.get(key);
            if (!pending) {
                pending = input.readCandidate(ref, options).then(opened => {
                    lifetime.signal.throwIfAborted();
                    return { opened, preview: candidatePreview(opened, urls) };
                });
                previews.set(key, pending);
            }
            return pending;
        }
        const rows = await Promise.all(summary.data.variants.map(outcome =>
            openCandidate(outcome, session.serverId, lifetime.signal, readPreview)));
        lifetime.signal.throwIfAborted();
        root.render(<PanelResults input={input} rows={rows} judge={designJudgeView(summary.data)} />);
    }
    void load().catch(error => {
        if (!lifetime.signal.aborted) status(errorMessage(error, 'The Design panel could not be opened.'), true);
    });
    return dispose;
}
