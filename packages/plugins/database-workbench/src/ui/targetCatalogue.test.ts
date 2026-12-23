import { describe, expect, it } from 'vitest';
import type { DatabaseTargetV1 } from '@happier-dev/plugin-sdk/database';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { workbenchTargetKey } from '../targetIdentity.js';
import type { DatabaseTargets, WorkbenchClient, WorkbenchTarget } from './models.js';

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
        foundIn: null,
        endpointLabel: '127.0.0.1:5432',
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
    it('treats equivalent catalogues as equal across property order and omitted optional values', () => {
        const previous = makeCatalogue();
        const next = makeCatalogue({
            targets: [makeWorkbenchTarget({ target: makeWorktreeTarget({ reordered: true, explicitUndefined: true }) })],
            looked: ['.env', '.env.local'],
            completeness: { complete: true },
        });
        expect(equivalentTargetCatalogue(previous, next)).toBe(true);
        expect(equivalentTargetCatalogue(previous, previous)).toBe(true);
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
        expect(equivalentTargetCatalogue(base, makeCatalogue({
            targets: [makeWorkbenchTarget({ target: makeWorktreeTarget({ variable: 'REPLICA_URL' }) })],
        }))).toBe(false);

        expect(equivalentTargetCatalogue(base, makeCatalogue({ looked: ['.env'] }))).toBe(false);
        expect(equivalentTargetCatalogue(base, makeCatalogue({ looked: ['.env.local', '.env'] }))).toBe(false);
        const beforeDiscovery = makeCatalogue({ targets: [], looked: [] });
        const afterDiscovery = makeCatalogue({ targets: [], looked: [], dotenvDiscovery: {
            kind: 'checked', missingFiles: ['.env.development'],
        } });
        expect(equivalentTargetCatalogue(beforeDiscovery, afterDiscovery)).toBe(false);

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
});

describe('readTargetCatalogue', () => {
    it('does not replace the current descriptor when a cancelled catalogue reply arrives late', async () => {
        const current = createDatabaseDescriptorV1Fixture();
        const previous = { ...current, label: 'Previous descriptor' };
        const descriptors = new Map();
        type TargetReply = Awaited<ReturnType<WorkbenchClient['targets']>>;
        let releaseReply!: (value: TargetReply) => void;
        const lateReply = new Promise<TargetReply>(resolve => { releaseReply = resolve; });
        const cancellation = new AbortController();
        const cancelled = readTargetCatalogue({ targets: () => lateReply }, { kind: 'catalog' }, cancellation.signal, descriptors);
        cancellation.abort();
        await readTargetCatalogue({ targets: async () => ({ targets: [current], completeness: { complete: true } }) },
            { kind: 'catalog' }, new AbortController().signal, descriptors);
        releaseReply({ targets: [previous], completeness: { complete: true } });
        await cancelled.catch(error => { expect(error).toBe(cancellation.signal.reason); });
        expect(descriptors.get(workbenchTargetKey(current.target))).toBe(current);
    });

    it('says who connected a database only when its name does not already say it (lab dbFind-devservers)', async () => {
        const base = makeWorktreeTarget() as unknown as Record<string, unknown>;
        const descriptor = (source: Record<string, unknown>, label: string, origin: string) => ({
            target: { ...base, source }, label, engine: 'postgresql', endpointLabel: '127.0.0.1:5432',
            origin: { label: origin }, capabilities: [],
            placement: { serverId: 'server-1', accountId: 'acct-1', machineId: 'machine-1', installationId: 'inst-1' },
        });
        const targets = [
            descriptor({ kind: 'env_file', path: '.env', variable: 'DATABASE_URL' }, '.env · DATABASE_URL', '.env'),
            descriptor({ kind: 'service', serviceId: 'web', variable: 'DATABASE_URL' }, 'web · DATABASE_URL', 'web'),
            descriptor({ kind: 'sqlite_file', path: 'dev.sqlite' }, 'dev.sqlite', 'Alex'),
        ];
        const read = await readTargetCatalogue({ targets: async () => ({ targets, completeness: { complete: true } }) } as never,
            { kind: 'worktree' } as never, new AbortController().signal, new Map());
        expect(read.targets.map(target => target.connectedBy)).toEqual([null, null, 'Alex']);
        // A discovered database is named by itself; where it was found reads under it (lab "from DATABASE_URL in web").
        expect(read.targets.map(target => target.foundIn)).toEqual([
            { variable: 'DATABASE_URL', place: '.env' }, { variable: 'DATABASE_URL', place: 'web' }, null]);
    });
});
