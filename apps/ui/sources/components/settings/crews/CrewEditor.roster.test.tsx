import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { CrewArtifactV1 } from '@happier-dev/protocol/sessions';
import { BUILT_IN_ROLE_IDS_V1, BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { readRoleInlineInstructionsV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { stubBrowserEventWindowForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { AgentGlyphSlotMark } from '@/agents/registry/AgentIcon';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { EMPTY_SESSION_SETUP } from '@/components/sessions/authoring/customAgent/setupAuthoringSelection';
import { storage } from '@/sync/domains/state/storageStore';
import { resetAcpCatalogEngineForTests } from '@/sync/engine/settings/acpCatalogEngine';
import { applyAcpCatalogSnapshot, resetAcpCatalogSnapshotsForTests } from '@/sync/store/settings/acpCatalogSnapshot';
import { buildRoleCatalog, parseRolesListOutput } from '@/sync/domains/roles/roleCatalog';
import { presentArtifactGone } from '@/components/artifacts/presentLockedArtifact';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { t } from '@/text';
import { useEntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropHooks';
import { getActiveUnsavedChangesGuard } from '@/utils/navigation/runGuardedNavigation';

import { CrewEditField } from './CrewEditField';
import { CrewEditor } from './CrewEditor';
import { CrewRosterRow } from './CrewRosterRow';
import { useCrewRowEngines } from './useCrewRowEngines';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
const device = vi.hoisted(() => ({ type: 'tablet' as 'phone' | 'tablet' }));
vi.mock('@/utils/platform/responsive', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/platform/responsive')>(), useDeviceType: () => device.type,
}));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

beforeEach(() => stubBrowserEventWindowForTests('https://app.happier.test'));
afterEach(() => { device.type = 'tablet'; standardCleanup(); });

/** Happier's own Roles, as `roles.list` returns them and the catalog owner reads them. */
const ROLE_ITEMS = parseRolesListOutput({ items: BUILT_IN_ROLE_IDS_V1.map(roleId => ({
    roleId, role: BUILT_IN_ROLES_V1[roleId], shared: false, viewOnly: false, migratedFromV0_2: false,
})) })!.items;
const ROLES = buildRoleCatalog({ overrides: {}, items: ROLE_ITEMS });

const crew: CrewArtifactV1 = {
    name: 'Release crew',
    description: 'Cuts the branch, fixes what blocks it and publishes the notes.',
    lead: { rowId: 'lead', as: 'session', label: 'Orchestrator', job: 'Run the release' },
    members: [
        { rowId: 'planner', parentRowId: 'lead', as: 'session', label: 'Planner', job: 'Split the release' },
        { rowId: 'builder', parentRowId: 'lead', as: 'session', label: 'Builder', job: 'Fix blockers',
            setup: { kind: 'preset', presetId: 'quick-fix', presetName: 'Quick fix' } },
        { rowId: 'writer', as: 'session', label: 'Writer', job: 'Draft the notes' },
        { rowId: 'scout', as: 'subagent', label: 'Scout', job: 'CI failures' },
    ],
};

async function renderSaved(access: 'owner' | 'view' = 'owner') {
    const api = { create: vi.fn(), update: vi.fn(), remove: vi.fn(), get: vi.fn() };
    return renderScreen(<CrewEditor api={api} roleEntries={[]} rolesStatus="ready" depthLimit={4} onCreated={() => {}} onClose={() => {}}
        initial={{ crew, saved: { crewId: 'release', revision: { headerVersion: 1, bodyVersion: 1 }, access } }} />);
}

it('roots the Sessions tree at the lead, tagged Lead, with no section of its own', async () => {
    const view = await renderSaved();
    const groups = view.findAllByType(ItemGroup);
    expect(groups.map(group => group.props.title)).toEqual(['Sessions', 'Subagents']);
    const sessions = groups[0]!;
    // `Item` is memoized: a nested query needs the type its instances carry.
    const items = sessions.findAllByType(view.findAllByType(Item)[0]!.type).filter(item => /^crew\.row\.[a-z]+$/.test(item.props.testID ?? ''));
    const rowIds = items.map(item => item.props.testID);
    const row = (id: string) => items.find(item => item.props.testID === `crew.row.${id}`)?.props;
    expect(rowIds).toEqual(['crew.row.lead', 'crew.row.planner', 'crew.row.builder', 'crew.row.writer']);
    expect(row('lead')?.titleQualifier).toBe('Lead');
    expect(row('planner')?.titleQualifier).toBeUndefined();
    expect(row('writer')?.titleQualifier).toBeUndefined();
    expect(row('planner')?.treeGuide).toEqual({ continues: [], last: false });
    // Add session closes the tree, so the last Session's line runs on to it.
    expect(row('builder')?.treeGuide).toEqual({ continues: [], last: false });
    expect(sessions.findAll(node => node.props.testID === 'crew.add.session' && node.props.treeGuide)[0]?.props.treeGuide).toEqual({ continues: [], last: true });
    expect(row('builder')?.titleMeta).toBe('Quick fix');
    expect(row('lead')?.treeGuide).toBeUndefined();
});

it('shows what a row’s Role is told when the row opens', async () => {
    const api = { create: vi.fn(), update: vi.fn(), remove: vi.fn(), get: vi.fn() };
    const view = await renderScreen(<CrewEditor api={api} roleEntries={ROLES} rolesStatus="ready" depthLimit={4} onCreated={() => {}} onClose={() => {}}
        initial={{ crew: { ...crew, members: [{ rowId: 'reviewer', as: 'session', roleId: 'reviewer', job: '' }] },
            saved: { crewId: 'release', revision: { headerVersion: 1, bodyVersion: 1 }, access: 'owner' } }} />);
    await view.pressByTestIdAsync('crew.row.reviewer');
    expect(view.getTextContent()).toContain(readRoleInlineInstructionsV1(BUILT_IN_ROLES_V1.reviewer.instructions));
});

it('marks a Role with its own glyph in the Role field, and the row with its Agent once one is known', async () => {
    const api = { create: vi.fn(), update: vi.fn(), remove: vi.fn(), get: vi.fn() };
    const render = (agentId: string | null) => renderScreen(<CrewEditor api={api} roleEntries={ROLES} rolesStatus="ready" depthLimit={4} onCreated={() => {}} onClose={() => {}}
        agentIdForRow={() => agentId}
        initial={{ crew: { ...crew, members: [{ rowId: 'member', as: 'session', roleId: 'builder', job: '' }] },
            saved: { crewId: 'release', revision: { headerVersion: 1, bodyVersion: 1 }, access: 'owner' } }} />);
    const glyphs = async (icon: React.ReactNode) => (await renderScreen(<>{icon}</>)).findAllByType(Icon).map(node => node.props.name);
    const rowIcon = (view: Awaited<ReturnType<typeof render>>) => view.findAllByType(Item).find(item => item.props.testID === 'crew.row.member')!.props.icon;

    const unknown = await render(null);
    expect(await glyphs(rowIcon(unknown))).toEqual(['hammer']);
    await unknown.pressByTestIdAsync('crew.row.member');
    const choices: { id: string; icon?: React.ReactNode }[] = unknown.findAllByType(ValueFieldSelect).find(field => field.props.testID === 'crew.row.member.role')!.props.items;
    expect(await glyphs(choices.find(choice => choice.id === 'role:builder')!.icon)).toEqual(['hammer']);

    expect(rowIcon(await render('codex'))).toMatchObject({ type: AgentGlyphSlotMark, props: { agentId: 'codex' } });
});

it.each([['session', false], ['subagent', true]] as const)('offers a %s row the run-only Reviewer: %s', async (as, offered) => {
    const api = { create: vi.fn(), update: vi.fn(), remove: vi.fn(), get: vi.fn() };
    const view = await renderScreen(<CrewEditor api={api} roleEntries={ROLES} rolesStatus="ready" depthLimit={4} onCreated={() => {}} onClose={() => {}}
        initial={{ crew: { ...crew, members: [{ rowId: 'member', as, roleId: 'builder', job: '' }] },
            saved: { crewId: 'release', revision: { headerVersion: 1, bodyVersion: 1 }, access: 'owner' } }} />);
    await view.pressByTestIdAsync('crew.row.member');
    const choices: { id: string }[] = view.findAllByType(ValueFieldSelect).find(field => field.props.testID === 'crew.row.member.role')!.props.items;
    expect(choices.some(choice => choice.id === 'role:builder')).toBe(true);
    expect(choices.some(choice => choice.id === 'role:reviewer')).toBe(offered);
});

it('says in every Role menu of a Crew which Builder is Happier’s and which is yours', async () => {
    const own = parseRolesListOutput({ items: [...ROLE_ITEMS, { roleId: 'my-builder', shared: false, viewOnly: false, migratedFromV0_2: false,
        revision: { headerVersion: 1, bodyVersion: 1 }, role: BUILT_IN_ROLES_V1.builder }] })!.items;
    const api = { create: vi.fn(), update: vi.fn(), remove: vi.fn(), get: vi.fn() };
    const view = await renderScreen(<CrewEditor api={api} roleEntries={buildRoleCatalog({ overrides: {}, items: own })} rolesStatus="ready" depthLimit={4}
        onCreated={() => {}} onClose={() => {}}
        initial={{ crew: { ...crew, members: [{ rowId: 'member', as: 'session', roleId: 'builder', job: '' }] },
            saved: { crewId: 'release', revision: { headerVersion: 1, bodyVersion: 1 }, access: 'owner' } }} />);
    await view.pressByTestIdAsync('crew.row.member');
    const origins = (items: readonly { title: string; category?: string }[]) => items.filter(item => item.title === 'Builder').map(item => item.category);
    const expected = [t('roles.settings.groupBuiltIn'), t('projects.sources.groupYours')];
    expect(origins(view.findAllByType(ValueFieldSelect).find(field => field.props.testID === 'crew.row.member.role')!.props.items)).toEqual(expected);
    const add = view.findAllByType(DropdownMenu).find(menu => menu.props.testID === 'crew.add.session.choose')!;
    expect(origins(add.props.items)).toEqual(expected);
    expect(add.props.showCategoryTitles).toBe(true);
});

it('shows a Crew saved elsewhere, and keeps a name that is still being typed', async () => {
    const api = { create: vi.fn(), update: vi.fn(), remove: vi.fn(), get: vi.fn() };
    const saved = (value: CrewArtifactV1, bodyVersion: number) => <CrewEditor api={api} roleEntries={[]} rolesStatus="ready" depthLimit={4}
        onCreated={() => {}} onClose={() => {}}
        initial={{ crew: value, saved: { crewId: 'release', revision: { headerVersion: 1, bodyVersion }, access: 'owner' } }} />;
    const view = await renderScreen(saved(crew, 2));
    const header = () => view.findByType(PageHeader).props;
    await act(async () => { header().titleEditor!.onChangeText('Release and notes'); });
    await view.update(saved({ ...crew, description: 'Published.' }, 3));
    expect(header().descriptionEditor?.value).toBe('Published.');
    expect(header().titleEditor?.value).toBe('Release and notes');
    // A late reply with an older revision changes nothing.
    await view.update(saved(crew, 2));
    expect(header().descriptionEditor?.value).toBe('Published.');
});

/** A Crew the save check accepts: its rows stand beside the lead. */
const valid: CrewArtifactV1 = { ...crew, members: crew.members.map(({ parentRowId: _parent, ...row }) => row) };

it('keeps a job being typed when the Crew is saved elsewhere, and asks whose text stays', async () => {
    const theirs = { ...valid, members: valid.members.map(row => row.rowId === 'writer' ? { ...row, job: 'Write to customers' } : row) };
    const api = { create: vi.fn(), remove: vi.fn(),
        update: vi.fn(async () => ({ ok: true, value: { crewId: 'release', revision: { headerVersion: 1, bodyVersion: 4 } } })),
        get: vi.fn(async () => ({ ok: true, value: { crew: theirs, crewId: 'release', revision: { headerVersion: 1, bodyVersion: 3 }, access: 'owner' } })) };
    const saved = (value: CrewArtifactV1, bodyVersion: number) => <CrewEditor api={api as never} roleEntries={[]} rolesStatus="ready" depthLimit={4}
        onCreated={() => {}} onClose={() => {}}
        initial={{ crew: value, saved: { crewId: 'release', revision: { headerVersion: 1, bodyVersion }, access: 'owner' } }} />;
    const view = await renderScreen(saved(valid, 2));
    await view.pressByTestIdAsync('crew.row.writer');
    const job = () => view.findHostByTestId('crew.row.writer.job')!.props;
    await act(async () => { view.changeTextByTestId('crew.row.writer.job', 'Draft the notes and the post'); });
    await view.update(saved(theirs, 3));
    expect(job().value).toBe('Draft the notes and the post');

    await act(async () => { job().onBlur(); });
    expect(api.update).not.toHaveBeenCalled();
    expect(view.getTextContent()).toContain(t('crews.conflict'));
    // Leaving the field again is no answer, with or without more typing.
    await act(async () => { job().onBlur(); });
    await act(async () => { view.changeTextByTestId('crew.row.writer.job', 'Draft the notes'); });
    await act(async () => { view.changeTextByTestId('crew.row.writer.job', 'Draft the notes and the post'); });
    await act(async () => { job().onBlur(); });
    expect(api.update).not.toHaveBeenCalled();
    expect(view.getTextContent()).toContain(t('crews.conflict'));
    await view.pressByTestIdAsync('crew.row.writer.failure.action');
    await vi.waitFor(() => expect(api.update).toHaveBeenCalledOnce());
    expect(api.update).toHaveBeenCalledWith('release', { headerVersion: 1, bodyVersion: 3 },
        expect.objectContaining({ members: expect.arrayContaining([expect.objectContaining({ rowId: 'writer', job: 'Draft the notes and the post' })]) }));
    expect(view.getTextContent()).not.toContain(t('crews.conflict'));
});

it('edits an open row\u2019s name where it stands, once, and closes by its own control', async () => {
    const update = vi.fn(async (_id: string, _revision: unknown, _crew: CrewArtifactV1) => ({
        ok: true as const, value: { crewId: 'release', revision: { headerVersion: 1, bodyVersion: 2 } } }));
    const view = await renderScreen(<CrewEditor api={{ create: vi.fn(), remove: vi.fn(), get: vi.fn(), update }} roleEntries={ROLES} rolesStatus="ready" depthLimit={4}
        onCreated={() => {}} onClose={() => {}} initial={{ saved: { crewId: 'release', revision: { headerVersion: 1, bodyVersion: 1 }, access: 'owner' },
            crew: { ...valid, members: [{ rowId: 'writer', as: 'session', roleId: 'builder', label: 'Writer', job: '' }] } }} />);
    const heading = () => view.findAllByType(Item).find(item => item.props.testID === 'crew.row.writer')!.props;
    expect(heading()).toMatchObject({ title: 'Writer', titleQualifier: 'Builder' });
    await view.pressByTestIdAsync('crew.row.writer');
    const name = () => view.findHostByTestId('crew.row.writer.label')!.props;
    // The heading is the field: one name on the page, and typing in it can't close the row.
    expect(React.isValidElement(heading().title)).toBe(true);
    expect(heading().onPress).toBeUndefined();
    expect(name()).toMatchObject({ value: 'Writer', placeholder: 'Builder', accessibilityLabel: t('crews.rowName') });
    await act(async () => { name().onFocus?.(); });
    for (const text of ['Writer t', 'Writer two']) await act(async () => { view.changeTextByTestId('crew.row.writer.label', text); });
    expect(update).not.toHaveBeenCalled();
    await act(async () => { name().onBlur(); });
    expect(update.mock.calls.map(([, , saved]) => saved.members[0]?.label)).toEqual(['Writer two']);
    await view.pressByTestIdAsync('crew.row.writer.close');
    expect(view.findHostByTestId('crew.row.writer.label')).toBeNull();
    expect(heading()).toMatchObject({ title: 'Writer two', titleQualifier: 'Builder' });
    expect(update).toHaveBeenCalledOnce();

    // Without a name of its own the row goes by its Role.
    await view.pressByTestIdAsync('crew.row.writer');
    await act(async () => { name().onFocus?.(); });
    await act(async () => { view.changeTextByTestId('crew.row.writer.label', ''); });
    await act(async () => { name().onBlur(); });
    expect(update.mock.calls.at(-1)![2].members[0]?.label).toBeUndefined();
    await view.pressByTestIdAsync('crew.row.writer.close');
    expect(heading().title).toBe('Builder');
});

it.each(['phone', 'tablet'] as const)('gives an open row\u2019s name the line on a %s and leaves its Agent to the Setup below', async (type) => {
    device.type = type;
    const view = await renderScreen(<CrewEditor api={{ create: vi.fn(), update: vi.fn(), remove: vi.fn(), get: vi.fn() }} roleEntries={ROLES} rolesStatus="ready" depthLimit={4}
        onCreated={() => {}} onClose={() => {}} engineLabelForRow={() => 'QA Scripted Stand-in'}
        initial={{ saved: { crewId: 'release', revision: { headerVersion: 1, bodyVersion: 1 }, access: 'owner' },
            crew: { ...valid, lead: { rowId: 'lead', as: 'session', roleId: 'orchestrator', job: 'Plan the change' }, members: [] } }} />);
    await view.pressByTestIdAsync('crew.row.lead');
    const heading = view.findAllByType(Item).find(item => item.props.testID === 'crew.row.lead')!.props;
    expect([heading.subtitle, heading.detail, heading.titleMeta]).toEqual([undefined, undefined, undefined]);
    // Without a name of its own the Role's stands in the empty field.
    expect(view.findHostByTestId('crew.row.lead.label')?.props).toMatchObject({ placeholder: t('roles.builtInNames.orchestrator'), value: '' });
});

it('says a refused save in plain words and tries it again', async () => {
    const api = { create: vi.fn(), remove: vi.fn(), get: vi.fn(),
        update: vi.fn().mockResolvedValueOnce({ ok: false, errorCode: 'artifact_update_failed', error: 'Failed to update artifact: 503' })
            .mockResolvedValue({ ok: true, value: { crewId: 'release', revision: { headerVersion: 1, bodyVersion: 2 } } }) };
    const view = await renderScreen(<CrewEditor api={api as never} roleEntries={[]} rolesStatus="ready" depthLimit={4} onCreated={() => {}} onClose={() => {}}
        initial={{ crew: valid, saved: { crewId: 'release', revision: { headerVersion: 1, bodyVersion: 1 }, access: 'owner' } }} />);
    await view.pressByTestIdAsync('crew.row.writer');
    await act(async () => { view.changeTextByTestId('crew.row.writer.job', 'Draft everything'); });
    await act(async () => { view.findHostByTestId('crew.row.writer.job')!.props.onBlur(); });
    expect(view.getTextContent()).toContain(t('crews.saveFailed'));
    expect(view.getTextContent()).not.toContain('503');
    expect(view.findHostByTestId('crew.row.writer.job')!.props.value).toBe('Draft everything');
    await view.pressByTestIdAsync('crew.row.writer.failure.action');
    await vi.waitFor(() => expect(api.update).toHaveBeenCalledTimes(2));
    expect(view.getTextContent()).not.toContain(t('crews.saveFailed'));
});

it.each([
    { failure: 'refused', create: async () => ({ ok: false, errorCode: 'artifact_create_failed', error: 'Failed to create artifact: 503' }), says: 'artifact_create_failed' },
    { failure: 'thrown without a code', create: async () => { throw new TypeError('Failed at /home/ada/crew'); }, says: 'TypeError' },
])('keeps the technical cause of a Crew that was not created: $failure', async ({ create, says }) => {
    const api = { create, update: vi.fn(), remove: vi.fn(), get: vi.fn() };
    const view = await renderScreen(<CrewEditor api={api as never} roleEntries={[]} rolesStatus="ready" depthLimit={4} onCreated={() => {}} onClose={() => {}}
        initial={{ crew: valid, saved: null }} />);
    await view.pressByTestIdAsync('crew.create');
    expect(view.getTextContent()).toContain(t('crews.saveFailed'));
    expect(view.getTextContent()).not.toContain(says);
    await view.pressByTestIdAsync('crew.identity.failure.details');
    expect(view.getTextContent()).toContain(says);
    expect(view.getTextContent()).not.toContain('/home/ada');
});

it('redraws only the header while the name and description are typed, never the roster', async () => {
    const api = { create: vi.fn(), update: vi.fn(), remove: vi.fn(), get: vi.fn() };
    // Called once per row each time the roster draws.
    const engineLabelForRow = vi.fn(() => null);
    const view = await renderScreen(<CrewEditor api={api} roleEntries={[]} rolesStatus="ready" depthLimit={4} onCreated={() => {}} onClose={() => {}}
        engineLabelForRow={engineLabelForRow}
        initial={{ crew, saved: { crewId: 'release', revision: { headerVersion: 1, bodyVersion: 1 }, access: 'owner' } }} />);
    const header = () => view.findByType(PageHeader).props;
    engineLabelForRow.mockClear();
    for (const text of ['R', 'Re', 'Rel']) await act(async () => { header().titleEditor!.onChangeText(text); });
    await act(async () => { header().descriptionEditor!.onChangeText('Ships it'); });
    expect(header().titleEditor?.value).toBe('Rel');
    expect(header().descriptionEditor?.value).toBe('Ships it');
    // Before: every keystroke redrew all 5 rows (20 calls for these four keystrokes).
    expect(engineLabelForRow).toHaveBeenCalledTimes(0);
});

it('says whose crew it is and how many sessions and subagents it has under the title', async () => {
    const view = await renderSaved();
    expect(view.findByType(PageHeader).props.meta?.map((fact: { text: string }) => fact.text)).toEqual(['Yours', '4 sessions', '1 subagent']);
    const shared = await renderSaved('view');
    expect(shared.findByType(PageHeader).props.meta?.[0]?.text).toBe('Shared with you');
});

it('counts beside Subagents only the rows of that section, not one nested under a session', async () => {
    const nested: CrewArtifactV1 = { ...crew, members: [...crew.members, { rowId: 'scribe', parentRowId: 'planner', as: 'subagent', label: 'Scribe', job: 'Notes' }] };
    const view = await renderScreen(<CrewEditor api={{ create: vi.fn(), update: vi.fn(), remove: vi.fn(), get: vi.fn() }} roleEntries={[]} rolesStatus="ready"
        depthLimit={4} onCreated={() => {}} onClose={() => {}}
        initial={{ crew: nested, saved: { crewId: 'release', revision: { headerVersion: 1, bodyVersion: 1 }, access: 'owner' } }} />);
    expect(view.findAllByType(ItemGroup).map(group => group.props.titleAccessory?.props.count)).toEqual([4, 1]);
    expect(view.findByType(PageHeader).props.meta?.map((fact: { text: string }) => fact.text)).toContain('2 subagents');
});

it('shows the crew description in the header, editable only with edit access', async () => {
    const view = await renderSaved();
    const header = view.findByType(PageHeader);
    expect(header.props.descriptionEditor?.value).toBe('Cuts the branch, fixes what blocks it and publishes the notes.');
    const shared = (await renderSaved('view')).findByType(PageHeader);
    expect(shared.props.descriptionEditor).toBeUndefined();
    expect(shared.props.description).toBe('Cuts the branch, fixes what blocks it and publishes the notes.');
});

it('lets a reader who may only view read a row, with no fields to type in', async () => {
    const view = await renderSaved('view');
    await view.pressByTestIdAsync('crew.row.planner');
    // Nothing to type in, so the heading itself stays what opens and closes the row.
    expect(view.findByTestId('crew.row.planner.close')).toBeNull();
    expect(view.getTextContent()).toContain('Split the release');
    expect(view.findHostByTestId('crew.row.planner.job')).not.toBeNull();
    expect(view.findHostByTestId('crew.row.planner.instructions')).toBeNull();
    expect(view.findAll(node => typeof node.props.onChangeText === 'function')).toEqual([]);
});

it('offers the owner its copies, Duplicate and Share in the ⋯ menu, Delete last and apart', async () => {
    const onShare = vi.fn();
    const onCopy = vi.fn();
    const api = { create: vi.fn(), update: vi.fn(), remove: vi.fn(), get: vi.fn() };
    const view = await renderScreen(<CrewEditor api={api} roleEntries={[]} rolesStatus="ready" depthLimit={4} onCreated={() => {}} onClose={() => {}}
        onStart={() => {}} onShare={onShare} onCopy={onCopy}
        initial={{ crew, saved: { crewId: 'release', revision: { headerVersion: 1, bodyVersion: 1 }, access: 'owner' } }} />);
    const menu = view.findByType(PageHeader).props.menu as React.ReactElement<{
        actions: readonly { id: string; category?: string; onSelect: () => void }[] }>;
    const { actions } = menu.props;
    // The person's Teams aren't known here, so the copy asks where it goes.
    expect(actions.map(action => action.id)).toEqual(['copyTo', 'duplicate', 'share', 'delete']);
    expect(actions[3]!.category).not.toBe(actions[2]!.category);
    actions[2]!.onSelect();
    expect(onShare).toHaveBeenCalledWith('release', crew);
    actions[1]!.onSelect();
    expect(onCopy).toHaveBeenCalledWith(crew, { kind: 'owner', owner: undefined });
});

it('adds a row by who does it, and asks for a name only when that Role is already in the crew', async () => {
    const api = { create: vi.fn(), update: vi.fn(), remove: vi.fn(), get: vi.fn() };
    const view = await renderScreen(<CrewEditor api={api} roleEntries={ROLES} rolesStatus="ready" depthLimit={4} onCreated={() => {}} onClose={() => {}}
        initial={{ crew: { name: '', lead: { rowId: 'lead', as: 'session', roleId: 'orchestrator', job: '' }, members: [] }, saved: null }} />);
    const menu = () => view.findAllByType(DropdownMenu).find(node => node.props.testID === 'crew.add.session.choose')!;
    const add = async (choice: string) => {
        await view.pressByTestIdAsync('crew.add.session');
        expect(menu().props.open).toBe(true);
        await act(async () => { menu().props.onOpenChange(false); menu().props.onSelect(choice); });
    };
    const rows = () => view.findAllByType(CrewRosterRow).map(node => node.props.row);

    expect(view.findByType(PageHeader).props.meta?.map((fact: { text: string }) => fact.text)).toEqual(['Yours', 'Not saved yet']);
    await add('builder');
    expect(rows()).toEqual([expect.objectContaining({ rowId: 'lead' }), expect.objectContaining({ as: 'session', roleId: 'builder', job: '' })]);
    expect(rows()[1]).not.toHaveProperty('label');

    // The same Role again: nothing is added until the row has a name of its own.
    await add('builder');
    expect(rows()).toHaveLength(2);
    await act(async () => { view.findAllByType(CrewEditField).find(node => node.props.testID === 'crew.addRow.name')!.props.onCommit('CI watcher'); });
    expect(rows()[2]).toMatchObject({ roleId: 'builder', label: 'CI watcher' });
});

it("says that a row's Role isn't shared when someone else's Crew uses it", async () => {
    const view = await renderScreen(<CrewEditor api={{ create: vi.fn(), update: vi.fn(), remove: vi.fn(), get: vi.fn() }} roleEntries={ROLES} rolesStatus="ready"
        depthLimit={4} onCreated={() => {}} onClose={() => {}} onStart={() => {}} initial={{ saved: { crewId: 'hive', revision: { headerVersion: 1, bodyVersion: 1 }, access: 'view' },
            crew: { name: 'Hive crew', lead: { rowId: 'lead', as: 'session', roleId: 'orchestrator', job: '' },
                members: [{ rowId: 'keeper', as: 'session', roleId: 'private-role', job: 'Check the hives' }] } }} />);
    expect(view.findByTestId('crew.row.keeper.roleProblem')).not.toBeNull();
    expect(view.getTextContent()).toContain(t('crews.memberNotShared'));
    expect(view.findAllByType(Item).find(item => item.props.testID === 'crew.row.keeper')!.props.title).toBe(t('crews.session'));
});

it('says that a member\u2019s own Agent isn\u2019t there for whoever opens the Crew, once their Agents are read', async () => {
    await loadSyncSingletonForTests();
    const scope = { serverId: 'crew-reader-home', accountId: 'crew-reader' };
    const custom = (id: string): CrewArtifactV1['members'][number]['setup'] => ({ kind: 'custom', setup: { ...EMPTY_SESSION_SETUP,
        preferredAgentTargetKey: buildBackendTargetKeyV2(buildConfiguredAcpAgentSelectionV1(id).agentTarget) } });
    const definition = { id: 'mine', name: 'mine', title: 'My agent', launch: { kind: 'command' as const, command: 'mine', args: [] }, env: {},
        capabilities: { supportsLoadSession: false, supportsModes: 'unknown', supportsModels: 'unknown', supportsConfigOptions: 'unknown', promptImageSupport: 'unknown' },
        createdAt: 1, updatedAt: 1 };
    const value: CrewArtifactV1 = { name: 'Release crew', lead: { rowId: 'lead', as: 'session', job: '', setup: custom('theirs') }, members: [
        { rowId: 'builder', as: 'session', label: 'Builder', job: '', setup: custom('theirs') },
        { rowId: 'writer', as: 'session', label: 'Writer', job: '', setup: custom('mine') },
    ] };
    function Opened({ access }: Readonly<{ access: 'owner' | 'view' }>) {
        const engines = useCrewRowEngines({ scope, roleEntries: [] });
        return <CrewEditor api={{ create: vi.fn(), update: vi.fn(), remove: vi.fn(), get: vi.fn() }} scope={scope} roleEntries={[]} rolesStatus="ready" depthLimit={4}
            {...engines} onCreated={() => {}} onClose={() => {}} onStart={() => {}} initial={{ crew: value, saved: { crewId: 'release', revision: { headerVersion: 1, bodyVersion: 1 }, access } }} />;
    }
    const previous = storage.getState();
    const previousServer = getAppliedActiveServerSnapshot();
    const previousAvailable = isAppliedActiveServerRuntimeAvailable();
    publishAppliedActiveServerSnapshot({ serverId: scope.serverId, serverUrl: 'https://crew-reader-home.test', generation: 1 });
    storage.getState().activateProfileScope(scope);
    storage.setState({ settingsScope: scope });
    try {
        const view = await renderScreen(<Opened access="view" />);
        expect(view.findByTestId('crew.row.builder.setupProblem')).toBeNull();
        await act(async () => { applyAcpCatalogSnapshot(scope, { status: 'ready', revision: 1,
            record: AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [definition] }) }, true); });
        expect(view.findByTestId('crew.row.builder.setupProblem')).not.toBeNull();
        expect(view.getTextContent()).toContain(t('crews.memberNotShared'));
        expect(view.findByTestId('crew.row.writer.setupProblem')).toBeNull();
        // The person chooses another Agent for the lead in the start box, so its row says so and Start stays open.
        expect(view.findByTestId('crew.row.lead.setupProblem')).not.toBeNull();
        expect(view.getTextContent()).toContain(t('crews.leadAgentNotShared'));
        expect(view.getTextContent()).not.toContain(t('crews.leadNotShared'));
        expect(view.findByTestId('crew.start')!.props.disabled).not.toBe(true);
        const own = await renderScreen(<Opened access="owner" />);
        expect(own.getTextContent()).toContain(t('newSession.agentUnavailable'));
    } finally {
        resetAcpCatalogEngineForTests();
        resetAcpCatalogSnapshotsForTests();
        storage.getState().clearProfileScope();
        storage.setState(previous, true);
        publishAppliedActiveServerSnapshot(previousServer, previousAvailable);
    }
});

