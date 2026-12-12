import { describe, expect, it } from 'vitest';

import { admitDeclarativeStaticModel, declarativeCollectionUiQueryKey } from './declarativeStaticModel';

function buildLargeDeclarativeModel(onVisibleRead?: () => void) {
    const actions = Array.from({ length: 40 }, (_, i) =>
        Object.freeze({
            identity: Object.freeze({ pluginId: 'acme.dashboard', localId: `act-${i}` }),
            qualifiedId: `acme.dashboard/act-${i}`,
            occurrenceId: '7',
            enabled: true,
            title: `Action ${i}`,
        }),
    );
    const destinations = Array.from({ length: 40 }, (_, i) =>
        Object.freeze({
            identity: Object.freeze({ pluginId: 'acme.dashboard', localId: `dest-${i}` }),
            qualifiedId: `acme.dashboard/dest-${i}`,
            occurrenceId: '7',
        }),
    );
    const settings = Array.from({ length: 25 }, (_, i) =>
        Object.freeze({
            pluginId: 'acme.dashboard',
            id: `setting_${i}`,
            qualifiedId: `acme.dashboard/setting_${i}`,
            schema: Object.freeze({ type: 'string' }),
            secret: false,
            setting: Object.freeze({
                id: `setting_${i}`,
                contributionId: 'dashboard',
                qualifiedId: `acme.dashboard/setting_${i}`,
                descriptor: Object.freeze({
                    id: `setting_${i}`,
                    title: `Setting ${i}`,
                    target: Object.freeze({ kind: 'plugin' }),
                    scope: 'account',
                    schema: Object.freeze({ type: 'string' }),
                    secret: false,
                }),
            }),
        }),
    );
    const uiQueries = Array.from({ length: 20 }, (_, i) =>
        Object.freeze({
            collection: Object.freeze({ pluginId: 'acme.dashboard', collectionId: 'tasks' }),
            id: `query-${i}`,
            indexId: 'by-status',
            parameters: Object.freeze({
                status: Object.freeze({ kind: 'string', maxUtf8Bytes: 16, enum: Object.freeze(['open']) }),
            }),
            prefix: Object.freeze([{ kind: 'parameter', parameterId: 'status' }]),
            order: 'asc',
            pageSize: 20,
            projectedFields: Object.freeze([{ field: 'title', kind: 'string' }]),
        }),
    );
    const model: Record<string, unknown> = {
        identity: Object.freeze({
            pluginId: 'acme.dashboard',
            localId: 'dashboard',
            qualifiedId: 'acme.dashboard/dashboard',
            occurrenceId: '7',
        }),
        requiredHostMethods: Object.freeze([]),
        declarativeInventory: Object.freeze({
            actions: Object.freeze(actions),
            destinations: Object.freeze(destinations),
            settings: Object.freeze(settings),
            uiQueries: Object.freeze(uiQueries),
        }),
        root: Object.freeze({ kind: 'text', path: 'root', order: 0, text: 'Dashboard' }),
    };
    Object.defineProperty(model, 'visible', {
        enumerable: true,
        get() {
            onVisibleRead?.();
            return true;
        },
    });
    return Object.freeze(model);
}

describe('W89-P7 declarative plugin surface hot-path cost contracts', () => {
    it('W11a: admitDeclarativeStaticModel skips redundant per-item Zod re-parses and caches frozen models', () => {
        let visibleReads = 0;
        const candidate = buildLargeDeclarativeModel(() => {
            visibleReads += 1;
        });

        const first = admitDeclarativeStaticModel({
            model: candidate,
            expectedPluginId: 'acme.dashboard',
        });
        expect(first).not.toBeNull();
        expect(first!.actions.size).toBe(40);
        expect(first!.destinations.size).toBe(40);
        expect(first!.settings.length).toBe(25);
        expect(first!.uiQueries.size).toBe(20);

        // Reading structural.data directly preserves parsed child references without redundant per-item Zod re-parses.
        const inventory = first!.model.declarativeInventory as Readonly<{
            actions: readonly Readonly<{ identity: unknown }>[];
            uiQueries: readonly unknown[];
        }>;
        expect(first!.actions.get('acme.dashboard/act-0')!.identity).toBe(inventory.actions[0]!.identity);
        expect(first!.uiQueries.get(declarativeCollectionUiQueryKey('tasks', 'query-0'))).toBe(inventory.uiQueries[0]);

        const readsAfterFirst = visibleReads;
        // Repeated admission of the exact same frozen model object hits the WeakMap cache without re-reading input.
        const second = admitDeclarativeStaticModel({
            model: candidate,
            expectedPluginId: 'acme.dashboard',
        });
        expect(second).toBe(first);
        expect(visibleReads).toBe(readsAfterFirst);
    });
});
