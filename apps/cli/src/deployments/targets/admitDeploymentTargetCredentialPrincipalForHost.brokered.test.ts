import { describe, expect, it, vi } from 'vitest';
import { createPluginContributionIdentity } from '@happier-dev/protocol/plugins/contribution-identity';
import { admitDeploymentTargetCredentialPrincipalForHost } from './admitDeploymentTargetCredentialPrincipalForHost';
import { admitDeploymentTargetRoleForHost } from './admitDeploymentTargetRoleForHost';
import { createDeploymentTargetRoleAdmissionFixture } from './deploymentTargetRoleAdmission.testkit';
import { resolveRegistryConnectedAccountActionPurposeBindingSnapshot } from '@/daemon/connectedServices/purposeBindings/deriveRegistryConnectedAccountPurposeAuthorizations';
import { requiresOriginalAccountMachineActionProof } from '@/api/externalActionExecutionAuthorization';
import { buildTargetActionInvocationRegistry } from '@/plugins/runtime/invocation/buildTargetActionRegistry';
import { createUnavailablePluginServicesFactory } from '@/plugins/runtime/invocation/services/factory';
import { createTargetActionHostBindingResolver } from '@/plugins/runtime/hostAccess/resolve';
import { createManagedPluginSourceCustody } from '@/plugins/runtime/lifecycle/contributions/runtimeIdentity.testkit';
import type { PluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';

const railwayService = { pluginId: 'happier.machine.railway', localId: 'railway-account' };
const brokeredSelection = {
    source: 'team_resource' as const,
    resourceId: 'res-railway-brokered',
    deliveryMode: 'brokered' as const,
};
const brokeredCredentialRef = { teamId: 'team-1', selection: brokeredSelection };
const brokeredPrincipal = {
    kind: 'team' as const,
    teamId: 'team-1',
    purpose: {
        consumer: { pluginId: 'happier.deploy.railway', localId: 'targets-inspect-v1' },
        purpose: 'railway-manage',
    },
    selection: brokeredSelection,
};

describe('brokered Team credential principal admission and handoff', () => {
    it('admits a matching brokered Team principal and rejects mismatches or relay mode', () => {
        expect(admitDeploymentTargetCredentialPrincipalForHost({
            credentialPrincipal: brokeredPrincipal,
            credentialRef: brokeredCredentialRef,
        }, 'recipient-account')).toEqual(brokeredPrincipal);

        expect(() => admitDeploymentTargetCredentialPrincipalForHost({
            credentialPrincipal: brokeredPrincipal,
            credentialRef: { teamId: 'team-other', selection: brokeredSelection },
        }, 'recipient-account')).toThrow(/deployment_access_denied/);

        expect(() => admitDeploymentTargetCredentialPrincipalForHost({
            credentialPrincipal: brokeredPrincipal,
            credentialRef: { teamId: 'team-1', selection: { ...brokeredSelection, resourceId: 'res-other' } },
        }, 'recipient-account')).toThrow(/deployment_access_denied/);

        expect(() => admitDeploymentTargetCredentialPrincipalForHost({
            credentialPrincipal: brokeredPrincipal,
            credentialRef: { service: railwayService, accountId: 'personal-1' },
        }, 'recipient-account')).toThrow(/deployment_access_denied/);

        expect(() => admitDeploymentTargetCredentialPrincipalForHost({
            credentialPrincipal: {
                ...brokeredPrincipal,
                selection: { source: 'team_resource', resourceId: 'res-1', deliveryMode: 'relay' },
            } as never,
            credentialRef: brokeredCredentialRef,
        }, 'recipient-account')).toThrow(/deployment_target_role_unavailable/);

        expect(() => admitDeploymentTargetCredentialPrincipalForHost({
            credentialPrincipal: {
                kind: 'account',
                accountId: 'owner',
                purpose: brokeredPrincipal.purpose,
                target: { kind: 'account', account: { service: railwayService, accountId: 'personal-1' } },
            },
            credentialRef: brokeredCredentialRef,
        }, 'owner')).toThrow(/deployment_access_denied/);
    });

    it('admits a brokered Team principal in admitDeploymentTargetRoleForHost without requiring credentialRef.service', async () => {
        const fixture = createDeploymentTargetRoleAdmissionFixture('inspect');
        const principal = {
            ...brokeredPrincipal,
            purpose: fixture.request.purposeAuthorization!.purpose,
        };
        const { targetLinkId: _link, expectedTargetLinkRevision: _rev, environmentId: _env, expectedRevision: _envRev, ...draft } = fixture.input;
        await expect(admitDeploymentTargetRoleForHost({
            ...fixture.request,
            input: { ...draft, credentialRef: brokeredCredentialRef, credentialPrincipal: principal },
        }, fixture.host)).resolves.toMatchObject({
            role: 'inspect',
            input: { credentialRef: brokeredCredentialRef, credentialPrincipal: principal },
        });
    });

    it('routes brokered Team credentialRef into teamResourceSelections without direct material projection', async () => {
        const actionId = 'happier.deploy.railway/targets-inspect-v1';
        const registry = {
            actionsById: new Map([[actionId, {
                pluginId: 'happier.deploy.railway',
                identity: { pluginId: 'happier.deploy.railway', localId: 'targets-inspect-v1' },
                definition: {
                    id: 'targets-inspect-v1',
                    hostAccess: ['railway-manage'],
                    connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'railway-manage' }],
                },
                admittedTarget: {
                    surfaces: ['plugin' as const, 'cli' as const],
                    declaration: {
                        execution: { target: 'account' as const },
                        hostAccess: ['railway-manage'],
                        connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'railway-manage' }],
                    },
                    historyGapSources: [],
                    hostAccessRequests: [{
                        required: true,
                        request: {
                            id: 'railway-manage',
                            capability: 'connectedAccounts',
                            reason: 'Manage Railway deployments',
                            scope: { operations: ['use'], serviceRefs: [railwayService] },
                        },
                    }],
                },
            }]]),
        } as unknown as Parameters<typeof resolveRegistryConnectedAccountActionPurposeBindingSnapshot>[0]['registry'];

        const snapshot = await resolveRegistryConnectedAccountActionPurposeBindingSnapshot({
            registry,
            qualifiedActionId: actionId,
            value: { credentialRef: brokeredCredentialRef, credentialPrincipal: brokeredPrincipal },
            admittedTeamPrincipal: brokeredPrincipal,
            actionFormConnectedAccounts: {
                resolveBindingIntent: vi.fn(),
                activatePurposeBindings: vi.fn(),
            } as unknown as NonNullable<Parameters<typeof resolveRegistryConnectedAccountActionPurposeBindingSnapshot>[0]['actionFormConnectedAccounts']>,
            signal: new AbortController().signal,
            isCurrent: () => true,
        });

        expect('status' in snapshot).toBe(false);
        if (!('status' in snapshot)) {
            expect(snapshot.teamResourceSelections).toEqual([{
                purpose: brokeredPrincipal.purpose,
                teamId: 'team-1',
                selection: brokeredSelection,
            }]);
            expect(snapshot.directMaterialOrigins).toBeUndefined();
        }
    });

    it('requires Home-admitted original-account machine proof for brokered Team credentialRef reads and options', () => {
        expect(requiresOriginalAccountMachineActionProof('deployments.targets.check', {
            credentialRef: brokeredCredentialRef,
        })).toBe(true);
        expect(requiresOriginalAccountMachineActionProof('action.options.resolve', {
            actionId: 'happier.deploy.railway/actions/targets-inspect-v1',
            fieldPath: 'providerAccountId',
            draftInput: { credentialRef: brokeredCredentialRef },
        })).toBe(true);
        expect(requiresOriginalAccountMachineActionProof('action.invoke', {
            action: { pluginId: 'happier.deploy.railway', localId: 'targets-inspect-v1' },
            input: { credentialRef: brokeredCredentialRef },
        })).toBe(true);
    });

    it('custodian brokeredGrant enforces credentialPrincipal and credentialRef against the Home grant while skipping initiator Environment reads', async () => {
        const occurrenceId = 'occ-1' as PluginRuntimeOccurrenceId;
        const readHost = vi.fn(async () => {
            throw new Error('Custodian broker execution must not read initiator Environment host');
        });
        const handler = vi.fn(async () => ({ ok: true, inspected: true }));
        const actionKey = 'happier.deploy.railway/targets-inspect-v1';
        const readUiResource = vi.fn(async () => {
            throw new Error('Custodian brokeredGrant must not invoke unauthenticated dynamic options readUiResource');
        });
        const contributes = {
            activationTargets: [],
            occurrenceIdsByPluginId: { 'happier.deploy.railway': occurrenceId },
            inputTypes: [{
                identity: { pluginId: 'happier.deploy.railway', localId: 'railway-project' },
                definition: {
                    id: 'railway-project',
                    title: 'Railway project',
                    semantic: 'railwayProject',
                    valueSchema: { type: 'string', minLength: 1 },
                    options: { resource: 'target-options' },
                },
            }],
            resources: [{
                pluginId: 'happier.deploy.railway',
                definition: {
                    id: 'target-options',
                    source: 'dynamic',
                    kind: 'config',
                    scope: 'global',
                    contentType: 'application/json',
                    optionsAction: 'target-options-read',
                },
            }],
            actionsById: new Map([[actionKey, {
                pluginId: 'happier.deploy.railway',
                identity: { pluginId: 'happier.deploy.railway', localId: 'targets-inspect-v1' },
                definition: {
                    id: 'targets-inspect-v1',
                    dangerLevel: 'safe' as const,
                    readOnly: true,
                    scopes: ['global' as const],
                    surfaces: ['plugin' as const, 'cli' as const],
                    connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'railway-manage' }],
                    inputHints: {
                        fields: [{
                            path: 'providerAccountId',
                            title: 'Project',
                            widget: 'select' as const,
                            required: true,
                            inputType: { pluginId: 'happier.deploy.railway', localId: 'railway-project' },
                        }],
                    },
                },
                admittedTarget: {
                    surfaces: ['plugin' as const, 'cli' as const],
                    declaration: {
                        id: 'targets-inspect-v1',
                        dangerLevel: 'safe' as const,
                        readOnly: true,
                        scopes: ['global' as const],
                        surfaces: ['plugin' as const, 'cli' as const],
                        execution: { target: 'account' as const },
                        hostAccess: ['railway-manage'],
                        connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'railway-manage' }],
                        inputHints: {
                            fields: [{
                                path: 'providerAccountId',
                                title: 'Project',
                                widget: 'select' as const,
                                required: true,
                                inputType: { pluginId: 'happier.deploy.railway', localId: 'railway-project' },
                            }],
                        },
                    },
                    deploymentTargetRoles: [{ targetLocalId: 'railway', targetKind: 'railway', role: 'inspect' }],
                    historyGapSources: [],
                    hostAccessRequests: [{
                        required: true,
                        request: {
                            id: 'railway-manage',
                            capability: 'connectedAccounts',
                            reason: 'Manage Railway deployments',
                            scope: { operations: ['use'], serviceRefs: [railwayService] },
                        },
                    }],
                },
            }]]),
        } as unknown as ResolvedContributionRegistry;

        const sourceCustody = createManagedPluginSourceCustody('railway-generation');
        const registry = buildTargetActionInvocationRegistry({
            contributes,
            targetRegistrations: [{
                pluginId: 'happier.deploy.railway',
                occurrenceId,
                registration: {
                    family: 'actions',
                    localId: 'targets-inspect-v1',
                    value: handler,
                } as never,
            }],
            targetActivationFacts: [{
                pluginId: 'happier.deploy.railway',
                pluginVersion: '1.0.0',
                occurrenceId,
                status: 'active',
                required: [{ family: 'actions', localId: 'targets-inspect-v1' }],
                bound: [{ family: 'actions', localId: 'targets-inspect-v1' }],
                sourceCustody,
            } as never],
            readCurrentPluginOccurrenceId: () => occurrenceId,
            readCurrentPluginSourceCustody: () => sourceCustody,
            resolveAuthorizationFacts: action => ({
                generation: {
                    targetGeneration: action.occurrenceId,
                    desiredGeneration: action.occurrenceId,
                    appliedGeneration: action.occurrenceId,
                },
                resourceSelections: [],
                scopedGrants: [],
                operatingSystemAuthorization: [],
            }),
            resolveHostBinding: createTargetActionHostBindingResolver(),
            resolveHostPolicy: () => ({ status: 'allowed' as const }) as never,
            createServices: createUnavailablePluginServicesFactory(),
            readDeploymentTargetRoleAdmissionHost: readHost,
            readRuntimeRegistry: () => ({ contributes, readUiResource }) as never,
        });

        const identity = createPluginContributionIdentity({ pluginId: 'happier.deploy.railway', localId: 'targets-inspect-v1' });
        const brokeredGrant = {
            teamId: 'team-1',
            resourceId: 'res-railway-brokered',
            purpose: brokeredPrincipal.purpose,
            source: { kind: 'connected_account' as const, target: { kind: 'account' as const, account: { service: railwayService, accountId: 'custodian-acct' } } },
        };
        const validInput = {
            v: 1,
            serverId: 'srv-1',
            credentialRef: brokeredCredentialRef,
            credentialPrincipal: brokeredPrincipal,
            providerAccountId: 'proj-1',
            providerEnvironment: { kind: 'native', selection: { projectId: 'proj-1', environmentId: 'env-1', serviceId: 'svc-1' } },
        };

        // Legitimate brokered inspect succeeds without touching initiator Environment admission host.
        const ok = await registry.invoke({
            ...identity,
            input: validInput,
            surface: 'cli',
            exactPurposeBindingSubjectId: 'broker-lease-1',
            brokeredGrant,
        });
        expect(ok).toMatchObject({ status: 'executed', value: { ok: true, inspected: true } });
        expect(readHost).not.toHaveBeenCalled();
        expect(readUiResource).not.toHaveBeenCalled();
        expect(handler).toHaveBeenCalledTimes(1);

        // Invalid inputType valueSchema is still rejected on the custodian without calling readUiResource.
        const invalidProject = await registry.invoke({
            ...identity,
            input: { ...validInput, providerAccountId: '' },
            surface: 'cli',
            exactPurposeBindingSubjectId: 'broker-lease-1',
            brokeredGrant,
        });
        expect(invalidProject).toMatchObject({ status: 'unavailable', code: 'deployment_invalid' });
        expect(readUiResource).not.toHaveBeenCalled();

        // Forged credentialPrincipal (different teamId) is rejected with deployment_access_denied.
        const forgedTeam = await registry.invoke({
            ...identity,
            input: {
                ...validInput,
                credentialPrincipal: { ...brokeredPrincipal, teamId: 'team-forged' },
            },
            surface: 'cli',
            exactPurposeBindingSubjectId: 'broker-lease-1',
            brokeredGrant,
        });
        expect(forgedTeam).toMatchObject({ status: 'failed', code: 'deployment_access_denied' });

        // Mismatched credentialRef (personal account ref) is rejected with deployment_access_denied.
        const personalRef = await registry.invoke({
            ...identity,
            input: {
                ...validInput,
                credentialRef: { service: railwayService, accountId: 'personal-1' },
            },
            surface: 'cli',
            exactPurposeBindingSubjectId: 'broker-lease-1',
            brokeredGrant,
        });
        expect(personalRef).toMatchObject({ status: 'failed', code: 'deployment_access_denied' });

        // Forged purpose on credentialPrincipal is rejected with deployment_access_denied.
        const forgedPurpose = await registry.invoke({
            ...identity,
            input: {
                ...validInput,
                credentialPrincipal: {
                    ...brokeredPrincipal,
                    purpose: { ...brokeredPrincipal.purpose, purpose: 'other-purpose' },
                },
            },
            surface: 'cli',
            exactPurposeBindingSubjectId: 'broker-lease-1',
            brokeredGrant,
        });
        expect(forgedPurpose).toMatchObject({ status: 'failed', code: 'deployment_access_denied' });

        // Unlinked initial inspect still rejects mismatched consumer localId (no targetLinkId provenance).
        const unlinkedMismatchedAction = await registry.invoke({
            ...identity,
            input: {
                ...validInput,
                credentialPrincipal: {
                    ...brokeredPrincipal,
                    purpose: {
                        consumer: { pluginId: 'happier.deploy.railway', localId: 'service-create' },
                        purpose: 'railway-manage',
                    },
                },
            },
            surface: 'cli',
            exactPurposeBindingSubjectId: 'broker-lease-1',
            brokeredGrant,
        });
        expect(unlinkedMismatchedAction).toMatchObject({ status: 'failed', code: 'deployment_access_denied' });
        expect(handler).toHaveBeenCalledTimes(1);
    });

    it('custodian brokeredGrant admits linked deploy and log roles carrying TargetLink creation provenance while refusing cross-plugin, cross-purpose, or cross-Team principals', async () => {
        const occurrenceId = 'occ-linked-1' as PluginRuntimeOccurrenceId;
        const readHost = vi.fn(async () => {
            throw new Error('Custodian broker execution must not read initiator Environment host');
        });
        const deployHandler = vi.fn(async () => ({ v: 1, state: 'queued', observedAtMs: 1 }));
        const buildLogsHandler = vi.fn(async () => ({ lines: [], truncated: false }));
        const runtimeLogsHandler = vi.fn(async () => ({ lines: [], truncated: false }));
        const teardownHandler = vi.fn(async () => ({ v: 1, state: 'succeeded', observedAtMs: 2 }));

        const makeActionEntry = (localId: string, role: 'deploy' | 'logs.build' | 'logs.runtime' | 'teardown', readOnly: boolean) => [
            `happier.deploy.railway/${localId}`,
            {
                pluginId: 'happier.deploy.railway',
                identity: { pluginId: 'happier.deploy.railway', localId },
                definition: {
                    id: localId,
                    dangerLevel: readOnly ? ('safe' as const) : ('writesRemote' as const),
                    readOnly,
                    scopes: ['global' as const],
                    surfaces: ['plugin' as const, 'cli' as const],
                    connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'railway-manage' }],
                },
                admittedTarget: {
                    surfaces: ['plugin' as const, 'cli' as const],
                    declaration: {
                        id: localId,
                        dangerLevel: readOnly ? ('safe' as const) : ('writesRemote' as const),
                        readOnly,
                        scopes: ['global' as const],
                        surfaces: ['plugin' as const, 'cli' as const],
                        execution: { target: 'account' as const },
                        hostAccess: ['railway-manage'],
                        connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'railway-manage' }],
                    },
                    deploymentTargetRoles: [{ targetLocalId: 'railway', targetKind: 'railway', role }],
                    historyGapSources: [],
                    hostAccessRequests: [{
                        required: true,
                        request: {
                            id: 'railway-manage',
                            capability: 'connectedAccounts',
                            reason: 'Manage Railway deployments',
                            scope: { operations: ['use'], serviceRefs: [railwayService] },
                        },
                    }],
                },
            },
        ] as const;

        const contributes = {
            activationTargets: [],
            occurrenceIdsByPluginId: { 'happier.deploy.railway': occurrenceId },
            inputTypes: [],
            resources: [],
            actionsById: new Map([
                makeActionEntry('deploy', 'deploy', false),
                makeActionEntry('build-logs-read', 'logs.build', true),
                makeActionEntry('runtime-logs-read', 'logs.runtime', true),
                makeActionEntry('teardown', 'teardown', false),
            ]),
        } as unknown as ResolvedContributionRegistry;

        const sourceCustody = createManagedPluginSourceCustody('railway-generation-linked');
        const registry = buildTargetActionInvocationRegistry({
            contributes,
            targetRegistrations: [
                { pluginId: 'happier.deploy.railway', occurrenceId, registration: { family: 'actions', localId: 'deploy', value: deployHandler } as never },
                { pluginId: 'happier.deploy.railway', occurrenceId, registration: { family: 'actions', localId: 'build-logs-read', value: buildLogsHandler } as never },
                { pluginId: 'happier.deploy.railway', occurrenceId, registration: { family: 'actions', localId: 'runtime-logs-read', value: runtimeLogsHandler } as never },
                { pluginId: 'happier.deploy.railway', occurrenceId, registration: { family: 'actions', localId: 'teardown', value: teardownHandler } as never },
            ],
            targetActivationFacts: [{
                pluginId: 'happier.deploy.railway',
                pluginVersion: '1.0.0',
                occurrenceId,
                status: 'active',
                required: [
                    { family: 'actions', localId: 'deploy' },
                    { family: 'actions', localId: 'build-logs-read' },
                    { family: 'actions', localId: 'runtime-logs-read' },
                    { family: 'actions', localId: 'teardown' },
                ],
                bound: [
                    { family: 'actions', localId: 'deploy' },
                    { family: 'actions', localId: 'build-logs-read' },
                    { family: 'actions', localId: 'runtime-logs-read' },
                    { family: 'actions', localId: 'teardown' },
                ],
                sourceCustody,
            } as never],
            readCurrentPluginOccurrenceId: () => occurrenceId,
            readCurrentPluginSourceCustody: () => sourceCustody,
            resolveAuthorizationFacts: action => ({
                generation: {
                    targetGeneration: action.occurrenceId,
                    desiredGeneration: action.occurrenceId,
                    appliedGeneration: action.occurrenceId,
                },
                resourceSelections: [],
                scopedGrants: [],
                operatingSystemAuthorization: [],
            }),
            resolveHostBinding: createTargetActionHostBindingResolver(),
            resolveHostPolicy: () => ({ status: 'allowed' as const }) as never,
            createServices: createUnavailablePluginServicesFactory(),
            readDeploymentTargetRoleAdmissionHost: readHost,
            readRuntimeRegistry: () => ({ contributes }) as never,
        });

        // TargetLink was provisioned by service-create under requester-1 while custodian owns custodian-acct.
        const storedLinkPrincipal = {
            kind: 'team' as const,
            teamId: 'team-1',
            purpose: {
                consumer: { pluginId: 'happier.deploy.railway', localId: 'service-create' },
                purpose: 'railway-manage',
            },
            selection: {
                source: 'team_resource' as const,
                resourceId: 'res-railway-brokered',
                deliveryMode: 'brokered' as const,
            },
        };
        const linkedBaseInput = {
            v: 1,
            serverId: 'srv-1',
            environmentId: 'env-1',
            expectedRevision: 3,
            targetLinkId: 'link-1',
            expectedTargetLinkRevision: 1,
            deploymentId: 'dep-1',
            expectedDeploymentRevision: 1,
            actionOperationId: 'op-1',
            credentialRef: brokeredCredentialRef,
            credentialPrincipal: storedLinkPrincipal,
            providerIdentity: {
                providerAccountId: 'proj-1',
                providerResourceId: 'svc-1',
                providerEnvironment: 'env-prod',
            },
            providerEnvironment: {
                kind: 'native',
                selection: { projectId: 'proj-1', environmentId: 'env-prod', serviceId: 'svc-1' },
            },
        };
        const deployInput = {
            ...linkedBaseInput,
            sourceMethod: 'gitIntegration',
            sourceIntent: {
                kind: 'repository',
                projectSourceId: 'src-1',
                sourceRevision: 1,
                sha: 'a'.repeat(40),
            },
        };
        const grantFor = (localId: string) => ({
            teamId: 'team-1',
            resourceId: 'res-railway-brokered',
            purpose: {
                consumer: { pluginId: 'happier.deploy.railway', localId },
                purpose: 'railway-manage',
            },
            source: {
                kind: 'connected_account' as const,
                target: { kind: 'account' as const, account: { service: railwayService, accountId: 'custodian-acct' } },
            },
        });

        const deployResult = await registry.invoke({
            ...createPluginContributionIdentity({ pluginId: 'happier.deploy.railway', localId: 'deploy' }),
            input: deployInput,
            surface: 'plugin',
            exactPurposeBindingSubjectId: 'broker-lease-deploy',
            brokeredGrant: grantFor('deploy'),
        });
        expect(deployResult).toMatchObject({ status: 'executed', value: { v: 1, state: 'queued' } });

        const buildLogsResult = await registry.invoke({
            ...createPluginContributionIdentity({ pluginId: 'happier.deploy.railway', localId: 'build-logs-read' }),
            input: linkedBaseInput,
            surface: 'plugin',
            exactPurposeBindingSubjectId: 'broker-lease-build-logs',
            brokeredGrant: grantFor('build-logs-read'),
        });
        expect(buildLogsResult).toMatchObject({ status: 'executed', value: { lines: [], truncated: false } });

        const runtimeLogsResult = await registry.invoke({
            ...createPluginContributionIdentity({ pluginId: 'happier.deploy.railway', localId: 'runtime-logs-read' }),
            input: linkedBaseInput,
            surface: 'plugin',
            exactPurposeBindingSubjectId: 'broker-lease-runtime-logs',
            brokeredGrant: grantFor('runtime-logs-read'),
        });
        expect(runtimeLogsResult).toMatchObject({ status: 'executed', value: { lines: [], truncated: false } });

        const teardownResult = await registry.invoke({
            ...createPluginContributionIdentity({ pluginId: 'happier.deploy.railway', localId: 'teardown' }),
            input: linkedBaseInput,
            surface: 'plugin',
            exactPurposeBindingSubjectId: 'broker-lease-teardown',
            brokeredGrant: grantFor('teardown'),
        });
        expect(teardownResult).toMatchObject({ status: 'executed', value: { v: 1, state: 'succeeded' } });
        expect(deployHandler).toHaveBeenCalledTimes(1);
        expect(buildLogsHandler).toHaveBeenCalledTimes(1);
        expect(runtimeLogsHandler).toHaveBeenCalledTimes(1);
        expect(teardownHandler).toHaveBeenCalledTimes(1);
        expect(readHost).not.toHaveBeenCalled();

        // Cross-purpose, cross-plugin, and cross-Team principals are still refused on linked deploy.
        for (const mutatedPrincipal of [
            { ...storedLinkPrincipal, purpose: { ...storedLinkPrincipal.purpose, purpose: 'other-purpose' } },
            { ...storedLinkPrincipal, purpose: { consumer: { pluginId: 'happier.deploy.vercel', localId: 'service-create' }, purpose: 'railway-manage' } },
            { ...storedLinkPrincipal, teamId: 'team-other-account' },
            { ...storedLinkPrincipal, selection: { ...storedLinkPrincipal.selection, resourceId: 'res-other' } },
        ]) {
            const refused = await registry.invoke({
                ...createPluginContributionIdentity({ pluginId: 'happier.deploy.railway', localId: 'deploy' }),
                input: { ...deployInput, credentialPrincipal: mutatedPrincipal },
                surface: 'plugin',
                exactPurposeBindingSubjectId: 'broker-lease-deploy-refused',
                brokeredGrant: grantFor('deploy'),
            });
            expect(refused).toMatchObject({ status: 'failed', code: 'deployment_access_denied' });
        }
        expect(deployHandler).toHaveBeenCalledTimes(1);
    });
});
