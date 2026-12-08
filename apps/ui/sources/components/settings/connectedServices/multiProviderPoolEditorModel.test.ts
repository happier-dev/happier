import { describe, expect, it } from 'vitest';
import type { MultiProviderPoolLegV1, MultiProviderPoolModelV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import { projectMultiProviderPoolLegUsage, replaceMultiProviderPoolLegs, type MultiProviderPoolLegMemberInput } from './multiProviderPoolEditorModel';

const leg = (localId: string): MultiProviderPoolLegV1 => ({ group: { service: { pluginId: 'test.provider', localId }, groupId: 'shared-id' } });
const model = (modelId: string): MultiProviderPoolModelV1 => ({ agentTarget: { kind: 'agent', identity: { pluginId: 'test.agent', localId: 'agent' } }, modelId });

describe('replaceMultiProviderPoolLegs', () => {
    it('keeps mapped choices on their exact qualified leg through a reordering, removal and addition', () => {
        const one = leg('one');
        const two = leg('two');
        const three = leg('three');
        const four = leg('four');
        const a = model('a');
        const b = model('b');
        const c = model('c');
        const pool = { id: 'pool', label: 'Pool', legs: [one, two, three], models: [[a, b, null], [null, null, c]] };
        expect(replaceMultiProviderPoolLegs(pool, [three, one, four])).toEqual({
            ...pool, legs: [three, one, four], models: [[null, a, null], [c, null, null]],
        });
        expect(pool.models).toEqual([[a, b, null], [null, null, c]]);
    });
});

describe('projectMultiProviderPoolLegUsage', () => {
    const NOW = 1_000_000_000;
    const fiveHour = (remainingPct: number) => ({
        meterId: '5h', label: '5-hour', used: null, limit: null, remainingPct, unit: 'requests' as const,
        utilizationPct: 100 - remainingPct, resetsAt: NOW + 60_000, status: 'ok' as const, details: {}, windowDurationMs: 5 * 3_600_000,
    });
    const member = (accountId: string, remainingPct: number | null): MultiProviderPoolLegMemberInput => ({
        accountId, title: accountId, identityLabel: null, enabled: true, credentialStatus: 'connected',
        quota: remainingPct === null ? undefined : {
            loading: false, snapshot: { meters: [fiveHour(remainingPct)], fetchedAt: NOW, staleAfterMs: 600_000, state: 'loaded_data' },
        },
    });

    it('says a provider reached its quota only when every member that reports has none left', () => {
        const reached = projectMultiProviderPoolLegUsage({ members: [member('work', 0), member('personal', 0)], activeAccountId: 'work', now: NOW });
        expect(reached.quotaReached).toBe(true);
        expect(reached.members.map(row => row.active)).toEqual([true, false]);
        const room = projectMultiProviderPoolLegUsage({ members: [member('team', 81), member('backup', 0)], activeAccountId: 'team', now: NOW });
        expect(room.quotaReached).toBe(false);
        expect(room.members[0]?.usage).toMatchObject({ kind: 'meters', meters: [{ label: '5-hour', remainingPct: 81 }] });
    });

    it('reads nothing into a member whose limits were never read', () => {
        const unread = projectMultiProviderPoolLegUsage({ members: [member('work', 0), member('fresh', null)], activeAccountId: null, now: NOW });
        expect(unread.quotaReached).toBe(false);
        expect(unread.members[1]?.usage).toEqual({ kind: 'none' });
    });
});
