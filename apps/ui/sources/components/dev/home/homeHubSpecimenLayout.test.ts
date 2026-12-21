import { describe, expect, it } from 'vitest';

import { resolveHomeHubSpecimenSections } from './homeHubSpecimenLayout';

describe('Home specimen placements', () => {
    it('can explicitly place the Machines widget on the specimen without adding it to the default Home', () => {
        const selected = resolveHomeHubSpecimenSections([], true);
        expect(selected.filter(section => section.kind === 'widget' && section.instance.definition.kind === 'builtin'
            && section.instance.definition.id === 'machine_fleet')).toEqual([
            expect.objectContaining({ size: 'small', hidden: false }),
        ]);

        const ordinary = resolveHomeHubSpecimenSections([], false);
        expect(ordinary.some(section => section.kind === 'widget' && section.instance.definition.kind === 'builtin'
            && section.instance.definition.id === 'machine_fleet')).toBe(false);
    });
});
