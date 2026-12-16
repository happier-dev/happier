import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { execFileSync } from 'node:child_process';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
    createActionExecutor,
    getActionSpec,
    type ActionId,
    type ScmActionExecute,
    buildWorktreeRelativePath,
} from '@happier-dev/protocol';

import { createPluginInvocationActionsService } from './actions';
import { createPluginActionCallerMaterializationFixture } from './actionCaller.testkit';
import { executeScmActionOperation } from '@/scm/actions/executeScmActionOperation';
import { createSessionBoundScmAction } from '@/scm/actions/sessionBoundAction';
import { configuration } from '@/configuration';
import { createScmBackendRegistry } from '@/scm/registry';
import type { ScmBackend } from '@/scm/types';
import { createLocalScmRepositoryFixture, runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createGitScmBackendRuntimeRegistration } from '../../../../../../../packages/plugins/scm-git/src/backend';
import { createScmHostingProviderRuntimeServicesForTest } from '../../../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';

const SCM_ACTION_INPUTS = Object.freeze([
    ['scm.pullRequest.list', { cwd: '/workspace' }],
    ['scm.pullRequest.get', { cwd: '/workspace', prReference: { number: 1 } }],
    ['scm.pullRequest.openOrReuse', { cwd: '/workspace', base: 'main' }],
    ['scm.pullRequest.openCompose', { cwd: '/workspace', base: 'main', head: 'feature' }],
    ['scm.pullRequest.checkout', { cwd: '/workspace', prReference: { number: 1 } }],
    ['scm.pullRequest.prepareWorktree', {
        cwd: '/workspace',
        sourcePath: '/workspace',
        prReference: { number: 1 },
    }],
    ['scm.reviewWorkspace.materializePrepared', {
        cwd: '/workspace',
        displayName: 'feature-auth',
        sourceTip: {
            repository: {
                kind: 'github',
                deployment: 'https://github.com',
                repository: 'contributor/repository',
            },
            cloneUrl: 'https://github.com/contributor/repository.git',
            branch: 'feature/auth',
            sourceHeadSha: '0123456789abcdef0123456789abcdef01234567',
            fetchRef: 'refs/heads/feature/auth',
        },
    }],
    ['scm.pullRequest.runStacked', { cwd: '/workspace', action: 'push' }],
    ['scm.repository.clone', {
        provider: {
            id: 'github:github.com',
            kind: 'github',
            displayName: 'GitHub',
            baseUrl: 'https://github.com',
        },
        repository: {
            nameWithOwner: 'acme/repo',
            visibility: 'private',
            cloneUrl: 'https://example.com/acme/repo.git',
        },
        destinationParentPath: '/workspace',
        destinationDirectoryName: 'repo',
        protocol: 'https',
        confirmed: true,
        authorizationToken: 'clone-repository',
    }],
    ['scm.repository.init', { cwd: '/workspace' }],
    ['scm.repository.removeIndexLock', {
        cwd: '/workspace',
        confirmed: true,
        confirmationToken: 'remove-stale-index-lock',
    }],
    ['scm.hostingRepository.describePublishTargets', { cwd: '/workspace' }],
    ['scm.hostingRepository.publish', {
        cwd: '/workspace',
        providerKind: 'github',
        owner: 'acme',
        repositoryName: 'repo',
        visibility: 'private',
    }],
    ['scm.diffSummary.generate', {
        cwd: '/workspace',
        source: { kind: 'workingTree' },
    }],
] as const satisfies readonly (readonly [ActionId, unknown])[]);

const scmMaterialization = createPluginActionCallerMaterializationFixture('acme.scm');

