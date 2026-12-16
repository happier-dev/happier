import { describe, expect, it } from 'vitest';
import { createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { buildAgentTargetKeyV2, type AgentExecutionTargetV1 } from '@happier-dev/plugin-sdk/agents';
import { PluginUiOpenNewSessionRequestV1Schema } from '@happier-dev/protocol/plugins/ui';

import { TriageReadActionsResultV1Schema } from '../actions/actionsCatalogProtocol.js';
import { TriageRunConfiguredActionInputV1Schema } from '../actions/configuredActionRunProtocol.js';
import type { TriageActionV1 } from '../settings/actions.js';
import { runTriageConfiguredHandoffV1 } from './configuredActionRun.js';
import { testkitTriageActionId as triageBoundaryActionId } from './testkit/entrySessionTestkit.test-support.js';

describe('ordinary Add instructions compose handoff on a failed Worker deployment receipt', () => {
    it.each(['single', 'ambiguous'] as const)(
        'emits a strict PluginUiOpenNewSessionRequestV1 payload with projectQuery and without candidates (%s placement)',
        async (placementKind) => {
        const subject = {
            kind: 'deploymentReceipt',
            serverId: 'server-a',
            environmentId: 'env-worker-31h',
            deploymentId: 'dep-failed-31h',
        } as const;
        const controllerMachineId = 'eadc2422-b42b-478d-97b1-af9b530d5f08';
        const agentTarget: AgentExecutionTargetV1 = {
            kind: 'agent',
            identity: { pluginId: 'happier.example.agent', localId: 'example' },
        };
        const targetKey = buildAgentTargetKeyV2(agentTarget);
        const configuredAction = {
            actionId: 'investigate',
            label: 'Investigate',
            enabled: true,
            appliesTo: ['issue'],
            profileId: null,
            workspaceMode: 'repository',
            target: {
                kind: 'agent',
                promptInvocationId: null,
                seededFallbackInstruction: 'Investigate this failed deployment.',
                delivery: 'send',
            },
        } as const satisfies TriageActionV1;
        const catalog = TriageReadActionsResultV1Schema.parse({
            v: 1,
            availability: 'parsed',
            revision: '1',
            actions: [configuredAction],
        });

        const openNewSessionPayloads: unknown[] = [];
        const host = {
            version: () => ({ methods: ['openNewSession'] }),
            context: async () => ({ accountScope: { serverId: 'server-a', accountId: 'account-a' } }),
            openNewSession: async (payload: unknown) => {
                openNewSessionPayloads.push(payload);
            },
            executeAction: async (id: string) => {
                if (triageBoundaryActionId(id) === 'actions/read-v1') return catalog;
                if (id === 'deployments.receipts.get') {
                    return {
                        ok: true,
                        deployment: createDeploymentReceiptHeaderV1({
                            id: subject.deploymentId,
                            environmentId: subject.environmentId,
                            state: 'failed',
                            acceptedExecution: {
                                v: 1,
                                controller: { machineId: controllerMachineId, installationId: 'installed' },
                            },
                        }),
                    };
                }
                if (id === 'deployments.environments.get') {
                    return {
                        ok: true,
                        environment: {
                            id: subject.environmentId,
                            projectSourceId: 'project-source',
                            controllerMachineId,
                        },
                    };
                }
                if (id === 'artifact.get') return { artifact: null };
                if (id === 'localServices.launcher.snapshot') {
                    return { v: 1, machineId: controllerMachineId, updatedAt: 1, targets: [] };
                }
                if (id === 'sessions.spawn.profiles.list') {
                    return {
                        items: [{
                            id: 'standalone-profile',
                            name: 'Standalone Profile',
                            preferredAgentTargetKey: targetKey,
                        }],
                    };
                }
                if (id === 'agents.backends.list') {
                    return {
                        items: [{ targetKey, agentTarget, enabled: true }],
                        defaultTargetKey: targetKey,
                    };
                }
                if (id === 'projects.list') {
                    const first = {
                        projectKey: { id: 'workspace-a' },
                        serverId: 'server-a',
                        machineId: controllerMachineId,
                        rootPath: '/repos/worker-a',
                        sourceId: 'project-source',
                        reachable: true,
                        worktrees: [],
                    };
                    return {
                        items: placementKind === 'single'
                            ? [first]
                            : [
                                first,
                                {
                                    ...first,
                                    projectKey: { id: 'workspace-b' },
                                    rootPath: '/repos/worker-b',
                                },
                            ],
                        truncated: false,
                    };
                }
                throw new Error(`Unexpected host Action ${id}`);
            },
        };

        const parsedInput = TriageRunConfiguredActionInputV1Schema.parse({
            v: 1,
            handoff: {
                task: 'investigate',
                configuredActionId: 'investigate',
                context: { kind: 'failure', subject },
                evidence: [{ kind: 'failure', subject }],
                sessionChoice: { kind: 'new' },
                agentChoice: { kind: 'profile', profileId: 'standalone-profile' },
                delivery: 'compose',
            },
        });
        if (!('handoff' in parsedInput)) throw new Error('Expected public handoff input');

        const result = await runTriageConfiguredHandoffV1(
            host as unknown as Parameters<typeof runTriageConfiguredHandoffV1>[0],
            parsedInput.handoff,
            { entries: [], signal: new AbortController().signal },
        );

        expect(result.handoff).toEqual({ kind: 'composed', destination: { kind: 'newSessionDraft' } });
        expect(openNewSessionPayloads).toHaveLength(1);

        const payload = openNewSessionPayloads[0] as Record<string, unknown>;
        expect('candidates' in payload).toBe(false);
        expect(payload).toMatchObject({
            profileId: 'standalone-profile',
            projectQuery: { kind: 'saved' },
            ...(placementKind === 'single'
                ? { placement: { kind: 'exactTarget', serverId: 'server-a', machineId: controllerMachineId, directory: '/repos/worker-a' } }
                : {}),
        });

        const validated = PluginUiOpenNewSessionRequestV1Schema.safeParse(payload);
        expect(validated.success, validated.success ? undefined : JSON.stringify(validated.error.issues)).toBe(true);
    });
});
