import { describe, expect, it, vi } from 'vitest';
import type { DatabaseDescriptorV1, DatabaseTargetV1 } from '@happier-dev/plugin-sdk/database';
import type { DatabaseTargets, WorkbenchTarget } from './models.js';

const canonicalSigningSpy = vi.hoisted(() => ({ fn: null as ReturnType<typeof vi.fn> | null }));
const transportProjectSpy = vi.hoisted(() => ({ fn: null as ReturnType<typeof vi.fn> | null }));

vi.mock('@happier-dev/plugin-sdk', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/plugin-sdk')>();
    const wrapped = vi.fn(actual.createCanonicalJsonSigningInput);
    canonicalSigningSpy.fn = wrapped;
    return { ...actual, createCanonicalJsonSigningInput: wrapped };
});

vi.mock('@happier-dev/plugin-sdk/protocol', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/plugin-sdk/protocol')>();
    const wrapped = vi.fn(actual.projectNativeJsonValueForTransport);
    transportProjectSpy.fn = wrapped;
    return { ...actual, projectNativeJsonValueForTransport: wrapped };
});

import { equivalentTargetCatalogue, readTargetCatalogue } from './targetCatalogue.js';

function makeWorktreeTarget(overrides: Readonly<{
    serviceId?: string;
    variable?: string;
    reordered?: boolean;
    explicitUndefined?: boolean;
}> = {}): DatabaseTargetV1 {
    const source = overrides.reordered
        ? { variable: overrides.variable ?? 'DATABASE_URL', serviceId: overrides.serviceId ?? 'postgres', kind: 'service' as const }
        : { kind: 'service' as const, serviceId: overrides.serviceId ?? 'postgres', variable: overrides.variable ?? 'DATABASE_URL' };
    const workspace = overrides.reordered
        ? {
            directory: '/repo',
            machineId: 'machine-1',
            serverId: 'server-1',
            kind: 'checkout' as const,
            ...(overrides.explicitUndefined ? { worktreeId: undefined } : {}),
        }
        : {
            kind: 'checkout' as const,
            serverId: 'server-1',
            machineId: 'machine-1',
            directory: '/repo',
        };
    return (overrides.reordered
        ? {
            source,
            projectKey: 'proj-1',
            installationId: 'inst-1',
            workspace,
            accountId: 'acct-1',
            kind: 'worktree',
        }
        : {
            kind: 'worktree',
            accountId: 'acct-1',
            workspace,
            installationId: 'inst-1',
            projectKey: 'proj-1',
            source,
        }) as unknown as DatabaseTargetV1;
}

function makeWorkbenchTarget(overrides: Partial<WorkbenchTarget> = {}): WorkbenchTarget {
    return {
        targetKey: 'target-key-1',
        target: makeWorktreeTarget(),
        name: 'Primary DB',
        engineLabel: 'PostgreSQL',
        facts: 'PostgreSQL · 127.0.0.1:5432',
        connectedBy: null,
        endpointLabel: '127.0.0.1:5432',
        relationCount: null,
        machineLabel: 'MacBook Pro',
        ...overrides,
    };
}

function makeCatalogue(overrides: Partial<DatabaseTargets> = {}): DatabaseTargets {
    return {
        targets: [makeWorkbenchTarget()],
        looked: ['.env', '.env.local'],
        completeness: { complete: true },
        ...overrides,
    };
}

