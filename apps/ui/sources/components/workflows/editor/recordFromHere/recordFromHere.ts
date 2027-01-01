import { BROWSER_REQUEST_RULES_ACTION_IDS_V1, BROWSER_VIEW_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { readWorkflowBrowserDefaultFieldsV1 } from '@happier-dev/protocol/actions/specs/browser';
import { voiceBrowserAutomationOperandsV1Schema, type BrowserCheckExpectationV1 } from '@happier-dev/protocol/browser/automation/v1';
import type { BrowserViewportV1 } from '@happier-dev/protocol/browser/input/v1';
import type { JsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import type { ReviewTryItReportV1, ReviewTryItStepResultV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import {
    collectWorkflowBlockIds, copyWorkflowBlocks, findWorkflowBlock, findWorkflowBlockListRef, insertWorkflowBlock,
    rewriteWorkflowBlockReferences, updateWorkflowBlock, walkWorkflowBlocks, type WorkflowBlockListRef,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { captureWorkflowBrowserSizeV1, captureWorkflowReviewV1 } from '@happier-dev/protocol/workflows/workflowReviewCaptureV1';
import { readWorkflowEngineChoiceV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import type { WorkflowActionLeafV1, WorkflowBlock, WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { buildReviewTest, readReviewTestSteps } from '@/components/reviews/keepTest/reviewTestDraft';
import { buildWorkflowDefinitionCandidate } from '@/sync/domains/workflows/workflowAuthoring';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';

type GroupBlock = Extract<WorkflowBlock, { kind: 'group' }>;

/** Where the recorded steps go, and the page they were made on. */
export type RecordingPlace = Readonly<{ list: WorkflowBlockListRef; afterBlockId: string; open: WorkflowActionLeafV1; openGroupId: string | null }>;
/** Why the steps up to here can't be followed by a recording: the test's end or its answers belong to a Run that is over by then. */
export type RecordingObstacle = 'cleanup' | 'answers' | 'nested' | 'ownBrowser';
export type RecordingOffer =
    | Readonly<{ kind: 'ready'; place: RecordingPlace; blocks: readonly WorkflowBlock[] }>
    | Readonly<{ kind: 'blocked'; obstacle: RecordingObstacle }>;

export type RecordedCheck = Readonly<{ locator: string; expect: BrowserCheckExpectationV1; title: string }>;
/** What the person did, with what finds its control again; `null` when nothing on the page does. */
export type RecordedAct =
    | Readonly<{ kind: 'tap'; locator: string | null }>
    | Readonly<{ kind: 'setValue'; locator: string | null; value: string }>
    /** A protected field: what was typed is on the page only. */
    | Readonly<{ kind: 'secret' }>
    | Readonly<{ kind: 'press'; locator: string | null; key: string; modifiers: readonly string[] }>;
export type RecordedStep = Readonly<{ id: string; title: string;
    /** What it does, whatever the person calls it. */
    does: string; act: RecordedAct; checks: readonly RecordedCheck[] }>;

const literal = (value: string) => ({ kind: 'literal', value } as const);
const isOpen = (block: WorkflowBlock): block is WorkflowActionLeafV1 => block.kind === 'action' && block.actionId === BROWSER_VIEW_OPEN_ACTION_ID_V1;
const isRules = (block: WorkflowBlock) => block.kind === 'action' && Object.values<string>(BROWSER_REQUEST_RULES_ACTION_IDS_V1).includes(block.actionId);
/** Ids the author wrote: this page is not the one a Run opens for its test. */
const namesBrowser = (block: WorkflowBlock) => isOpen(block) && ['browserSessionId', 'viewId'].some(field => Object.hasOwn(block.input, field));

/**
 * Whether "Record from here" is offered at a step of a test, and what runs first. A step inside the setup brings the whole
 * setup along, and the new steps come after it. `null`: this step has no such offer.
 */
export function readRecordingOffer(draft: WorkflowEditorDraft, blockId: string): RecordingOffer | null {
    if (draft.purpose !== 'test') return null;
    const list = findWorkflowBlockListRef(draft, blockId);
    if (list?.kind !== 'root' && list?.kind !== 'groupBody') return null;
    const rootId = list.kind === 'root' ? blockId : list.groupId;
    const at = draft.blocks.findIndex(block => block.id === rootId);
    const own = draft.blocks[at];
    if (!own) return null;
    const before = draft.blocks.slice(0, at);
    const inside = list.kind === 'groupBody' && own.kind === 'group' && own.purpose !== 'setup' ? own : null;
    const last: WorkflowBlock = inside ? { ...inside, body: inside.body.slice(0, inside.body.findIndex(block => block.id === blockId) + 1) } : own;
    if (last.kind === 'finish' || inside?.body.find(block => block.id === blockId)?.kind === 'finish') return null;
    const blocks = [...before, last];
    const all = [...walkWorkflowBlocks(blocks)];
    // Later steps read the page from the step that opened it, so that one stands where they can: on its own, or straight in a group.
    const open = blocks.flatMap(block => block.kind === 'group' ? block.body : [block]).filter(isOpen).at(-1);
    if (!open) return null;
    const blocked = (obstacle: RecordingObstacle): RecordingOffer => ({ kind: 'blocked', obstacle });
    if (draft.alwaysAtEnd?.length || all.some(block => block.kind === 'group' && block.always?.length)) return blocked('cleanup');
    if (all.some(isRules)) return blocked('answers');
    if (all.some(block => block.kind === 'workflow')) return blocked('nested');
    if (all.some(namesBrowser)) return blocked('ownBrowser');
    const openGroup = draft.blocks.find((block): block is GroupBlock => block.kind === 'group' && block.body.some(({ id }) => id === open.id));
    const sameGroup = inside !== null && inside.id === openGroup?.id;
    return { kind: 'ready', blocks, place: {
        list: inside ? list : { kind: 'root' }, afterBlockId: inside ? blockId : rootId,
        open, openGroupId: openGroup && !sameGroup ? openGroup.id : null,
    } };
}

/**
 * The steps up to here as an ordinary Run on a page the App names, so that the page is still open when the Run is over: a Run
 * closes only what it opened under a name of its own.
 */
export function buildRecordingPrefix(draft: WorkflowEditorDraft, blocks: readonly WorkflowBlock[],
    page: Readonly<{ browserSessionId: string; viewId: string }>): WorkflowDefinitionV1 {
    const onPage = (block: WorkflowBlock): WorkflowBlock => {
        const next = rewriteWorkflowBlockReferences(block, { reference: ref => ref, producer: ref => ref, inputName: name => name, child: onPage });
        if (next.kind !== 'action') return next;
        const absent: readonly string[] = readWorkflowBrowserDefaultFieldsV1(next.actionId, next.input);
        const { retireOnAbort: _retires, ...input } = next.input;
        const profile = draft.defaults.browserProfileId;
        const opensPage: boolean = isOpen(next);
        return { ...next, input: {
            ...(opensPage ? input : next.input),
            ...(absent.includes('browserSessionId') ? { browserSessionId: literal(page.browserSessionId) } : {}),
            ...(absent.includes('viewId') ? { viewId: literal(page.viewId) } : {}),
            ...(opensPage && profile !== undefined && !Object.hasOwn(next.input, 'profileId') ? { profileId: literal(profile) } : {}),
        } };
    };
    const { version, inputs, defaults, roles } = buildWorkflowDefinitionCandidate(draft);
    return { version, inputs, defaults, ...(roles === undefined ? {} : { roles }), blocks: blocks.map(onPage) };
}

const RECORDED = { scenarioId: 'recorded', targetId: 'page', attempt: 1 } as const;

function recordedAction(requestId: string, kind: 'tap' | 'setValue' | 'press' | 'check', payload: JsonObject): ReviewTryItStepResultV1['actions'][number] {
    const { timeoutMs } = voiceBrowserAutomationOperandsV1Schema(kind).parse({ payload });
    return { requestId, actionId: `browser.automation.${kind}`, status: 'succeeded', input: {
        v: 1, automationRequestId: requestId, browserSessionId: 'recorded', viewId: 'recorded', navigationGeneration: 0,
        requestedBy: 'user', requesterRef: { kind: 'browserView', id: 'recorded' }, actionKind: kind, payload,
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
    } };
}

function recordedActions({ act, id }: RecordedStep): ReviewTryItStepResultV1['actions'] {
    switch (act.kind) {
        case 'secret': return [{ requestId: id, actionId: 'browser.automation.setValue', status: 'succeeded', withheldOperand: { protection: 'protected' } }];
        case 'press': return [recordedAction(id, 'press', { key: act.key, ...(act.modifiers.length ? { modifiers: [...act.modifiers] } : {}), ...(act.locator ? { locator: act.locator } : {}) })];
        // Nothing names the control: the step is kept, and an Agent does it.
        case 'tap': return act.locator === null ? [] : [recordedAction(id, 'tap', { locator: act.locator })];
        case 'setValue': return act.locator === null ? [] : [recordedAction(id, 'setValue', { locator: act.locator, value: act.value })];
    }
}

/** What was recorded, in the same report a tester's own steps come in, so that one owner turns both into a test. */
function recordedReport(steps: readonly RecordedStep[]): ReviewTryItReportV1 {
    const row = (stepId: string, title: string, actions: ReviewTryItStepResultV1['actions']): ReviewTryItStepResultV1 =>
        ({ ...RECORDED, stepId, occurrence: 1, title, verdict: 'passed', actions, moments: [] });
    return { v: 1, targets: [{ targetId: RECORDED.targetId, kind: 'browser' }], scenarios: [{ scenarioId: RECORDED.scenarioId, title: RECORDED.scenarioId }],
        recordings: [], notCovered: [],
        steps: steps.flatMap(step => [row(step.id, step.title, recordedActions(step)),
            ...step.checks.map((check, index) => row(`${step.id}_check_${index + 1}`, check.title,
                [recordedAction(`${step.id}_check_${index + 1}`, 'check', { locator: check.locator, expect: check.expect })]))]) };
}

/**
 * The draft as it is now with the recorded steps after the chosen one. `null` when that step, or the one that opens the page,
 * is gone: nothing is put anywhere else.
 */
export function appendRecordedSteps(
    draft: WorkflowEditorDraft, place: RecordingPlace, steps: readonly RecordedStep[],
    viewport?: Pick<BrowserViewportV1, 'width' | 'height'> | null,
): WorkflowEditorDraft | null {
    const list = findWorkflowBlockListRef(draft, place.afterBlockId);
    const open = findWorkflowBlock(draft, place.open.id);
    if (list === null || open === null || !isOpen(open)) return null;
    const report = recordedReport(steps);
    const captured = captureWorkflowReviewV1({ scenarios: [RECORDED] }, report).drafts[0];
    if (!captured?.definition) return null;
    const read = readReviewTestSteps(captured, report.steps);
    const { definition } = buildReviewTest({ definition: captured.definition, steps: read, address: '', agentId: null,
        decisions: Object.fromEntries(read.flatMap(item => item.open ? [[item.key, item.open]] : [])) });

    // The steps an Agent does take the test's own Agent where it has one.
    const hasAgent = readWorkflowEngineChoiceV1(draft.defaults) !== undefined || draft.defaults.agentTarget != null || draft.defaults.profileId != null;
    const askedAgent = draft.inputs.find(({ inputType, multiple }) => inputType && 'hostType' in inputType && inputType.hostType === 'agentParticipant' && !multiple);
    const sized = captureWorkflowBrowserSizeV1(draft.inputs, open, viewport);
    const taken = new Set(sized.inputs.map(({ name }) => name));
    const names = new Map<string, string>();
    const inputs = definition.inputs.flatMap(input => {
        if (input.name === 'app_url' || input.name === 'agent' && hasAgent) return [];
        if (input.name === 'agent' && askedAgent) { names.set(input.name, askedAgent.name); return []; }
        let name = input.name;
        for (let count = 2; taken.has(name); count += 1) name = `${input.name}_${count}`;
        taken.add(name);
        names.set(input.name, name);
        return [{ ...input, name }];
    });
    const recorded = definition.blocks.filter(block => block.kind !== 'group')
        .map((block): WorkflowBlock => {
            if (block.kind !== 'step' || !hasAgent) return block;
            const { execution: _asked, ...step } = block;
            return step;
        });
    const { blocks } = copyWorkflowBlocks(recorded, collectWorkflowBlockIds(draft), names);
    // The capture reads the page from a setup of its own; here that is the step that opens this test's page.
    const onOpen = (block: WorkflowBlock): WorkflowBlock => rewriteWorkflowBlockReferences(block, {
        producer: ref => ref, inputName: name => name, child: onOpen,
        reference: ref => ref.kind !== 'result' || ref.producer.blockId !== 'open_app' || ref.path[0] !== 'open_page' ? ref
            : { ...ref, producer: { ...ref.producer, blockId: place.openGroupId ?? place.open.id }, path: [...(place.openGroupId ? [place.open.id] : []), ...ref.path.slice(1)] },
    });
    let next: WorkflowEditorDraft = { ...draft, inputs: [...sized.inputs, ...inputs] };
    if (sized.open !== open) next = updateWorkflowBlock(next, open.id, () => sized.open);
    let afterBlockId = place.afterBlockId;
    for (const block of blocks) {
        const inserted = insertWorkflowBlock(next, { list, block: onOpen(block), afterBlockId });
        if (inserted === next) return null;
        next = inserted;
        afterBlockId = block.id;
    }
    return next;
}
