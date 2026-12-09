import { describe, expect, it } from 'vitest';
import type { PluginProjectedAgentConnectedAccountPurposeV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

import type { ConnectedServiceRegistryEntry } from '@/sync/domains/connectedServices/connectedServiceRegistry';

import { projectMachineAgentConnectedServices } from './machineAgentConnectedServices';

function countArrayElementAccesses<T>(items: readonly T[]): { proxy: readonly T[]; getAccessCount: () => number } {
    let accesses = 0;
    const proxy = new Proxy(items as T[], {
        get(target, prop, receiver) {
            if (typeof prop === 'string' && /^\d+$/.test(prop)) {
                accesses += 1;
            }
            return Reflect.get(target, prop, receiver);
        },
    });
    return { proxy, getAccessCount: () => accesses };
}

describe('projectMachineAgentConnectedServices O(N) map-indexing cost contract (W34-K)', () => {
    it('avoids O(A*D*E) and O(A*D*P*C) nested scans across 16 agents, 32 services, and 64 connected accounts', () => {
        const serviceCount = 32;
        const accountsPerService = 2;
        const agentCount = 16;

        const entries: ConnectedServiceRegistryEntry[] = Array.from({ length: serviceCount }, (_, index) => {
            const service = { pluginId: `plugin.${index}`, localId: `svc-${index}` };
            return {
                serviceId: `svc-${index}`,
                service,
                connectCommand: 'connect',
                supportsOauth: true,
                executable: true,
                projectedDescriptor: {
                    id: `svc-${index}`,
                    serviceId: `svc-${index}`,
                    pluginId: `plugin.${index}`,
                    title: `Service ${index}`,
                    provenance: 'external',
                    sourceKind: 'installed',
                    authentication: {
                        defaultModeId: 'oauth',
                        modes: [{
                            id: 'oauth',
                            kind: 'oauthAuthorizationCode',
                            callbackUrl: 'http://127.0.0.1:4000/auth/callback',
                            pkce: 'required',
                            outcomeReconciliation: 'providerCheck',
                        }],
                    },
                    capabilities: [],
                    availability: { state: 'available', reason: 'resolved' },
                    diagnostics: [],
                },
            };
        });

        const connectedAccountsV4: QualifiedConnectedAccountProfileV4[] = [];
        for (let s = 0; s < serviceCount; s += 1) {
            for (let a = 0; a < accountsPerService; a += 1) {
                connectedAccountsV4.push({
                    ref: {
                        service: { pluginId: `plugin.${s}`, localId: `svc-${s}` },
                        accountId: `acct-${s}-${a}`,
                    },
                    status: a === 0 ? 'connected' : 'needs_reauth',
                    kind: 'oauth',
                    authenticationModeId: 'oauth',
                    configurationReady: true,
                    configurationRevision: null,
                    displayName: `Account ${s}-${a}`,
                    scopes: [],
                    revisionSemantics: 'revisioned',
                    credentialRevision: `rev-${s}-${a}`,
                });
            }
        }

        const agents = Array.from({ length: agentCount }, (_, agentIndex) => {
            const connectedAccounts: PluginProjectedAgentConnectedAccountPurposeV2[] = Array.from({ length: 4 }, (_, offset) => {
                const svcIndex = (agentIndex + offset * 7) % serviceCount;
                return {
                    purpose: 'primary',
                    service: { pluginId: `plugin.${svcIndex}`, localId: `svc-${svcIndex}` },
                    credentialKinds: ['oauth'],
                };
            });
            return { agentId: `agent-${agentIndex}`, connectedAccounts };
        });

        const trackedEntries = countArrayElementAccesses(entries);
        const trackedAccountsV4 = countArrayElementAccesses(connectedAccountsV4);

        const projected = projectMachineAgentConnectedServices({
            agents,
            profile: {
                connectedServicesV2: [],
                connectedAccountsV4: trackedAccountsV4.proxy,
            },
            accountTransport: 'advertised-v4',
            entries: trackedEntries.proxy,
            now: 1_000,
        });

        expect(Object.keys(projected)).toHaveLength(agentCount);
        for (let agentIndex = 0; agentIndex < agentCount; agentIndex += 1) {
            const list = projected[`agent-${agentIndex}`];
            expect(list).toHaveLength(4);
            expect(list.every((item) => item.connected && item.healthy)).toBe(true);
            expect(list.every((item) => (item.profiles?.length ?? 0) === accountsPerService)).toBe(true);
        }

        // Cost contract: entries and connectedAccountsV4 must be indexed once (O(N)),
        // not scanned inside nested .find() loops (before: ~1,000+ entries accesses & ~4,000+ v4 accesses).
        expect(trackedEntries.getAccessCount()).toBeLessThanOrEqual(serviceCount * 2);
        expect(trackedAccountsV4.getAccessCount()).toBeLessThanOrEqual(connectedAccountsV4.length * 4);
    });
});
