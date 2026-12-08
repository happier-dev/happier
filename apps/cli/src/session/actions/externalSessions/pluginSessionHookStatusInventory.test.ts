import { describe, expect, it, vi } from 'vitest';

import type { PluginContributionIdentityV1 } from '@happier-dev/protocol';

import {
    projectPluginSessionHookStatusInventory,
    type PluginSessionHookStatusInventoryDependencies,
} from './pluginSessionHookStatusInventory';

function agent(localId: string): PluginContributionIdentityV1 {
    return {
        pluginId: 'happier.agent.fixture',
        localId,
    };
}

describe('projectPluginSessionHookStatusInventory', () => {
    it('uses one deterministic Agent-key order across current pages', async () => {
        const currentAgents = [agent('b'), agent('b-c')];
        const dependencies = {
            listCurrentAgents: () => currentAgents,
            readCustody: vi.fn(async () => ({
                ok: true as const,
                records: [],
                diagnostics: [],
            })),
            resolveCurrentStatus: vi.fn(async () => ({
                state: 'not_installed' as const,
            })),
        };
        const observedLocalIds: string[] = [];
        let cursor: string | undefined;
        do {
            const page = await projectPluginSessionHookStatusInventory({
                machineId: 'machine-1',
                intent: 'passive_inventory',
                limit: 1,
                ...(cursor ? { cursor } : {}),
            }, dependencies);
            if (!page.ok) throw new Error('Expected current-Agent inventory');
            observedLocalIds.push(...page.rows.map((row) => row.agent.localId));
            cursor = page.nextCursor ?? undefined;
        } while (cursor);

        expect(observedLocalIds).toEqual(['b', 'b-c']);
    });

    it('resumes after the last Agent descriptor key when current contributions move between pages', async () => {
        let currentAgents = [agent('bravo'), agent('charlie')];
        const dependencies = {
            listCurrentAgents: () => currentAgents,
            readCustody: vi.fn(async () => ({
                ok: true as const,
                records: [],
                diagnostics: [],
            })),
            resolveCurrentStatus: vi.fn(async () => ({
                state: 'unsupported' as const,
                reason: 'installation_unsupported' as const,
            })),
        };

        const first = await projectPluginSessionHookStatusInventory({
            machineId: 'machine-1',
            intent: 'passive_inventory',
            limit: 1,
        }, dependencies);
        expect(first).toMatchObject({
            ok: true,
            rows: [{ agent: agent('bravo') }],
        });
        if (!first.ok || first.nextCursor === null) {
            throw new Error('Expected a second inventory page');
        }

        currentAgents = [
            agent('alpha'),
            agent('bravo'),
            agent('charlie'),
        ];
        const second = await projectPluginSessionHookStatusInventory({
            machineId: 'machine-1',
            intent: 'passive_inventory',
            limit: 1,
            cursor: first.nextCursor,
        }, dependencies);

        expect(second).toMatchObject({
            ok: true,
            rows: [{ agent: agent('charlie') }],
        });
    });

    it('does not skip the next Agent when an earlier contribution retires between pages', async () => {
        let currentAgents = [
            agent('alpha'),
            agent('bravo'),
            agent('charlie'),
        ];
        const dependencies = {
            listCurrentAgents: () => currentAgents,
            readCustody: vi.fn(async () => ({
                ok: true as const,
                records: [],
                diagnostics: [],
            })),
            resolveCurrentStatus: vi.fn(async () => ({
                state: 'unsupported' as const,
                reason: 'installation_unsupported' as const,
            })),
        };

        const first = await projectPluginSessionHookStatusInventory({
            machineId: 'machine-1',
            intent: 'passive_inventory',
            limit: 1,
        }, dependencies);
        if (!first.ok || first.nextCursor === null) {
            throw new Error('Expected a second inventory page');
        }

        currentAgents = [agent('bravo'), agent('charlie')];
        const second = await projectPluginSessionHookStatusInventory({
            machineId: 'machine-1',
            intent: 'passive_inventory',
            limit: 1,
            cursor: first.nextCursor,
        }, dependencies);

        expect(second).toMatchObject({
            ok: true,
            rows: [{ agent: agent('bravo') }],
        });
    });

    it('rejects a passive cursor replayed across machine or Agent scope', async () => {
        const exactAgent = agent('alpha');
        const dependencies = {
            listCurrentAgents: () => [exactAgent],
            readCustody: vi.fn(async () => ({
                ok: true as const,
                records: ['installation-1', 'installation-2'].map((installationId) => ({
                    recordRef: installationId,
                    machineId: 'machine-1',
                    qualifiedAgent: exactAgent,
                    installationId,
                    variantId: 'variant-1',
                    state: 'disabled' as const,
                    updatedAtMs: 1,
                    revision: 1,
                })),
                diagnostics: [],
            })),
            resolveCurrentStatus: vi.fn(async () => ({
                state: 'installed_disabled' as const,
                installationId: 'installation-1',
            })),
        };

        const first = await projectPluginSessionHookStatusInventory({
            machineId: 'machine-1',
            intent: 'passive_inventory',
            agent: exactAgent,
            limit: 1,
        }, dependencies);
        if (!first.ok || first.nextCursor === null) {
            throw new Error('Expected a second inventory page');
        }

        for (const input of [
            {
                machineId: 'machine-2',
                intent: 'passive_inventory' as const,
                agent: exactAgent,
            },
            {
                machineId: 'machine-1',
                intent: 'passive_inventory' as const,
                agent: agent('bravo'),
            },
        ]) {
            await expect(projectPluginSessionHookStatusInventory({
                ...input,
                limit: 1,
                cursor: first.nextCursor,
            }, dependencies)).resolves.toMatchObject({
                ok: false,
                diagnostic: { code: 'operation_failed' },
            });
        }
        expect(dependencies.readCustody).toHaveBeenCalledOnce();
    });

    it('rejects superseded cursor orders before custody reads', async () => {
        const readCustody = vi.fn();
        for (const version of [3, 4, 5]) {
            const cursor = Buffer.from(JSON.stringify({
                v: version,
                scope: {
                    intent: 'passive_inventory',
                    machineId: 'machine-1',
                    agentKey: null,
                },
                phase: 'current',
                afterAgentKey: null,
                ...(version === 3
                    ? { emitted: false }
                    : { hasCustody: false }),
            }), 'utf8').toString('base64url');

            await expect(projectPluginSessionHookStatusInventory({
                machineId: 'machine-1',
                intent: 'passive_inventory',
                limit: 1,
                cursor,
            }, {
                listCurrentAgents: () => [],
                readCustody,
                resolveCurrentStatus: vi.fn(),
            })).resolves.toMatchObject({
                ok: false,
                diagnostic: { code: 'operation_failed' },
            });
        }
        expect(readCustody).not.toHaveBeenCalled();
    });

    it('projects current durable custody once through the current status owner', async () => {
        const currentAgent = agent('alpha');
        const record = {
            recordRef: 'installation-1',
            machineId: 'machine-1',
            qualifiedAgent: currentAgent,
            installationId: 'installation-1',
            variantId: 'variant-1',
            state: 'active' as const,
            updatedAtMs: 1,
            revision: 1,
        };
        const readCustody = vi.fn(async () => ({
            ok: true as const,
            records: [record],
            diagnostics: [],
        }));
        const resolveCurrentStatus = vi.fn(async () => ({
            state: 'installed_enabled' as const,
            installationId: record.installationId,
        }));

        const result = await projectPluginSessionHookStatusInventory({
            machineId: 'machine-1',
            intent: 'passive_inventory',
        }, {
            listCurrentAgents: () => [currentAgent],
            readCustody,
            resolveCurrentStatus,
        });

        expect(result).toEqual({
            ok: true,
            rows: [{
                agent: currentAgent,
                status: {
                    state: 'installed_enabled',
                    installationId: record.installationId,
                },
            }],
            nextCursor: null,
            diagnostics: [],
        });
        expect(resolveCurrentStatus).toHaveBeenCalledOnce();
    });

    it('reports each invalid or read-failed custody record once while retaining partial rows', async () => {
        const currentAgent = agent('alpha');
        const unavailableAgent = agent('bravo');
        const diagnostics = [
            {
                code: 'invalid_record' as const,
                recordRef: 'a'.repeat(64),
            },
            {
                code: 'record_read_failed' as const,
                recordRef: 'b'.repeat(64),
            },
        ];
        const dependencies = {
            listCurrentAgents: () => [currentAgent],
            readCustody: vi.fn(async (
                input: { qualifiedAgent?: PluginContributionIdentityV1 },
            ) => ({
                ok: true as const,
                records: input.qualifiedAgent
                    ? []
                    : [{
                        recordRef: 'c'.repeat(64),
                        machineId: 'machine-1',
                        qualifiedAgent: unavailableAgent,
                        installationId: 'installation-1',
                        variantId: 'variant-1',
                        state: 'active' as const,
                        updatedAtMs: 1,
                        revision: 1,
                    }],
                diagnostics,
            })),
            resolveCurrentStatus: vi.fn(async () => ({
                state: 'not_installed' as const,
            })),
        };

        await expect(projectPluginSessionHookStatusInventory({
            machineId: 'machine-1',
            intent: 'passive_inventory',
        }, dependencies)).resolves.toEqual({
            ok: true,
            rows: [
                {
                    agent: unavailableAgent,
                    status: {
                        state: 'unavailable',
                        installationId: 'installation-1',
                    },
                },
                {
                    agent: currentAgent,
                    status: { state: 'not_installed' },
                },
            ],
            nextCursor: null,
            diagnostics: [
                {
                    code: 'installation_record_invalid',
                    retryable: false,
                },
                {
                    code: 'installation_record_read_failed',
                    retryable: true,
                },
            ],
        });

        await expect(projectPluginSessionHookStatusInventory({
            machineId: 'machine-1',
            intent: 'passive_inventory',
            agent: currentAgent,
        }, dependencies)).resolves.toMatchObject({
            ok: true,
            rows: [{
                agent: currentAgent,
                status: { state: 'not_installed' },
            }],
            diagnostics: [
                {
                    code: 'installation_record_invalid',
                    retryable: false,
                },
                {
                    code: 'installation_record_read_failed',
                    retryable: true,
                },
            ],
        });
        expect(dependencies.readCustody).toHaveBeenCalledTimes(2);
    });

    it('reports current-Agent custody failures on a full limit-one page', async () => {
        const currentAgent = agent('alpha');
        const dependencies = {
            listCurrentAgents: () => [currentAgent],
            readCustody: vi.fn(async () => ({
                ok: true as const,
                records: [],
                diagnostics: [{
                    code: 'invalid_record' as const,
                    recordRef: 'a'.repeat(64),
                }],
            })),
            resolveCurrentStatus: vi.fn(async () => ({
                state: 'not_installed' as const,
            })),
        };

        const result = await projectPluginSessionHookStatusInventory({
            machineId: 'machine-1',
            intent: 'passive_inventory',
            limit: 1,
        }, dependencies);

        expect(result).toMatchObject({
            ok: true,
            rows: [{
                agent: currentAgent,
                status: { state: 'not_installed' },
            }],
            diagnostics: [{
                code: 'installation_record_invalid',
                retryable: false,
            }],
        });
        expect(result).toHaveProperty('nextCursor', null);
        expect(dependencies.readCustody).toHaveBeenCalledOnce();
    });

    it('preserves diagnostics beyond one transport response', async () => {
        const failedDiagnostics = Array.from({ length: 40 }, (_, index) => ({
            code: index % 2 === 0
                ? 'invalid_record' as const
                : 'record_read_failed' as const,
            recordRef: index.toString(16).padStart(64, '0'),
        }));

        const input = { machineId: 'machine-1', intent: 'passive_inventory' as const };
        const dependencies = {
            listCurrentAgents: () => [],
            readCustody: vi.fn(async () => ({
                ok: true as const,
                records: [],
                diagnostics: failedDiagnostics,
            })),
            resolveCurrentStatus: vi.fn(),
        };
        const result = await projectPluginSessionHookStatusInventory(input, dependencies);
        if (!result.ok || !result.nextCursor) throw new Error('Expected partial inventory');
        expect(result.diagnostics).toHaveLength(32);
        const second = await projectPluginSessionHookStatusInventory({
            ...input,
            cursor: result.nextCursor,
        }, dependencies);
        expect(second).toMatchObject({ ok: true, rows: [], nextCursor: null });
        if (!second.ok) throw new Error('Expected remaining diagnostics');
        expect(second.diagnostics).toHaveLength(8);
        expect(dependencies.readCustody).toHaveBeenCalledTimes(2);
    });

    it('reads custody once per transport page and resolves only rows it sends', async () => {
        const exactAgent = agent('alpha');
        const otherAgent = agent('bravo');
        const ids = Array.from({ length: 51 }, (_, index) => `installation-${index}`);
        const installed = ids.map((installationId) => ({
            recordRef: installationId,
            machineId: 'machine-1',
            qualifiedAgent: exactAgent,
            installationId,
            variantId: 'variant-1',
            state: 'active' as const,
            updatedAtMs: 1,
            revision: 1,
        }));
        const dependencies = {
            listCurrentAgents: () => [exactAgent, otherAgent],
            readCustody: vi.fn(async () => ({
                ok: true as const,
                records: [
                    ...installed,
                    { ...installed[0]!, machineId: 'machine-2', qualifiedAgent: otherAgent },
                ],
                diagnostics: [],
            })),
            resolveCurrentStatus: vi.fn<
                PluginSessionHookStatusInventoryDependencies['resolveCurrentStatus']
            >(async ({ custody }) => custody
                ? { state: 'installed_enabled', installationId: custody.installationId }
                : { state: 'not_installed' }),
        };
        const input = { machineId: 'machine-1', intent: 'passive_inventory' as const, limit: 50 };
        const first = await projectPluginSessionHookStatusInventory(input, dependencies);
        if (!first.ok || !first.nextCursor) throw new Error('Expected a transport continuation');
        expect(first.rows).toHaveLength(50);
        expect(dependencies.readCustody).toHaveBeenCalledOnce();
        expect(dependencies.resolveCurrentStatus).toHaveBeenCalledTimes(50);

        const second = await projectPluginSessionHookStatusInventory({ ...input, cursor: first.nextCursor }, dependencies);
        if (!second.ok) throw new Error('Expected the remaining inventory');
        expect(second.nextCursor).toBeNull();
        expect(second.rows).toHaveLength(2);
        expect(second.rows[1]).toEqual({ agent: otherAgent, status: { state: 'not_installed' } });
        const observedIds = [...first.rows, ...second.rows]
            .flatMap(({ status }) => status.state === 'installed_enabled' ? [status.installationId] : []);
        expect(observedIds.sort()).toEqual(ids.sort());
        expect(dependencies.readCustody).toHaveBeenCalledTimes(2);
        expect(dependencies.resolveCurrentStatus).toHaveBeenCalledTimes(52);
    });
});
