import * as React from 'react';
import type { BrowserEventV1 } from '@happier-dev/protocol/browser/events/v1';
import { bindBrowserSurfaceSessionIdToAccountV1 } from '@happier-dev/protocol/browser/session/surfaceId';
import { walkWorkflowBlocks, type WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';
import { resolveWorkflowProjectTargetMachineV1, type WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { BrowserStreamedSurfaceRuntime, BrowserViewerInputEvent } from '@/components/browser/adapters/BrowserStreamedTarget';
import { useBrowserStreamedSurfaceRuntime } from '@/components/browser/streamed/useBrowserStreamedSurfaceRuntime';
import { useReviewTestTrials } from '@/components/reviews/keepTest/useReviewTestTrials';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { randomUUID } from '@/platform/randomUUID';
import { browserPickerPointInCss } from '@/sync/domains/browser/context/elementPickerAnnotationBridge';
import { applyBrowserControlEvent, createBrowserControlState } from '@/sync/domains/browser/control/reducer';
import type { PageEditorPress } from '@/sync/domains/browser/pageEdits/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { buildRecordingPrefix } from './recordFromHere';
import { createStepRecorder, type StepRecorder, type StepRecorderState, type StepRecorderWords } from './stepRecorder';

const PREFIX = 'prefix';
const NOTHING: StepRecorderState = { steps: [], offers: [], missed: false, typing: false };
const executeFrontDoor = createFrontDoorActionExecute();

const words: StepRecorderWords = {
    click: name => name === null ? t('recordFromHere.clickUnnamed') : t('recordFromHere.click', { name }),
    type: text => text ? t('recordFromHere.type', { text }) : t('recordFromHere.clear'),
    typeSecret: name => name === null ? t('recordFromHere.typeSecretUnnamed') : t('recordFromHere.typeSecret', { name }),
    typeUnread: name => name === null ? t('recordFromHere.typeUnreadUnnamed') : t('recordFromHere.typeUnread', { name }),
    press: key => t('recordFromHere.press', { key }),
    says: text => t('recordFromHere.says', { text }),
    shows: text => t('recordFromHere.shows', { text }),
};

export type StepRecording = Readonly<{
    /** `starting`: the steps up to here run. `stopped`: they didn't get here, so nothing is recorded. */
    phase: 'starting' | 'live' | 'stopped';
    /** The step that runs now, or the one that stopped. */
    atStep: string | null;
    trials: ReturnType<typeof useReviewTestTrials>;
    recorded: StepRecorderState;
    runtime: BrowserStreamedSurfaceRuntime | null;
    onPagePress: PageEditorPress;
    recorder: StepRecorder | null;
    restart: () => void;
    /** The live picture has its page. */
    pageFound: boolean;
    /** Ends it: the steps before it stop first, so that nothing opens the page again after it was closed. */
    leave: () => void;
    leaving: boolean;
}>;

/** Runs the steps up to the chosen one on a page of its own, then writes down what the person does there. */
export function useStepRecording(params: Readonly<{
    draft: WorkflowEditorDraft; blocks: readonly WorkflowBlock[]; project: WorkflowProjectTargetV1; lifetime: ServerAccountScopeLifetime; onLeft: () => void;
}>): StepRecording {
    const { blocks, draft, lifetime, project } = params;
    const { accountId, serverId } = lifetime.scope;
    const machineId = resolveWorkflowProjectTargetMachineV1(project).machineId;
    const [page, setPage] = React.useState(() => newPage(accountId));
    const { browserSessionId } = page;
    const trials = useReviewTestTrials({ project, lifetime });
    const trial = trials.of(PREFIX);

    const [control, setControl] = React.useState(createBrowserControlState);
    const [begun, setBegun] = React.useState(false);
    const run = useEventCallback(() => {
        const next = newPage(accountId);
        setBegun(true);
        setPage(next);
        setControl(createBrowserControlState());
        const leaves = [...walkWorkflowBlocks(blocks)].filter(block => block.kind !== 'group');
        trials.start([{ id: PREFIX, title: t('recordFromHere.runTitle', { name: draft.name.trim() || t('workflows.page.untitled') }),
            definition: buildRecordingPrefix(draft, blocks, next), stepOf: new Map(leaves.map(({ id }) => [id, id])), decidedBy: new Set() }]);
    });
    // Pressing "Record from here" is the start; what a hidden page's return replays is not.
    const started = React.useRef(false);
    React.useEffect(() => {
        if (started.current) return;
        started.current = true;
        run();
    }, [run]);

    const passed = trial?.outcome === 'passed';
    const onBrowserEvent = React.useCallback((event: BrowserEventV1) => {
        if (event.browserSessionId === browserSessionId) setControl(current => applyBrowserControlEvent(current, event));
    }, [browserSessionId]);
    const view = control.viewsById[page.viewId] ?? null;
    const streamed = useBrowserStreamedSurfaceRuntime({ view, browserSessionId, machineId, serverId, interactionEnabled: passed, enabled: passed, onBrowserEvent });

    const { executeForPresentation } = useMountedActionExecution(lifetime.scope, { accountLifetime: lifetime });
    const execute = useEventCallback((actionId: string, input: Record<string, unknown>) =>
        executeForPresentation(actionId as Parameters<typeof executeForPresentation>[0], input, { externalActionTarget: { kind: 'machine', machineId } }));
    const readGeneration = useEventCallback(() => view?.navigationGeneration ?? 0);
    const [recorded, setRecorded] = React.useState(NOTHING);
    const [recorder, setRecorder] = React.useState<StepRecorder | null>(null);
    React.useEffect(() => {
        if (!passed) return undefined;
        const next = createStepRecorder({ page, readGeneration, execute, words, onChange: setRecorded });
        setRecorded(NOTHING);
        setRecorder(next);
        return () => { next.dispose(); };
    }, [execute, page, passed, readGeneration]);

    const picture = streamed?.playerState?.lastFrameUrl ?? null;
    React.useEffect(() => { if (picture !== null) recorder?.pageChanged(); }, [picture, recorder]);

    const input = streamed?.input ?? null;
    // Keys reach the page through the recorder. The page keeps the size the test gives it, so what is recorded is what replays.
    const runtime = React.useMemo((): BrowserStreamedSurfaceRuntime | null => {
        if (!streamed || !input || !recorder) return streamed;
        const { send, sendInput } = input;
        return { ...streamed, input: { ...input,
            send: event => {
                if (event.kind === 'keyboard_text') { void recorder.type(() => send(event)); return; }
                if (event.kind === 'keyboard_key') { void recorder.key({ key: event.key, modifiers: event.modifiers ?? [] }, () => send(event)); return; }
                send(event);
            },
            ...(sendInput ? { sendInput: (event: BrowserViewerInputEvent) => {
                if (event.kind === 'viewport') return;
                if (event.kind === 'text') { void recorder.type(() => sendInput(event)); return; }
                if (event.kind === 'key') { void recorder.key(event, () => sendInput(event)); return; }
                sendInput(event);
            } } : {}),
        } };
    }, [input, recorder, streamed]);
    const press = useEventCallback((point: Readonly<{ x: number; y: number }>) => {
        const viewport = input?.viewport;
        if (!viewport || !recorder) return;
        const css = browserPickerPointInCss(point, viewport.deviceScaleFactor);
        // A phone's keyboard comes up when the press landed in a field.
        void recorder.tap(css).then(() => input.sendInput?.({ kind: 'editableProbe', x: share(css.x, viewport.width), y: share(css.y, viewport.height) }));
    });
    const onPagePress = React.useMemo((): PageEditorPress => Object.assign((point: Readonly<{ x: number; y: number }>) => press(point), { writing: true as const }), [press]);

    const close = useEventCallback(() => fireAndForget(executeFrontDoor('browser.view.close', {
        kind: 'closeView', commandId: `record_from_here:${page.viewId}:close`, ...page,
    }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, expectedAccountId: accountId,
        externalActionTarget: { kind: 'machine', machineId } }), { tag: 'workflows.recordFromHere.closePage' }));
    React.useEffect(() => () => { close(); }, [close]);

    const running = trials.current !== null;
    const [leaving, setLeaving] = React.useState(false);
    const onLeft = useEventCallback(params.onLeft);
    React.useEffect(() => { if (leaving && !running) onLeft(); }, [leaving, onLeft, running]);
    return { phase: passed ? 'live' : running || !begun ? 'starting' : 'stopped', pageFound: view !== null, leaving,
        atStep: passed ? null : trial?.failedStep ?? trial?.waits?.stepKey ?? [...trial?.steps ?? []].find(([, step]) => step.mark === 'running')?.[0] ?? null,
        trials, recorded, runtime, onPagePress, recorder,
        restart: () => { close(); run(); },
        leave: () => {
            // Pressed again, it doesn't wait for a computer that doesn't answer.
            if (!running || leaving) { onLeft(); return; }
            setLeaving(true);
            trials.stop();
        } };
}

const share = (at: number, of: number) => Math.min(1, Math.max(0, at / of));

function newPage(accountId: string) {
    const id = randomUUID();
    return { browserSessionId: bindBrowserSurfaceSessionIdToAccountV1(`browser_surface:workflow-recording:${id}`, accountId), viewId: id };
}
