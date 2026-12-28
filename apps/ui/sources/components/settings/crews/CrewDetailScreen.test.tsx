import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { resolveRoleDefinitionV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { SessionInitialTriggerV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';

import { useCrewEditor } from './useCrewEditor';
import { CrewEditor } from './CrewEditor';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

afterEach(standardCleanup);

it('shows inherited Automations on an expanded Session row and leaves one-job rows without them', async () => {
    const automation = SessionInitialTriggerV1Schema.parse({
        target: { kind: 'workflow', ref: 'builtin:review-and-converge' },
        trigger: { kind: 'sessionLifecycle', enabled: true, events: ['parentTurnCompleted'], policy: { kind: 'firstMatch' } },
        onComplete: { kind: 'originating_session' },
    });
    const roleId = 'assistant';
    const resolved = resolveRoleDefinitionV1({ roleId, settingsOverrides: {
        [roleId]: { roleId, automations: [automation] },
    } });
    if (!resolved.ok) throw new Error(resolved.refusal.code);
    const api = { create: vi.fn(), update: vi.fn(), remove: vi.fn(), get: vi.fn() };
    const view = await renderScreen(<CrewEditor api={api} initial={{
        crew: { name: 'Release', members: [{ rowId: 'review', label: 'Review', roleId, as: 'subagent', job: '' }],
            lead: { rowId: 'lead', roleId, as: 'session', job: '' } },
        saved: null,
    }} onCreated={() => {}} onClose={() => {}} roleEntries={[{
        roleId, source: 'built_in', role: resolved.selection, originalRole: BUILT_IN_ROLES_V1[roleId], viewOnly: false, migratedFromV0_2: false,
    }]} rolesStatus="ready" depthLimit={4} />);

    expect(view.findByTestId('crew.row.lead.automations')).toBeNull();
    await view.pressByTestIdAsync('crew.row.lead');
    expect(view.findHostByTestId('crew.row.lead.automations')?.children).toEqual(['1']);
    await view.pressByTestIdAsync('crew.row.review');
    expect(view.findByTestId('crew.row.review.automations')).toBeNull();
});

it('creates once and retains an unacknowledged edit on the row when the stored revision changes', async () => {
    const rev = { headerVersion: 1, bodyVersion: 1 };
    const refusal = { ok: false as const, error: 'version_mismatch', errorCode: 'version_mismatch' };
    const api = {
        create: vi.fn(async () => ({ ok: true as const, value: { crewId: 'release', revision: rev } })),
        update: vi.fn(async () => refusal),
        remove: vi.fn(async () => ({ ok: true as const, value: { deleted: true as const } })),
        get: vi.fn(),
    };
    const view = await renderScreen(<CrewEditor api={api} initial={{
        crew: { name: '', members: [], lead: { rowId: 'lead', as: 'session', label: 'Coordinator', job: '' } },
        saved: null,
    }} onCreated={() => {}} onClose={() => {}} roleEntries={[]} rolesStatus="ready" depthLimit={4} />);
    const type = async (id: string, value: string) => {
        await act(async () => view.findByTestId(id)?.props.onChangeText(value));
    };
    const leave = async (id: string) => {
        await act(async () => view.findByTestId(id)?.props.onBlur?.());
    };

    await type('crew.name', 'Release');
    await leave('crew.name');
    expect(api.create).not.toHaveBeenCalled();
    await view.pressByTestIdAsync('crew.create');
    expect(api.create).toHaveBeenCalledExactlyOnceWith({ name: 'Release', members: [],
        lead: { rowId: 'lead', as: 'session', label: 'Coordinator', job: '' } });
    expect(api.update).not.toHaveBeenCalled();

    await view.pressByTestIdAsync('crew.row.lead');
    await type('crew.row.lead.job', 'Cut the release');
    expect(api.update).not.toHaveBeenCalled();
    await leave('crew.row.lead.job');
    expect(api.update).toHaveBeenCalledExactlyOnceWith('release', rev, {
        name: 'Release', members: [],
        lead: { rowId: 'lead', as: 'session', label: 'Coordinator', job: 'Cut the release' },
    });
    expect(view.findByTestId('crew.row.lead.job')?.props.value).toBe('Cut the release');
    expect(view.findByTestId('crew.row.lead.failure')).toBeTruthy();
});

it('opens a newly created Team Crew with the name and access Home reports', async () => {
    const crew = { name: 'Release', members: [] };
    const owner = { kind: 'team' as const, teamId: 'release-team' };
    const saved = { crewId: 'release', revision: { headerVersion: 1, bodyVersion: 1 } };
    const api = {
        create: vi.fn(async () => ({ ok: true as const, value: saved })),
        get: vi.fn(async () => ({ ok: true as const, value: { ...saved, crew, owner, ownerDisplayName: 'Release Team', access: 'view' as const } })),
        update: vi.fn(),
        remove: vi.fn(),
    };
    const created = vi.fn();
    const editor = await renderHook(() => useCrewEditor({ crew, saved: null }, api, created, vi.fn()));

    await act(async () => { await editor.getCurrent().create(owner); });
    expect(editor.getCurrent().current.saved).toMatchObject({ ...saved, owner, ownerDisplayName: 'Release Team', access: 'view' });
    expect(created).toHaveBeenCalledExactlyOnceWith(saved.crewId);
});

it('commits a keyboard move once and blocks a branch that would exceed the work-depth limit', async () => {
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const nextRevision = { headerVersion: 2, bodyVersion: 2 };
    const api = {
        create: vi.fn(),
        update: vi.fn(async () => ({ ok: true as const, value: { crewId: 'release', revision: nextRevision } })),
        remove: vi.fn(),
        get: vi.fn(),
    };
    const session = { rowId: 'builder', as: 'session' as const, label: 'Builder', job: '' };
    const child = { rowId: 'check', as: 'subagent' as const, label: 'Check', job: '' };
    const other = { rowId: 'review', as: 'session' as const, label: 'Review', job: '' };
    const view = await renderScreen(<CrewEditor api={api} initial={{
        crew: { name: 'Release', members: [session, child, other] },
        saved: { crewId: 'release', revision, access: 'owner' },
    }} onCreated={() => {}} onClose={() => {}} roleEntries={[]} rolesStatus="ready" depthLimit={2} />);
    async function key(rowId: string, value: string) {
        await act(async () => {
            const grip = view.root.findAll(node => node.props.testID === `crew.row.${rowId}.grip` && typeof node.props.onKeyDown === 'function')[0];
            if (!grip) throw new Error(`Missing keyboard grip for ${rowId}`);
            grip.props.onKeyDown({ key: value, preventDefault() {}, stopPropagation() {} });
        });
    }

    await key('check', ' ');
    await key('check', 'ArrowRight');
    expect(api.update).not.toHaveBeenCalled();
    await key('check', ' ');
    expect(api.update).toHaveBeenCalledExactlyOnceWith('release', revision, {
        name: 'Release', members: [session, { ...child, parentRowId: session.rowId }, other],
    });

    await key('builder', ' ');
    await key('builder', 'ArrowDown');
    await key('builder', 'ArrowRight');
    await key('builder', ' ');
    expect(api.update).toHaveBeenCalledTimes(1);
    expect(view.findByTestId('crew.move.failure')).toBeTruthy();
});
