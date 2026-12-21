import { expect, it } from 'vitest';

import { settingsParse } from '@/sync/domains/settings/settings';

import { mergePendingSettingsIntoRawBaseline } from './accountSettingsRawDeltaMerge';
import fixture from './predecessorAccountTuning.v8.fixture.json';

// Values emitted by the SCM/files and transcript field schemas in the live
// 0.2 predecessor at 63d8351d43f0fb6039e4543f627817aaec37684b.
it('reads predecessor tuning fields and preserves their stored values across a current preference save', () => {
    const { schemaVersion: _oldVersion, ...oldFields } = fixture;
    expect(settingsParse(fixture)).toMatchObject(oldFields);

    const syncChoice = { transcriptStreamingCoalesceEnabled: false };
    const merged = mergePendingSettingsIntoRawBaseline({
        rawBaseline: fixture,
        pendingSettings: {
            scmReviewMaxFiles: 50,
            scmDiffCacheMaxEntries: 40,
            transcriptPendingQueueMaxHeightPx: 80,
            ...syncChoice,
        },
        normalizeForPersistedStorage: (raw) => ({ value: raw, changed: false }),
    });

    expect(merged.pendingRaw).toEqual(syncChoice);
    expect(merged.outgoingRaw).toMatchObject({ ...oldFields, ...syncChoice });
});
