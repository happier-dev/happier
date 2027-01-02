import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import { PROJECT_SCRIPT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { ProjectScriptRunInputV1Schema } from '@happier-dev/protocol/actions/projectScriptRunInputV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readComposerReferenceChipLabelV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import type { WorkflowReadingBasisV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { WORKFLOW_READING_RESULT_FIELD_V1 } from '@happier-dev/protocol/workflows/workflowReportDeclarationV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { normalizeWorkflowIngress } from '@happier-dev/protocol/workflows/workflowValidationV1';
import { WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { buildTriggerDefinition, readNotificationSendTo, readTriggerWhen, writeNotificationSendTo } from '../triggers/sessionTriggerForm';
import { buildCheckMessage, buildViewCheckCondition, missingLimit, readCare, type ViewCheckValue, type WrittenCheckSource } from './viewCheck';

export type ScriptCheckSource = Readonly<{
    workspace: WorkspaceAddressV1;
    name: string;
    expectedReading: WorkflowReadingBasisV1;
}>;

export function buildScriptCheckMessage(write: (value: string) => string, valueLabel: string) {
    return buildCheckMessage(write, valueLabel, [WORKFLOW_READING_RESULT_FIELD_V1, 'value']);
}

/** The same words around the same number, which the window keeps for a series and the script's notice for its reading. */
function rewriteMessage(message: ViewCheckValue['message'], build: (write: (value: string) => string, valueLabel: string) => ViewCheckValue['message']) {
    const [number] = message.document.references;
    if (!number) return message;
    const label = readComposerReferenceChipLabelV1(number);
    return label === undefined ? message : build(value => message.document.text.replaceAll(number.token, value), label);
}

/** A script's number for the window that writes checks. */
export function scriptCheckSource(source: ScriptCheckSource): WrittenCheckSource {
    return { granularity: 'reading', unit: source.expectedReading.unit, write: (value, machineId, cooldownMs) => {
        const built = buildScriptCheckWrite(source, { ...value, message: rewriteMessage(value.message, buildScriptCheckMessage) }, machineId, cooldownMs);
        // What a script reported just now is always a source; anything else it refuses is its schedule.
        return built.ready || built.missing !== 'source' ? built : { ready: false, missing: 'schedule' };
    } };
}

/** A saved script check as that window edits it. */
export const scriptCheckDraft = (value: ViewCheckValue): ViewCheckValue => ({ ...value, message: rewriteMessage(value.message, buildCheckMessage) });

/** Prepares the ordinary trigger write for review. The script runs only through the saved trigger. */
export function buildScriptCheckWrite(source: ScriptCheckSource, value: ViewCheckValue, machineId: string | null, cooldownMs?: number) {
    const missing = missingLimit(value);
    if (missing || value.limit === null) return { ready: false, missing: missing ?? 'limit' } as const;
    if (machineId === null) return { ready: false, missing: 'machine' } as const;
    const trigger = buildTriggerDefinition({ when: value.when, enabled: true, sessionId: null });
    if (trigger?.kind !== 'schedule' || trigger.schedule.kind === 'once') return { ready: false, missing: 'schedule' } as const;
    const report = { kind: 'reading' } as const;
    const script = ProjectScriptRunInputV1Schema.safeParse({
        workspace: source.workspace,
        selection: { kind: 'named', name: source.name },
        expectedReading: source.expectedReading,
        choice: machineId === source.workspace.machineId ? { kind: 'primary' }
            : { kind: 'workers', destination: { kind: 'machine', machineId } },
        report,
    });
    if (!script.success) return { ready: false, missing: 'source' } as const;
    const { report: _report, ...scriptInput } = script.data;
    const condition = buildViewCheckCondition(value.side, value.limit, value.care, cooldownMs, value.notifyOnMissingUpdates);
    const definition = normalizeWorkflowIngress({ version: 1, blocks: [
        { kind: 'action', id: condition.series.producer.blockId, actionId: PROJECT_SCRIPT_RUN_ACTION_ID_V1, report, input: {
            ...Object.fromEntries(Object.entries(scriptInput).map(([field, entry]) => [field, { kind: 'literal', value: entry }])),
        } },
        { kind: 'action', id: 'notify', actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID, input: {
            title: { kind: 'literal', value: value.title }, message: value.message,
            ...Object.fromEntries(Object.entries(writeNotificationSendTo(value.sendTo)).map(([key, entry]) => [key, { kind: 'literal', value: entry }])),
        }, onlyWhen: { ...condition, series: { ...condition.series, path: [WORKFLOW_READING_RESULT_FIELD_V1] } } },
    ] });
    if (definition.kind !== 'parsed') return { ready: false, missing: 'source' } as const;
    return { ready: true, write: {
        target: { kind: 'inline' as const, definition: definition.definition },
        project: { machineId, directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 },
        trigger, executionTarget: { kind: 'session' as const }, inputs: {},
    } } as const;
}

export function readScriptCheck(set: WorkflowTriggerSetV1) {
    const trigger = set.triggers.length === 1 ? set.triggers[0] : undefined;
    const machineId = set.project?.machineId;
    if (!trigger || !machineId || set.target?.kind !== 'inline') return null;
    const [script, notice] = set.target.definition.blocks;
    if (script?.kind !== 'action' || script.actionId !== PROJECT_SCRIPT_RUN_ACTION_ID_V1
        || notice?.kind !== 'action' || notice.onlyWhen?.kind !== 'threshold') return null;
    const bindings = (input: typeof script.input) => Object.fromEntries(Object.entries(input)
        .flatMap(([key, binding]) => binding.kind === 'literal' ? [[key, binding.value]] : []));
    const input = ProjectScriptRunInputV1Schema.safeParse({ ...bindings(script.input), report: script.report });
    if (!input.success || input.data.selection.kind !== 'named' || !input.data.expectedReading) return null;
    const when = readTriggerWhen(trigger);
    const { title, message } = notice.input;
    if (when?.kind !== 'schedule' || title?.kind !== 'literal' || typeof title.value !== 'string' || message?.kind !== 'text') return null;
    const source: ScriptCheckSource = { workspace: input.data.workspace, name: input.data.selection.name, expectedReading: input.data.expectedReading };
    const value: ViewCheckValue = { side: notice.onlyWhen.direction, limit: notice.onlyWhen.threshold, title: title.value,
        message, when, care: readCare(notice.onlyWhen), sendTo: readNotificationSendTo(bindings(notice.input)),
        ...(notice.onlyWhen.notifyOnMissingUpdates ? { notifyOnMissingUpdates: true } : {}) };
    const rebuilt = buildScriptCheckWrite(source, value, machineId, notice.onlyWhen.cooldownMs);
    return rebuilt.ready && sameStrictJsonValue(rebuilt.write.target, set.target) && sameStrictJsonValue(rebuilt.write.project, set.project)
        ? { source, value, machineId, triggerId: trigger.id } : null;
}
