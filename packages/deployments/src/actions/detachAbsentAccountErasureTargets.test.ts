import { describe, expect, it, vi } from 'vitest';
import {
    detachConfirmedAbsentDeploymentTargetsForAccountErasureV1,
    readAccountErasureProviderResourceBlockerV1,
    type DetachAbsentAccountErasureTargetsPortsV1,
} from './detachAbsentAccountErasureTargets.js';
import type { DeploymentEnvironmentHeaderV1, DeploymentTargetLinkHeaderV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectAccountErasureDeploymentActionDetailsV1 } from '@happier-dev/protocol/home/governance';

function makeEnv(id: string, revision = 1): DeploymentEnvironmentHeaderV1 {
    return {
        v: 1,
        id,
        serverId: 'home-1',
        projectSourceId: 'src-1',
        revision,
        protection: 'nonProduction',
        purpose: 'standard',
        deployerMode: 'managers',
        dataEditorMode: 'off',
        dataAgentAccess: 'read',
        controllerMachineId: 'machine-1',
        contentArtifactId: `art-env-${id}`,
        contentHeaderVersion: 1,
        contentBodyVersion: 1,
        createdByAccountId: 'acct-1',
        createdAtMs: 1,
        updatedAtMs: 1,
        capabilities: { read: true, deploy: true, manageTargets: true, manageBindings: true, manageEnvironment: true, manageDeployers: true },
    };
}

function makePluginLink(environmentId: string, id: string, state: DeploymentTargetLinkHeaderV1['state'] = 'provisioned', targetKind = 'vercel'): DeploymentTargetLinkHeaderV1 {
    return {
        v: 1,
        id,
        environmentId,
        revision: 2,
        role: 'runtime',
        source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.vercel', localId: 'vercel' } },
        targetKind,
        state,
        machines: [],
        members: [],
        machineId: 'machine-1',
        installationId: 'inst-1',
        contentArtifactId: `art-link-${id}`,
        contentHeaderVersion: 1,
        contentBodyVersion: 1,
        createdByAccountId: 'acct-1',
        createdAtMs: 1,
        updatedAtMs: 1,
    };
}

