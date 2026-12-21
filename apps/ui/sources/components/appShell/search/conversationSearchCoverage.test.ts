import { describe, expect, it, vi } from 'vitest';

// Locale is an environment boundary; the line's grouping and order stay real.
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: ((key: string, params?: Record<string, unknown>) => params ? `${key}:${JSON.stringify(params)}` : key) as never });
});

import { describeConversationSearchCoverage } from './conversationSearchCoverage';

const names: Record<string, string> = { a: 'MacBook Pro', b: 'Studio', c: 'devbox', d: 'mini' };
const machineName = (id: string) => names[id] ?? id;
const machine = (machineId: string, status: 'ok' | 'offline' | 'outdated' | 'partial' | 'disabled-by-settings') =>
    ({ machineId, status, standardSearchEnabled: true });

describe('describeConversationSearchCoverage', () => {
    it('uses the generic machine name when the only offline machine has no display name', () => {
        expect(describeConversationSearchCoverage({
            machines: [machine('missing-machine', 'offline')],
            machineName: () => undefined,
        })).toBe('conversationSearch.coverageOffline:{"machines":"machine.thisMachineInSentence"}');
    });

    it('says nothing when every machine answered in full', () => {
        expect(describeConversationSearchCoverage({ machines: [machine('a', 'ok'), machine('b', 'ok')], homeStatus: 'ok', machineName })).toBe('');
    });

    it('names each machine under the reason it was not covered, most blocking first', () => {
        const line = describeConversationSearchCoverage({
            machines: [machine('a', 'partial'), machine('b', 'offline'), machine('c', 'outdated'), machine('d', 'offline')],
            machineName,
        });
        expect(line).toBe([
            'conversationSearch.coverageOffline:{"machines":"Studio, mini"}',
            'conversationSearch.coverageOutdated:{"machines":"devbox"}',
            'conversationSearch.coveragePartial:{"machines":"MacBook Pro"}',
        ].join(' · '));
    });

    it('counts machines by id once a list of names stops helping, since many share one display name', () => {
        const line = describeConversationSearchCoverage({
            machines: ['m1', 'm2', 'm3', 'm4', 'm5'].map(id => machine(id, 'offline')),
            machineName: () => 'Studio',
        });
        expect(line).toBe('conversationSearch.coverageOffline:{"machines":"conversationSearch.coverageMachineCount:{\\"count\\":5}"}');
        // The same id listed twice is one machine; two ids with one name are not collapsed by name.
        expect(describeConversationSearchCoverage({ machines: [machine('a', 'offline'), machine('a', 'offline')], machineName }))
            .toBe('conversationSearch.coverageOffline:{"machines":"MacBook Pro"}');
        expect(describeConversationSearchCoverage({ machines: [machine('a', 'offline'), machine('b', 'offline')], machineName: () => 'Studio' }))
            .toBe('conversationSearch.coverageOffline:{"machines":"conversationSearch.coverageMachineCount:{\\"count\\":2}"}');
    });

    it('says once that some sources could not be searched, whatever their number', () => {
        const failure = (machineId: string, sourceKey: string) => ({ machineId, agentId: 'codex', sourceKey, errorCode: 'agent_error' as const, retryable: true });
        expect(describeConversationSearchCoverage({ machines: [], failures: [failure('a', 'x'), failure('a', 'y')], machineName }))
            .toBe('conversationSearch.coverageSourcesFailed');
    });

    it('leaves out a gap the surface does not report, and still reports an unavailable Home', () => {
        const line = describeConversationSearchCoverage({
            machines: [machine('a', 'disabled-by-settings'), machine('b', 'ok')],
            homeStatus: 'unavailable', machineName, omit: ['disabled-by-settings'],
        });
        expect(line).toBe('conversationSearch.coverageHomeUnavailable');
    });
});
