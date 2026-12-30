import { expect, it } from 'vitest';

import { planLeveledSettingSheets } from './leveledSettingSheetPlan';

it.each([
    { width: 664, behind: 4 },
    { width: 664, behind: 3 },
    { width: 664, behind: 1 },
    { width: 480, behind: 2 },
])('lets each named sheet begin its words beside the one that covers it ($width px, $behind behind)', ({ width, behind }) => {
    const { sheets } = planLeveledSettingSheets({ width, behind, apart: 0 });
    for (const [index, sheet] of sheets.entries()) {
        if (index === 0 || sheet.crowded) continue;
        const before = sheets[index - 1];
        expect(sheet.x + sheet.covered).toBeGreaterThanOrEqual(before.x + before.width);
        // What stays free holds the mark, some of the name and the number.
        expect(sheet.width - sheet.covered).toBeGreaterThanOrEqual(84);
    }
});
