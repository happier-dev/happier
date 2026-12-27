import { describe, expect, it, vi } from 'vitest';

import { createNewSessionOrganizationPlacementActionChips } from './newSessionOrganizationPlacementActionChips';
import type { SessionSection } from '@/sync/domains/session/organization/sections';
import { t } from '@/text';
import { buildAgentInputPlacementDescriptors } from '@/components/sessions/agentInput/controls/buildAgentInputPlacementDescriptors';
import { resolveAgentInputControlLines } from '@/components/sessions/agentInput/controls/resolveAgentInputControlLines';

const launch: SessionSection = {
    address: { serverId: 'home-a', sectionId: 'section-a' },
    display: { status: 'available', value: { name: 'Launch 0.3', icon: 'rocket' } },
    sortKey: 'a0',
};
const base = {
    enabled: true,
    sectionSelectionValid: true,
    tagIds: [] as string[],
    tags: [],
    iconColor: '#fff',
    onSectionSelect: () => {},
    onTagToggle: () => {},
};

describe('createNewSessionOrganizationPlacementActionChips', () => {
    it('chooses among the Account sections by captured address and tags without mutation semantics', () => {
        const onSectionSelect = vi.fn();
        const onTagToggle = vi.fn();
        const onTagCreate = vi.fn();
        const chips = createNewSessionOrganizationPlacementActionChips({
            enabled: true,
            sectionSelectionValid: true,
            sectionAddress: launch.address,
            tagIds: ['tag-b'],
            sections: [launch],
            tags: [
                { id: 'tag-a', label: 'Urgent' },
                { id: 'tag-b', label: 'Review' },
            ],
            iconColor: '#fff',
            onSectionSelect,
            onTagToggle,
            onTagCreate,
        });

        expect(chips.map((chip) => chip.key)).toEqual(['organization-folder', 'organization-tags']);
        const lines = resolveAgentInputControlLines({ controls: buildAgentInputPlacementDescriptors({ coreControls: [], chips, newSession: true }) });
        expect(lines.secondary).toEqual(['organization', 'tags']);
        expect(chips[0]?.collapsedOptionsPopover?.label).toBe('Launch 0.3');
        expect(chips[0]?.collapsedOptionsPopover?.selectedOptionId).toBe('section-a');
        // "No section" leads; the Account's sections follow in their own titled group.
        const folderSections = chips[0]?.collapsedOptionsPopover?.rootStep?.sections ?? [];
        const folderOptions = folderSections.flatMap(section => section.kind === 'static' ? section.options : []);
        expect(folderSections.map(section => section.kind === 'static' ? section.title ?? null : null))
            .toEqual([null, t('sessionsList.sectionsMenuTitle')]);
        folderOptions[0]?.onSelect?.();
        folderOptions[1]?.onSelect?.();
        expect(onSectionSelect.mock.calls).toEqual([[null], [launch.address]]);

        const tagStep = chips[1]?.collapsedOptionsPopover?.rootStep;
        const tagSection = tagStep?.sections[0];
        if (!tagSection || tagSection.kind !== 'static') throw new Error('Expected tag section');
        expect(tagSection.options[1]?.rightAccessory).toBeDefined();
        tagSection.options[0]?.onSelect?.();
        tagStep?.buildInputRow?.('New')?.onSelect?.();
        expect(onTagToggle).toHaveBeenCalledWith('tag-a');
        expect(onTagCreate).toHaveBeenCalledWith('New');
    });

    it('shows a retained selection as unavailable when its Project no longer fits', () => {
        const selection = { ...base, sectionAddress: launch.address, sections: [launch] };
        expect(createNewSessionOrganizationPlacementActionChips(selection)[0]?.collapsedOptionsPopover?.label).toBe('Launch 0.3');
        const invalid = { ...selection, sectionSelectionValid: false, folderTargets: [] };
        const chip = createNewSessionOrganizationPlacementActionChips(invalid)[0]?.collapsedOptionsPopover;
        expect(chip?.label).toBe(t('common.unavailable'));
        expect(chip?.rootStep?.sections[0]).toMatchObject({ options: [{ id: 'root' }] });
    });

    it('qualifies identical folder names with their parent in search', () => {
        const sections: SessionSection[] = ['Intake', 'Delivery'].flatMap((name, index) => {
            const parent = { ...launch, address: { ...launch.address, sectionId: name },
                sortKey: `a${index}`, display: { status: 'available' as const, value: { name, icon: null } } };
            return [parent, { ...parent, address: { ...parent.address, sectionId: `${name}-notes` },
                parentId: name, display: { status: 'available' as const, value: { name: 'Notes', icon: null } } }];
        });
        const step = createNewSessionOrganizationPlacementActionChips({ ...base, sections, sectionAddress: null })[0]?.collapsedOptionsPopover?.rootStep;
        expect(step?.searchAcrossSections).toBe(true);
        const rows = step?.sections.flatMap(section => section.kind === 'static' ? section.searchOptions ?? [] : []) ?? [];
        expect(rows.filter(row => row.label === 'Notes').map(row => row.titleQualifier)).toEqual(['Intake', 'Delivery']);
    });

    it('never labels a retained foreign-Home selection with the current Home\'s same-id section', () => {
        const chips = createNewSessionOrganizationPlacementActionChips({
            ...base,
            sectionAddress: { serverId: 'home-b', sectionId: 'section-a' },
            sections: [launch],
        });
        expect(chips[0]?.collapsedOptionsPopover?.label).toBe(t('common.unavailable'));
    });

    it('keeps unset section and tags in the listing menu', () => {
        const chips = createNewSessionOrganizationPlacementActionChips({ ...base, sectionAddress: null, sections: [launch] });
        const controls = buildAgentInputPlacementDescriptors({ coreControls: [], chips, newSession: true });
        expect(resolveAgentInputControlLines({ controls }).collapsed).toEqual(['organization', 'tags']);
        expect(controls.map(control => control.menu?.group)).toEqual(['listing', 'listing']);
        // fPlus "Where it's listed": Tags · None while no tag is chosen.
        const tags = chips.find(chip => chip.key === 'organization-tags');
        expect(tags?.placement?.title).toBe(t('sessionTags.title'));
        expect(tags?.collapsedOptionsPopover?.label).toBe(t('sessionTags.none'));
    });

    it('omits the section control while there is no section to choose, and keeps tags', () => {
        const chips = createNewSessionOrganizationPlacementActionChips({ ...base, sectionAddress: null, sections: [] });
        expect(chips.map((chip) => chip.key)).toEqual(['organization-tags']);
    });

    it('can create the first Section from an unfiled draft', async () => {
        const onSectionCreate = vi.fn(async () => {});
        const chips = createNewSessionOrganizationPlacementActionChips({
            ...base, sectionAddress: null, sections: [], onSectionCreate,
        });
        const step = chips.find(chip => chip.key === 'organization-folder')?.collapsedOptionsPopover?.rootStep;
        const create = step?.sections.flatMap(section => section.kind === 'static' ? section.options : [])
            .find(option => option.id === 'new-session-create-section');
        if (!create?.onSelect) throw new Error('Expected the draft to offer creating a Section');
        await create.onSelect();
        expect(onSectionCreate).toHaveBeenCalledOnce();
    });

    it('keeps a chosen section reachable so it can be cleared', () => {
        const chips = createNewSessionOrganizationPlacementActionChips({ ...base, sectionAddress: launch.address, sections: [] });
        expect(chips.map((chip) => chip.key)).toEqual(['organization-folder', 'organization-tags']);
    });

    it('omits both controls when Session folders are unavailable', () => {
        expect(createNewSessionOrganizationPlacementActionChips({
            ...base, enabled: false, sectionAddress: null, sections: [],
        })).toEqual([]);
    });

    describe('space', () => {
        const spaces = [
            { id: 'my-work', name: 'My work', icon: { kind: 'icon', name: 'list' } },
            { id: 'launch', name: 'Launch 0.3', icon: { kind: 'icon', name: 'rocket' } },
        ] as const;

        it('starts the session in the captured space and offers every space plus a clear choice', () => {
            const onSelect = vi.fn();
            const chips = createNewSessionOrganizationPlacementActionChips({ ...base, sectionAddress: null, sections: [],
                space: { spaces, selectedSpaceId: 'launch', onSelect } });
            const chip = chips.find(candidate => candidate.key === 'organization-space');
            expect(chip?.collapsedOptionsPopover?.label).toBe('Launch 0.3');
            expect(chip?.collapsedOptionsPopover?.selectedOptionId).toBe('launch');
            // A chosen space shows on the location rail so it can be seen and cleared.
            const lines = resolveAgentInputControlLines({ controls: buildAgentInputPlacementDescriptors({ coreControls: [], chips, newSession: true }) });
            expect(lines.secondary).toEqual([chip?.placement?.id]);
            const options = chip?.collapsedOptionsPopover?.rootStep?.sections[0];
            if (!options || options.kind !== 'static') throw new Error('Expected space choices');
            expect(options.options.map(option => option.label)).toEqual([t('sessionsList.spacesNone'), 'My work', 'Launch 0.3']);
            options.options[0]?.onSelect?.();
            options.options[1]?.onSelect?.();
            expect(onSelect.mock.calls).toEqual([[null], ['my-work']]);
        });

        it('waits in the overflow when no space is chosen, and names a removed space unavailable', () => {
            const chips = createNewSessionOrganizationPlacementActionChips({ ...base, sectionAddress: null, sections: [],
                space: { spaces, selectedSpaceId: null, onSelect: () => {} } });
            const none = chips.find(candidate => candidate.key === 'organization-space');
            expect(none?.collapsedOptionsPopover?.label).toBe(t('sessionsList.spacesNone'));
            const lines = resolveAgentInputControlLines({ controls: buildAgentInputPlacementDescriptors({ coreControls: [], chips, newSession: true }) });
            expect(lines.collapsed).toContain(none?.placement?.id);
            const removed = createNewSessionOrganizationPlacementActionChips({ ...base, sectionAddress: null, sections: [],
                space: { spaces, selectedSpaceId: 'deleted', onSelect: () => {} } })
                .find(candidate => candidate.key === 'organization-space');
            expect(removed?.collapsedOptionsPopover?.label).toBe(t('common.unavailable'));
        });

        it('has no space control when spaces are off', () => {
            const chips = createNewSessionOrganizationPlacementActionChips({ ...base, sectionAddress: null, sections: [] });
            expect(chips.map(chip => chip.key)).toEqual(['organization-tags']);
        });
    });
});
