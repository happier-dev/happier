import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { flushHookEffects, renderScreen } from '@/dev/testkit';
import { Modal, ModalProvider } from '@/modal';
import type { SectionAddress, SessionSection } from '@/sync/domains/session/organization/sections';
import { openSessionFolderSelection } from './SessionFolderSelection';
import { buildSessionSectionMoveMenuItems } from './sessionSectionMoveMenu';
import { readSessionSectionChoiceLabels } from '@/sync/domains/session/organization/useSessionSectionChoiceLabels';

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ renderCustomModals: true }).module;
});

const sections: readonly SessionSection[] = [
    { address: { serverId: 'home', sectionId: 'id:with:separators' }, display: { status: 'available', value: { name: 'Planning', icon: null } }, sortKey: 'a0' },
    { address: { serverId: 'other-home', sectionId: 'foreign' }, display: { status: 'available', value: { name: 'Foreign', icon: null } }, sortKey: 'a0' },
    { address: { serverId: 'home', sectionId: 'locked' }, display: { status: 'locked', reason: 'content_unreadable' }, sortKey: null },
];

describe('qualified Session Section selection', () => {
    it('names the current unreadable Section without substituting a foreign Home name or offering it as a move destination', async () => {
        const scopedSections: readonly SessionSection[] = [sections[0]!, sections[2]!, {
            address: { serverId: 'other-home', sectionId: 'locked' }, sortKey: null,
            display: { status: 'available', value: { name: 'Foreign private name', icon: null } },
        }];
        expect(readSessionSectionChoiceLabels(scopedSections, 'home', 'Unavailable').get('locked')).toBe('Unavailable section');
        expect(buildSessionSectionMoveMenuItems({ serverId: 'home', sections: scopedSections,
            currentSectionIds: ['locked'], projectTitle: null, canCreate: false }).map(item => item.title))
            .not.toContain('Foreign private name');
        expect(buildSessionSectionMoveMenuItems({ serverId: 'home', sections: scopedSections,
            currentSectionIds: ['locked'], projectTitle: null, canCreate: false }).map(item => item.id))
            .not.toContain('session.section.move:section:locked');
    });

    it('files in a nested destination and omits another Project’s folders', async () => {
        const nested: SessionSection = { address: { serverId: 'home', sectionId: 'hotfixes' },
            parentId: sections[0]!.address.sectionId, sortKey: null,
            display: { status: 'available', value: { name: 'Hotfixes', icon: null } } };
        const foreignProject: SessionSection = { ...nested, address: { serverId: 'home', sectionId: 'project-folder' },
            parentId: null, project: { t: 'workspaceRef', serverId: 'home', workspaceRefId: 'other-project' },
            display: { status: 'available', value: { name: 'Other Project folder', icon: null } } };
        const screen = await renderScreen(<ModalProvider children={null} />);
        let selection!: Promise<SectionAddress | null | undefined>;
        await act(async () => { selection = openSessionFolderSelection({
            sourceLabel: 'Workflow', serverId: 'home', sections: [...sections, nested, foreignProject], value: null,
        }); });
        expect(screen.getTextContent()).not.toContain('Other Project folder');
        await screen.pressByTestIdAsync('session-folder-selection:root:option:session.section.move:section:hotfixes');
        await expect(selection).resolves.toEqual(nested.address);
        await screen.unmount();
    });

    it('shows Project folders under their Project when filing a Workflow', async () => {
        const project = { t: 'workspaceScope', serverId: 'home', rootPath: '/work/Customer Portal', machineId: 'machine' } as const;
        const hotfixes: SessionSection = { address: { serverId: 'home', sectionId: 'hotfixes' }, project,
            parentId: null, sortKey: null, display: { status: 'available', value: { name: 'Hotfixes', icon: null } } };
        const relay: SessionSection = { ...hotfixes, address: { serverId: 'home', sectionId: 'relay' }, parentId: 'hotfixes',
            display: { status: 'available', value: { name: 'Relay', icon: null } } };
        const screen = await renderScreen(<ModalProvider children={null} />);
        let selection!: Promise<SectionAddress | null | undefined>;
        await act(async () => { selection = openSessionFolderSelection({
            sourceLabel: 'Workflow', serverId: 'home', sections: [...sections, hotfixes, relay], value: null, entityKind: 'workflow',
        }); });
        const labels = screen.getTextContent();
        expect(labels).toContain('Customer Portal');
        expect(labels.indexOf('Customer Portal')).toBeLessThan(labels.indexOf('Hotfixes'));
        expect(labels.indexOf('Hotfixes')).toBeLessThan(labels.indexOf('Relay'));
        await screen.pressByTestIdAsync('session-folder-selection:root:option:session.section.move:section:relay');
        await expect(selection).resolves.toEqual(relay.address);
        await screen.unmount();
    });

    it.each(['project', 'section:id:with:separators'])('returns the canonical %s target through the mounted shared list', async (choice) => {
        const screen = await renderScreen(<ModalProvider children={null} />);
        let selection!: Promise<SectionAddress | null | undefined>;
        await act(async () => {
            selection = openSessionFolderSelection({ sourceLabel: 'Two sessions', serverId: 'home', sections,
                value: { serverId: 'home', sectionId: 'old' } });
        });
        expect(screen.getTextContent()).not.toContain('Foreign');
        expect(screen.findByTestId('session-folder-selection:root:option:session.section.move:section:locked')).toBeNull();
        await screen.pressByTestIdAsync(`session-folder-selection:root:option:session.section.move:${choice}`);
        await expect(selection).resolves.toEqual(choice === 'project' ? null : sections[0]!.address);
        await screen.unmount();
    });

    it('disables unavailable actions and distinguishes cancellation from Back to project', async () => {
        const screen = await renderScreen(<ModalProvider children={null} />);
        let selection!: Promise<SectionAddress | null | undefined>;
        let resolved = false;
        await act(async () => {
            selection = openSessionFolderSelection({ sourceLabel: 'One session', serverId: 'home', sections,
                value: null, disabledReason: 'Unavailable' });
            void selection.then(() => { resolved = true; });
        });
        expect(screen.findByTestId('session-folder-selection:root:option:session.section.move:section:id:with:separators')?.props.disabled).toBe(true);
        await screen.pressByTestIdAsync('session-folder-selection:root:option:session.section.move:section:id:with:separators');
        expect(resolved).toBe(false);
        const config = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
        await act(async () => { config?.onRequestClose?.(); });
        await expect(selection).resolves.toBeUndefined();
        await screen.unmount();
    });

    it('creates a qualified first Section with no existing choices', async () => {
        const screen = await renderScreen(<ModalProvider children={null} />);
        const address = { serverId: 'home', sectionId: 'first' };
        let selection!: Promise<SectionAddress | null | undefined>;
        await act(async () => { selection = openSessionFolderSelection({ sourceLabel: 'One session',
            serverId: 'home', sections: [], value: null, onCreate: async () => address }); });
        await screen.pressByTestIdAsync('session-folder-selection:root:option:session.section.move:new');
        await expect(selection).resolves.toEqual(address);
        await screen.unmount();
    });

    it('refuses a foreign Home returned by creation instead of stripping its qualification', async () => {
        const screen = await renderScreen(<ModalProvider children={null} />);
        let selection!: Promise<SectionAddress | null | undefined>;
        let resolved = false;
        await act(async () => {
            selection = openSessionFolderSelection({ sourceLabel: 'One session', serverId: 'home', sections,
                value: null, onCreate: async () => ({ serverId: 'other-home', sectionId: 'id:with:separators' }) });
            void selection.then(() => { resolved = true; });
        });
        await screen.pressByTestIdAsync('session-folder-selection:root:option:session.section.move:new');
        await flushHookEffects({ cycles: 2 });
        expect(resolved).toBe(false);
        const config = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
        await act(async () => { config?.onRequestClose?.(); });
        await expect(selection).resolves.toBeUndefined();
        await screen.unmount();
    });
});
