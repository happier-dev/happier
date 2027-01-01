import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { WorkflowDefinitionV1Schema, type WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';

installSettingsViewCommonModuleMocks({ storage: 'real' });
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const { getStorage } = await import('@/sync/domains/state/storageStore');
const { retainAccountSettingsRawSnapshot } = await import('@/sync/engine/settings/accountSettingsRawSnapshot');
const { WorkflowStepPlaceContext } = await import('./WorkflowProjectTargetControl');
const { useStepWorkSettings, useWorkflowOwnWorkSettings, useWorkflowStepTarget, useWorkflowWorkSettings } = await import('./useWorkflowWorkSettings');

const id = 'coordinationHelperQuietReport';
const collectId = 'sessionMessageCollect';
const quiet = (afterMinutes: number | null) => ({ [id]: { afterMinutes } });
const step = (settings?: ReturnType<typeof quiet>): WorkflowStep => ({
    kind: 'step', id: 'analyze', document: { text: 'Look', references: [], attachments: [] }, input: [], result: { kind: 'text' },
    ...(settings ? { execution: { settings } } : {}),
});
const facts = { profiles: [{ id: 'review', label: 'Review', settings: quiet(5) }, { id: 'plain', label: 'Plain' }] };

beforeEach(async () => { standardCleanup(); await homes.reset(); });
afterEach(() => standardCleanup());

/** A Home where this person says 10 minutes and the Project's Source says 20. */
async function openHome(projectSays: number | null = 20) {
    const serverId = await homes.addHome({ name: 'Studio', serverUrl: 'https://studio.example', accountId: 'nora' });
    const scope = { serverId, accountId: 'nora' };
    homes.answer(serverId, '/v1/home/governance/get', { body: { homeDefaults: null } });
    // This person chose nothing for the Project. A Home says so; an unanswered read counts as a place that can't be read.
    homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, { body: { status: 'absent' } });
    homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: {
        ok: true, canManage: true, canManageSessionDefaults: true,
        source: { id: 'source-app', revision: 1, name: 'App', owner: { kind: 'account', accountId: 'nora' }, audience: [], createdByAccountId: 'nora' },
        sessionDefaults: { revision: 1, defaults: projectSays === null ? {} : { settings: quiet(projectSays) } },
    } });
    await act(async () => {
        retainAccountSettingsRawSnapshot(scope, 1, quiet(10));
        getStorage().setState({ profileScope: scope });
        applyProjectAccountRowsFixture(getStorage(), { workspaceRefs: [{ id: 'app', serverId, machineId: 'laptop', rootPath: '/work/app',
            source: { sourceId: 'source-app' } } as never] });
    });
    return scope;
}

it('says the Project’s value for work in its folder and yours elsewhere, with one read for the whole editor', async () => {
    const scope = await openHome();
    const targets = { app: { machineId: 'laptop', directory: '/work/app' }, notes: { machineId: 'laptop', directory: '/work/notes' }, none: null };
    let target: keyof typeof targets = 'app';
    const hook = await renderHook(() => useWorkflowWorkSettings(targets[target], scope));
    const steps = (reading: ReturnType<typeof useWorkflowWorkSettings>) => renderHook(() => [
        useStepWorkSettings({ step: step(), workflowSettings: undefined, effective: {}, facts, target: 'session' }).decide(id),
        useStepWorkSettings({ step: step(), workflowSettings: quiet(30), effective: {}, facts, target: 'session' }).decide(id),
        useStepWorkSettings({ step: step(quiet(null)), workflowSettings: quiet(30), effective: {}, facts, target: 'session' }).decide(id),
        useStepWorkSettings({ step: step(), workflowSettings: undefined, effective: { profileId: 'review' }, facts, target: 'session' }).decide(id),
        useStepWorkSettings({ step: step(), workflowSettings: undefined, effective: { profileId: 'somebody-elses' }, facts, target: 'session' }).decide(id),
        useStepWorkSettings({ step: step(), workflowSettings: quiet(30), facts, target: 'session',
            effective: { conversation: { kind: 'from_step', producer: { blockId: 'other', scope: { kind: 'same_scope' } } } } as never }).decide(id),
    ], { wrapper: ({ children }: React.PropsWithChildren) => <WorkflowStepPlaceContext.Provider value={{ target: null, machineName: null, workSettings: reading }}>
        {children}</WorkflowStepPlaceContext.Provider> });
    try {
        await waitForHomeGovernance(() => expect(hook.getCurrent()).not.toBeNull());
        const known = (afterMinutes: number | null, source: string) => ({ state: 'known', value: { afterMinutes }, source });
        const inApp = await steps(hook.getCurrent());
        expect(inApp.getCurrent()).toEqual([known(20, 'project'), known(30, 'workflow'), known(null, 'step'), known(5, 'preset'),
            // A preset this catalog doesn't hold may say something, and a step that goes on with a conversation has what that one started with.
            { state: 'unknown' }, { state: 'unknown' }]);
        expect(homes.requests.filter(request => request.path.split('?')[0] === '/v1/projects/sources/source-app')).toHaveLength(1);
        await inApp.unmount();

        target = 'notes';
        await hook.rerender();
        await waitForHomeGovernance(() => expect(hook.getCurrent()?.context.memberDefaults).toBeDefined());
        const elsewhere = await steps(hook.getCurrent());
        expect(elsewhere.getCurrent()[0]).toEqual(known(10, 'member'));
        await elsewhere.unmount();

        // Without a folder the Project isn't known, so no number is claimed; the workflow's own still counts.
        target = 'none';
        await hook.rerender();
        expect(hook.getCurrent()).toBeNull();
        const nowhere = await steps(null);
        expect(nowhere.getCurrent().slice(0, 2)).toEqual([{ state: 'unknown' }, known(30, 'workflow')]);
        await nowhere.unmount();
    } finally { await hook.unmount(); }
});

