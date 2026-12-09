import { afterEach, describe, expect, it, vi } from 'vitest';

import { deriveHappierCollectionTree } from './presentation/collection/collectionModel.js';
import {
    buildCollectionConditionValueItems,
    readCollectionConditionCheckedValues,
    type CollectionConditionSource,
} from './presentation/collection/CollectionConditionEditor.js';
import type { CollectionConditionField, CollectionConditionModel } from './presentation/collection/conditionModel.js';
import { matchFindText } from './presentation/find/matchFindText.js';
import { captureClockOf, formatCaptureShare } from './components/capture/capturePresentation.js';

describe('W31-T Plugin-UI Model & Formatting Pass 3 performance cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('deriveHappierCollectionTree detects cycles in O(N) instead of O(N^2) and minimizes keyOf calls', () => {
        type Node = Readonly<{ id: string; parent: string | null }>;
        const depth = 500;
        // Deep chain: node-499 -> node-498 -> ... -> node-0 -> null
        const items: Node[] = Array.from({ length: depth }, (_, i) => ({
            id: `node-${i}`,
            parent: i === 0 ? null : `node-${i - 1}`,
        }));

        let keyOfCalls = 0;
        const setAddSpy = vi.spyOn(Set.prototype, 'add');
        setAddSpy.mockClear();

        const result = deriveHappierCollectionTree({
            items,
            keyOf: (item) => {
                keyOfCalls += 1;
                return item.id;
            },
            parentKey: (item) => item.parent,
        });

        expect(result.sections[0]?.items).toHaveLength(depth);
        expect(result.tree?.get('node-0')?.depth).toBe(0);
        expect(result.tree?.get(`node-${depth - 1}`)?.depth).toBe(depth - 1);

        // BEFORE: O(N^2) cycle check alone performs ~125,000 Set.add calls + 500 Set allocations,
        // and keyOf is called ~3,000 times (6x per item).
        // AFTER: O(N) verified-set cycle detection <= 2,500 Set.add calls and <= 1,000 keyOf calls!
        expect(setAddSpy.mock.calls.length).toBeLessThan(2_500);
        expect(keyOfCalls).toBeLessThanOrEqual(depth * 2);

        // Exact cycle-breaking parity: C -> A -> B -> A in iteration order [C, A, B]
        // must root C and A, leaving B under A.
        const cyclic: Node[] = [
            { id: 'C', parent: 'A' },
            { id: 'A', parent: 'B' },
            { id: 'B', parent: 'A' },
        ];
        const cyclicResult = deriveHappierCollectionTree({
            items: cyclic,
            keyOf: (item) => item.id,
            parentKey: (item) => item.parent,
        });
        expect(cyclicResult.tree?.get('C')?.parentKey).toBeNull();
        expect(cyclicResult.tree?.get('A')?.parentKey).toBeNull();
        expect(cyclicResult.tree?.get('B')?.parentKey).toBe('A');
    });

    it('CollectionConditionEditor avoids O(Options * Selected) JSON.stringify scans', () => {
        const optionCount = 250;
        const selectedCount = 35;
        const valueOptions = Array.from({ length: optionCount }, (_, i) => ({
            value: `tag-${i}`,
            label: `Tag ${i}`,
        }));
        const selectedValues = Array.from({ length: selectedCount }, (_, i) => `tag-${i * 5}`);
        const field: CollectionConditionField = {
            id: 'labels',
            label: 'Labels',
            kind: 'set',
            operators: ['is', 'is_not'],
            valueOptions,
        };
        const model: CollectionConditionModel = {
            availableFields: [field],
            rows: [{
                id: '["labels","is"]',
                fieldId: 'labels',
                field,
                operator: 'is',
                values: selectedValues,
                available: true,
            }],
        };
        const source: CollectionConditionSource = {
            model,
            labels: {
                title: 'Filters',
                add: 'Add filter',
                valueSearch: (name) => `${name}...`,
                or: ', ',
                operators: { is: 'is', is_not: 'is not', after: 'after', before: 'before', unavailable: 'unavailable' },
                remove: (name) => `Remove ${name}`,
                noValues: (name) => `No ${name}`,
                unknownValue: (name) => `Unknown ${name}`,
                loadingValues: 'Loading',
                views: 'Views',
                saveView: 'Save view',
                saveAsView: 'Save as view',
            },
            onChange: () => {},
        };

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        stringifySpy.mockClear();

        const checkedMap = readCollectionConditionCheckedValues(model);
        const items = buildCollectionConditionValueItems(source, field);

        expect(checkedMap.get('labels')?.size).toBe(selectedCount);
        expect(items).toHaveLength(optionCount);
        expect(items.filter((item) => item.kind === 'checkbox' && item.checked)).toHaveLength(selectedCount);

        // BEFORE: ~35,000+ JSON.stringify calls (O(Options * Selected) in both functions!).
        // AFTER: O(Options + Selected) <= 1,500 JSON.stringify calls!
        expect(stringifySpy.mock.calls.length).toBeLessThan(1_500);
    });

    it('matchFindText avoids compiling a fresh RegExp on every row', () => {
        const lines = Array.from({ length: 400 }, (_, i) => `Line ${i}: alpha beta Alpha gamma alpha`);
        const OrigRegExp = globalThis.RegExp;
        let regExpCompiles = 0;
        const TrackedRegExp = new Proxy(OrigRegExp, {
            construct(target, args, newTarget) {
                regExpCompiles += 1;
                return Reflect.construct(target, args, newTarget);
            },
        });
        vi.stubGlobal('RegExp', TrackedRegExp);

        // 1. Literal case-sensitive search across 400 lines: 0 RegExp compilations.
        let totalSensitive = 0;
        for (const line of lines) {
            const res = matchFindText(line, 'alpha', { matchCase: true, regex: false });
            expect('ranges' in res).toBe(true);
            if ('ranges' in res) totalSensitive += res.ranges.length;
        }
        expect(totalSensitive).toBe(800);
        // BEFORE: 400 RegExp compilations.
        expect(regExpCompiles).toBe(0);

        // 2. Case-insensitive literal search across 400 lines: <= 1 RegExp compilation.
        let totalInsensitive = 0;
        for (const line of lines) {
            const res = matchFindText(line, 'alpha', { matchCase: false, regex: false });
            expect('ranges' in res).toBe(true);
            if ('ranges' in res) totalInsensitive += res.ranges.length;
        }
        expect(totalInsensitive).toBe(1_200);
        // BEFORE: 400 more RegExp compilations!
        expect(regExpCompiles).toBeLessThanOrEqual(1);

        // 3. Invalid regex still reports { invalidPattern: true }.
        expect(matchFindText('abc', '[unclosed', { matchCase: false, regex: true })).toEqual({ invalidPattern: true });
    });

    it('capturePresentation caches Intl.DateTimeFormat and Intl.NumberFormat per locale', () => {
        const OrigDateTimeFormat = Intl.DateTimeFormat;
        const OrigNumberFormat = Intl.NumberFormat;
        let dtfConstructions = 0;
        let nfConstructions = 0;

        vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (this: unknown, ...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
            dtfConstructions += 1;
            return new OrigDateTimeFormat(...args);
        } as unknown as typeof Intl.DateTimeFormat);
        vi.spyOn(Intl, 'NumberFormat').mockImplementation(function (this: unknown, ...args: ConstructorParameters<typeof Intl.NumberFormat>) {
            nfConstructions += 1;
            return new OrigNumberFormat(...args);
        } as unknown as typeof Intl.NumberFormat);

        const baseAt = 1_700_000_000_000;
        for (let i = 0; i < 100; i += 1) {
            const clock = captureClockOf('en-US', baseAt + i * 13);
            expect(clock.length).toBeGreaterThan(0);
            const shareSmall = formatCaptureShare(0.042, 'en-US');
            const shareLarge = formatCaptureShare(0.42, 'en-US');
            expect(shareSmall).toContain('%');
            expect(shareLarge).toContain('%');
        }

        // BEFORE: 100 Intl.DateTimeFormat + 200 Intl.NumberFormat = 300 ICU formatter constructions!
        // AFTER: 1 DateTimeFormat + 2 NumberFormat (fractionDigits 1 and 0) = 3 constructions!
        expect(dtfConstructions).toBeLessThanOrEqual(1);
        expect(nfConstructions).toBeLessThanOrEqual(2);
    });
});