it('says which Role is gone or turned off, and only the lead’s own stops Start', async () => {
    const api = { create: vi.fn(), update: vi.fn(), remove: vi.fn(), get: vi.fn() };
    const render = (value: CrewArtifactV1, roleEntries = ROLES, rolesStatus: 'ready' | 'loading' = 'ready') => renderScreen(<CrewEditor api={api} roleEntries={roleEntries}
        rolesStatus={rolesStatus} depthLimit={4} onCreated={() => {}} onClose={() => {}} onStart={() => {}}
        initial={{ crew: value, saved: { crewId: 'release', revision: { headerVersion: 1, bodyVersion: 1 }, access: 'owner' } }} />);
    const memberGone: CrewArtifactV1 = { name: 'Release crew', lead: { rowId: 'lead', as: 'session', roleId: 'orchestrator', job: '' },
        members: [{ rowId: 'writer', as: 'session', roleId: 'deleted-role', job: '' }] };
    const startDisabled = (view: Awaited<ReturnType<typeof render>>) => view.findByType(PageHeader).props.primaryAction?.disabled;

    const member = await render(memberGone);
    expect(member.findByTestId('crew.row.writer.roleProblem')).not.toBeNull();
    expect(member.findByTestId('crew.row.lead.roleProblem')).toBeNull();
    expect(startDisabled(member)).toBe(false);

    // Turned off in the reader's own Roles.
    const own = parseRolesListOutput({ items: [{ roleId: 'my-lead', role: { ...BUILT_IN_ROLES_V1.orchestrator, name: 'My lead', enabled: false },
        shared: false, viewOnly: false, migratedFromV0_2: false }] })!.items;
    const lead = await render({ ...memberGone, lead: { ...memberGone.lead!, roleId: 'my-lead' } }, buildRoleCatalog({ overrides: {}, items: own }));
    expect(lead.findByTestId('crew.row.lead.roleProblem')).not.toBeNull();
    expect(startDisabled(lead)).toBe(true);

    // Still loading: no Role is called gone.
    const loading = await render(memberGone, [], 'loading');
    expect(loading.findByTestId('crew.row.writer.roleProblem')).toBeNull();
    expect(startDisabled(loading)).toBe(false);
    // Happier's own Role names itself before the list answers; any other says it is loading, not that it is unavailable.
    expect(loading.findAllByType(Item).find(item => item.props.testID === 'crew.row.lead')?.props.title).toBe(t('roles.builtInNames.orchestrator'));
    expect(loading.getTextContent()).toContain(t('common.loading'));
    expect(loading.getTextContent()).not.toContain(presentArtifactGone().hint);
});

