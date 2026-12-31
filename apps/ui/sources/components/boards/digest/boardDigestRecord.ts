import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { pluginDeclarativeDocumentShowsTextV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarativeDataV1';
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } from '@happier-dev/protocol/reports/reportDigestActionV1';
import type { WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { AccountEncryptionModeResponse } from '@happier-dev/protocol/account/encryptionMode';
import type { WidgetInstanceV1 } from '@happier-dev/protocol/widgets';
import { widgetBodyFreezesV1 } from '@happier-dev/protocol/widgets/widgetDeclarativeSnapshotCaptureV1';
import type { WidgetDefinitionV1 } from '@happier-dev/protocol/widgets/widgetDefinitionV1';

import type { WidgetSnapshotCaptureSlot } from '@/components/widgets/definitions/widgetSnapshotCapture';
import {
    buildTriggerDefinition,
    buildTriggerExecutionTarget,
    buildTriggerTarget,
    readNotificationSendTo,
    readTriggerThen,
    readTriggerWhen,
    writeNotificationSendTo,
    type NotificationSendTo,
    type TriggerWhenValue,
} from '@/components/workflows/triggers/sessionTriggerForm';

export type BoardDigestSchedule = Extract<TriggerWhenValue, Readonly<{ kind: 'schedule' }>>;

/** Everything the digest sheet edits: one schedule, recipients, the Machine, and the chosen widgets. */
export type BoardDigestValue = Readonly<{
    when: BoardDigestSchedule;
    channels: readonly NotificationSendTo[];
    /** Empty sends the Action's default line. */
    message: string;
    project: WorkflowRunsOnTargetV1 | null;
    /** Board widget instance ids, always saved, so a widget added later is never sent unchosen. */
    widgets: readonly string[];
    /** Sends the report as a PDF file too. */
    attachPdf: boolean;
    /** Required unless the Account is known to be plain. */
    discloseToHome: boolean;
}>;

/**
 * One saved digest for a Board: an Account inline trigger set whose one step is the digest Action
 * for this Board. `edited` is a record the sheet did not write exactly (another step, input or
 * trigger added in the Workflow editor, or approval switched to Ask): the sheet opens the editor
 * for it rather than overwrite it.
 */
export type BoardDigestRecord =
    | Readonly<{ kind: 'sheet'; set: WorkflowTriggerSetV1; triggerId: string; value: BoardDigestValue }>
    | Readonly<{ kind: 'edited'; set: WorkflowTriggerSetV1; triggerId: string | null; widgets: readonly string[] }>;

type DigestInput = Readonly<{
    boardId: string;
    widgets: readonly Readonly<{ widgetId: string }>[];
    channels?: readonly string[];
    channelDestinations?: readonly NotificationSendTo[];
    message?: string;
    attachPdf?: true;
    discloseSnapshotToHomeForRender?: true;
}>;

function buildDigestInput(boardId: string, value: BoardDigestValue): DigestInput {
    return {
        boardId,
        widgets: value.widgets.map(widgetId => ({ widgetId })),
        ...writeNotificationSendTo(value.channels),
        ...(value.message.trim() === '' ? {} : { message: value.message }),
        ...(value.attachPdf ? { attachPdf: true as const } : {}),
        ...(value.discloseToHome ? { discloseSnapshotToHomeForRender: true as const } : {}),
    };
}

/** What a digest still needs before it can be sent, in the order the person is asked for it. */
export type BoardDigestMissing = 'widgets' | 'machine' | 'schedule' | 'disclosure';

/** The one write the sheet makes, for both Start sending (add) and Save (update of the same set), or what it still needs. */
export function buildBoardDigestWrite(boardId: string, value: BoardDigestValue, mode: AccountEncryptionModeResponse['mode'] | null) {
    const requiresDisclosure = mode !== 'plain';
    const missing = (part: BoardDigestMissing) => ({ ready: false as const, missing: part, requiresDisclosure });
    if (value.widgets.length === 0) return missing('widgets');
    if (value.project === null) return missing('machine');
    const then = { kind: 'doAction', actionId: REPORTS_BOARD_DIGEST_ACTION_ID_V1, input: buildDigestInput(boardId, value) } as const;
    const target = buildTriggerTarget(then, 'account');
    const trigger = buildTriggerDefinition({ when: value.when, enabled: true, sessionId: null });
    if (target === null || trigger === null) return missing('schedule');
    if (requiresDisclosure && !value.discloseToHome) return missing('disclosure');
    return { ready: true as const, requiresDisclosure, write: { target, trigger, project: value.project, executionTarget: buildTriggerExecutionTarget(then), inputs: {},
        // Start sending is the person's consent to every scheduled send of exactly these steps.
        actionApproval: 'automatic' as const } };
}

/** The Action input a test send uses: the same digest, sent once now from the chosen Machine. */
export function buildBoardDigestTestInput(boardId: string, value: BoardDigestValue) {
    return value.project?.machineId === undefined ? null : { ...buildDigestInput(boardId, value), machineId: value.project.machineId };
}

function readDigestAction(set: WorkflowTriggerSetV1) {
    if (set.target?.kind !== 'inline') return undefined;
    return set.target.definition.blocks.find(step => step.kind === 'action' && step.actionId === REPORTS_BOARD_DIGEST_ACTION_ID_V1);
}

export function readBoardDigestWidgetIds(widgets: unknown): readonly string[] {
    return Array.isArray(widgets) ? widgets.flatMap(entry => entry && typeof entry === 'object' && 'widgetId' in entry
        && typeof entry.widgetId === 'string' ? [entry.widgetId] : []) : [];
}

function readSheetValue(set: WorkflowTriggerSetV1, boardId: string): Readonly<{ triggerId: string; value: BoardDigestValue }> | null {
    const trigger = set.triggers.length === 1 ? set.triggers[0] : undefined;
    if (!trigger || !set.target || !set.project || set.observationOnly) return null;
    const when = readTriggerWhen(trigger);
    const then = readTriggerThen(set.target, set.context?.executionTarget, set.context?.inputs);
    if (when?.kind !== 'schedule' || then.kind !== 'doAction') return null;
    const input = then.input;
    const value: BoardDigestValue = {
        when,
        channels: readNotificationSendTo(input),
        message: typeof input['message'] === 'string' ? input['message'] : '',
        project: set.project,
        widgets: readBoardDigestWidgetIds(input['widgets']),
        attachPdf: input['attachPdf'] === true,
        discloseToHome: input['discloseSnapshotToHomeForRender'] === true,
    };
    // Exactly what the sheet writes, or it is someone's edit: compare with the sheet's own write.
    // A record saved without the consent is still this sheet's own; the sheet asks for it.
    const rebuilt = buildBoardDigestWrite(boardId, value, 'plain');
    const approved = set.context?.actionApprovals?.some(approval => approval.triggerId === trigger.id) === true;
    if (!rebuilt.ready || !approved || !set.enabled || !trigger.enabled || !sameStrictJsonValue(rebuilt.write.target, set.target)) return null;
    return { triggerId: trigger.id, value };
}

/** This Board's digests among the Account's inline trigger sets, oldest first. */
export function readBoardDigests(sets: readonly WorkflowTriggerSetV1[], boardId: string): readonly BoardDigestRecord[] {
    return sets.flatMap((set): BoardDigestRecord[] => {
        if (set.health !== 'available') return [];
        const digest = readDigestAction(set);
        if (digest?.kind !== 'action') return [];
        const board = digest.input['boardId'];
        if (board?.kind !== 'literal' || board.value !== boardId) return [];
        const sheet = readSheetValue(set, boardId);
        if (sheet) return [{ kind: 'sheet', set, ...sheet }];
        const widgets = digest.input['widgets'];
        return [{ kind: 'edited', set, triggerId: set.triggers[0]?.id ?? null,
            widgets: readBoardDigestWidgetIds(widgets?.kind === 'literal' ? widgets.value : undefined) }];
    });
}

/**
 * What a digest would send from one Board widget, as the sheet opens:
 * - `sends`: its shown document has numbers, dates and labels only;
 * - `text`: it shows text from its data (a string column, metric or category axis), which can include names;
 * - `unknown`: its document isn't on screen to read, so it starts left out;
 * - `unsendable`: the digest Action has no document to freeze for it (a built-in, an HTML page or a widget its plugin's code draws).
 */
export type BoardDigestWidgetReach = 'sends' | 'text' | 'unknown' | 'unsendable';
export type BoardDigestWidget = Readonly<{ id: string; title: string; reach: BoardDigestWidgetReach; canEstimate?: boolean }>;

export function readBoardDigestWidgetReach(params: Readonly<{
    instance: WidgetInstanceV1;
    /** The body kind from the widget's loaded definition or header (`widgetCandidateBodyKind`), if known yet. */
    bodyKind: WidgetDefinitionV1['body']['kind'] | undefined;
    /** Its installed plugin's own code draws it (`WidgetCandidate.drawnByCode`). */
    drawnByCode?: boolean;
    /** The card's own capture slot: what its mounted declarative body is showing. */
    capture: WidgetSnapshotCaptureSlot | undefined;
}>): BoardDigestWidgetReach {
    const { definition } = params.instance;
    const kind = definition.kind === 'builtin' || definition.kind === 'installed' ? definition.kind : params.bodyKind;
    // The capture owner's rule. Whether an installed document has a source of its own shows in what its card captures, below.
    if (kind && !widgetBodyFreezesV1(kind, params.drawnByCode !== true)) return 'unsendable';
    const shown = params.capture?.capture();
    if (!shown) return 'unknown';
    return pluginDeclarativeDocumentShowsTextV1(shown.document.root) ? 'text' : 'sends';
}
