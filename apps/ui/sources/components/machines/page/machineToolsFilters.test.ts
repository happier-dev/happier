import { describe, expect, it } from 'vitest';

import { listMachineToolsFilterChips, MACHINE_TOOLS_NO_COUNTS } from './machineToolsFilters';

describe('Agents & tools filter chips', () => {
    it('offers only kinds that have something, plus All and the kind chosen (R4-21)', () => {
        const counts = { agents: 11, skills: 6, mcp: 0, installed: 0, apps: 0, setup: 0 };
        expect(listMachineToolsFilterChips({ counts, filter: 'all' }).map((chip) => [chip.id, chip.count]))
            .toEqual([['all', 17], ['agents', 11], ['skills', 6]]);
        // The kind the person chose stays, so the chip that narrowed the list can be seen and undone.
        expect(listMachineToolsFilterChips({ counts, filter: 'mcp' }).map((chip) => chip.id)).toEqual(['all', 'agents', 'skills', 'mcp']);
    });

    it('holds a slot for a count not known yet, so the chips do not move when it lands', () => {
        expect(listMachineToolsFilterChips({ counts: MACHINE_TOOLS_NO_COUNTS, filter: 'all' }).map((chip) => [chip.id, chip.count]))
            .toEqual([['all', null], ['agents', null], ['skills', null], ['mcp', null], ['installed', null], ['apps', null], ['setup', null]]);
    });
});