describe('plugin invocation SCM actions', () => {
    it('retains the admitted Machine requester when a source invokes its local workspace child', async () => {
        let requester: ReturnType<typeof selectHostRequesterExecutionIdentity> | undefined;
        const approvalContext: RpcActionExecutorContext = {
            surface: 'ui', authority: 'present_user',
            machineAdmission: { actorAccountId: 'reviewer', custodianAccountId: 'reviewer',
                machineId: 'machine-1', installationId: 'installation-1', role: 'manage', encryptionMode: 'plain' },
            verifyMachineAdmissionCurrent: async () => true,
            externalActionTarget: { kind: 'machine', machineId: 'machine-1' },
        };
        const service = createPluginInvocationActionsService({
            seed: { plugin: { id: 'acme.scm', version: '1.0.0' },
                resolveCurrentPluginMaterializationRef: scmMaterialization.resolveCurrentPluginMaterializationRef,
                occurrenceId: 'occurrenceId-1', surface: 'plugin', approvalContext,
                signal: new AbortController().signal, isOccurrenceCurrent: () => true },
            actionExecutor: createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"scm.reviewWorkspace.materializePrepared": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...createUnavailableActionTransportDeps(),

                scmActionExecute: async ({ context }) => {
                    requester = selectHostRequesterExecutionIdentity({ actionContext: context as RpcActionExecutorContext,
                        hostHomeServerIdentityId: 'home-1', hostCustodianAccountId: 'reviewer',
                        hostExecutionTarget: { machineId: 'machine-1', installationId: 'installation-1' } });
                    return { success: true, verification: { targetPath: '/workspace',
                        sourceHeadSha: '0123456789abcdef0123456789abcdef01234567' } };
                },
            }), invokeContributedAction: vi.fn(),
        });
        await expect(service.execute('scm.reviewWorkspace.materializePrepared', SCM_ACTION_INPUTS[6][1])).resolves.toEqual({
            success: true, verification: { targetPath: '/workspace', sourceHeadSha: '0123456789abcdef0123456789abcdef01234567' },
        });
        expect(requester).toEqual({
            kind: 'isolated', separationRequired: false, accountAutomation: true,
            requester: { serverId: 'home-1', accountId: 'reviewer', machineId: 'machine-1', installationId: 'installation-1' },
        });
    });

    it.each(['materialize', 'verify', 'outside-root', 'different-account'] as const)('settles the %s result through the real prepared-workspace Action', async (operation) => {
        const fixture = createLocalScmRepositoryFixture({
            executable: 'git', repoMode: '.git', prefix: 'happier-plugin-review-root-',
        });
        const selectedRoot = fixture.rootPath;
        const sourceUrl = 'https://forge.example/contributor/repository.git';
        runScmExecutable(selectedRoot, 'git', ['remote', 'add', 'source', sourceUrl]);
        // Git's real URL rewrite models the remote network at a local repository boundary.
        runScmExecutable(selectedRoot, 'git', ['config', `url.file://${selectedRoot}.insteadOf`, sourceUrl]);
        const registration = createGitScmBackendRuntimeRegistration();
        const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
            definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.backend.git/git',
            executableDefinition: registration.runtime!, registration,
            hostingProviderRuntimeServices: createScmHostingProviderRuntimeServicesForTest(),
        })]);
        const actionId = 'scm.reviewWorkspace.materializePrepared';
        let approvalSettings = ActionsSettingsV1Schema.parse({ v: 1 });
        const serverId = configuration.activeServerId;
        const machineId = 'machine-1';
        const installationId = 'installation-1';
        const approvalContext: RpcActionExecutorContext = {
            surface: 'ui', authority: 'present_user', serverId,
            machineAdmission: { actorAccountId: 'other-account', custodianAccountId: 'checkout-owner',
                machineId, installationId, role: 'use', encryptionMode: 'plain' },
            verifyMachineAdmissionCurrent: async () => true,
            externalActionTarget: { kind: 'machine', machineId },
        };
        const token = `e30.${Buffer.from(JSON.stringify({ sub: 'checkout-owner' })).toString('base64url')}.fixture`;
        const unexpectedTransport = () => { throw new Error('Checkout verification must stay on the selected daemon'); };
        const executeThroughWorkspaceAdmission = createSessionBoundScmAction({
            token, credentials: { token, encryption: null }, serverId, serverIdentityId: serverId,
            externalActionMachineInstallationId: installationId, sessionId: 'session-1',
        }, {
            callMachineAction: unexpectedTransport,
            isMachineActionServerScopeCurrent: unexpectedTransport,
            invokeSessionPullRequestBinding: unexpectedTransport,
            normalizeStringValue: value => typeof value === 'string' ? value : null,
            readCurrentMachineControlIdentity: async () => ({ machineId, host: null, homeDir: selectedRoot }),
            readTransportSessionOwnerMetadata: unexpectedTransport,
            resolveServerRequestHeaders: unexpectedTransport,
            resolveTransportForSession: unexpectedTransport,
        });
        const actionExecutor = createActionExecutor({
            ...createUnavailableActionTransportDeps(),
            readActionsSettings: () => approvalSettings,
            approvalsCreate: async () => ({ artifactId: 'prepared-workspace-approval' }),
            scmActionExecute: operation === 'different-account'
                ? executeThroughWorkspaceAdmission
                : ({ actionId, input, context }) => executeScmActionOperation({
                    actionId, input, workingDirectory: fixture.nestedPath,
                    accessPolicy: { kind: 'restrictedRoots', roots: [selectedRoot] },
                    registry, ...(context.signal ? { signal: context.signal } : {}),
                }),
        });
        const service = createPluginInvocationActionsService({
            seed: {
                plugin: { id: 'acme.scm', version: '1.0.0' },
                resolveCurrentPluginMaterializationRef: scmMaterialization.resolveCurrentPluginMaterializationRef,
                occurrenceId: 'occurrenceId-1', surface: 'plugin', session: { id: 'session-1' },
                contribution: { id: 'verify-checkout', qualifiedId: 'acme.scm/actions/verify-checkout' },
                sourceCustody: { kind: 'development', registeredRootId: 'prepared-workspace-fixture' },
                approvalContext: operation === 'different-account' ? approvalContext : { serverId, runtimeAccountId: 'checkout-owner' },
                signal: new AbortController().signal, isOccurrenceCurrent: () => true,
            },
            actionExecutor, invokeContributedAction: vi.fn(),
        });
        const branchName = 'feature-auth';
        const targetPath = join(selectedRoot, buildWorktreeRelativePath(branchName));
        const request = {
            cwd: selectedRoot, displayName: branchName,
            sourceTip: {
                repository: { kind: 'github' as const, deployment: 'https://forge.example', repository: 'contributor/repository' },
                cloneUrl: sourceUrl, branch: branchName, sourceHeadSha: fixture.headCommit,
                fetchRef: `refs/heads/${fixture.branchName}`,
            },
        };
        try {
            if (operation === 'materialize') {
                await expect(service.execute(actionId, request)).resolves.toMatchObject({
                    kind: 'approval_request_created', artifactId: 'prepared-workspace-approval',
                });
                expect(existsSync(targetPath)).toBe(false);
                approvalSettings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [actionId]: ['plugin'] } });
                await expect(service.execute(actionId, request)).resolves.toEqual({
                    success: true, targetPath, branchName, created: true,
                    currentness: { kind: 'currentAtObservedHead' },
                });
            } else {
                // Prepare the existing checkout at the real Git boundary; verification must only read it.
                runScmExecutable(selectedRoot, 'git', ['worktree', 'add', '-b', branchName, targetPath, fixture.headCommit]);
                const worktreesBefore = runScmExecutable(selectedRoot, 'git', ['worktree', 'list', '--porcelain']);
                const verifyRequest = { ...request, verification: {
                    targetPath: operation === 'outside-root' ? `${selectedRoot}-outside` : targetPath,
                } };
                if (operation === 'different-account') {
                    await expect(service.execute(actionId, verifyRequest)).rejects.toMatchObject({
                        code: 'filesystem_identity_custody_unavailable',
                    });
                } else if (operation === 'outside-root') {
                    await expect(service.execute(actionId, verifyRequest)).resolves.toMatchObject({
                        success: false, errorCode: 'INVALID_PATH',
                    });
                } else {
                    await expect(service.execute(actionId, verifyRequest)).resolves.toEqual({
                        success: true, verification: { targetPath, sourceHeadSha: fixture.headCommit },
                    });
                    approvalSettings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
                        [actionId]: { approvalRequiredSurfaces: ['plugin'] },
                    } });
                    await expect(service.execute(actionId, verifyRequest)).resolves.toMatchObject({
                        kind: 'approval_request_created', artifactId: 'prepared-workspace-approval',
                    });
                }
                expect(runScmExecutable(selectedRoot, 'git', ['worktree', 'list', '--porcelain'])).toBe(worktreesBefore);
                expect(existsSync(join(selectedRoot, '.git', 'FETCH_HEAD'))).toBe(false);
            }
            expect(runScmExecutable(targetPath, 'git', ['rev-parse', 'HEAD'])).toBe(fixture.headCommit);
            expect(runScmExecutable(selectedRoot, 'git', ['worktree', 'list', '--porcelain'])).toContain(targetPath);
        } finally {
            rmSync(selectedRoot, { recursive: true, force: true });
        }
    });

    it('refuses a prepared review workspace outside the caller\'s restricted root before invoking the backend', async () => {
        const selectedRoot = '/selected/workspace';
        const outsideRoot = '/selected-workspace-outside';
        const prepareReviewWorkspace = vi.fn(async () => ({
            success: true as const,
            targetPath: `${outsideRoot}/.dev/worktree/feature-auth`,
            branchName: 'feature-auth',
            created: true,
            currentness: { kind: 'currentAtObservedHead' } as const,
        }));
        const registry = createScmBackendRegistry([{
            id: 'git',
            kind: 'git',
            selection: {
                modeSelectionScores: { '.git': 200 },
                preferenceAllowedModes: ['.git'],
            },
            detectRepo: async ({ cwd }: Parameters<NonNullable<ScmBackend['detectRepo']>>[0]) => ({
                isRepo: true,
                rootPath: cwd,
                mode: '.git',
            }),
            workspaceIntegration: {
                inspectWorkspaceLocation: async () => null,
                prepareReviewWorkspace,
            },
        } as unknown as ScmBackend]);

        await expect(executeScmActionOperation({
            actionId: 'scm.reviewWorkspace.materializePrepared',
            input: {
                cwd: outsideRoot,
                displayName: 'feature-auth',
                sourceTip: {
                    repository: {
                        kind: 'github',
                        deployment: 'https://github.com',
                        repository: 'contributor/repository',
                    },
                    cloneUrl: 'https://github.com/contributor/repository.git',
                    branch: 'feature/auth',
                    sourceHeadSha: '0123456789abcdef0123456789abcdef01234567',
                    fetchRef: 'refs/heads/feature/auth',
                },
            },
            workingDirectory: selectedRoot,
            accessPolicy: { kind: 'restrictedRoots', roots: [selectedRoot] },
            registry,
        })).resolves.toMatchObject({
            success: false,
            errorCode: 'INVALID_PATH',
        });
        expect(prepareReviewWorkspace).not.toHaveBeenCalled();
    });

    it('refuses an outside verification target before invoking the SCM backend', async () => {
        const selectedRoot = mkdtempSync(join(tmpdir(), 'happier-scm-review-selected-'));
        const outsideRoot = mkdtempSync(join(tmpdir(), 'happier-scm-review-outside-'));
        const verifyPreparedReviewWorkspace = vi.fn(async () => ({
            success: true as const,
            verification: {
                targetPath: outsideRoot,
                sourceHeadSha: '0123456789abcdef0123456789abcdef01234567',
            },
        }));
        const registry = createScmBackendRegistry([{
            id: 'git',
            kind: 'git',
            selection: {
                modeSelectionScores: { '.git': 200 },
                preferenceAllowedModes: ['.git'],
            },
            detectRepo: async ({ cwd }: Parameters<NonNullable<ScmBackend['detectRepo']>>[0]) => ({
                isRepo: true,
                rootPath: cwd,
                mode: '.git',
            }),
            workspaceIntegration: {
                inspectWorkspaceLocation: async () => null,
                verifyPreparedReviewWorkspace,
            },
        } as unknown as ScmBackend]);

        try {
            await expect(executeScmActionOperation({
                actionId: 'scm.reviewWorkspace.materializePrepared',
                input: {
                    cwd: selectedRoot,
                    displayName: 'feature-auth',
                    sourceTip: {
                        repository: {
                            kind: 'github',
                            deployment: 'https://github.com',
                            repository: 'contributor/repository',
                        },
                        cloneUrl: 'https://github.com/contributor/repository.git',
                        branch: 'feature/auth',
                        sourceHeadSha: '0123456789abcdef0123456789abcdef01234567',
                        fetchRef: 'refs/heads/feature/auth',
                    },
                    verification: { targetPath: outsideRoot },
                },
                workingDirectory: selectedRoot,
                accessPolicy: { kind: 'restrictedRoots', roots: [selectedRoot] },
                registry,
            })).resolves.toMatchObject({ success: false, errorCode: 'INVALID_PATH' });
            expect(verifyPreparedReviewWorkspace).not.toHaveBeenCalled();
        } finally {
            rmSync(selectedRoot, { recursive: true, force: true });
            rmSync(outsideRoot, { recursive: true, force: true });
        }
    });

    it('dispatches every plugin-visible scm.* ActionSpec through the real ActionsService and ActionExecutor', async () => {
        const scmActionExecute = vi.fn<ScmActionExecute>(async () => ({
            ok: false as const,
            errorCode: 'test_stop_after_scm_dispatch',
            error: 'test_stop_after_scm_dispatch',
        }));
        const actionExecutor = createActionExecutor({
            readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1,
                ...context.actionsSettings, approvalWaivedSurfaces: {
                    ...Object.fromEntries(SCM_ACTION_INPUTS.map(([actionId]) => [actionId, ['plugin']])),
                    ...context.actionsSettings?.approvalWaivedSurfaces,
                } }),
            ...createUnavailableActionTransportDeps(),
            scmActionExecute,

        });
        const service = createPluginInvocationActionsService({
            seed: {
                plugin: { id: 'acme.scm', version: '1.0.0' },
                resolveCurrentPluginMaterializationRef:
                    scmMaterialization.resolveCurrentPluginMaterializationRef,
                occurrenceId: 'occurrenceId-1',
                surface: 'plugin',
                session: { id: 'session-1' },
                signal: new AbortController().signal,
                isOccurrenceCurrent: () => true,
            },
            actionExecutor,
            invokeContributedAction: vi.fn(),
        });

        for (const [actionId, input] of SCM_ACTION_INPUTS) {
            expect(getActionSpec(actionId).inputSchema.safeParse(input).success, actionId).toBe(true);
            await expect(service.execute(actionId, input)).rejects.toMatchObject({
                code: 'test_stop_after_scm_dispatch',
            });
        }

        expect(scmActionExecute.mock.calls.map(([request]) => request.actionId)).toEqual(
            SCM_ACTION_INPUTS.map(([actionId]) => actionId),
        );
        expect(scmActionExecute).toHaveBeenCalledWith(expect.objectContaining({
            actionId: 'scm.diffSummary.generate',
            input: {
                cwd: '/workspace',
                source: { kind: 'workingTree' },
            },
            context: expect.objectContaining({
                defaultSessionId: 'session-1',
                surface: 'plugin',
                actionCaller: expect.objectContaining({
                    kind: 'plugin',
                    pluginId: 'acme.scm',
                    materialization: scmMaterialization.materialization,
                }),
                signal: expect.any(AbortSignal),
            }),
        }));
    });

    it('executes a real repository operation through ActionsService and the RPC-shared SCM owner', async () => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-plugin-scm-action-'));
        const repository = join(workspace, 'repository');
        mkdirSync(repository, { recursive: true });
        try {
            const registry = createScmBackendRegistry([{
                id: 'git',
                kind: 'git',
                selection: {
                    modeSelectionScores: { '.git': 200 },
                    preferenceAllowedModes: ['.git'],
                },
                detectRepo: async () => ({ isRepo: false, rootPath: null, mode: null }),
                repositoryInit: async ({ context, request }: Parameters<NonNullable<ScmBackend['repositoryInit']>>[0]) => {
                    execFileSync('git', [
                        'init',
                        ...(request.initialBranch ? ['--initial-branch', request.initialBranch] : []),
                    ], { cwd: context.cwd, stdio: 'ignore' });
                    return { success: true, alreadyInitialized: false };
                },
            } as unknown as ScmBackend]);
            const actionExecutor = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"scm.repository.init": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }),
                ...createUnavailableActionTransportDeps(),
                scmActionExecute: async ({ actionId, input, context }: Parameters<ScmActionExecute>[0]) => await executeScmActionOperation({
                    actionId,
                    input,
                    workingDirectory: workspace,
                    accessPolicy: { kind: 'restrictedRoots', roots: [workspace] },
                    registry,
                    ...(context.signal ? { signal: context.signal } : {}),
                }),

            });
            const service = createPluginInvocationActionsService({
                seed: {
                    plugin: { id: 'acme.scm', version: '1.0.0' },
                    resolveCurrentPluginMaterializationRef:
                        scmMaterialization.resolveCurrentPluginMaterializationRef,
                    occurrenceId: 'occurrenceId-1',
                    surface: 'agent',
                    session: { id: 'session-1' },
                    signal: new AbortController().signal,
                    isOccurrenceCurrent: () => true,
                },
                actionExecutor,
                invokeContributedAction: vi.fn(),
            });

            await expect(service.execute('scm.repository.init', {
                cwd: repository,
                initialBranch: 'main',
            })).resolves.toMatchObject({
                success: true,
                alreadyInitialized: false,
            });
            expect(execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
                cwd: repository,
                encoding: 'utf8',
            }).trim()).toBe('true');
        } finally {
            rmSync(workspace, { recursive: true, force: true });
        }
    });
});
