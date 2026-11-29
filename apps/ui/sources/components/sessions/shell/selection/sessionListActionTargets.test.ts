import { describe, expect, it } from 'vitest';
import { resolveSessionListActionEntries } from './sessionListActionTargets';
import type { VisibleSessionNavigationEntry } from '@/sync/domains/session/navigation/sessionNavigationOrder';

const entries: VisibleSessionNavigationEntry[] = [
    { index: 0, sessionId: 'open', serverId: 'home', sessionKey: 'home:open', occurrenceKey: 'open-row' },
    { index: 1, sessionId: 'highlighted', serverId: 'other', sessionKey: 'other:highlighted', occurrenceKey: 'highlighted-row' },
    { index: 2, sessionId: 'open', serverId: 'home', sessionKey: 'home:open', occurrenceKey: 'open-again' },
];
describe('Session list Action targets', () => {
    it('targets the highlighted occurrence rather than the open Session', () => {
        expect(resolveSessionListActionEntries({ entries, selectedKeys: new Set(), currentKey: 'highlighted-row' }))
            .toEqual([entries[1]]);
    });
    it('accepts the keyboard owner entity fallback when a row has an occurrence identity', () => {
        expect(resolveSessionListActionEntries({ entries, selectedKeys: new Set(), currentKey: 'other:highlighted' }))
            .toEqual([entries[1]]);
    });
    it('targets every selected entity once, including another Home, ahead of the highlight', () => {
        expect(resolveSessionListActionEntries({ entries, selectedKeys: new Set(['home:open', 'other:highlighted']), currentKey: 'open-again' }))
            .toEqual(entries.slice(0, 2));
    });
    it('has no target after the highlighted occurrence leaves the eligible list', () => {
        expect(resolveSessionListActionEntries({ entries, selectedKeys: new Set(), currentKey: 'gone' })).toEqual([]);
    });
});
