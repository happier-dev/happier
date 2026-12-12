import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    buildCollectionConditionTokens,
    prepareCollectionConditionMenu,
    type CollectionConditionSource,
    type HappierCollectionConditionEditorLabels,
} from './CollectionConditionEditor.js';
import type { CollectionConditionField, CollectionConditionRow } from './conditionModel.js';
import {
    createInitialHappierListMultiSelectionState,
    reduceHappierListMultiSelection,
} from './multiSelection.js';

const TEST_LABELS: HappierCollectionConditionEditorLabels = {
    title: 'Filters',
    add: 'Add filter',
    valueSearch: (field) => `Search ${field}`,
    or: 'or',
    operators: {
        is: 'is',
        is_not: 'is not',
        before: 'before',
        after: 'after',
        between: 'between',
        unavailable: 'unavailable',
    },
    remove: (field) => `Remove ${field}`,
    noValues: (field) => `No ${field}`,
    unknownValue: (field) => `Unknown ${field}`,
    loadingValues: 'Loading',
    views: 'Views',
    saveView: 'Save view',
    saveAsView: 'Save as view',
};

describe('W89-P7 plugin-ui collection hot-path cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('W11b-1: CollectionConditionEditor search & token building avoid repeated toLocaleLowerCase and JSON.stringify on primitive values', () => {
        const fields: CollectionConditionField[] = Array.from({ length: 15 }, (_, f) => ({
            id: `field-${f}`,
            label: `Field ${f}`,
            kind: 'set',
            operators: ['is', 'is_not'],
            valueOptions: Array.from({ length: 40 }, (_, o) => ({
                value: `val-${f}-${o}`,
                label: `Option ${f} ${o}`,
            })),
        }));
        const rows: CollectionConditionRow[] = fields.slice(0, 8).map((field) => ({
            id: JSON.stringify([field.id, 'is']),
            fieldId: field.id,
            field,
            operator: 'is',
            values: [`val-${field.id.slice(6)}-0`, `val-${field.id.slice(6)}-1`],
            available: true,
        }));
        const source: CollectionConditionSource = {
            model: { rows, availableFields: fields },
            labels: TEST_LABELS,
            onChange: () => {},
        };

        const menu = prepareCollectionConditionMenu(source, {});
        // First search populates option search index; subsequent keystrokes must not re-lowercase all 600 options.
        const r1 = menu.search('option 5');
        expect(r1.length).toBeGreaterThan(0);

        const lowerSpy = vi.spyOn(String.prototype, 'toLocaleLowerCase');
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        let lowerCalls = 0;
        let stringifyCalls = 0;
        const matchCounts: number[] = [];
        try {
            for (const query of ['option 5 1', 'option 5 12', 'option 5 2', 'option 5 3']) {
                const matches = menu.search(query);
                matchCounts.push(matches.length);
            }
            lowerCalls = lowerSpy.mock.calls.length;
            stringifyCalls = stringifySpy.mock.calls.length;
        } finally {
            lowerSpy.mockRestore();
            stringifySpy.mockRestore();
        }
        for (const count of matchCounts) {
            expect(count).toBeGreaterThan(0);
        }
        // Only the 4 query strings themselves should call toLocaleLowerCase, never the 600 options x 4 = 2400 times.
        expect(lowerCalls).toBeLessThanOrEqual(8);
        // Primitive string values & simple ASCII menu ids should not hammer JSON.stringify.
        expect(stringifyCalls).toBeLessThanOrEqual(8);

        // Repeated buildCollectionConditionTokens on the same model reuses cached knownKeys per valueOptions array (0 Set.add vs 320 on HEAD).
        const tokens1 = buildCollectionConditionTokens(source);
        expect(tokens1.length).toBe(8);
        const tokenSetAddSpy = vi.spyOn(Set.prototype, 'add');
        tokenSetAddSpy.mockClear();
        let tokens2: ReturnType<typeof buildCollectionConditionTokens> = [];
        let tokenSetAddCalls = 0;
        try {
            tokens2 = buildCollectionConditionTokens(source);
            tokenSetAddCalls = tokenSetAddSpy.mock.calls.length;
        } finally {
            tokenSetAddSpy.mockRestore();
        }
        expect(tokens2.length).toBe(8);
        expect(tokenSetAddCalls).toBe(0);
    });

    it('W11b-2: reduceHappierListMultiSelection setVisibleOrder short-circuits unchanged visible order with zero Set allocations', () => {
        const keys = Array.from({ length: 1500 }, (_, i) => `row-${i}`);
        const initial = createInitialHappierListMultiSelectionState({
            scopeKey: 'sessions',
            visibleOrderedKeys: keys,
        });
        const freshEqualCopy = [...keys];

        const setAddSpy = vi.spyOn(Set.prototype, 'add');
        setAddSpy.mockClear();
        let nextSameRef: ReturnType<typeof reduceHappierListMultiSelection> = initial;
        let nextEqualCopy: ReturnType<typeof reduceHappierListMultiSelection> = initial;
        let setAddCalls = 0;
        try {
            nextSameRef = reduceHappierListMultiSelection(initial, {
                type: 'setVisibleOrder',
                visibleOrderedKeys: initial.visibleOrderedKeys,
            });
            nextEqualCopy = reduceHappierListMultiSelection(initial, {
                type: 'setVisibleOrder',
                visibleOrderedKeys: freshEqualCopy,
            });
            setAddCalls = setAddSpy.mock.calls.length;
        } finally {
            setAddSpy.mockRestore();
        }

        expect(nextSameRef).toBe(initial);
        expect(nextEqualCopy).toBe(initial);
        expect(setAddCalls).toBe(0);
    });
});
