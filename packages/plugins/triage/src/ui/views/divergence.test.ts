import { describe, expect, it } from 'vitest';

import { TRIAGE_LIST_NO_FILTERS_V1 } from '../../projection/listWindow.js';
import type { CorpusSavedViewV1 } from '../../settings/savedViews.js';
import { readTriageSavedViewLensStatusV1 } from './divergence.js';

const SOURCE = { pluginId: 'happier.example.source', localId: 'example-forge' };
const OTHER = { pluginId: 'happier.example.source', localId: 'other-forge' };

const STORED: CorpusSavedViewV1 = {
    viewId: '0000000a-0000-4000-8000-00000000000a',
    label: 'Needs my review',
    query: 'normalizer',
    filters: {
        ...TRIAGE_LIST_NO_FILTERS_V1,
        sources: [{ source: SOURCE }, { source: OTHER }],
        states: ['done'],
    },
    order: 'smart',
    smartPolicy: { v: 1, precedence: ['activity', 'attention'] },
};

const STORED_LENS = {
    query: STORED.query,
    filters: STORED.filters,
    order: STORED.order,
    smartPolicy: STORED.smartPolicy,
    view: 'list' as const,
};

describe('the saved-view lens status', () => {
    it('calls a lens that matches the selected view saved, whatever order it was built in', () => {
        // The reader pressed the two sources in the other order. That is one
        // constraint, and calling it "modified" would leave Update as the only
        // way to silence a difference that does not exist.
        expect(readTriageSavedViewLensStatusV1({
            selected: STORED,
            lens: {
                ...STORED_LENS,
                filters: {
                    ...STORED.filters,
                    sources: [{ source: OTHER }, { source: SOURCE }],
                },
            },
        })).toBe('saved');
    });

    it('marks a facet, an order or a Smart ladder change as modified', () => {
        expect(readTriageSavedViewLensStatusV1({
            selected: STORED,
            lens: { ...STORED_LENS, filters: { ...STORED.filters, states: ['done', 'open'] } },
        })).toBe('modified');
        expect(readTriageSavedViewLensStatusV1({
            selected: STORED,
            lens: { ...STORED_LENS, order: 'newest' },
        })).toBe('modified');
        // The ladder is compared whatever the order is: a view retains it
        // across a non-Smart switch, so changing it changes the view.
        expect(readTriageSavedViewLensStatusV1({
            selected: STORED,
            lens: {
                ...STORED_LENS,
                order: 'newest',
                smartPolicy: { v: 1, precedence: ['attention', 'activity'] },
            },
        })).toBe('modified');
    });

    it('marks a Board switch as modified until the saved view also names Board', () => {
        const lens = { ...STORED_LENS, view: 'board' as const };
        expect(readTriageSavedViewLensStatusV1({ selected: STORED, lens })).toBe('modified');
        expect(readTriageSavedViewLensStatusV1({ selected: { ...STORED, view: 'board' }, lens })).toBe('saved');
        expect(readTriageSavedViewLensStatusV1({ selected: STORED, lens: { ...lens, view: 'list' } })).toBe('saved');
    });

    it('compares the settled query stored by the selected view', () => {
        expect(readTriageSavedViewLensStatusV1({
            selected: STORED,
            lens: { ...STORED_LENS, query: 'different query' },
        })).toBe('modified');
    });

    it('compares Ready and label facets when deciding if a saved view changed', () => {
        const selected = { ...STORED, filters: { ...STORED.filters, labels: ['bug', 'design'], ready: true } };
        const status = (labels: string[], ready: boolean) => readTriageSavedViewLensStatusV1({
            selected, lens: { ...STORED_LENS, filters: { ...selected.filters, labels, ready } },
        });
        expect(status(['design', 'bug'], true)).toBe('saved');
        expect(status(['bug', 'urgent'], true)).toBe('modified');
        expect(status(['design', 'bug'], false)).toBe('modified');
    });

    it('says nothing about a lens no saved view is behind', () => {
        expect(readTriageSavedViewLensStatusV1({
            selected: null,
            lens: STORED_LENS,
        })).toBe('unsaved');
    });
});

it('marks a changed source-owned field sort as a modified saved view', () => {
 const sort = { field: 'created', direction: 'asc' } as const;
 expect(readTriageSavedViewLensStatusV1({ selected: { ...STORED, sort }, lens: { ...STORED_LENS, sort, view: 'list' } })).toBe('saved');
 expect(readTriageSavedViewLensStatusV1({ selected: { ...STORED, sort }, lens: { ...STORED_LENS, sort: { ...sort, direction: 'desc' }, view: 'list' } })).toBe('modified');
});