function makeLinkDoc(artifactId: string, providerResourceId: string, accountKind: 'account' | 'team' = 'account') {
    const account = { service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' }, accountId: 'vc-acct-1' };
    return {
        artifactId,
        revision: { headerVersion: 1, bodyVersion: 1 },
        header: {
            kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
            title: 'Vercel',
        },
        body: JSON.stringify({
            credentialPrincipal: accountKind === 'account'
                ? {
                    kind: 'account',
                    accountId: 'acct-1',
                    purpose: { consumer: { pluginId: 'happier.deploy.vercel', localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
                    target: { kind: 'account', account },
                }
                : {
                    kind: 'team',
                    teamId: 'team-1',
                    purpose: { consumer: { pluginId: 'happier.deploy.vercel', localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
                    target: { kind: 'teamResource', teamId: 'team-1', resourceId: 'res-1' },
                },
            providerIdentity: { providerAccountId: 'team_exact', providerResourceId, providerEnvironment: 'production' },
            providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
        }),
    };
}

describe('detachConfirmedAbsentDeploymentTargetsForAccountErasureV1', () => {
    it('extracts only provider_resource deployment cleanup blockers from account-erasure errors', () => {
        const blocker = { reason: 'provider_resource' as const, environmentId: 'env-1', targetLinkId: 'link-1', targetKind: 'vercel' };
        const error = createActionExecuteFailureError({
            ok: false,
            error: 'account_erasure_deployment_cleanup_required',
            errorCode: 'account_erasure_deployment_cleanup_required',
            effectAttempted: false,
            details: projectAccountErasureDeploymentActionDetailsV1(blocker),
        });
        expect(readAccountErasureProviderResourceBlockerV1(error)).toEqual(blocker);

        const nonProviderError = createActionExecuteFailureError({
            ok: false,
            error: 'account_erasure_deployment_cleanup_required',
            errorCode: 'account_erasure_deployment_cleanup_required',
            effectAttempted: false,
            details: projectAccountErasureDeploymentActionDetailsV1({ reason: 'running_work', deploymentId: 'dep-1' }),
        });
        expect(readAccountErasureProviderResourceBlockerV1(nonProviderError)).toBeNull();
    });

    it('observes blocking plugin links and detaches only those confirmed providerResourceAbsent: true (R5/R6 multi-Environment sequence)', async () => {
        const env1 = makeEnv('env-1', 3);
        const env2 = makeEnv('env-2', 4);
        const link1 = makePluginLink('env-1', 'link-1', 'provisioned');
        const link2 = makePluginLink('env-2', 'link-2', 'deployed');

        const observedCalls: unknown[] = [];
        const unlinkCalls: unknown[] = [];
        let reqSeq = 0;

        const ports: DetachAbsentAccountErasureTargetsPortsV1 = {
            assertCurrent: vi.fn(),
            listEnvironments: vi.fn(async () => ({ ok: true as const, items: [env1, env2] })),
            readEnvironment: vi.fn(async id => ({
                ok: true as const,
                environment: id === 'env-1' ? env1 : env2,
                targetLinks: [id === 'env-1' ? link1 : link2],
            })),
            readTargetLinkContent: vi.fn(async artifactId => makeLinkDoc(artifactId, artifactId === 'art-link-link-1' ? 'prj_1' : 'prj_2')),
            readObserveActionId: vi.fn(async () => 'happier.deploy.vercel:observe'),
            observeProviderResource: vi.fn(async args => {
                observedCalls.push(args);
                return { ok: true as const, result: { v: 1, state: 'succeeded', providerResourceAbsent: true, observedAtMs: 100 } };
            }),
            unlinkTarget: vi.fn(async input => {
                unlinkCalls.push(input);
                return {
                    ok: true as const,
                    environmentId: input.environmentId,
                    revision: input.expectedRevision + 1,
                    targetLinkId: input.targetLinkId,
                    targetLinkRevision: input.expectedTargetLinkRevision + 1,
                    detached: true,
                };
            }),
        };

        const result = await detachConfirmedAbsentDeploymentTargetsForAccountErasureV1({
            blocker: { reason: 'provider_resource', environmentId: 'env-1', targetLinkId: 'link-1', targetKind: 'vercel' },
            eraserAccountId: 'acct-1',
            createRequestKey: () => `req-${++reqSeq}`,
        }, ports);

        expect(result).toEqual({ detachedCount: 2 });
        expect(observedCalls).toHaveLength(2);
        expect(observedCalls[0]).toMatchObject({
            machineId: 'machine-1',
            actionId: 'happier.deploy.vercel:observe',
            input: {
                environmentId: 'env-1',
                targetLinkId: 'link-1',
                deploymentId: 'link-1',
                expectedDeploymentRevision: 2,
                operation: 'teardown',
                providerIdentity: { providerResourceId: 'prj_1' },
            },
        });
        expect(unlinkCalls).toEqual([
            expect.objectContaining({ environmentId: 'env-1', targetLinkId: 'link-1', expectedRevision: 3, expectedTargetLinkRevision: 2, detachKeepRunning: true }),
            expect.objectContaining({ environmentId: 'env-2', targetLinkId: 'link-2', expectedRevision: 4, expectedTargetLinkRevision: 2, detachKeepRunning: true }),
        ]);
    });

    it.each([
        { label: 'resource still present (outcome_unknown)', outcome: { ok: false as const, errorCode: 'outcome_unknown' } },
        { label: 'provider unreachable (throws)', throws: true },
        { label: 'observe succeeded without providerResourceAbsent: true', outcome: { ok: true as const, result: { v: 1, state: 'succeeded', observedAtMs: 100 } } },
    ])('does NOT unlink when $label', async scenario => {
        const env1 = makeEnv('env-1', 1);
        const link1 = makePluginLink('env-1', 'link-1', 'provisioned');
        const unlinkTarget = vi.fn();

        const ports: DetachAbsentAccountErasureTargetsPortsV1 = {
            assertCurrent: vi.fn(),
            readEnvironment: vi.fn(async () => ({ ok: true as const, environment: env1, targetLinks: [link1] })),
            readTargetLinkContent: vi.fn(async artifactId => makeLinkDoc(artifactId, 'prj_still_live')),
            readObserveActionId: vi.fn(async () => 'happier.deploy.vercel:observe'),
            observeProviderResource: vi.fn(async () => {
                if ('throws' in scenario && scenario.throws) throw new Error('network_down');
                return scenario.outcome!;
            }),
            unlinkTarget,
        };

        const result = await detachConfirmedAbsentDeploymentTargetsForAccountErasureV1({
            blocker: { reason: 'provider_resource', environmentId: 'env-1', targetLinkId: 'link-1', targetKind: 'vercel' },
            eraserAccountId: 'acct-1',
            createRequestKey: () => 'req-1',
        }, ports);

        expect(result).toEqual({ detachedCount: 0 });
        expect(unlinkTarget).not.toHaveBeenCalled();
    });

    it('skips non-provider_resource blockers and Team-owned credential principals', async () => {
        const observeProviderResource = vi.fn();
        const unlinkTarget = vi.fn();
        const env1 = makeEnv('env-1', 1);
        const link1 = makePluginLink('env-1', 'link-1', 'provisioned');

        const ports: DetachAbsentAccountErasureTargetsPortsV1 = {
            assertCurrent: vi.fn(),
            readEnvironment: vi.fn(async () => ({ ok: true as const, environment: env1, targetLinks: [link1] })),
            readTargetLinkContent: vi.fn(async artifactId => makeLinkDoc(artifactId, 'prj_team', 'team')),
            readObserveActionId: vi.fn(async () => 'happier.deploy.vercel:observe'),
            observeProviderResource,
            unlinkTarget,
        };

        expect(await detachConfirmedAbsentDeploymentTargetsForAccountErasureV1({
            blocker: { reason: 'teardown_incomplete', environmentId: 'env-1', targetLinkId: 'link-1', targetKind: 'vercel' },
            eraserAccountId: 'acct-1',
            createRequestKey: () => 'req-1',
        }, ports)).toEqual({ detachedCount: 0 });

        expect(await detachConfirmedAbsentDeploymentTargetsForAccountErasureV1({
            blocker: { reason: 'provider_resource', environmentId: 'env-1', targetLinkId: 'link-1', targetKind: 'vercel' },
            eraserAccountId: 'acct-1',
            createRequestKey: () => 'req-2',
        }, ports)).toEqual({ detachedCount: 0 });

        expect(observeProviderResource).not.toHaveBeenCalled();
        expect(unlinkTarget).not.toHaveBeenCalled();
    });

    it('never probes or detaches provider-absent Links in another person’s Team Environment (SEC-BATCH-13 N3)', async () => {
        const ownEnv = makeEnv('env-own', 2);
        const otherTeamEnv: DeploymentEnvironmentHeaderV1 = {
            ...makeEnv('env-other-team', 5),
            createdByAccountId: 'acct-teammate',
            controllerMachineId: 'machine-teammate',
        };
        const ownMachineTeamEnv: DeploymentEnvironmentHeaderV1 = {
            ...makeEnv('env-on-own-machine', 3),
            createdByAccountId: 'acct-teammate',
            controllerMachineId: 'machine-own',
        };
        const ownLink = makePluginLink('env-own', 'link-own', 'provisioned');
        const otherTeamLink: DeploymentTargetLinkHeaderV1 = {
            ...makePluginLink('env-other-team', 'link-other-team', 'provisioned'),
            createdByAccountId: 'acct-teammate',
            machineId: 'machine-teammate',
        };
        const ownMachineLink: DeploymentTargetLinkHeaderV1 = {
            ...makePluginLink('env-on-own-machine', 'link-own-machine', 'provisioned'),
            createdByAccountId: 'acct-1',
            machineId: 'machine-own',
        };

        const readEnvCalls: string[] = [];
        const unlinkCalls: string[] = [];
        const ports: DetachAbsentAccountErasureTargetsPortsV1 = {
            assertCurrent: vi.fn(),
            listEnvironments: vi.fn(async () => ({ ok: true as const, items: [ownEnv, otherTeamEnv, ownMachineTeamEnv] })),
            readEnvironment: vi.fn(async id => {
                readEnvCalls.push(id);
                if (id === 'env-own') return { ok: true as const, environment: ownEnv, targetLinks: [ownLink] };
                if (id === 'env-other-team') return { ok: true as const, environment: otherTeamEnv, targetLinks: [otherTeamLink] };
                return { ok: true as const, environment: ownMachineTeamEnv, targetLinks: [ownMachineLink] };
            }),
            readTargetLinkContent: vi.fn(async artifactId => makeLinkDoc(artifactId, `prj_${artifactId}`)),
            readObserveActionId: vi.fn(async () => 'happier.deploy.vercel:observe'),
            observeProviderResource: vi.fn(async () => ({
                ok: true as const,
                result: { v: 1, state: 'succeeded', providerResourceAbsent: true, observedAtMs: 100 },
            })),
            unlinkTarget: vi.fn(async input => {
                unlinkCalls.push(input.targetLinkId);
                return {
                    ok: true as const,
                    environmentId: input.environmentId,
                    revision: input.expectedRevision + 1,
                    targetLinkId: input.targetLinkId,
                    targetLinkRevision: input.expectedTargetLinkRevision + 1,
                    detached: true,
                };
            }),
        };

        const result = await detachConfirmedAbsentDeploymentTargetsForAccountErasureV1({
            blocker: { reason: 'provider_resource', environmentId: 'env-own', targetLinkId: 'link-own', targetKind: 'vercel' },
            eraserAccountId: 'acct-1',
            ownedMachineIds: new Set(['machine-own']),
            createRequestKey: () => 'req-n3',
        }, ports);

        expect(result).toEqual({ detachedCount: 2 });
        expect(readEnvCalls).toEqual(['env-own', 'env-on-own-machine']);
        expect(readEnvCalls).not.toContain('env-other-team');
        expect(unlinkCalls).toEqual(['link-own', 'link-own-machine']);
        expect(unlinkCalls).not.toContain('link-other-team');
    });

    it('reads Environments and observes candidate TargetLinks concurrently while keeping per-Environment unlink mutations sequential', async () => {
        const env1 = makeEnv('env-1', 10);
        const env2 = makeEnv('env-2', 20);
        const link1a = makePluginLink('env-1', 'link-1a', 'provisioned');
        const link1b = makePluginLink('env-1', 'link-1b', 'deployed');
        const link2a = makePluginLink('env-2', 'link-2a', 'provisioned');

        let readEnvInFlight = 0;
        let peakReadEnvInFlight = 0;
        let observeInFlight = 0;
        let peakObserveInFlight = 0;
        let unlinkInFlight = 0;
        let peakUnlinkInFlight = 0;
        const unlinkOrder: Array<{ id: string; expectedRevision: number }> = [];

        const ports: DetachAbsentAccountErasureTargetsPortsV1 = {
            assertCurrent: vi.fn(),
            listEnvironments: vi.fn(async () => ({ ok: true as const, items: [env1, env2] })),
            readEnvironment: vi.fn(async id => {
                readEnvInFlight += 1;
                peakReadEnvInFlight = Math.max(peakReadEnvInFlight, readEnvInFlight);
                await new Promise(resolve => setTimeout(resolve, 15));
                readEnvInFlight -= 1;
                return id === 'env-1'
                    ? { ok: true as const, environment: env1, targetLinks: [link1b, link1a] }
                    : { ok: true as const, environment: env2, targetLinks: [link2a] };
            }),
            readTargetLinkContent: vi.fn(async artifactId => makeLinkDoc(artifactId, `prj_${artifactId}`)),
            readObserveActionId: vi.fn(async () => 'happier.deploy.vercel:observe'),
            observeProviderResource: vi.fn(async () => {
                observeInFlight += 1;
                peakObserveInFlight = Math.max(peakObserveInFlight, observeInFlight);
                await new Promise(resolve => setTimeout(resolve, 15));
                observeInFlight -= 1;
                return {
                    ok: true as const,
                    result: { v: 1, state: 'succeeded', providerResourceAbsent: true, observedAtMs: 100 },
                };
            }),
            unlinkTarget: vi.fn(async input => {
                unlinkInFlight += 1;
                peakUnlinkInFlight = Math.max(peakUnlinkInFlight, unlinkInFlight);
                unlinkOrder.push({ id: input.targetLinkId, expectedRevision: input.expectedRevision });
                await new Promise(resolve => setTimeout(resolve, 5));
                unlinkInFlight -= 1;
                return {
                    ok: true as const,
                    environmentId: input.environmentId,
                    revision: input.expectedRevision + 1,
                    targetLinkId: input.targetLinkId,
                    targetLinkRevision: input.expectedTargetLinkRevision + 1,
                    detached: true,
                };
            }),
        };

        const result = await detachConfirmedAbsentDeploymentTargetsForAccountErasureV1({
            blocker: { reason: 'provider_resource', environmentId: 'env-1', targetLinkId: 'link-1a', targetKind: 'vercel' },
            eraserAccountId: 'acct-1',
            createRequestKey: () => 'req-par',
        }, ports);

        expect(result).toEqual({ detachedCount: 3 });
        expect(peakReadEnvInFlight).toBe(2);
        expect(peakObserveInFlight).toBeGreaterThanOrEqual(2);
        expect(peakUnlinkInFlight).toBe(1);
        expect(unlinkOrder).toEqual([
            { id: 'link-1a', expectedRevision: 10 },
            { id: 'link-1b', expectedRevision: 11 },
            { id: 'link-2a', expectedRevision: 20 },
        ]);
    });

    it('observes and detaches a configured data plugin TargetLink when providerResourceAbsent: true (e.g. Supabase/Neon after outcome_unknown teardown)', async () => {
        const env1 = makeEnv('env-data-1', 7);
        const configuredDataLink: DeploymentTargetLinkHeaderV1 = {
            ...makePluginLink('env-data-1', 'link-data-1', 'configured', 'supabase'),
            role: 'data',
            source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.supabase', localId: 'database' } },
        };
        const detachedDataLink: DeploymentTargetLinkHeaderV1 = {
            ...makePluginLink('env-data-1', 'link-data-detached', 'detached', 'supabase'),
            role: 'data',
            source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.supabase', localId: 'database' } },
            detachedAtMs: 50,
        };

        const observedCalls: unknown[] = [];
        const unlinkCalls: unknown[] = [];
        const ports: DetachAbsentAccountErasureTargetsPortsV1 = {
            assertCurrent: vi.fn(),
            readEnvironment: vi.fn(async () => ({ ok: true as const, environment: env1, targetLinks: [configuredDataLink, detachedDataLink] })),
            readTargetLinkContent: vi.fn(async artifactId => makeLinkDoc(artifactId, 'miptzxxjqwkjbszffbrv')),
            readObserveActionId: vi.fn(async (_source, _targetKind, role) =>
                role === 'data' ? 'happier.deploy.supabase/actions/projects-observe' : null),
            observeProviderResource: vi.fn(async args => {
                observedCalls.push(args);
                return { ok: true as const, result: { v: 1, state: 'succeeded', providerResourceAbsent: true, observedAtMs: 200 } };
            }),
            unlinkTarget: vi.fn(async input => {
                unlinkCalls.push(input);
                return {
                    ok: true as const,
                    environmentId: input.environmentId,
                    revision: input.expectedRevision + 1,
                    targetLinkId: input.targetLinkId,
                    targetLinkRevision: input.expectedTargetLinkRevision + 1,
                    detached: true,
                };
            }),
        };

        const result = await detachConfirmedAbsentDeploymentTargetsForAccountErasureV1({
            blocker: { reason: 'provider_resource', environmentId: 'env-data-1', targetLinkId: 'link-data-1', targetKind: 'supabase' },
            eraserAccountId: 'acct-1',
            createRequestKey: () => 'req-data-1',
        }, ports);

        expect(result).toEqual({ detachedCount: 1 });
        expect(observedCalls).toHaveLength(1);
        expect(observedCalls[0]).toMatchObject({
            machineId: 'machine-1',
            actionId: 'happier.deploy.supabase/actions/projects-observe',
            input: {
                v: 1,
                serverId: 'home-1',
                environmentId: 'env-data-1',
                expectedRevision: 7,
                targetLinkId: 'link-data-1',
                expectedTargetLinkRevision: 2,
                providerIdentity: { providerResourceId: 'miptzxxjqwkjbszffbrv' },
            },
        });
        expect((observedCalls[0] as { input: Record<string, unknown> }).input).not.toHaveProperty('deploymentId');
        expect((observedCalls[0] as { input: Record<string, unknown> }).input).not.toHaveProperty('operation');
        expect(unlinkCalls).toEqual([
            expect.objectContaining({
                environmentId: 'env-data-1',
                targetLinkId: 'link-data-1',
                expectedRevision: 7,
                expectedTargetLinkRevision: 2,
                detachKeepRunning: true,
            }),
        ]);
    });
});
