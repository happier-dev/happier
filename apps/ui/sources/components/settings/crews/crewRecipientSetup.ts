import { createActionExecuteFailureError, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { CrewRecipientChoicesV1 } from '@happier-dev/protocol/account/settings/accountSettings';
import type { AccountProfile } from '@happier-dev/protocol/account/profile';
import type { BotTemplateSetupSelectionsV1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import { prepareBotTemplateSetupV1, type BotTemplateSoftwareFactV1 } from '@happier-dev/protocol/bots/templates/botTemplateOperations';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { MachineSetupApplyResultV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { bindBotTemplateMcpDefinitionV1 } from '@happier-dev/protocol/mcp/servers/portableMcpDefinitionV1';
import { uniqueMcpServerNameV1 } from '@happier-dev/protocol/mcp/servers/serverCatalogV1';
import { MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/mcp/servers/serverActionsV1';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { SetupNeedsV1 } from '@happier-dev/protocol/sessions/creation/setupNeedsV1';
import type { ValueRefV1 } from '@happier-dev/protocol/valueRefs/valueRefV1';

import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { prepareMachineSetupSoftwareApplyInput } from '@/components/settings/machines/managed/machineSetupSoftware';
import { randomUUID } from '@/platform/randomUUID';
import { resolveQualifiedConnectedAccountServiceKey } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { classifyHomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';
import type { McpServerCatalogValueSnapshot } from '@/sync/store/settings/mcpServerCatalogSnapshot';
import { saveCrewRecipientChoices, type CrewRecipientChoice, type SavedCrewRecipientTarget } from './crewRecipientChoices';

export type CrewNeedReadiness = 'ready' | 'missing' | 'unknown';
export type CrewNeedReadinessByKind = Readonly<Record<keyof SetupNeedsV1, Readonly<Record<string, CrewNeedReadiness>>>>;
export type CrewSoftwareSelections = BotTemplateSetupSelectionsV1['software'];
export type CrewMcpNeedSelection = Readonly<{ kind: 'existing'; serverId: string }> | Readonly<{
    kind: 'import'; definition: SetupNeedsV1['mcpServers'][number]['definition'];
    inputs: Readonly<Record<string, ValueRefV1>>;
}>;
type AccountFacts = Readonly<AccountProfile['connectedAccountsV4']>;
type SetupExecution = Pick<ReturnType<typeof useMountedActionExecution>, 'execute' | 'isCurrent'> &
    Readonly<{ binding?: Readonly<{ scope: ServerAccountScope }> | null }>;

export function projectCrewNeedReadiness({ needs, choices, accountStatus, softwareFacts, mcpServerIds }: Readonly<{
    needs: SetupNeedsV1;
    choices?: CrewRecipientChoicesV1;
    accountStatus: AccountFacts | 'unknown';
    softwareFacts: readonly BotTemplateSoftwareFactV1[];
    mcpServerIds: readonly string[] | null;
}>): CrewNeedReadinessByKind {
    return {
        connectedAccounts: Object.fromEntries(needs.connectedAccounts.map(need => {
            const service = parseQualifiedPluginContributionKey(resolveQualifiedConnectedAccountServiceKey(need.serviceId));
            const status = !service || accountStatus === 'unknown' ? 'unknown' : accountStatus.some(({ ref, status }) =>
                status === 'connected' && ref.service.pluginId === service.pluginId && ref.service.localId === service.localId)
                ? 'ready' : 'missing';
            return [need.key, status];
        })),
        software: Object.fromEntries(needs.software.map(need => {
            const fact = softwareFacts.find(candidate => candidate.key === need.key);
            return [need.key, fact?.status === 'found' ? 'ready' : fact?.status ?? 'unknown'];
        })),
        mcpServers: Object.fromEntries(needs.mcpServers.map(need => {
            const serverId = choices?.mcpServers.find(choice => choice.key === need.key)?.serverId;
            return [need.key, !mcpServerIds ? 'unknown' : serverId && mcpServerIds.includes(serverId) ? 'ready' : 'missing'];
        })),
    };
}

function refuse(code: string): never {
    throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code });
}

function assertCurrentRecipient(target: SavedCrewRecipientTarget, execution: SetupExecution) {
    if (!areServerAccountScopesEqual(target.scope, execution.binding?.scope) || !execution.isCurrent()) {
        refuse('action_account_scope_changed');
    }
}

function requireCompleted(result: ActionExecuteResult) {
    if (!result.ok) throw createActionExecuteFailureError(result);
    const outcome = classifyHomeActionOutcome(result);
    if (outcome.kind !== 'completed') return refuse('approval_required');
    return outcome.result;
}

type CrewBindingSettlement<T> = Readonly<{ effect: T; saved: true } | { effect: T; saved: false; bindingError: unknown }>;
async function remember<T>(target: SavedCrewRecipientTarget, choice: CrewRecipientChoice, effect: T): Promise<CrewBindingSettlement<T>> {
    try {
        await saveCrewRecipientChoices(target, choice);
        return { effect, saved: true };
    } catch (bindingError) {
        // Keep the successful effect (including its catalog/operation id) available for visible recovery.
        return { effect, saved: false, bindingError };
    }
}

export async function setCrewMcpNeed({ target, needs, needKey, selection, catalog, execution }: Readonly<{
    target: SavedCrewRecipientTarget;
    needs: SetupNeedsV1['mcpServers'];
    needKey: string;
    selection: CrewMcpNeedSelection;
    catalog: McpServerCatalogValueSnapshot;
    execution: SetupExecution;
}>) {
    assertCurrentRecipient(target, execution);
    const need = needs.find(entry => entry.key === needKey);
    if (!need) return refuse('invalid_parameters');
    if (catalog.status !== 'ready' || catalog.authority !== 'active' || catalog.stale || !catalog.value) {
        return refuse('mcp_catalog_unavailable');
    }
    const { servers } = catalog.value;
    let serverId: string;
    if (selection.kind === 'existing') {
        if (!servers.some(server => server.id === selection.serverId)) return refuse('mcp_catalog_unavailable');
        serverId = selection.serverId;
    } else {
        if (!sameStrictJsonValue(selection.definition, need.definition)) return refuse('plan_changed');
        const bound = bindBotTemplateMcpDefinitionV1({ definition: need.definition, inputs: selection.inputs,
            id: randomUUID(), nowMs: Date.now() });
        const entry = { ...bound, name: uniqueMcpServerNameV1(bound.name, servers) };
        const result = await execution.execute('mcp.servers.create', {
            expectedRevision: catalog.revision, entry, where: { kind: 'replace', rules: [] },
        });
        const receipt = MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1['mcp.servers.create'].parse(requireCompleted(result));
        if (!('serverId' in receipt)) return refuse('invalid_action_output');
        serverId = receipt.serverId;
    }
    return remember(target, { kind: 'mcpServer', key: need.key, serverId }, { serverId });
}

export async function applyCrewSoftwareNeeds({ target, machine, needs, choices, execution }: Readonly<{
    target: SavedCrewRecipientTarget;
    machine: Readonly<{ homeId: string; machineId: string }>;
    needs: SetupNeedsV1['software'];
    choices: CrewSoftwareSelections;
    execution: SetupExecution;
}>) {
    assertCurrentRecipient(target, execution);
    const chosenKeys = new Set(choices.map(choice => choice.key));
    if (!chosenKeys.size) return refuse('invalid_parameters');
    const { machineSetup } = prepareBotTemplateSetupV1({
        software: needs.filter(need => chosenKeys.has(need.key)), connectedAccounts: [], mcpServers: [],
    }, { software: choices, accounts: [], mcpServers: [] });
    let effect: { operationId: string } | null = null;
    if (machineSetup) {
        // The normal Software owner keeps existing direct items and preset sources when adding recipes.
        const plan = await prepareMachineSetupSoftwareApplyInput({ ...machine,
            executeAction: (action, input, context) => execution.execute(action, input, { signal: context?.signal }),
            context: { surface: 'ui', authority: 'present_user', serverId: target.scope.serverId,
                expectedAccountId: target.scope.accountId },
            targets: [machine], selectedMachineId: machine.machineId, setup: machineSetup, isCurrent: execution.isCurrent,
        });
        if (!plan.ok) throw createActionExecuteFailureError(plan);
        const applied = await execution.execute('machines.setup.apply', plan.input);
        effect = MachineSetupApplyResultV1Schema.parse(requireCompleted(applied));
    }
    return remember(target, { kind: 'software', machineId: machine.machineId,
        choices: choices.map(({ key, selection }) => ({ key, action: selection.action })) }, effect);
}
