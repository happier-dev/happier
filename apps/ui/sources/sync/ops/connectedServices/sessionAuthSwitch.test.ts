import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountSettingsPendingFlushFailedBeforeSpawnError } from '@/sync/engine/settings/accountSettingsSpawnPreparationError';
import { registerAccountSettingsDaemonSpawnPreparation } from '@/sync/ops/accountSettingsDaemonSpawnPreparation';
import { MetadataSchema, type Metadata } from '@happier-dev/session-core/state';
import { SessionConnectedServiceAuthSwitchRoutingSchema } from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import {
    createSessionOwnerMetadataV1,
    projectSessionOwnerCompatibilityViewV1,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

const machineRpcWithServerScopeMock = vi.hoisted(() => vi.fn());
const prepareFocusedSettings = vi.fn<() => Promise<{ accountSettingsVersionHint?: number }>>();
const { focusedScope } = vi.hoisted(() => ({ focusedScope: { serverId: 'server-1', accountId: 'account-1' } }));

vi.mock('@/sync/domains/scope/activeServerAccountScope', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/domains/scope/activeServerAccountScope')>(),
    getActiveServerAccountScope: () => focusedScope,
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: (params: unknown) => machineRpcWithServerScopeMock(params),
}));

describe('guest-owned Session auth-switch settlement', () => {
    const serviceId = 'happier.agent.opencode/opencode';
    const otherServiceId = 'happier.agent.codex/openai-codex';
    const routingFor = (profileId: string) => SessionConnectedServiceAuthSwitchRoutingSchema.parse({
        agentId: 'opencode', selectedServiceId: serviceId,
        bindings: { v: 2, bindingsByServiceId: { [serviceId]: { source: 'connected', selection: 'profile', profileId } } },
    });
    const accepted = { ok: true, action: 'restart_requested' } as const;

    it('saves the guest pick for reopen and allows going back without replacing other bindings', async () => {
        const { settleGuestSessionConnectedServiceAuthSwitch } = await import('./sessionAuthSwitch');
        let record = JSON.stringify(MetadataSchema.parse({ path: '/guest-project', host: 'shared-computer', name: 'Guest Session',
            connectedServices: { v: 2, bindingsByServiceId: { ...routingFor('guest-a').bindings.bindingsByServiceId,
                [otherServiceId]: { source: 'connected', selection: 'profile', profileId: 'guest-other' } } } }));
        const writeOwnerMetadata = async (update: (metadata: Metadata) => Metadata) => {
            record = JSON.stringify(update(MetadataSchema.parse(JSON.parse(record))));
        };
        const reopen = () => MetadataSchema.parse(JSON.parse(record));

        for (const profileId of ['guest-b', 'guest-a']) {
            await expect(settleGuestSessionConnectedServiceAuthSwitch({ ok: true, result: accepted }, {
                bindings: routingFor(profileId).bindings, writeOwnerMetadata,
            })).resolves.toEqual(accepted);
            expect(reopen()).toMatchObject({ name: 'Guest Session', connectedServicesUpdatedAt: expect.any(Number),
                connectedServices: { v: 2, bindingsByServiceId: {
                    [serviceId]: { source: 'connected', selection: 'profile', profileId },
                    [otherServiceId]: { source: 'connected', selection: 'profile', profileId: 'guest-other' },
                } } });
        }
    });

    it('orders a second guest choice on the App clock even when the shared computer is a day ahead', async () => {
        const { settleGuestSessionConnectedServiceAuthSwitch } = await import('./sessionAuthSwitch');
        const appTime = Date.UTC(2026, 11, 30);
        const computerTime = appTime + 24 * 60 * 60 * 1000;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(appTime);
        try {
            let metadata = MetadataSchema.parse({ path: '/guest-project', host: 'shared-computer' });
            const writeOwnerMetadata = async (update: (metadata: Metadata) => Metadata) => {
                const encoded = createSessionOwnerMetadataV1({ metadata: update(metadata) });
                if (!encoded.ok) throw new Error(JSON.stringify(encoded));
                metadata = MetadataSchema.parse(projectSessionOwnerCompatibilityViewV1({
                    sharedMetadata: { v: 1 },
                    ownerMetadata: JSON.parse(JSON.stringify(encoded.ownerMetadata)),
                }));
            };
            await settleGuestSessionConnectedServiceAuthSwitch({
                ok: true, result: { ...accepted, deferredGuestSelectionUpdatedAt: computerTime },
            }, { bindings: routingFor('guest-b').bindings, writeOwnerMetadata });
            expect(metadata).toMatchObject({
                connectedServicesUpdatedAt: appTime,
                deferredGuestConnectedAccountSelectionV1: { selectionUpdatedAt: computerTime, bindingsUpdatedAt: appTime },
            });
            await settleGuestSessionConnectedServiceAuthSwitch({ ok: true, result: accepted }, {
                bindings: routingFor('guest-a').bindings, writeOwnerMetadata,
            });
            expect(metadata.connectedServicesUpdatedAt).toBe(appTime + 1);
            expect(metadata.connectedServices).toEqual(routingFor('guest-a').bindings);
            expect(metadata.deferredGuestConnectedAccountSelectionV1).toBeUndefined();
        } finally {
            clock.mockRestore();
        }
    });

    it('surfaces an accepted switch whose owner metadata save failed', async () => {
        const { settleGuestSessionConnectedServiceAuthSwitch } = await import('./sessionAuthSwitch');
        await expect(settleGuestSessionConnectedServiceAuthSwitch({ ok: true, result: accepted }, {
            bindings: routingFor('guest-b').bindings,
            writeOwnerMetadata: async () => { throw new Error('Home unavailable'); },
        })).resolves.toMatchObject({ ok: false, errorCode: 'partial_applied_pending_reconciliation' });
    });
});

