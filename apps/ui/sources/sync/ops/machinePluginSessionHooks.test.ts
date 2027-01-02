import { beforeEach, describe, expect, it, vi } from 'vitest';

const machineRpcWithServerScope = vi.hoisted(() => vi.fn());

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope,
}));

describe('machinePluginSessionHooks', () => {
    beforeEach(() => {
        machineRpcWithServerScope.mockReset();
    });

    it('keeps Session defaults readable when the computer adds inventory fields', async () => {
        const installPreview = {
            previewId: `hook-install-preview:v1:${'a'.repeat(64)}`,
            targets: [{
                targetId: 'settings',
                absolutePath: '/tmp/settings.json',
                changes: [{
                    kind: 'append_json_array_entry',
                    collectionId: 'hooks',
                    eventId: 'session-start',
                    nativeEventName: 'SessionStart',
                    entry: {
                        matcher: null,
                        hooks: [{
                            type: 'command',
                            command: 'happier hook',
                            timeout: 500,
                        }],
                    },
                }],
            }],
        };
        machineRpcWithServerScope.mockResolvedValue({
            ok: true,
            rows: [{
                agent: {
                    pluginId: 'com.example.external-agent',
                    localId: 'assistant',
                },
                status: { state: 'not_installed', installPreview, newStatusField: true },
                newRowField: true,
            }],
            nextCursor: null,
            diagnostics: [{ code: 'installation_record_invalid', retryable: false, newDiagnosticField: true }],
            newInventoryField: true,
        });
        const { machinePluginSessionHookStatusGet } = await import('./machinePluginSessionHooks');

        await expect(machinePluginSessionHookStatusGet({
            machineId: 'machine-1',
            serverId: 'server-1',
            intent: 'passive_inventory',
            agent: {
                pluginId: 'com.example.external-agent',
                localId: 'assistant',
            },
            limit: 50,
        })).resolves.toEqual({
            ok: true,
            rows: [{
                agent: {
                    pluginId: 'com.example.external-agent',
                    localId: 'assistant',
                },
                status: { state: 'not_installed', installPreview },
            }],
            nextCursor: null,
            diagnostics: [{ code: 'installation_record_invalid', retryable: false }],
        });
        expect(machineRpcWithServerScope).toHaveBeenCalledWith({
            machineId: 'machine-1',
            serverId: 'server-1',
            method: 'daemon.plugins.sessionHooks.status.get',
            payload: {
                machineId: 'machine-1',
                intent: 'passive_inventory',
                agent: {
                    pluginId: 'com.example.external-agent',
                    localId: 'assistant',
                },
                limit: 50,
            },
            readAdmission: expect.any(Object),
        });
    });

    it('keeps AutoLink controls and actionable diagnostics readable with added fields', async () => {
        const { machinePluginSessionHookStatusGet } = await import('./machinePluginSessionHooks');
        const request = { machineId: 'machine-1', intent: 'passive_inventory', includeAutoLinkSources: true } as const;
        const agent = { pluginId: 'com.example.external-agent', localId: 'assistant' };
        const qualifiedIdentity = { v: 1, agent, source: { kind: 'codexHome', contractVersion: 1 } };
        const source = {
            machineId: 'machine-1', qualifiedIdentity, agent, sourcePolicyId: `es-source-policy:v1:${'d'.repeat(64)}`,
            sourceDisplayLabel: 'Work account', enabled: false, canChange: true,
        };
        const page = { ok: true, rows: [], diagnostics: [], nextCursor: null };
        machineRpcWithServerScope.mockResolvedValueOnce({
            ...page, autoLinkSourceResult: { ok: true, rows: [
                { ...source, agent: { ...agent, newAgentLabel: true }, newSourceField: true },
            ] },
        });
        await expect(machinePluginSessionHookStatusGet(request)).resolves.toEqual({
            ...page, autoLinkSourceResult: { ok: true, rows: [source] },
        });

        const diagnostic = { code: 'permission_denied', retryable: false };
        const failure = { ok: false, diagnostic };
        machineRpcWithServerScope.mockResolvedValueOnce({
            ...page, autoLinkSourceResult: { ...failure, diagnostic: { ...diagnostic, newField: true } },
        }).mockResolvedValueOnce({ ...failure, diagnostic: { ...diagnostic, newField: true } });
        await expect(machinePluginSessionHookStatusGet(request)).resolves.toEqual({ ...page, autoLinkSourceResult: failure });
        await expect(machinePluginSessionHookStatusGet(request)).resolves.toEqual(failure);

        machineRpcWithServerScope.mockResolvedValueOnce({
            ...page, autoLinkSourceResult: { ok: true, rows: [
                { ...source, qualifiedIdentity: { ...qualifiedIdentity, newIdentityField: true } },
            ] },
        }).mockResolvedValueOnce({
            ...page, rows: [{ agent: { ...agent, newIdentityField: true }, status: { state: 'not_installed' } }],
        }).mockResolvedValueOnce({
            ...page, rows: [{ agent, status: { state: 'future_state' } }],
        }).mockResolvedValueOnce({
            ...page, diagnostics: [{ code: 'future_diagnostic', retryable: false }],
        });
        for (let index = 0; index < 4; index += 1) {
            await expect(machinePluginSessionHookStatusGet(request)).rejects.toThrow();
        }
    });

    it('uses the exact current installation id for state-changing ActionSpecs', async () => {
        machineRpcWithServerScope
            .mockResolvedValueOnce({
                ok: true,
                status: {
                    state: 'installed_disabled',
                    installationId: 'installation-current',
                },
            })
            .mockResolvedValueOnce({
                ok: true,
                status: { state: 'not_installed' },
            });
        const {
            machinePluginSessionHookEnable,
            machinePluginSessionHookUninstall,
        } = await import('./machinePluginSessionHooks');
        const target = {
            machineId: 'machine-1',
            serverId: 'server-1',
            agent: {
                pluginId: 'com.example.external-agent',
                localId: 'assistant',
            },
            installationId: 'installation-current',
        } as const;

        await expect(machinePluginSessionHookEnable(target)).resolves.toMatchObject({
            ok: true,
            status: { state: 'installed_disabled' },
        });
        await expect(machinePluginSessionHookUninstall(target)).resolves.toEqual({
            ok: true,
            status: { state: 'not_installed' },
        });

        expect(machineRpcWithServerScope.mock.calls).toEqual([
            [{
                machineId: 'machine-1',
                serverId: 'server-1',
                method: 'daemon.plugins.sessionHooks.enable',
                payload: {
                    machineId: 'machine-1',
                    agent: target.agent,
                    installationId: 'installation-current',
                },
            }],
            [{
                machineId: 'machine-1',
                serverId: 'server-1',
                method: 'daemon.plugins.sessionHooks.uninstall',
                payload: {
                    machineId: 'machine-1',
                    agent: target.agent,
                    installationId: 'installation-current',
                },
            }],
        ]);
    });

    it('rejects malformed daemon output through the ActionSpec output schema', async () => {
        machineRpcWithServerScope.mockResolvedValue({
            ok: true,
            rows: [{
                agent: {
                    pluginId: 'com.example.external-agent',
                    localId: 'assistant',
                },
                status: {
                    state: 'installed_enabled',
                },
            }],
            nextCursor: null,
            diagnostics: [],
        });
        const { machinePluginSessionHookStatusGet } = await import('./machinePluginSessionHooks');

        await expect(machinePluginSessionHookStatusGet({
            machineId: 'machine-1',
            intent: 'passive_inventory',
            agent: {
                pluginId: 'com.example.external-agent',
                localId: 'assistant',
            },
            limit: 50,
        })).rejects.toThrow();
    });
});