it('asks before a new Crew that holds something is left, and never about the one just created', async () => {
    const leaving: (boolean | undefined)[] = [];
    const asks = () => {
        const guard = getActiveUnsavedChangesGuard();
        return Boolean(guard?.isDirtyRef.current && !guard.ignoreRef?.current);
    };
    const api = { update: vi.fn(), remove: vi.fn(), get: vi.fn(),
        create: vi.fn(async () => ({ ok: true as const, value: { crewId: 'new', revision: { headerVersion: 1, bodyVersion: 1 } } })) };
    const view = await renderScreen(<CrewEditor api={api} roleEntries={[]} rolesStatus="ready" depthLimit={4}
        onCreated={() => { leaving.push(asks()); }} onClose={() => {}}
        initial={{ crew: { name: '', lead: { rowId: 'lead', as: 'session', label: 'Lead', job: '' }, members: [] }, saved: null }} />);
    expect(asks()).toBe(false);
    await act(async () => { view.changeTextByTestId('crew.name', 'Release crew'); });
    expect(asks()).toBe(true);
    await view.pressByTestIdAsync('crew.create');
    await vi.waitFor(() => expect(leaving).toEqual([false]));
});

it('moves a row to whom it reports to: one line per other member that can have one', async () => {
    const api = { create: vi.fn(), update: vi.fn(), remove: vi.fn(), get: vi.fn() };
    const view = await renderScreen(<CrewEditor api={api} scope={{ serverId: 'home', accountId: 'me' }} roleEntries={[]} rolesStatus="ready" depthLimit={4}
        onCreated={() => {}} onClose={() => {}}
        initial={{ crew: { ...valid, members: [...valid.members, { rowId: 'check', as: 'session', parentRowId: 'writer', label: 'Check', job: '' }] },
            saved: { crewId: 'release', revision: { headerVersion: 1, bodyVersion: 1 }, access: 'owner' } }} />);
    const { getCurrent } = await renderHook(() => useEntityDragDropRuntime());
    const { editorId } = view.findAllByType(CrewRosterRow)[0]!.props.dragContext;
    const destinations = (rowId: string) => getCurrent().getDestinations(JSON.stringify(['crew-row', editorId, rowId]))
        .map(({ label, group }) => [group, label]);
    const reportTo = (...names: string[]) => names.map(name => [t('crews.reportTo'), name]);
    // The writer cannot report to itself, its child Session, or its current parent.
    expect(destinations('writer')).toEqual(reportTo('Planner', 'Builder'));
    expect(destinations('check')).toEqual(reportTo('Orchestrator', 'Planner', 'Builder'));
});