describe('setSessionConnectedServiceAuthBinding', () => {
    beforeEach(() => {
        machineRpcWithServerScopeMock.mockReset();
        prepareFocusedSettings.mockReset();
        prepareFocusedSettings.mockResolvedValue({});
        return registerAccountSettingsDaemonSpawnPreparation(prepareFocusedSettings);
    });

    it('preserves a serialized daemon refusal before reading the switch receipt', async () => {
        const code = 'saved_secret_account_snapshot_unavailable';
        const failureCause = { phase: 'rpc.handler', errorClass: 'RpcError', errorCode: code };
        machineRpcWithServerScopeMock.mockResolvedValueOnce({ error: code, errorCode: code, failureCause });
        const { setSessionConnectedServiceAuthBinding } = await import('./sessionAuthSwitch');

        await expect(setSessionConnectedServiceAuthBinding({
            sessionId: 'session-1', agentId: 'claude', machineId: 'machine-1', serverId: 'server-1',
            bindings: { v: 2, bindingsByServiceId: {
                'happier.agent.claude/anthropic': { source: 'connected', selection: 'profile', profileId: 'work' },
            } },
        })).rejects.toMatchObject({ rpcErrorCode: code, failureCause });
    });

    it('routes existing-session auth switches through the L4 daemon switch contract', async () => {
        machineRpcWithServerScopeMock.mockResolvedValueOnce({
            ok: true,
            action: 'restart_requested',
        });

        const { setSessionConnectedServiceAuthBinding, SESSION_CONNECTED_SERVICE_AUTH_SWITCH_MACHINE_RPC_METHOD } = await import('./sessionAuthSwitch');

        await expect(setSessionConnectedServiceAuthBinding({
            sessionId: 'session-1',
            agentId: 'claude',
            machineId: 'machine-1',
            serverId: 'server-1',
            bindings: {
                v: 2,
                bindingsByServiceId: {
                    'happier.agent.claude/anthropic': {
                        source: 'connected',
                        selection: 'profile',
                        profileId: 'work',
                    },
                },
            },
            expectedGroupGenerationByServiceId: { 'happier.agent.claude/anthropic': 4 },
        })).resolves.toEqual({
            ok: true,
            action: 'restart_requested',
        });

        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith({
            machineId: 'machine-1',
            serverId: 'server-1',
            method: SESSION_CONNECTED_SERVICE_AUTH_SWITCH_MACHINE_RPC_METHOD,
            authorization: { kind: 'session.write', sessionId: 'session-1' },
            onIssued: expect.any(Function),
            payload: {
                sessionId: 'session-1',
                agentId: 'claude',
                bindings: {
                    v: 2,
                    bindingsByServiceId: {
                        'happier.agent.claude/anthropic': {
                            source: 'connected',
                            selection: 'profile',
                            profileId: 'work',
                        },
                    },
                },
                expectedGroupGenerationByServiceId: { 'happier.agent.claude/anthropic': 4 },
            },
        });
    });

    it('preserves daemon failure details for unsupported service responses', async () => {
        machineRpcWithServerScopeMock.mockResolvedValueOnce({
            ok: false,
            errorCode: 'provider_session_state_unavailable_for_resume',
            serviceId: 'happier.agent.codex/openai-codex',
            diagnostics: {
                failurePhase: 'continuity',
            },
        });

        const { setSessionConnectedServiceAuthBinding } = await import('./sessionAuthSwitch');

        await expect(setSessionConnectedServiceAuthBinding({
            sessionId: 'session-1',
            agentId: 'claude',
            machineId: 'machine-1',
            bindings: {
                v: 2,
                bindingsByServiceId: {
                    'happier.agent.codex/openai-codex': {
                        source: 'connected',
                        selection: 'profile',
                        profileId: 'codex-profile',
                    },
                },
            },
        })).resolves.toEqual({
            ok: false,
            errorCode: 'provider_session_state_unavailable_for_resume',
            serviceId: 'happier.agent.codex/openai-codex',
            diagnostics: {
                failurePhase: 'continuity',
            },
        });
    });

    it('prepares account settings and forwards the freshness hint for auth-switch continuity', async () => {
        prepareFocusedSettings.mockResolvedValueOnce({ accountSettingsVersionHint: 42 });
        machineRpcWithServerScopeMock.mockResolvedValueOnce({
            ok: true,
            action: 'restart_requested',
        });

        const { setSessionConnectedServiceAuthBinding, SESSION_CONNECTED_SERVICE_AUTH_SWITCH_MACHINE_RPC_METHOD } = await import('./sessionAuthSwitch');

        await expect(setSessionConnectedServiceAuthBinding({
            sessionId: 'session-1',
            agentId: 'codex',
            machineId: 'machine-1',
            serverId: 'server-1',
            bindings: {
                v: 2,
                bindingsByServiceId: {
                    'happier.agent.codex/openai-codex': {
                        source: 'connected',
                        selection: 'profile',
                        profileId: 'work',
                    },
                },
            },
        })).resolves.toEqual(expect.objectContaining({
            ok: true,
            action: 'restart_requested',
        }));

        expect(prepareFocusedSettings).toHaveBeenCalledWith();
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith({
            machineId: 'machine-1',
            serverId: 'server-1',
            method: SESSION_CONNECTED_SERVICE_AUTH_SWITCH_MACHINE_RPC_METHOD,
            authorization: { kind: 'session.write', sessionId: 'session-1' },
            onIssued: expect.any(Function),
            payload: {
                sessionId: 'session-1',
                agentId: 'codex',
                bindings: {
                    v: 2,
                    bindingsByServiceId: {
                        'happier.agent.codex/openai-codex': {
                            source: 'connected',
                            selection: 'profile',
                            profileId: 'work',
                        },
                    },
                },
                accountSettingsVersionHint: 42,
            },
        });
    });

    it('switches auth on the addressed Home even when focused settings cannot flush', async () => {
        prepareFocusedSettings.mockRejectedValueOnce(new AccountSettingsPendingFlushFailedBeforeSpawnError(new Error('Offline')));
        machineRpcWithServerScopeMock.mockResolvedValueOnce({ ok: true, action: 'restart_requested' });
        const { setSessionConnectedServiceAuthBinding } = await import('./sessionAuthSwitch');

        await expect(setSessionConnectedServiceAuthBinding({
            sessionId: 'session-1',
            agentId: 'codex',
            machineId: 'machine-1',
            serverId: 'server-2',
            bindings: {
                v: 2,
                bindingsByServiceId: {
                    'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'home-two' },
                },
            },
        }, { serverId: 'server-2', accountId: 'account-2' })).resolves.toEqual({ ok: true, action: 'restart_requested' });

        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(
            expect.objectContaining({ serverId: 'server-2', accountId: 'account-2',
                payload: expect.not.objectContaining({ accountSettingsVersionHint: expect.anything() }) }),
        );
    });

    it('passes rematerialize requests through the shared daemon auth-switch RPC', async () => {
        machineRpcWithServerScopeMock.mockResolvedValueOnce({
            ok: true,
            action: 'restart_requested',
        });

        const { setSessionConnectedServiceAuthBinding } = await import('./sessionAuthSwitch');

        await expect(setSessionConnectedServiceAuthBinding({
            sessionId: 'session-1',
            agentId: 'claude',
            machineId: 'machine-1',
            serverId: 'server-1',
            bindings: {
                v: 2,
                bindingsByServiceId: {
                    'happier.agent.claude/anthropic': {
                        source: 'connected',
                        selection: 'profile',
                        profileId: 'work',
                    },
                },
            },
            rematerializeServiceId: 'happier.agent.claude/anthropic',
        })).resolves.toEqual(expect.objectContaining({
            ok: true,
            action: 'restart_requested',
        }));

        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            payload: expect.objectContaining({
                rematerializeServiceId: 'happier.agent.claude/anthropic',
            }),
        }));
    });
});