describe('targetCatalogue', () => {
    it('compares equivalent catalogues structurally without canonical JSON signing or transport projection', () => {
        const previous = makeCatalogue();
        const next = makeCatalogue({
            targets: [makeWorkbenchTarget({ target: makeWorktreeTarget({ reordered: true, explicitUndefined: true }) })],
            looked: ['.env', '.env.local'],
            completeness: { complete: true },
        });
        canonicalSigningSpy.fn?.mockClear();
        transportProjectSpy.fn?.mockClear();

        expect(equivalentTargetCatalogue(previous, next)).toBe(true);
        expect(equivalentTargetCatalogue(previous, previous)).toBe(true);
        expect(canonicalSigningSpy.fn).not.toHaveBeenCalled();
        expect(transportProjectSpy.fn).not.toHaveBeenCalled();
    });

    it('detects every structural difference across targets, looked files, and completeness', () => {
        const base = makeCatalogue();
        expect(equivalentTargetCatalogue(base, makeCatalogue({ targets: [] }))).toBe(false);
        expect(equivalentTargetCatalogue(base, makeCatalogue({ targets: [makeWorkbenchTarget({ name: 'Renamed DB' })] }))).toBe(false);
        expect(equivalentTargetCatalogue(base, makeCatalogue({ targets: [makeWorkbenchTarget({ targetKey: 'target-key-2' })] }))).toBe(false);
        expect(equivalentTargetCatalogue(base, makeCatalogue({ targets: [makeWorkbenchTarget({ engineLabel: 'SQLite' })] }))).toBe(false);
        expect(equivalentTargetCatalogue(base, makeCatalogue({ targets: [makeWorkbenchTarget({ facts: 'SQLite' })] }))).toBe(false);
        expect(equivalentTargetCatalogue(base, makeCatalogue({ targets: [makeWorkbenchTarget({ connectedBy: '.env' })] }))).toBe(false);
        expect(equivalentTargetCatalogue(base, makeCatalogue({ targets: [makeWorkbenchTarget({ endpointLabel: 'localhost:5433' })] }))).toBe(false);
        expect(equivalentTargetCatalogue(base, makeCatalogue({ targets: [makeWorkbenchTarget({ relationCount: '12' })] }))).toBe(false);
        expect(equivalentTargetCatalogue(base, makeCatalogue({ targets: [makeWorkbenchTarget({ machineLabel: 'Linux Box' })] }))).toBe(false);
        expect(equivalentTargetCatalogue(base, makeCatalogue({
            targets: [makeWorkbenchTarget({ target: makeWorktreeTarget({ variable: 'REPLICA_URL' }) })],
        }))).toBe(false);

        expect(equivalentTargetCatalogue(base, makeCatalogue({ looked: ['.env'] }))).toBe(false);
        expect(equivalentTargetCatalogue(base, makeCatalogue({ looked: ['.env.local', '.env'] }))).toBe(false);

        const incompleteA = makeCatalogue({
            completeness: { complete: false, reason: 'page', continuation: { kind: 'stats', offset: 10 } },
        });
        const incompleteB = makeCatalogue({
            completeness: { complete: false, continuation: { offset: 10, kind: 'stats' }, reason: 'page' },
        });
        const incompleteC = makeCatalogue({
            completeness: { complete: false, reason: 'page', continuation: { kind: 'stats', offset: 20 } },
        });
        const incompleteD = makeCatalogue({
            completeness: { complete: false, reason: 'response_envelope' },
        });
        expect(equivalentTargetCatalogue(base, incompleteA)).toBe(false);
        expect(equivalentTargetCatalogue(incompleteA, incompleteB)).toBe(true);
        expect(equivalentTargetCatalogue(incompleteA, incompleteC)).toBe(false);
        expect(equivalentTargetCatalogue(incompleteA, incompleteD)).toBe(false);
    });

    it('coalesces machineDisplayName lookups per unique machine within one catalogue read', async () => {
        const makeDescriptor = (serviceId: string, machineId: string): DatabaseDescriptorV1 => ({
            target: makeWorktreeTarget({ serviceId }),
            label: serviceId,
            engine: 'postgres',
            endpointLabel: '127.0.0.1:5432',
            origin: { kind: 'service', label: serviceId },
            placement: { serverId: 'server-1', machineId },
        } as unknown as DatabaseDescriptorV1);

        const machineDisplayName = vi.fn(async ({ machineId }: Readonly<{ serverId: string; machineId: string }>) => ({
            status: 'ready' as const,
            displayName: `Host ${machineId}`,
        }));
        const descriptors = new Map<string, DatabaseDescriptorV1>();
        const catalogue = await readTargetCatalogue(
            {
                targets: async () => ({
                    targets: [
                        makeDescriptor('pg-main', 'm1'),
                        makeDescriptor('pg-analytics', 'm1'),
                        makeDescriptor('pg-staging', 'm2'),
                    ],
                    dotenvFilesRead: ['.env'],
                    completeness: { complete: true },
                }),
                machineDisplayName,
            },
            { kind: 'worktree' } as never,
            new AbortController().signal,
            descriptors,
        );

        expect(machineDisplayName).toHaveBeenCalledTimes(2);
        expect(catalogue.targets.map(t => t.machineLabel)).toEqual(['Host m1', 'Host m1', 'Host m2']);
        expect(descriptors.size).toBe(3);
    });
});
