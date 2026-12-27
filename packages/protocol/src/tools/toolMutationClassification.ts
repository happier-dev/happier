import { CODE_INTELLIGENCE_ACTION_SPECS, isCodeIntelligenceEditPreview } from '../actions/codeIntelligenceActionFamily.js';
import { CODE_INTELLIGENCE_ACTION_IDS, readCodeIntelligenceWorkspaceEditSource } from '../actions/codeIntelligenceActionIdsV1.js';
import {
    createHappierActionToolNameIndex,
    isRecord,
    readHappierActionExecuteActionId,
    readHappierActionId,
    readHappierActionToolPayload,
} from '../actions/happierActionToolResult.js';

export type ToolMutationClassification =
    | 'read_only'
    | 'single_path'
    | 'patch'
    | 'path_pair'
    | 'opaque_executor'
    | 'container'
    | 'mutating_unknown';

function normalizeToolName(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const normalized = value.trim().toLowerCase();
    return normalized.length > 0 ? normalized : null;
}

const toolMutationClassificationByName: Readonly<Record<string, ToolMutationClassification>> = {
    askuserquestion: 'read_only',
    change_title: 'read_only',
    codesearch: 'read_only',
    codexdiff: 'read_only',
    codexreasoning: 'read_only',
    diff: 'read_only',
    exit_plan_mode: 'read_only',
    exitplanmode: 'read_only',
    geminidiff: 'read_only',
    geminireasoning: 'read_only',
    glob: 'read_only',
    grep: 'read_only',
    ls: 'read_only',
    notebookread: 'read_only',
    read: 'read_only',
    reasoning: 'read_only',
    search: 'read_only',
    think: 'read_only',
    todoread: 'read_only',
    todowrite: 'read_only',
    webfetch: 'read_only',
    websearch: 'read_only',
    workspaceindexingpermission: 'read_only',

    create_file: 'single_path',
    delete: 'single_path',
    delete_file: 'single_path',
    edit: 'single_path',
    edit_file: 'single_path',
    'file-edit': 'single_path',
    multiedit: 'single_path',
    notebookedit: 'single_path',
    write: 'single_path',
    write_file: 'single_path',

    apply_patch: 'patch',
    codexpatch: 'patch',
    geminipatch: 'patch',
    patch: 'patch',

    mkdir: 'path_pair',
    move: 'path_pair',
    rename: 'path_pair',
    rm: 'path_pair',
    unlink: 'path_pair',

    bash: 'opaque_executor',
    script: 'opaque_executor',
    codexbash: 'opaque_executor',
    exec: 'opaque_executor',
    execute: 'opaque_executor',
    geminibash: 'opaque_executor',
    shell: 'opaque_executor',

    subagent: 'container',
    subagentrun: 'container',
    task: 'container',
};
const codeActionNames = createHappierActionToolNameIndex(CODE_INTELLIGENCE_ACTION_SPECS.map(spec => ({
    actionId: spec.id, name: spec.bindings.mcpToolName,
})));

export { readCodeIntelligenceWorkspaceEditSource };

export function readCodeIntelligenceWorkspaceEditKind(
    source: ReturnType<typeof readCodeIntelligenceWorkspaceEditSource>,
    operands: unknown,
) {
    return source === 'reviewed_files' && isCodeIntelligenceEditPreview(operands) ? 'preview' : source;
}

export function resolveToolMutationClassification(toolName: string, input?: unknown): ToolMutationClassification | null {
    const normalizedToolName = normalizeToolName(toolName);
    if (!normalizedToolName) return null;
    const executedAction = normalizedToolName.endsWith('action_execute')
        ? readHappierActionExecuteActionId(normalizedToolName, input,
            (id): id is typeof CODE_INTELLIGENCE_ACTION_IDS[number] => CODE_INTELLIGENCE_ACTION_IDS.some(actionId => actionId === id))
        : null;
    const codeAction = executedAction ?? readHappierActionId(normalizedToolName, codeActionNames);
    if (codeAction) {
        const source = readCodeIntelligenceWorkspaceEditSource(codeAction);
        if (!source) return 'read_only';
        if (source !== 'reviewed_files') return 'patch';
        const payload = readHappierActionToolPayload(input);
        const operands = executedAction && isRecord(payload) ? readHappierActionToolPayload(payload.input) : payload;
        return readCodeIntelligenceWorkspaceEditKind(source, operands) === 'preview' ? 'read_only' : 'patch';
    }
    return toolMutationClassificationByName[normalizedToolName] ?? null;
}

export function isToolPotentiallyMutableForScm(toolName: string, input?: unknown): boolean {
    const classification = resolveToolMutationClassification(toolName, input);
    if (classification === null) return true;
    return classification !== 'read_only' && classification !== 'container';
}