it('reads each setting on its own: one from the workflow, the other from what ships', async () => {
    const reading = { context: {}, names: {} } as never;
    const hook = await renderHook(() => useStepWorkSettings({ step: step(), workflowSettings: quiet(30), effective: {}, facts, target: 'session' }).decide, {
        wrapper: ({ children }: React.PropsWithChildren) => <WorkflowStepPlaceContext.Provider value={{ target: null, machineName: null, workSettings: reading }}>
            {children}</WorkflowStepPlaceContext.Provider> });
    expect(hook.getCurrent()(id)).toEqual({ state: 'known', value: { afterMinutes: 30 }, source: 'workflow' });
    expect(hook.getCurrent()(collectId)).toEqual({ state: 'known', value: { afterMinutes: 2 }, source: 'default' });
    await hook.unmount();
});

it('offers a background step only what has an effect without a Session', async () => {
    const roles = [{ roleId: 'builder', runsAs: { kind: 'background_run' as const, intent: 'delegate' as const } }];
    const role = (roleId: string, workflowRoles?: typeof roles) => ({ roleId, workflowRoles });
    const targets = await renderHook(() => [
        useWorkflowStepTarget(null, undefined), useWorkflowStepTarget(null, 'detached_run'), useWorkflowStepTarget('session', 'detached_run'),
        useWorkflowStepTarget(role('reviewer'), 'session'), useWorkflowStepTarget(role('builder'), 'detached_run'),
        useWorkflowStepTarget(role('builder', roles), 'session'), useWorkflowStepTarget(role('gone'), 'detached_run'),
    ]);
    expect(targets.getCurrent()).toEqual(['session', 'detached_run', 'session', 'detached_run', 'session', 'detached_run', 'detached_run']);
    await targets.unmount();
    const offered = await renderHook(() => (['session', 'detached_run'] as const).map(target =>
        useStepWorkSettings({ step: step(), workflowSettings: undefined, effective: {}, facts, target }).ids));
    expect(offered.getCurrent()).toEqual([[id, collectId, 'usageLimitRecoveryPreference', 'coordinationWorkAtOnce', 'coordinationBigWork', 'coordinationSaveAsTasks'],
        // A background run waits at its account's limit as the step says.
        [id, 'usageLimitRecoveryPreference']]);
    const noInput = await renderHook(() => useStepWorkSettings({
        step: { ...step(), inputMode: 'none' }, workflowSettings: undefined, effective: {}, facts, target: 'session',
    }).ids);
    expect(noInput.getCurrent()).toEqual([id, collectId, 'usageLimitRecoveryPreference', 'coordinationWorkAtOnce']);
    await noInput.unmount();
    await offered.unmount();
});

it('names the Group whose choice returns, for the setting it chose', async () => {
    const reading = { context: {}, names: { teamName: 'Studio' }, groupNames: { [collectId]: 'Glazing' } };
    const hook = await renderHook(() => useWorkflowOwnWorkSettings({ reading, defaults: {}, facts }));
    expect(hook.getCurrent()(collectId).names).toMatchObject({ teamName: 'Studio', groupName: 'Glazing' });
    expect(hook.getCurrent()(id).names.groupName).toBeUndefined();
    await hook.unmount();
});

it('names what the workflow would go back to', async () => {
    const hook = await renderHook(() => useWorkflowOwnWorkSettings({ reading: { context: {}, names: {} } as never,
        defaults: { settings: quiet(15), profileId: 'review' }, facts })(id));
    expect(hook.getCurrent()).toMatchObject({ decision: { value: { afterMinutes: 15 }, source: 'workflow' },
        next: { value: { afterMinutes: 5 }, source: 'preset' }, names: { presetName: 'Review' } });
    await hook.unmount();
});

