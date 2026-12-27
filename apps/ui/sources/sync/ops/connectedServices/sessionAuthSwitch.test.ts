import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountSettingsPendingFlushFailedBeforeSpawnError } from '@/sync/engine/settings/accountSettingsSpawnPreparationError';
import { registerAccountSettingsDaemonSpawnPreparation } from '@/sync/ops/accountSettingsDaemonSpawnPreparation';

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

describe('setSessionConnectedServiceAuthBinding', () => {
    beforeEach(() => {
        machineRpcWithServerScopeMock.mockReset();
        prepareFocusedSettings.mockReset();
        prepareFocusedSettings.mockResolvedValue({});
        return registerAccountSettingsDaemonSpawnPreparation(prepareFocusedSettings);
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
