import { describe, expect, it, vi } from 'vitest';

const readDeclarationsMock = vi.fn();
const listAccountsMock = vi.fn();
const listTeamResourcesFactoryMock = vi.fn();

vi.mock('@/plugins/runtime/accountPluginActivationSource', () => ({
    readCurrentAccountPluginExecutionDeclarations: (...args: unknown[]) => readDeclarationsMock(...args),
}));

vi.mock('@/api/client/qualifiedConnectedAccountApi', () => ({
    listQualifiedConnectedAccountsV4: (...args: unknown[]) => listAccountsMock(...args),
}));

vi.mock('@/daemon/connectedServices/purposeBindings/actionTeamResourceCatalog', () => ({
    createConnectedAccountActionTeamResourceCatalogReader: (...args: unknown[]) => listTeamResourcesFactoryMock(...args),
}));

import { executeCliManagedProvisionerList } from './provisionerDiscovery';

describe('executeCliManagedProvisionerList cost contract', () => {
    it('reads each external connected-account plugin declaration once across multiple credential scopes', async () => {
        readDeclarationsMock.mockReset();
        listAccountsMock.mockReset();
        listTeamResourcesFactoryMock.mockReset();

        listTeamResourcesFactoryMock.mockImplementation(() => async () => []);
        listAccountsMock.mockResolvedValue({ accounts: [] });

        const provisionerManifest = {
            id: 'acme.machine.cloud',
            version: '1.0.0',
            hostAccess: {
                required: [
                    {
                        id: 'compute',
                        capability: 'connectedAccounts',
                        reason: 'Compute account',
                        scope: {
                            serviceRefs: [{ pluginId: 'acme.accounts.shared', localId: 'cloud-key' }],
                            operations: ['use'],
                            materializationKinds: ['httpHeaders'],
                        },
                    },
                    {
                        id: 'dns',
                        capability: 'connectedAccounts',
                        reason: 'DNS account',
                        scope: {
                            serviceRefs: [{ pluginId: 'acme.accounts.shared', localId: 'cloud-key' }],
                            operations: ['use'],
                            materializationKinds: ['httpHeaders'],
                        },
                    },
                ],
                optional: [],
            },
            contributes: {
                machineProvisioners: [{
                    id: 'vm',
                    name: 'Acme VM',
                    providerKind: 'cloud',
                    actions: {
                        acquire: 'acquire',
                        inspect: 'inspect',
                        destroy: 'destroy',
                    },
                }],
                actions: [{
                    id: 'acquire',
                    title: 'Acquire',
                    execution: { target: 'account' },
                    hostAccess: ['compute', 'dns'],
                    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
                }],
            },
        };

        const externalAccountManifest = {
            id: 'acme.accounts.shared',
            version: '1.0.0',
            contributes: {
                connectedAccountDescriptors: [{
                    id: 'cloud-key',
                    name: 'Cloud Key',
                    authentication: {
                        modes: [{ id: 'token', kind: 'token', title: 'Token' }],
                    },
                }],
            },
        };

        readDeclarationsMock.mockImplementation(async (params: Readonly<{ family?: string; pluginId?: string }>) => {
            if (params.family === 'machineProvisioners') {
                return { kind: 'available', declarations: [{ manifest: provisionerManifest, source: { kind: 'bundled' } }] };
            }
            if (params.family === 'connectedAccountDescriptors' && params.pluginId === 'acme.accounts.shared') {
                return { kind: 'available', declarations: [{ manifest: externalAccountManifest, source: { kind: 'bundled' } }] };
            }
            return { kind: 'available', declarations: [] };
        });

        await executeCliManagedProvisionerList({
            value: {
                contribution: { pluginId: 'acme.machine.cloud', localId: 'vm' },
            } as never,
            credentials: { token: 'tok', encryption: null } as never,
            serverUrl: 'https://home.test',
            homeDomainAction: vi.fn() as never,
        });

        const externalReads = readDeclarationsMock.mock.calls.filter(
            ([arg]) => (arg as { family?: string })?.family === 'connectedAccountDescriptors',
        );
        // 2 scopes referencing the same external connected-account plugin -> 1 declaration read, 1 team reader.
        expect(externalReads).toHaveLength(1);
        expect(listTeamResourcesFactoryMock).toHaveBeenCalledTimes(1);
    });
});