it('previews the admitted job settings and ordinary Session settings from the same Workflow', async () => {
    const presets = [
        { id: 'job', settings: { ...quiet(5), coordinationBigWork: 'show_plan_first', coordinationSaveAsTasks: 'when_it_helps' } },
        { id: 'step', settings: { ...quiet(10), coordinationBigWork: 'start_right_away', coordinationSaveAsTasks: 'always' } },
    ].map(({ id, settings }) => LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id, name: id, settings,
        extraEnvironmentVariables: [], defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {},
        compatibilityByTargetKey: {}, createdAt: 1, updatedAt: 1 }));
    const address = { serverId: 'home', sessionId: 'existing' };
    const context = { projectDefaults: { settings: {
        coordinationBigWork: 'start_right_away', coordinationSaveAsTasks: 'always',
    } } } as const;

    for (const withAuthoredChoices of [false, true]) {
        const definition = WorkflowDefinitionV1Schema.parse({
            version: 1, defaults: {
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                profileId: 'job',
                ...(withAuthoredChoices ? { settings: { coordinationSaveAsTasks: 'only_when_i_ask' } } : {}),
            },
            inputs: [{ name: 'session', valueType: 'json', required: true, inputType: { hostType: 'session' } }],
            blocks: [
                { ...step(), id: 'fresh', execution: { profileId: 'step' } },
                { ...step(), id: 'continues', execution: { profileId: 'step', conversation: { kind: 'input', name: 'session' } } },
                { ...step(), id: 'overrides', execution: { profileId: 'step',
                    ...(withAuthoredChoices ? { settings: { coordinationSaveAsTasks: 'always' } } : {}),
                } },
            ],
        });
        const admitted = await materializeWorkflowAcceptedSnapshotV1({
            definition, admission: { kind: 'user' },
            context: { source: { kind: 'inline' }, inputs: { session: address }, machineId: 'machine', executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId: 'machine', directory: '/project', checkoutRootPath: '/project' } },
                origin: { kind: 'direct', originSessionId: address.sessionId }, authorization: { principal: { kind: 'host' } } },
            effects: { resolveTargetAvailability: async () => true, resolveSessionTarget: async () => ({ address, machineId: 'machine' }),
                readLaunchProfile: async id => presets.find(preset => preset.id === id) ?? null,
                readScheduledRoleManagedDefaults: async () => context },
        });
        if (!admitted.ok) throw new Error(JSON.stringify(admitted.error));
        const authoringFacts = { profiles: presets.map(({ id, name, settings }) => ({ id, label: name, settings })) };
        const steps = definition.blocks.filter((block): block is WorkflowStep => block.kind === 'step');
        const preview = await renderHook(() => steps.map(block => {
            const input = {
                step: block, workflowSettings: definition.defaults.settings, workflowProfileId: definition.defaults.profileId,
                effective: { ...definition.defaults, ...block.execution }, facts: authoringFacts, target: 'session' as const,
            };
            const { decide } = useStepWorkSettings(input);
            return { bigWork: decide('coordinationBigWork'), saveAsTasks: decide('coordinationSaveAsTasks'), quiet: decide(id) };
        }), { wrapper: ({ children }: React.PropsWithChildren) => <WorkflowStepPlaceContext.Provider
            value={{ target: null, machineName: null, workSettings: { context, names: {} } }}>{children}</WorkflowStepPlaceContext.Provider> });
        try {
            const actual = preview.getCurrent();
            expect(actual.map(({ bigWork }) => bigWork)).toEqual(steps.map(() =>
                ({ state: 'known', value: 'show_plan_first', source: 'preset' })));
            const jobSaveAsTasks = withAuthoredChoices
                ? { state: 'known', value: 'only_when_i_ask', source: 'workflow' }
                : { state: 'known', value: 'when_it_helps', source: 'preset' };
            expect(actual.map(({ saveAsTasks }) => saveAsTasks)).toEqual([
                jobSaveAsTasks, jobSaveAsTasks,
                withAuthoredChoices ? { state: 'known', value: 'always', source: 'step' } : jobSaveAsTasks,
            ]);
            for (const [index, { selection }] of admitted.snapshot.materializedLeaves.entries()) {
                const accepted = selection.workStartPreferencesV1;
                expect(actual[index].bigWork).toEqual({ state: 'known', value: accepted?.bigWork, source: accepted?.bigWorkSource });
                expect(actual[index].saveAsTasks).toEqual({ state: 'known', value: accepted?.saveAsTasks, source: accepted?.saveAsTasksSource });
            }
            expect(actual[0].quiet).toEqual({ state: 'known', value: { afterMinutes: 10 }, source: 'preset' });
            expect(admitted.snapshot.materializedLeaves[0].selection.helperQuietReport)
                .toMatchObject({ value: { afterMinutes: 10 }, source: 'preset' });
            expect(actual[1].quiet).toEqual({ state: 'unknown' });
        } finally {
            await preview.unmount();
        }
    }
});
