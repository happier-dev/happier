import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { flushHookEffects, renderScreen } from '@/dev/testkit';
import { Modal, ModalProvider } from '@/modal';
import { storage } from '@/sync/domains/state/storageStore';
import type { ProjectAccountRowsSnapshot } from '@/sync/domains/workspaces/projectAccountRows';
import { buildProjectAccountRowPhysicalKeyV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { computeWorkspaceSyncPolicyDigest } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import type { SectionAddress, SessionSection } from '@/sync/domains/session/organization/sections';
import { buildSessionFolderMoveSelectionStep, openSessionFolderSelection, SessionSectionChooser } from './SessionFolderSelection';
import { synthesizeSelectionListRenderPlan } from '@/components/ui/selectionList/SelectionListRenderPlan';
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
    it('reuses the destination tree when the chooser heading changes and rebuilds it for new folders', async () => {
        let parentReads = 0;
        const countedSection: SessionSection = {
            ...sections[0]!,
            get parentId() {
                parentReads += 1;
                return null;
            },
        };
        const folders = [countedSection];
        const onChange = vi.fn();
        const onCancel = vi.fn();
        const chooser = (sourceLabel: string, destinations: readonly SessionSection[]) => <SessionSectionChooser
            sourceLabel={sourceLabel} serverId="home" sections={destinations} value={null} onChange={onChange} onCancel={onCancel} />;
        const screen = await renderScreen(chooser('A Session', folders));
        try {
            expect(screen.getTextContent()).toContain('Planning');
            parentReads = 0;
            await screen.update(chooser('Another Session', folders));
            expect(parentReads).toBe(0);

            await screen.update(chooser('Another Session', [...folders, { ...countedSection,
                address: { serverId: 'home', sectionId: 'new-folder' }, parentId: null,
                display: { status: 'available', value: { name: 'New destination', icon: null } },
            }]));
            expect(screen.getTextContent()).toContain('New destination');
        } finally {
            await screen.unmount();
        }
    });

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

    it('lists search matches flat, each with the place it sits in', async () => {
        const project = { t: 'workspaceScope', serverId: 'home', rootPath: '/work/happier', machineId: 'machine' } as const;
        const folder = (sectionId: string, name: string, parentId: string | null, inProject = false): SessionSection => ({
            address: { serverId: 'home', sectionId }, parentId, sortKey: null, ...(inProject ? { project } : {}),
            display: { status: 'available', value: { name, icon: null } } });
        const items = buildSessionSectionMoveMenuItems({ serverId: 'home', currentSectionIds: [null], projectTitle: 'happier',
            canCreate: true, project: { workspace: project }, sections: [folder('release', 'Release', null),
                folder('hotfixes', 'Hotfixes', 'release'), folder('spikes', 'Spikes', null, true), folder('paths', 'Hot paths', 'spikes', true)] });
        const step = buildSessionFolderMoveSelectionStep({ title: 'Move', items });
        const read = (query: string) => synthesizeSelectionListRenderPlan({ sections: step.sections, inputValue: query, filterQuery: query,
            dynamicSectionStates: new Map(), searchAcrossSections: step.searchAcrossSections })
            .map(section => [section.title, section.options.map(option => [option.label, option.titleQualifier, option.treeDepth])]);
        expect(read('hot')).toEqual([[undefined, [['Hotfixes', 'Release', undefined], ['Hot paths', 'happier › Spikes', undefined]]]]);
        expect(read('').flatMap(([, options]) => options as unknown[][]).find(([label]) => label === 'Hot paths')).toEqual(['Hot paths', undefined, 2]);
    });

    it('does not render a mounted Workflow filing chooser when a Project relationship changes', async () => {
        const previous = storage.getState();
        const scope = { serverId: 'home', accountId: 'filing-account' };
        const checkout = { id: 'customer-portal', serverId: scope.serverId, machineId: 'machine', rootPath: '/work/portal',
            projectKey: 'portal', createdAtMs: 1 };
        const base: ProjectAccountRowsSnapshot = {
            scope, status: 'ready', coverage: 'complete',
            workspaceRefs: [checkout, { ...checkout, id: 'worker-portal', machineId: 'worker' }],
            organizations: [{ key: { kind: 'project-organization', serverId: scope.serverId, projectKey: 'portal' },
                revision: 1, value: { label: 'Customer Portal' } }],
            relationships: [], revisionsByPhysicalKey: {},
        };
        const folder: SessionSection = { address: { serverId: scope.serverId, sectionId: 'release' },
            project: { t: 'workspaceRef', serverId: scope.serverId, workspaceRefId: checkout.id },
            sortKey: null, display: { status: 'available', value: { name: 'Release', icon: null } } };
        const commits = vi.fn();
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            storage.setState({ profileScope: scope, projectAccountRows: null });
            storage.getState().activateProjectAccountRowsScope(scope);
            storage.getState().applyProjectAccountRowsForScope(scope, base);
            screen = await renderScreen(<React.Profiler id="workflow-filing" onRender={commits}>
                <ModalProvider children={null} />
            </React.Profiler>);
            let selection!: Promise<SectionAddress | null | undefined>;
            await act(async () => { selection = openSessionFolderSelection({
                sourceLabel: 'Workflow', serverId: scope.serverId, sections: [folder], value: null, entityKind: 'workflow',
            }); });
            expect(screen.getTextContent()).toContain('Customer Portal');

            const before = storage.getState().projectAccountRows!;
            const policy = { v: 1 as const, selection: 'git_worktree' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
            commits.mockClear();
            await act(async () => { storage.getState().applyProjectAccountRowsForScope(scope, {
                ...base, relationships: [{ v: 1, relationshipId: 'portal-sync', controllerMachineId: checkout.machineId,
                    alphaWorkspaceRefId: checkout.id, betaWorkspaceRefId: 'worker-portal', mode: 'keep_synced', enabled: true,
                    contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) }, createdAtMs: 1, updatedAtMs: 1 }],
                revisionsByPhysicalKey: { [buildProjectAccountRowPhysicalKeyV1({ kind: 'relationship-graph' })]: 1 },
            }, 'projection'); });
            expect(storage.getState().projectAccountRows?.relationships).toHaveLength(1);
            expect(storage.getState().projectAccountRows?.workspaceRefs).toBe(before.workspaceRefs);
            expect(storage.getState().projectAccountRows?.organizations).toBe(before.organizations);
            expect(commits).toHaveBeenCalledTimes(0);

            await act(async () => { storage.getState().applyProjectAccountRowsForScope(scope, {
                ...storage.getState().projectAccountRows!,
                organizations: [{ ...base.organizations[0]!, revision: 2, value: { label: 'Client Portal' } }],
            }, 'projection'); });
            expect(screen.getTextContent()).toContain('Client Portal');
            expect(commits).toHaveBeenCalled();
            await screen.pressByTestIdAsync('session-folder-selection:root:option:session.section.move:section:release');
            await expect(selection).resolves.toEqual(folder.address);
        } finally {
            await screen?.unmount();
            storage.setState(previous, true);
        }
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

    it('keeps the current place in its tree, dimmed and saying it is already there', async () => {
        const screen = await renderScreen(<ModalProvider children={null} />);
        await act(async () => { void openSessionFolderSelection({ sourceLabel: 'One session', serverId: 'home', sections,
            value: { serverId: 'home', sectionId: 'id:with:separators' } }); });
        const current = screen.findByTestId('session-folder-selection:root:option:session.section.move:section:id:with:separators');
        expect(current?.props.disabled).toBe(true);
        expect(screen.getTextContent()).toContain('Already here');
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
