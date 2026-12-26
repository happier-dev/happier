import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';

import {
    createActionOperationSelectors,
    readActionOperationWorkItemKey,
} from './actionOperationSelectors';
import { EMPTY_MANAGED_RECEIPT_INDEX } from './managedMachineReceipts';
import type { ActionOperationStoreSnapshot } from './actionOperationStore';
import {
    actionOperationAddressKey,
    qualifyActionOperationSnapshot,
    type QualifiedActionOperation,
} from './qualifiedActionOperation';
import * as quotaStoreModule from '@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore';
import { commitPreferredLanguage } from '@/text/preferredLanguage';

afterEach(() => {
    vi.restoreAllMocks();
});

function buildOperation(index: number, sessionIndex: number, state: ActionOperationSnapshotV1['state'] = 'failed'): QualifiedActionOperation {
    const serverId = 'server-1';
    const snapshot = {
        v: 1,
        operationId: `op-${index}`,
        actionId: 'sessions.run',
        title: `Operation ${index}`,
        state,
        revision: 1,
        createdAt: 1000 + index,
        updatedAt: 1000 + index,
        settledAt: state === 'running' ? undefined : 1500 + index,
        scope: {
            accountId: 'account-1',
            machineId: 'machine-1',
            sessionId: `session-${sessionIndex}`,
        },
    } as unknown as ActionOperationSnapshotV1;
    return qualifyActionOperationSnapshot(serverId, snapshot);
}

function buildStoreSnapshot(operations: readonly QualifiedActionOperation[]): ActionOperationStoreSnapshot {
    const operationsByKey = new Map<string, QualifiedActionOperation>();
    for (const operation of operations) {
        operationsByKey.set(
            actionOperationAddressKey({ serverId: operation.serverId, operationId: operation.snapshot.operationId }),
            operation,
        );
    }
    return {
        operationsByKey,
        managedMachineReceiptIndex: EMPTY_MANAGED_RECEIPT_INDEX,
        machineObservationByKey: new Map(),
        unavailableOperationKeys: new Set(),
        missingOperationOwnerByKey: new Map(),
        seenAtByOperationKey: new Map(),
        dismissedRecentOperationKeys: new Set(),
        dismissedUnavailableOperationKeys: new Set(),
        followUpAttentionByRequestKey: new Map(),
        displayTitleByOperationKey: new Map(),
    };
}

describe('W58-A ActionOperationSelectors O(N+M) & Quota DateTimeFormat cache cost contracts', () => {
    it('indexes selectForSession once per state snapshot (50 sessions x 100 ops -> 0 per-session filter scans) and eliminates JSON.stringify in work-item keys', () => {
        const selectors = createActionOperationSelectors();
        const operations: QualifiedActionOperation[] = [];
        for (let i = 0; i < 100; i += 1) {
            operations.push(buildOperation(i, i % 50, i % 3 === 0 ? 'running' : 'failed'));
        }
        const state = buildStoreSnapshot(operations);

        // Prime selectAll once so we strictly measure selectForSession fan-out across 50 mounted sessions.
        const all = selectors.selectAll(state);
        expect(all).toHaveLength(100);

        const filterSpy = vi.spyOn(Array.prototype, 'filter');
        const stringifySpy = vi.spyOn(JSON, 'stringify');

        for (let s = 0; s < 50; s += 1) {
            const rows = selectors.selectForSession(state, {
                serverId: 'server-1',
                accountId: 'account-1',
                sessionId: `session-${s}`,
            });
            expect(rows).toHaveLength(2);
            expect(rows.every((row) => row.snapshot.scope.sessionId === `session-${s}`)).toBe(true);
        }

        // 50 sessions must NOT run 50 O(N) Array.prototype.filter scans over selectAll(state).
        expect(filterSpy).toHaveBeenCalledTimes(0);

        // Inbox + summary must compute work-item keys with 0 JSON.stringify calls.
        stringifySpy.mockClear();
        const inbox = selectors.selectInbox(state);
        const summary = selectors.selectInboxSummary(state);
        expect(summary.count).toBe(inbox.length);
        expect(stringifySpy).toHaveBeenCalledTimes(0);

        // Collision resistance control: fields containing delimiters produce distinct keys.
        const opA = buildOperation(901, 1);
        const opB = {
            ...opA,
            serverId: 'server-1|account-1',
            snapshot: {
                ...opA.snapshot,
                scope: { ...opA.snapshot.scope, accountId: '' },
            },
        };
        expect(readActionOperationWorkItemKey(opA)).not.toBe(readActionOperationWorkItemKey(opB));
    });

    it('caches Intl.DateTimeFormat across repeated quota retry formatting and stays Hermes-safe when Intl.DateTimeFormat is absent or swapped', () => {
        const formatter = (quotaStoreModule as { formatQualifiedQuotaRetryAtMs?: (ms: number) => string }).formatQualifiedQuotaRetryAtMs;
        expect(typeof formatter).toBe('function');

        vi.stubGlobal('navigator', { languages: ['en-US'], language: 'en-US' });
        commitPreferredLanguage('de');
        const OriginalDateTimeFormat = Intl.DateTimeFormat;
        let ctorCalls = 0;

        class SpyDateTimeFormat {
            readonly format: (date?: Date | number) => string;
            constructor(...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
                ctorCalls += 1;
                const inner = new OriginalDateTimeFormat(...args);
                this.format = (value) => inner.format(value);
            }
        }

        Object.defineProperty(Intl, 'DateTimeFormat', {
            configurable: true,
            writable: true,
            value: SpyDateTimeFormat,
        });

        try {
            const baseMs = Date.UTC(2026, 11, 9, 12, 0, 0);
            const first = formatter!(baseMs);
            for (let i = 1; i < 20; i += 1) {
                expect(formatter!(baseMs + i * 60_000)).toBeTruthy();
            }
            // The retry-at text carries the time of day, not only the date.
            expect(first).toBe(new Date(baseMs).toLocaleString('de'));
            expect(ctorCalls).toBe(1);

            // Constructor-identity swap invalidates cached instance cleanly.
            let swappedCalls = 0;
            class SwappedDateTimeFormat {
                format(value?: Date | number) {
                    return `swapped:${value}`;
                }
                constructor() {
                    swappedCalls += 1;
                }
            }
            Object.defineProperty(Intl, 'DateTimeFormat', {
                configurable: true,
                writable: true,
                value: SwappedDateTimeFormat,
            });
            expect(formatter!(baseMs)).toBe(`swapped:${baseMs}`);
            expect(formatter!(baseMs + 1)).toBe(`swapped:${baseMs + 1}`);
            expect(swappedCalls).toBe(1);

            // Hermes-safe fallback when Intl.DateTimeFormat is missing.
            Object.defineProperty(Intl, 'DateTimeFormat', {
                configurable: true,
                writable: true,
                value: undefined,
            });
            expect(formatter!(baseMs)).toBe(new Date(baseMs).toLocaleString('de'));
        } finally {
            Object.defineProperty(Intl, 'DateTimeFormat', {
                configurable: true,
                writable: true,
                value: OriginalDateTimeFormat,
            });
            commitPreferredLanguage(null);
            vi.unstubAllGlobals();
        }
    });
});
