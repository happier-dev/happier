import { PROJECT_SCRIPT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { ProjectScriptRunInputV1Schema } from '@happier-dev/protocol/actions/projectScriptRunInputV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowReadingBasisV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { WORKFLOW_READING_RESULT_FIELD_V1 } from '@happier-dev/protocol/workflows/workflowReportDeclarationV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { readNotificationSendTo, readTriggerWhen } from '../triggers/sessionTriggerForm';
import { buildCheckMessage, buildComputerNumberCheckWrite, buildViewCheckCondition, missingLimit, readCare, readCheckInvestigation, type ViewCheckValue, type WrittenCheckSource } from './viewCheck';

export type ScriptCheckSource = Readonly<{
    workspace: WorkspaceAddressV1;
    name: string;
    expectedReading: WorkflowReadingBasisV1;
}>;

export function buildScriptCheckMessage(write: (value: string) => string, valueLabel: string) {
    return buildCheckMessage(write, valueLabel, [WORKFLOW_READING_RESULT_FIELD_V1, 'value']);
}

export function scriptCheckSource(source: ScriptCheckSource): WrittenCheckSource {
    return { granularity: 'reading', unit: source.expectedReading.unit, write: (value, machineId, cooldownMs) => {
        const built = buildScriptCheckWrite(source, value, machineId, cooldownMs);
        return built.ready || built.missing !== 'source' ? built : { ready: false, missing: 'schedule' };
    } };
}

/** Prepares the ordinary trigger write for review. The script runs only through the saved trigger. */
export function buildScriptCheckWrite(source: ScriptCheckSource, value: ViewCheckValue, machineId: string | null, cooldownMs?: number) {
    const missing = missingLimit(value);
    if (missing || value.limit === null) return { ready: false, missing: missing ?? 'limit' } as const;
    if (machineId === null) return { ready: false, missing: 'machine' } as const;
    if (value.when.once !== undefined) return { ready: false, missing: 'schedule' } as const;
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
    return buildComputerNumberCheckWrite(value, machineId, {
        kind: 'action', id: condition.series.producer.blockId, actionId: PROJECT_SCRIPT_RUN_ACTION_ID_V1, report,
        input: Object.fromEntries(Object.entries(scriptInput).map(([field, entry]) => [field, { kind: 'literal', value: entry }])),
    }, { ...condition, series: { ...condition.series, path: [WORKFLOW_READING_RESULT_FIELD_V1] } });
}

export function readScriptCheck(set: WorkflowTriggerSetV1) {
    const trigger = set.triggers.length === 1 ? set.triggers[0] : undefined;
    const machineId = set.project?.machineId;
    if (!trigger || !machineId || set.target?.kind !== 'inline') return null;
    const [script, notice, followup] = set.target.definition.blocks;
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
    const investigation = readCheckInvestigation(followup, notice.id, set.project);
    const value: ViewCheckValue = { side: notice.onlyWhen.direction, limit: notice.onlyWhen.threshold, title: title.value,
        message, when, care: readCare(notice.onlyWhen), sendTo: readNotificationSendTo(bindings(notice.input)),
        ...(investigation ? { investigation } : {}),
        ...(notice.onlyWhen.notifyOnMissingUpdates ? { notifyOnMissingUpdates: true } : {}) };
    const rebuilt = buildScriptCheckWrite(source, value, machineId, notice.onlyWhen.cooldownMs);
    return rebuilt.ready && sameStrictJsonValue(rebuilt.write.target, set.target) && sameStrictJsonValue(rebuilt.write.project, set.project)
        ? { source, value, machineId, triggerId: trigger.id } : null;
}
