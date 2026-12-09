import { afterEach, describe, expect, it, vi } from 'vitest';
import * as filterModule from '@happier-dev/protocol/collections/filter/entityListFilterV1';

import {
    compileStoreDemandMatcher,
    storeDemandMatches,
} from './storeColumnAdapter';
import { indexMcpBindingsByServerId, filterMachinesForProjectKey } from './storeInstalled';
import { formatLimitResetUtc } from '@/components/settings/teams/credentials/teamCredentialPresentation';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('Store & Team Pass 5 UI performance cost contracts', () => {
    it('compiles Store demand filter once for N sources instead of O(N) compilations', () => {
        const compileSpy = vi.spyOn(filterModule, 'compileEntityListFilterV1');
        const filters = { source: { include: ['official', 'community'], exclude: ['blocked'] } };
        const sourceIds = Array.from({ length: 200 }, (_, i) =>
            i === 5 ? 'official' : i === 42 ? 'community' : i === 99 ? 'blocked' : `src-${i}`,
        );

        const matches = compileStoreDemandMatcher(filters, ['source']);
        const matched = sourceIds.filter((id) => matches({ source: [id] }));

        expect(matched).toEqual(['official', 'community']);
        // Cost contract: 1 compile for all 200 sources (previously 200 compiles via storeDemandMatches in loop).
        expect(compileSpy).toHaveBeenCalledTimes(1);

        // Behavioral parity with storeDemandMatches.
        expect(sourceIds.filter((id) => storeDemandMatches(filters, { source: [id] }))).toEqual(matched);
    });

    it('indexes MCP server bindings in O(S + B) instead of O(S * B) scans', () => {
        const SERVERS = 200;
        const BINDINGS = 1_000;
        let serverIdReads = 0;

        const bindings = Array.from({ length: BINDINGS }, (_, i) => {
            const targetServerId = `server-${i % SERVERS}`;
            return {
                id: `binding-${i}`,
                get serverId() {
                    serverIdReads += 1;
                    return targetServerId;
                },
            };
        });

        const byServer = indexMcpBindingsByServerId(bindings as readonly { serverId: string }[]);
        let totalMatched = 0;
        for (let s = 0; s < SERVERS; s++) {
            totalMatched += byServer.get(`server-${s}`)?.length ?? 0;
        }

        expect(totalMatched).toBe(BINDINGS);
        // Cost contract: 1 read per binding (1,000), never S * B (200,000).
        expect(serverIdReads).toBe(BINDINGS);
    });

    it('filters project machines in O(M + W) instead of O(M * W) workspaceRef scans', () => {
        const MACHINES = 120;
        const WORKSPACE_REFS = 600;
        let refReads = 0;

        const machines = Array.from({ length: MACHINES }, (_, i) => ({ id: `machine-${i}` }));
        const workspaceRefs = Array.from({ length: WORKSPACE_REFS }, (_, i) => {
            const projectKey = i % 15 === 0 ? 'proj-target' : `proj-${i % 15}`;
            const machineId = `machine-${i % MACHINES}`;
            return {
                id: `ws-${i}`,
                serverId: 'srv-1',
                get projectKey() {
                    refReads += 1;
                    return projectKey;
                },
                machineId,
            };
        });

        const result = filterMachinesForProjectKey(
            machines,
            'proj-target',
            workspaceRefs,
            (refServerId) => refServerId === 'srv-1',
        );

        expect(result.length).toBeGreaterThan(0);
        // Cost contract: scans workspaceRefs once (600), never M * W (72,000).
        expect(refReads).toBeLessThanOrEqual(WORKSPACE_REFS);
    });

    it('caches Intl.DateTimeFormat in formatLimitResetUtc with Hermes-safe constructor identity guard', () => {
        const OriginalCtor = Intl.DateTimeFormat;
        let ctorCalls = 0;
        const TrackedCtor = new Proxy(OriginalCtor, {
            construct(target, args, newTarget) {
                ctorCalls += 1;
                return Reflect.construct(target, args, newTarget);
            },
        });

        vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(TrackedCtor as unknown as typeof Intl.DateTimeFormat);
        // Replace on Intl directly so constructor identity changes cleanly and restores via try/finally.
        const desc = Object.getOwnPropertyDescriptor(Intl, 'DateTimeFormat');
        Object.defineProperty(Intl, 'DateTimeFormat', {
            value: TrackedCtor,
            configurable: true,
            writable: true,
        });
        try {
            const first = formatLimitResetUtc('2026-12-08T12:00:00.000Z');
            expect(first).not.toBeNull();
            for (let i = 0; i < 199; i++) {
                const formatted = formatLimitResetUtc(`2026-12-08T12:${String(i % 60).padStart(2, '0')}:00.000Z`);
                expect(formatted).not.toBeNull();
            }
            // Cost contract: 200 calls construct Intl.DateTimeFormat once, not 200 times.
            expect(ctorCalls).toBe(1);

            // Constructor identity change invalidates cache.
            const SecondCtor = new Proxy(OriginalCtor, {
                construct(target, args, newTarget) {
                    ctorCalls += 1;
                    return Reflect.construct(target, args, newTarget);
                },
            });
            Object.defineProperty(Intl, 'DateTimeFormat', {
                value: SecondCtor,
                configurable: true,
                writable: true,
            });
            expect(formatLimitResetUtc('2026-12-09T00:00:00.000Z')).not.toBeNull();
            expect(ctorCalls).toBe(2);

            // Hermes guard: non-function Intl.DateTimeFormat falls back cleanly without throwing.
            Object.defineProperty(Intl, 'DateTimeFormat', {
                value: undefined,
                configurable: true,
                writable: true,
            });
            expect(formatLimitResetUtc('2026-12-09T00:00:00.000Z')).not.toBeNull();
        } finally {
            if (desc) Object.defineProperty(Intl, 'DateTimeFormat', desc);
        }
    });
});
