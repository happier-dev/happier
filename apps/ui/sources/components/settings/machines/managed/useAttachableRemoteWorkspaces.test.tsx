import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import type { AttachableRemoteWorkspaces } from './useAttachableRemoteWorkspaces';

const controllerScopeMock = vi.hoisted(() => vi.fn());
const provisionersMock = vi.hoisted(() => vi.fn());
const remoteHostCatalogMock = vi.hoisted(() => vi.fn());
const readAttachableMock = vi.hoisted(() => vi.fn());
const attachRemoteMock = vi.hoisted(() => vi.fn());

vi.mock('./useManagedControllerScope', () => ({
    useManagedControllerScope: (...args: unknown[]) => controllerScopeMock(...args),
}));

vi.mock('./useManagedProvisioners', () => ({
    useManagedProvisioners: (...args: unknown[]) => provisionersMock(...args),
}));

vi.mock('@/sync/store/settings/remoteHostCatalogSnapshot', () => ({
    useRemoteHostCatalogSnapshot: (...args: unknown[]) => remoteHostCatalogMock(...args),
}));

vi.mock('./attachableRemoteWorkspaceActions', () => ({
    readAttachableRemoteWorkspaces: (...args: unknown[]) => readAttachableMock(...args),
    attachRemoteWorkspace: (...args: unknown[]) => attachRemoteMock(...args),
}));

const { useAttachableRemoteWorkspaces } = await import('./useAttachableRemoteWorkspaces');

function createBinding(serverId = 'server-1') {
    return {
        scope: { serverId, accountId: 'acct-1', credentialId: 'cred-1' },
        isCurrent: () => true,
        onRetire: () => ({ dispose: () => {} }),
    };
}

function createCoderProvisioner(accounts: Array<{ label: string; accountId: string }>) {
    return {
        occurrenceId: 'occ-coder',
        contribution: {
            pluginId: 'happier.machine.coder',
            localId: 'coder',
        },
        descriptor: {
            title: { text: 'Coder' },
            workspaceAttachment: {
                when: { op: 'truthy', path: 'existingWorkspaceId' },
                optionsWhen: { op: 'eq', path: 'attachExisting', value: true },
                resourceIdentityPaths: ['workspaceId', 'agentName'],
            },
        },
        credentialPurposes: [
            {
                purpose: {
                    purpose: 'coder.account',
                    required: true,
                },
                options: accounts.map(({ label, accountId }) => ({
                    label,
                    value: { accountId, kind: 'connected_account' },
                })),
            },
        ],
    };
}

function createSshProvisioner() {
    return {
        occurrenceId: 'occ-ssh',
        contribution: {
            pluginId: 'happier.machine.ssh',
            localId: 'ssh',
        },
        descriptor: {
            title: { text: 'Remote hosts' },
            workspaceAttachment: {
                when: { op: 'truthy', path: 'remoteHostId' },
                optionsWhen: { op: 'truthy', path: 'remoteHostId' },
                resourceIdentityPaths: ['remoteHostId'],
            },
        },
        credentialPurposes: [],
    };
}

