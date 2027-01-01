import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { PROJECT_SESSION_DEFAULTS_GET_ACTION_ID_V1, SETTINGS_GET_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/protocol';
import { SPAWN_CAPABILITIES_PREVIEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionCapabilitiesActionIdsV1';
import { buildAgentTargetKeyV2, type AgentExecutionTargetV1 } from '@happier-dev/plugin-sdk/agents';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import {
    TRIAGE_DEFAULT_FIX_ACTION_ID_V1,
    TRIAGE_READ_SESSION_HANDOFF_CHOICES_ACTION_REF_V1,
    TriageSessionHandoffChoicesV1Schema,
} from '@happier-dev/triage-protocol/v1';
import { expect, it } from 'vitest';

import { TRIAGE_AGENTS_BACKENDS_LIST_ACTION_ID_V1 } from '../sessions/agentTarget.js';
import { TRIAGE_PROJECTS_LIST_ACTION_ID_V1 } from '../sessions/projectCandidates.js';
import { TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1 } from '../sessions/actionResolution.js';
import { readTestCheckoutDefaults, readTestCheckoutSetting } from '../sessions/testkit/projectCheckout.test-support.js';
import { TRIAGE_PLUGIN } from '../manifest.js';
import { TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1 } from '../settings/actions.js';
import { createTestkitAccountKv } from '../settings/testkit/accountKv.test-support.js';
import { administerTriageAction } from './actionsCatalog.js';
import { TriageAdministerActionInputV1Schema } from './actionsCatalogProtocol.js';

it.each([
    { name: 'nothing saved', saved: {}, expected: { checkout: 'newWorktree' } },
    { name: 'Project folder beats Account worktree', saved: { project: 'same_folder', account: 'git_worktree' }, expected: { checkout: 'folder' } },
    { name: 'Preset worktree beats Project folder', checkout: 'create_worktree', saved: { project: 'same_folder' }, expected: { checkout: 'newWorktree' } },
    { name: 'Preset asks', checkout: 'ask', saved: {}, expected: { checkout: 'ask' } },
    { name: 'Project choice unavailable', saved: { unavailable: true }, expected: { checkoutUnavailable: true } },
] as const)('reports Fix’s checkout through the ordinary choices Action ($name)', async scenario => {
    const { saved, expected } = scenario;
    const checkout = 'checkout' in scenario ? scenario.checkout : undefined;
    const store = createTestkitAccountKv();
    expect(await administerTriageAction(TriageAdministerActionInputV1Schema.parse({
        v: 1, kind: 'update', actionId: TRIAGE_DEFAULT_FIX_ACTION_ID_V1, expectedRevision: 'absent',
        label: 'Fix', enabled: true, appliesTo: ['issue'], profileId: 'fix-profile', workspaceMode: 'repository',
        target: { kind: 'agent', promptInvocationId: null, delivery: 'send' },
    }), { catalog: store.catalog(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1), mintActionId: () => 'unused' }))
        .toMatchObject({ status: 'applied' });

    const agent = (pluginId: string, localId: string) => {
        const agentTarget: AgentExecutionTargetV1 = { kind: 'agent', identity: { pluginId, localId } };
        return { agentTarget, targetKey: buildAgentTargetKeyV2(agentTarget), enabled: true };
    };
    const preferred = agent('happier.agent.claude', 'claude');
    const accountDefault = agent('happier.agent.codex', 'codex');
    const repository = (name: string) => ({ kind: 'github' as const, deployment: 'https://github.com', repository: name });
    const unique = repository('acme/unique');
    const ambiguous = repository('acme/ambiguous');
    const project = (id: string, forge: ReturnType<typeof repository>) => ({
        projectKey: { id }, project: { serverId: 'home', projectKey: id }, serverId: 'home', machineId: 'computer', rootPath: `/repos/${id}`, label: id, forge,
        reachable: true, worktrees: [],
    });
    const calls: unknown[] = [];
    const execute = async (action: unknown, input: unknown, options?: { machineId?: string }) => {
        calls.push(action);
        // The host takes a separate placement for contributed Actions only; its own read theirs from the input.
        if (options?.machineId !== undefined) throw new Error('plugin_action_execution_placement_unavailable');
        if (action === PROJECT_SESSION_DEFAULTS_GET_ACTION_ID_V1) {
            return readTestCheckoutDefaults(input, saved, { serverId: 'home', projectKey: 'unique' });
        }
        if (action === SETTINGS_GET_ACTION_ID_V1) return readTestCheckoutSetting(input, saved);
        if (action === TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1) {
            return { items: [{ id: 'fix-profile', name: 'Fix', preferredAgentTargetKey: preferred.targetKey, checkout }], coverage: 'complete' };
        }
        if (action === TRIAGE_PROJECTS_LIST_ACTION_ID_V1) {
            return { items: [project('unique', unique), project('a', ambiguous), project('b', ambiguous)], truncated: false };
        }
        if (action === TRIAGE_AGENTS_BACKENDS_LIST_ACTION_ID_V1) {
            return { items: [{ ...preferred, agentId: 'claude' }, { ...accountDefault, agentId: 'codex' }], defaultTargetKey: accountDefault.targetKey };
        }
        if (action === SPAWN_CAPABILITIES_PREVIEW_ACTION_ID_V1) {
            return { ok: true, machinePlatform: 'posix', mcp: { strictMode: false, items: [], detected: [] }, skills: { items: [], plan: { plan: 'none', items: [], nativeDisables: [], diagnostics: [] } }, applyTiming: { mcp: { t: 'session_not_running' }, skills: { t: 'session_not_running' } }, startDecision: { agentId: (input as { agentId?: string }).agentId ?? 'claude', mode: 'default', outgoingAllowed: false } };
        }
        throw new Error('Unexpected host Action: ' + String(action));
    };
    const unexpectedService = () => { throw new Error('Unexpected host operation'); };
    const plugin = await createPluginTestkit({
        manifest: TRIAGE_PLUGIN.manifest,
        module: TRIAGE_PLUGIN,
        services: {
            actions: {
                // The host fixture supplies the ordinary inventory and requester choices.
                execute: execute as ActionsService['execute'],
                observe: unexpectedService,
                executeAdmittedTargetedOperation: unexpectedService,
                observeAdmittedTargetedOperation: unexpectedService,
                executeWithExecutionOrigin: unexpectedService,
                executeAdmittedTargetedOperationWithExecutionOrigin: unexpectedService,
            },
            storage: {
                get ephemeral() { return unexpectedService(); },
                get daemonSession() { return unexpectedService(); },
                get daemon() { return unexpectedService(); },
                account: { kv: store.kv, collection: unexpectedService },
            },
            targetedContributions: { observeForSelf: () => ({
                dispose() {},
                readCurrent: async () => ({ occurrenceId: 'catalog', sourceCustody: {
                    kind: 'bundled_first_party',
                    packagedRuntime: { kind: 'source_declaration', packageName: '@happier-dev/plugins-triage' },
                }, contributions: [] }),
            }) },
        },
    });
    try {
        const uniqueId = '00000000-0000-4000-8000-000000000001';
        const ambiguousId = '00000000-0000-4000-8000-000000000002';
        const result = await plugin.invokeAction(TRIAGE_READ_SESSION_HANDOFF_CHOICES_ACTION_REF_V1.localId, {
            v: 1, projection: 'sessionHandoff', task: 'fix', button: true,
            assignmentRepositories: [{ sourceId: uniqueId, repository: unique }, { sourceId: ambiguousId, repository: ambiguous }],
        }, { surface: 'plugin', accountScope: { serverId: 'home', accountId: 'person' } });
        expect(TriageSessionHandoffChoicesV1Schema.parse(result)).toMatchObject({
            kind: 'choices', assignment: {
                placements: [{ sourceId: uniqueId, serverId: 'home', machineId: 'computer', directory: '/repos/unique', ...expected }],
                defaultResponderId: preferred.targetKey,
            },
        });
        calls.length = 0;
        const selectedResult = await plugin.invokeAction(TRIAGE_READ_SESSION_HANDOFF_CHOICES_ACTION_REF_V1.localId, {
            v: 1, projection: 'sessionHandoff', task: 'fix', button: true,
            assignmentStart: { machineId: 'computer', directory: '/repos/unique',
                outgoingAction: { pluginId: 'acme.forge', localId: 'comment/create' },
                agentChoice: { kind: 'target', targetKey: accountDefault.targetKey } },
        }, { surface: 'plugin', accountScope: { serverId: 'home', accountId: 'person' } });
        expect(calls).toEqual([
            TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1,
            TRIAGE_AGENTS_BACKENDS_LIST_ACTION_ID_V1,
            SPAWN_CAPABILITIES_PREVIEW_ACTION_ID_V1,
        ]);
        expect(TriageSessionHandoffChoicesV1Schema.parse(selectedResult)).toMatchObject({
            assignment: { startDecision: { agentId: 'codex' } },
        });
    } finally {
        await plugin.dispose();
    }
});
