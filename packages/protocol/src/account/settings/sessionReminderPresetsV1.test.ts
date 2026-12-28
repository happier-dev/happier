import { expect, it } from 'vitest';

import { applySessionReminderPresetIntent, type SessionReminderPresetV1 } from './sessionReminderPresetsV1.js';

it('keeps the label when re-adding a time and allows an explicit rename and clear', () => {
  const rule = { kind: 'relative_day', daysAhead: 1, minuteOfDay: 840 } as const;
  const named = { rule, label: 'Focus time' };
  const presets: SessionReminderPresetV1[] = [named];
  const readded = applySessionReminderPresetIntent(presets, { kind: 'upsert', preset: { rule } });
  expect(readded).toEqual([named]);

  const renamed = applySessionReminderPresetIntent(readded, { kind: 'upsert', preset: { rule, label: 'Planning' } });
  expect(renamed).toEqual([{ rule, label: 'Planning' }]);
  expect(applySessionReminderPresetIntent(renamed, {
    kind: 'replace', expectedPresets: renamed, presets: [{ rule }],
  })).toEqual([{ rule }]);
});