describe('useAttachableRemoteWorkspaces (listAll per-provider failure isolation)', () => {
    afterEach(async () => {
        await standardCleanup();
        vi.clearAllMocks();
    });

    it('isolates an outcome_uncertain failure on one provider account without wiping out healthy accounts or saved SSH Remote Hosts, and retries only the failed account', async () => {
        const binding = createBinding();
        controllerScopeMock.mockReturnValue({
            controller: { machineId: 'ctrl-1', installationId: 'inst-1' },
            machine: { id: 'ctrl-1', metadata: { displayName: 'NLDW3-5-36-33' } },
            machineList: 'settled',
            hasCandidates: true,
            hasOnlineCandidate: true,
        });
        provisionersMock.mockReturnValue({
            binding,
            current: true,
            homeId: 'home-1',
            loading: false,
            error: null,
            refresh: vi.fn(),
            isCurrentFor: () => true,
            provisioners: [
                createCoderProvisioner([
                    { label: 'Coder · broken', accountId: 'coder-broken' },
                    { label: 'Coder · work', accountId: 'coder-work' },
                ]),
                createSshProvisioner(),
            ],
        });
        remoteHostCatalogMock.mockReturnValue({
            catalog: { status: 'ready' },
            data: [
                { id: 'host-prod', name: 'prod-box', ssh: { target: 'ubuntu@prod-box.internal' } },
            ],
        });

        let brokenCalls = 0;
        let workCalls = 0;
        readAttachableMock.mockImplementation(async (req: { credentials?: Array<{ account?: { accountId?: string } }> }) => {
            const accountId = req.credentials?.[0]?.account?.accountId;
            if (accountId === 'coder-broken') {
                brokenCalls += 1;
                if (brokenCalls === 1) {
                    return {
                        kind: 'failed' as const,
                        code: 'outcome_uncertain',
                        message: 'Could not confirm whether the action ran.',
                    };
                }
                return {
                    kind: 'ready' as const,
                    workspaces: [{ id: 'ws-recovered', name: 'recovered-dev', template: null, status: 'running' as const }],
                };
            }
            if (accountId === 'coder-work') {
                workCalls += 1;
                return {
                    kind: 'ready' as const,
                    workspaces: [{ id: 'ws-api', name: 'api-dev', template: 'dev-template', status: 'running' as const }],
                };
            }
            return { kind: 'ready' as const, workspaces: [] };
        });

        const hook = await renderHook<AttachableRemoteWorkspaces, Readonly<{ open: boolean }>>(
            ({ open }) => useAttachableRemoteWorkspaces({ serverId: 'server-1', open, listAll: true }),
            { initialProps: { open: true } },
        );
        try {
            await flushHookEffects({ cycles: 3, turns: 3 });

            const first = hook.getCurrent();
            expect(first.kind).toBe('groups');
            if (first.kind !== 'groups') throw new Error('Expected groups state');

            // Healthy Coder account and saved SSH Remote Host survive the failing account.
            expect(first.remoteHosts).toEqual([
                expect.objectContaining({
                    workspaceId: 'host-prod',
                    title: 'prod-box',
                    target: 'ubuntu@prod-box.internal',
                }),
            ]);
            const brokenGroup = first.accounts.find((a) => a.title === 'Coder · broken');
            const workGroup = first.accounts.find((a) => a.title === 'Coder · work');
            expect(brokenGroup?.kind).toBe('failed');
            expect(workGroup?.kind).toBe('ready');
            if (workGroup?.kind === 'ready') {
                expect(workGroup.workspaces.map((w) => w.name)).toEqual(['api-dev']);
            }
            expect(brokenCalls).toBe(1);
            expect(workCalls).toBe(1);

            // Retrying the failed account recovers it without re-fetching the healthy account.
            if (brokenGroup?.kind !== 'failed') throw new Error('Expected failed group');
            await React.act(async () => {
                brokenGroup.retry();
            });
            await flushHookEffects({ cycles: 3, turns: 3 });

            const afterRetry = hook.getCurrent();
            expect(afterRetry.kind).toBe('groups');
            if (afterRetry.kind !== 'groups') throw new Error('Expected groups state after retry');
            const recovered = afterRetry.accounts.find((a) => a.title === 'Coder · broken');
            expect(recovered?.kind).toBe('ready');
            if (recovered?.kind === 'ready') {
                expect(recovered.workspaces.map((w) => w.name)).toEqual(['recovered-dev']);
            }
            expect(brokenCalls).toBe(2);
            expect(workCalls).toBe(1);
        } finally {
            await hook.unmount();
        }
    });

    it('keeps settled groups ready without re-fetching when savedHosts or provisioners produce new references', async () => {
        const binding = createBinding();
        controllerScopeMock.mockReturnValue({
            controller: { machineId: 'ctrl-1', installationId: 'inst-1' },
            machine: { id: 'ctrl-1', metadata: { displayName: 'NLDW3-5-36-33' } },
            machineList: 'settled',
            hasCandidates: true,
            hasOnlineCandidate: true,
        });
        let hosts = [
            { id: 'host-prod', name: 'prod-box', ssh: { target: 'ubuntu@prod-box.internal' } },
        ];
        let provisioners = [
            createCoderProvisioner([{ label: 'Coder · work', accountId: 'coder-work' }]),
            createSshProvisioner(),
        ];
        provisionersMock.mockImplementation(() => ({
            binding,
            current: true,
            homeId: 'home-1',
            loading: false,
            error: null,
            refresh: vi.fn(),
            isCurrentFor: () => true,
            provisioners,
        }));
        remoteHostCatalogMock.mockImplementation(() => ({
            catalog: { status: 'ready' },
            data: hosts,
        }));

        let workCalls = 0;
        readAttachableMock.mockImplementation(async () => {
            workCalls += 1;
            return {
                kind: 'ready' as const,
                workspaces: [{ id: 'ws-api', name: 'api-dev', template: 'dev-template', status: 'running' as const }],
            };
        });

        const hook = await renderHook<AttachableRemoteWorkspaces, Readonly<{ tick: number }>>(
            () => useAttachableRemoteWorkspaces({ serverId: 'server-1', open: true, listAll: true }),
            { initialProps: { tick: 0 } },
        );
        try {
            await flushHookEffects({ cycles: 3, turns: 3 });

            const settled = hook.getCurrent();
            expect(settled.kind).toBe('groups');
            if (settled.kind !== 'groups') throw new Error('Expected groups state');
            expect(settled.accounts[0]?.kind).toBe('ready');
            expect(workCalls).toBe(1);

            // Updating savedHosts and provisioners references recomputes candidates with new request objects.
            hosts = [
                { id: 'host-prod', name: 'prod-box', ssh: { target: 'ubuntu@prod-box.internal' } },
                { id: 'host-stage', name: 'stage-box', ssh: { target: 'ubuntu@stage-box.internal' } },
            ];
            provisioners = [
                createCoderProvisioner([{ label: 'Coder · work', accountId: 'coder-work' }]),
                createSshProvisioner(),
            ];
            await hook.rerender({ tick: 1 });
            await flushHookEffects({ cycles: 3, turns: 3 });

            const afterUpdate = hook.getCurrent();
            expect(afterUpdate.kind).toBe('groups');
            if (afterUpdate.kind !== 'groups') throw new Error('Expected groups state after savedHosts update');
            expect(afterUpdate.accounts[0]?.kind).toBe('ready');
            if (afterUpdate.accounts[0]?.kind === 'ready') {
                expect(afterUpdate.accounts[0].workspaces.map((w) => w.name)).toEqual(['api-dev']);
            }
            expect(afterUpdate.remoteHosts.map((h) => h.workspaceId)).toEqual(['host-prod', 'host-stage']);
            expect(workCalls).toBe(1);
        } finally {
            await hook.unmount();
        }
    });

    it('retries one failed account without aborting a sibling in-flight account', async () => {
        const binding = createBinding();
        controllerScopeMock.mockReturnValue({
            controller: { machineId: 'ctrl-1', installationId: 'inst-1' },
            machine: { id: 'ctrl-1', metadata: { displayName: 'NLDW3-5-36-33' } },
            machineList: 'settled',
            hasCandidates: true,
            hasOnlineCandidate: true,
        });
        provisionersMock.mockReturnValue({
            binding,
            current: true,
            homeId: 'home-1',
            loading: false,
            error: null,
            refresh: vi.fn(),
            isCurrentFor: () => true,
            provisioners: [
                createCoderProvisioner([
                    { label: 'Coder · broken', accountId: 'coder-broken' },
                    { label: 'Coder · slow', accountId: 'coder-slow' },
                ]),
            ],
        });
        remoteHostCatalogMock.mockReturnValue({ catalog: { status: 'ready' }, data: [] });

        let brokenCalls = 0;
        let slowCalls = 0;
        let firstSlowSignal: AbortSignal | undefined;
        let resolveSlow: ((value: unknown) => void) | null = null;
        readAttachableMock.mockImplementation(
            (req: { signal: AbortSignal; credentials?: Array<{ account?: { accountId?: string } }> }) => {
                const accountId = req.credentials?.[0]?.account?.accountId;
                if (accountId === 'coder-broken') {
                    brokenCalls += 1;
                    if (brokenCalls === 1) {
                        return Promise.resolve({
                            kind: 'failed' as const,
                            code: 'outcome_uncertain',
                            message: 'Timed out',
                        });
                    }
                    return Promise.resolve({
                        kind: 'ready' as const,
                        workspaces: [{ id: 'ws-recovered', name: 'recovered-dev', template: null, status: 'running' as const }],
                    });
                }
                if (accountId === 'coder-slow') {
                    slowCalls += 1;
                    if (slowCalls === 1) {
                        firstSlowSignal = req.signal;
                    }
                    return new Promise((resolve) => {
                        resolveSlow = resolve;
                    });
                }
                return Promise.resolve({ kind: 'ready' as const, workspaces: [] });
            },
        );

        const hook = await renderHook<AttachableRemoteWorkspaces, Readonly<{ open: boolean }>>(
            ({ open }) => useAttachableRemoteWorkspaces({ serverId: 'server-1', open, listAll: true }),
            { initialProps: { open: true } },
        );
        try {
            await flushHookEffects({ cycles: 3, turns: 3 });

            const first = hook.getCurrent();
            expect(first.kind).toBe('groups');
            if (first.kind !== 'groups') throw new Error('Expected groups state');
            const brokenGroup = first.accounts.find((a) => a.title === 'Coder · broken');
            const slowGroup = first.accounts.find((a) => a.title === 'Coder · slow');
            expect(brokenGroup?.kind).toBe('failed');
            expect(slowGroup?.kind).toBe('loading');
            expect(firstSlowSignal?.aborted).toBe(false);

            if (brokenGroup?.kind !== 'failed') throw new Error('Expected failed brokenGroup');
            await React.act(async () => {
                brokenGroup.retry();
            });
            await flushHookEffects({ cycles: 3, turns: 3 });

            // Retrying the failed account must NOT abort or restart the in-flight sibling.
            expect(firstSlowSignal?.aborted).toBe(false);
            expect(slowCalls).toBe(1);
            expect(brokenCalls).toBe(2);

            const afterRetry = hook.getCurrent();
            expect(afterRetry.kind).toBe('groups');
            if (afterRetry.kind !== 'groups') throw new Error('Expected groups state after retry');
            expect(afterRetry.accounts.find((a) => a.title === 'Coder · broken')?.kind).toBe('ready');
            expect(afterRetry.accounts.find((a) => a.title === 'Coder · slow')?.kind).toBe('loading');

            // Resolving the original sibling request settles it cleanly.
            await React.act(async () => {
                resolveSlow?.({
                    kind: 'ready' as const,
                    workspaces: [{ id: 'ws-slow', name: 'slow-dev', template: null, status: 'running' as const }],
                });
            });
            await flushHookEffects({ cycles: 3, turns: 3 });

            const finalState = hook.getCurrent();
            expect(finalState.kind).toBe('groups');
            if (finalState.kind !== 'groups') throw new Error('Expected final groups state');
            const finalSlow = finalState.accounts.find((a) => a.title === 'Coder · slow');
            expect(finalSlow?.kind).toBe('ready');
            if (finalSlow?.kind === 'ready') {
                expect(finalSlow.workspaces.map((w) => w.name)).toEqual(['slow-dev']);
            }
            expect(slowCalls).toBe(1);
        } finally {
            await hook.unmount();
        }
    });

    it('clears prior groupSettlements when binding changes so stale settlements cannot be passed to attach()', async () => {
        let activeBinding = createBinding('server-1');
        controllerScopeMock.mockReturnValue({
            controller: { machineId: 'ctrl-1', installationId: 'inst-1' },
            machine: { id: 'ctrl-1', metadata: { displayName: 'NLDW3-5-36-33' } },
            machineList: 'settled',
            hasCandidates: true,
            hasOnlineCandidate: true,
        });
        provisionersMock.mockImplementation(() => ({
            binding: activeBinding,
            current: true,
            homeId: 'home-1',
            loading: false,
            error: null,
            refresh: vi.fn(),
            isCurrentFor: () => true,
            provisioners: [
                createCoderProvisioner([{ label: 'Coder · work', accountId: 'coder-work' }]),
            ],
        }));
        remoteHostCatalogMock.mockReturnValue({ catalog: { status: 'ready' }, data: [] });

        let readCallCount = 0;
        let resolveSecondBinding: ((value: unknown) => void) | null = null;
        readAttachableMock.mockImplementation(() => {
            readCallCount += 1;
            if (readCallCount === 1) {
                return Promise.resolve({
                    kind: 'ready' as const,
                    request: { tag: 'stale-binding-1', homeId: 'home-1', scope: { serverId: 'server-1', accountId: 'owner' } },
                    options: {},
                    workspaces: [{ id: 'ws-old', name: 'old-dev', template: null, status: 'running' as const }],
                });
            }
            return new Promise((resolve) => {
                resolveSecondBinding = resolve;
            });
        });

        const hook = await renderHook<AttachableRemoteWorkspaces, Readonly<{ version: number }>>(
            () => useAttachableRemoteWorkspaces({ serverId: 'server-1', open: true, listAll: true }),
            { initialProps: { version: 1 } },
        );
        try {
            await flushHookEffects({ cycles: 3, turns: 3 });

            const first = hook.getCurrent();
            expect(first.kind).toBe('groups');
            if (first.kind !== 'groups') throw new Error('Expected groups state for binding 1');
            const bindingId = first.accounts[0]!.bindingId;
            expect(first.accounts[0]?.kind).toBe('ready');

            // Switch to a new binding while its listing is still pending.
            activeBinding = createBinding('server-1');
            await hook.rerender({ version: 2 });
            await flushHookEffects({ cycles: 3, turns: 3 });

            const second = hook.getCurrent();
            expect(second.kind).toBe('groups');
            if (second.kind !== 'groups') throw new Error('Expected groups state for binding 2');
            expect(second.accounts[0]?.kind).toBe('loading');
            expect(readCallCount).toBe(2);

            // Neither the old attach closure nor the new attach closure may pass binding 1's stale settlement.
            const controller = new AbortController();
            const oldResult = await first.attach({
                bindingId,
                workspaceId: 'ws-old',
                signal: controller.signal,
                onApprovalPending: vi.fn(),
            });
            expect(oldResult).toEqual({ kind: 'failed', code: 'target_unavailable', message: null });

            const newResult = await second.attach({
                bindingId,
                workspaceId: 'ws-old',
                signal: controller.signal,
                onApprovalPending: vi.fn(),
            });
            expect(newResult).toEqual({ kind: 'failed', code: 'target_unavailable', message: null });
            expect(attachRemoteMock).not.toHaveBeenCalled();

            // Once binding 2 settles, attach uses binding 2's settlement.
            const freshAccount = {
                kind: 'ready' as const,
                request: { tag: 'fresh-binding-2', homeId: 'home-1', scope: { serverId: 'server-1', accountId: 'owner' } },
                options: {},
                workspaces: [{ id: 'ws-new', name: 'new-dev', template: null, status: 'running' as const }],
            };
            attachRemoteMock.mockResolvedValueOnce({
                kind: 'attached',
                managedId: 'managed-new',
                controller: { machineId: 'ctrl-1', installationId: 'inst-1' },
            });
            await React.act(async () => {
                resolveSecondBinding?.(freshAccount);
            });
            await flushHookEffects({ cycles: 3, turns: 3 });

            const settledSecond = hook.getCurrent();
            expect(settledSecond.kind).toBe('groups');
            if (settledSecond.kind !== 'groups') throw new Error('Expected settled groups for binding 2');
            const attached = await settledSecond.attach({
                bindingId,
                workspaceId: 'ws-new',
                signal: controller.signal,
                onApprovalPending: vi.fn(),
            });
            expect(attached.kind).toBe('attached');
            expect(attachRemoteMock).toHaveBeenCalledTimes(1);
            expect(attachRemoteMock).toHaveBeenCalledWith(
                expect.objectContaining({
                    workspaceId: 'ws-new',
                    account: freshAccount,
                }),
            );
        } finally {
            await hook.unmount();
        }
    });
});