it('offers the first Session of a leadless Crew as a parent without offering the branch itself', async () => {
    const api = { create: vi.fn(), update: vi.fn(), remove: vi.fn(), get: vi.fn() };
    const view = await renderScreen(<CrewEditor api={api} scope={{ serverId: 'home', accountId: 'me' }} roleEntries={[]} rolesStatus="ready"
        depthLimit={4} onCreated={() => {}} onClose={() => {}}
        initial={{ crew: { name: 'Release', members: [
            { rowId: 'first', as: 'session', label: 'First', job: '' },
            { rowId: 'branch', as: 'session', label: 'Branch', job: '' },
            { rowId: 'child', as: 'session', label: 'Child', job: '', parentRowId: 'branch' },
        ] }, saved: { crewId: 'release', revision: { headerVersion: 1, bodyVersion: 1 }, access: 'owner' } }} />);
    const { getCurrent } = await renderHook(() => useEntityDragDropRuntime());
    const { editorId } = view.findAllByType(CrewRosterRow)[0]!.props.dragContext;
    const labels = getCurrent().getDestinations(JSON.stringify(['crew-row', editorId, 'branch'])).map(({ label }) => label);
    expect(labels).toContain(t('crews.underRow', { name: 'First' }));
    expect(labels.some(label => label?.includes('Branch') || label?.includes('Child'))).toBe(false);
});

