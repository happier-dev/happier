import { parsePermissionIntentAlias } from '@happier-dev/agents/permissions';
import type { CrewArtifactV1, CrewRowV1 } from '@happier-dev/protocol/sessions';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readAuthoredSessionModelSelection } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { listWorkflowAcceptedLeafSelectionsV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1, type WorkflowStepExecutionSelection } from '@happier-dev/protocol/workflows/workflowV1';

import { projectStartPresetEditorSetup } from '@/components/profiles/edit/projectPresetEditorSetup';
import { applySetupAuthoringSelection, EMPTY_SESSION_SETUP, writeSetupConfiguration } from '@/components/sessions/authoring/customAgent/setupAuthoringSelection';
import { resolveWorkflowRunDisplayName, formatWorkflowRunDisplayName } from '@/components/workflows/presentation/workflowRunDisplayName';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';

type RunContent = Pick<WorkflowRunGetResultV1, 'run' | 'authoredDefinition' | 'acceptedContext'>;

/** What a step can set itself. One that sets none of it runs on the setup its Run was started with. */
const SETUP_FIELDS = ['roleId', 'engine', 'agentTarget', 'modelSelection', 'acpSessionModeId', 'sessionConfigOptionOverrides',
    'permissionMode', 'approvalProfileId', 'allowedTools', 'unlistedTools', 'environmentVariables', 'workspace'] as const;

/** The Agents this Run was accepted with, in step order. Somebody else's Run has none to use again. */
function listRunAgents({ run, authoredDefinition, acceptedContext }: RunContent, accountId: string) {
    if (run.ownerAccountId !== accountId) return [];
    const blocksOf = (source: WorkflowDefinitionV1) =>
        new Map(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(source)).map(block => [block.id, block]));
    const blocksBySource = new Map(Object.entries({ ...acceptedContext.frozenChildren, $root: authoredDefinition })
        .map(([sourceKey, source]) => [sourceKey, blocksOf(source)]));
    return acceptedContext.materializedLeaves.filter(leaf => leaf.kind === 'step').flatMap(leaf => {
        const ofRun = leaf.sourceKey === '$root';
        const block = blocksBySource.get(leaf.sourceKey)?.get(leaf.blockId);
        const execution: object | undefined = block?.kind === 'step' ? block.execution : undefined;
        const onRunSetup = ofRun && block?.kind === 'step' && !SETUP_FIELDS.some(field => execution && field in execution);
        return listWorkflowAcceptedLeafSelectionsV1(leaf).flatMap(({ selection, role, executionTarget, approvalProfileSource }) =>
            selection.agentTarget ? [{ agentTarget: selection.agentTarget, selection, roleId: role?.roleId, executionTarget, approvalProfileSource, block, onRunSetup }] : []);
    });
}

/** When an option was chosen says nothing about two setups being the same. */
function readOptions(selection: WorkflowStepExecutionSelection, now: number): WorkflowStepExecutionSelection['sessionConfigOptionOverrides'] {
    const options = selection.sessionConfigOptionOverrides;
    return options && { ...options, updatedAt: now,
        overrides: Object.fromEntries(Object.entries(options.overrides).map(([id, option]) => [id, { ...option, updatedAt: now }])) };
}

function readModel(selection: WorkflowStepExecutionSelection, now: number) {
    const model = readAuthoredSessionModelSelection(selection);
    return model && { ...model, updatedAt: now };
}

/** The setup a Run was started with, as an unsaved Preset: the one its steps follow, or the one they all have. */
export function projectRunPresetSetup(content: RunContent, { serverId, accountId }: ServerAccountScope) {
    const agents = listRunAgents(content, accountId);
    const { project } = content.acceptedContext.workspaceTarget ?? {};
    const now = Date.now();
    const setups = (agents.some(agent => agent.onRunSetup) ? agents.filter(agent => agent.onRunSetup) : agents)
        .map(({ agentTarget, selection, approvalProfileSource }) => {
            const { allowedTools, unlistedTools, permissionMode } = selection;
            const unset = { value: null, updatedAtMs: now };
            const { setup, removed } = projectStartPresetEditorSetup({
                agentTarget, modelSelection: readModel(selection, now),
                configuration: writeSetupConfiguration(allowedTools || unlistedTools ? { mode: unset, model: unset, permissionIntent: unset, options: {},
                    ...(allowedTools ? { allowedTools } : {}), ...(unlistedTools ? { unlistedTools } : {}) } : undefined,
                { acpSessionModeId: selection.acpSessionModeId, sessionConfigOptionOverrides: readOptions(selection, now) }, now),
                placement: project?.machineId ? { fixed: { serverId, machineId: project.machineId }, directoryIntent: { kind: 'path', path: project.directory } } : undefined,
                permissionMode: parsePermissionIntentAlias(permissionMode) ?? undefined,
                // A trigger's or an outside start's approval rules belong to that start.
                approvalProfileId: approvalProfileSource === 'workflow' || approvalProfileSource === 'step' ? selection.approvalProfileId : undefined,
                newWorktree: selection.workspace?.kind === 'new_worktree',
            });
            return { setup, removed: Object.keys(selection.environmentVariables ?? {}).length > 0 && !removed.includes('environment')
                ? [...removed, 'environment' as const] : removed };
        });
    const [first] = setups;
    return first && setups.every(({ setup }) => sameStrictJsonValue(setup, first.setup, { omitUndefinedObjectMembers: true })) ? first : null;
}

/**
 * The team of a Run as an unsaved Crew: one row for each different Agent setup, the one the Run was started with
 * leading. What a step was asked stays with the Run. Permissions and accounts follow whoever starts the Crew.
 */
export function projectRunCrewDraft(content: RunContent, accountId: string): CrewArtifactV1 | null {
    const now = Date.now();
    const rows: Readonly<{ row: CrewRowV1; onRunSetup: boolean }>[] = [];
    for (const { agentTarget, selection, roleId, executionTarget, block, onRunSetup } of listRunAgents(content, accountId)) {
        const setup: CrewRowV1['setup'] = { kind: 'custom', setup: applySetupAuthoringSelection(EMPTY_SESSION_SETUP, {
            agentTarget, modelSelection: readModel(selection, now), acpSessionModeId: selection.acpSessionModeId,
            sessionConfigOptionOverrides: readOptions(selection, now),
        }, now) };
        if (rows.some(({ row }) => row.roleId === roleId && sameStrictJsonValue(row.setup, setup, { omitUndefinedObjectMembers: true }))) continue;
        const label = block?.name?.trim() || (roleId || !block ? undefined : workflowBlockReferenceLabel(block));
        rows.push({ onRunSetup, row: { rowId: `agent-${rows.length + 1}`, as: executionTarget.kind === 'session' ? 'session' : 'subagent', job: '',
            ...(roleId ? { roleId } : {}), ...(label ? { label } : {}), setup } });
    }
    const lead = rows.find(({ onRunSetup }) => onRunSetup) ?? rows[0];
    if (!lead || rows.length < 2) return null;
    return { name: content.acceptedContext.metadata?.title ?? '', lead: { ...lead.row, as: 'session' },
        members: rows.filter(entry => entry !== lead).map(({ row }) => row) };
}

/** The Run's own name, for what was made from it. */
export function runDraftName({ run, acceptedContext }: RunContent): string {
    return formatWorkflowRunDisplayName(resolveWorkflowRunDisplayName(undefined, acceptedContext), run.state);
}