it('makes a Session a Subagent and back from its menu; the lead and a Crew inside the Crew stay Sessions', async () => {
    const saved = { crewId: 'release', revision: { headerVersion: 1, bodyVersion: 1 } };
    const update = vi.fn(async (_crewId: string, _revision: unknown, _crew: CrewArtifactV1) => ({ ok: true, value: saved }));
    const api = { create: vi.fn(), update, remove: vi.fn(), get: vi.fn() };
    const view = await renderScreen(<CrewEditor api={api as never} roleEntries={ROLES} rolesStatus="ready" depthLimit={4} onCreated={() => {}} onClose={() => {}}
        initial={{ crew: { name: 'Release', lead: { rowId: 'lead', as: 'session', label: 'Lead', job: '' }, members: [
            { rowId: 'builder', as: 'session', label: 'Builder', job: 'Fix blockers' },
            { rowId: 'inner', as: 'session', label: 'Inner', job: '', setup: { kind: 'crew', crewId: 'web', crewName: 'Web' } },
        ] }, saved: { ...saved, access: 'owner' } }} />);
    const row = (rowId: string) => view.findAllByType(CrewRosterRow).find(node => node.props.row.rowId === rowId)!;
    const menu = (rowId: string) => row(rowId).findAllByType(DropdownMenu).find(node => node.props.items.some((item: { id: string }) => item.id === 'delete'))!;
    const entry = (rowId: string) => menu(rowId).props.items.find((item: { id: string }) => item.id === 'toggle-as');

    expect(entry('lead')).toBeUndefined();
    expect(entry('inner')).toBeUndefined();
    expect(entry('builder')).toMatchObject({ title: t('crews.makeSubagent'), subtitle: t('crews.makeSubagentHint') });
    await act(async () => { menu('builder').props.onSelect('toggle-as'); });
    await vi.waitFor(() => expect(row('builder').props.row).toMatchObject({ as: 'subagent', job: 'Fix blockers' }));
    expect(update.mock.lastCall![2].members[0]).toMatchObject({ rowId: 'builder', as: 'subagent' });
    expect(entry('builder')).toMatchObject({ title: t('crews.makeSession'), subtitle: t('crews.makeSessionHint') });
    await act(async () => { menu('builder').props.onSelect('toggle-as'); });
    await vi.waitFor(() => expect(row('builder').props.row).toMatchObject({ as: 'session' }));
});
