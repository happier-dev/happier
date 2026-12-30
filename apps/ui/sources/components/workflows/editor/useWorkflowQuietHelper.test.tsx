import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import type { WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';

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
const { useStepQuietHelper, useWorkflowQuietHelper, useWorkflowWorkSettings } = await import('./useWorkflowQuietHelper');

const quiet = (afterMinutes: number | null) => ({ coordinationHelperQuietReport: { afterMinutes } });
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
        useStepQuietHelper({ step: step(), workflowSettings: undefined, effective: {}, facts }),
        useStepQuietHelper({ step: step(), workflowSettings: quiet(30), effective: {}, facts }),
        useStepQuietHelper({ step: step(quiet(null)), workflowSettings: quiet(30), effective: {}, facts }),
        useStepQuietHelper({ step: step(), workflowSettings: undefined, effective: { profileId: 'review' }, facts }),
        useStepQuietHelper({ step: step(), workflowSettings: undefined, effective: { profileId: 'somebody-elses' }, facts }),
        useStepQuietHelper({ step: step(), workflowSettings: quiet(30), facts,
            effective: { conversation: { kind: 'from_step', producer: { blockId: 'other', scope: { kind: 'same_scope' } } } } as never }),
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

it('names what the workflow would go back to', async () => {
    const hook = await renderHook(() => useWorkflowQuietHelper({ reading: { context: {}, names: {} } as never,
        defaults: { settings: quiet(15), profileId: 'review' }, facts }));
    expect(hook.getCurrent()).toMatchObject({ decision: { value: { afterMinutes: 15 }, source: 'workflow' },
        next: { value: { afterMinutes: 5 }, source: 'preset' }, names: { presetName: 'Review' } });
    await hook.unmount();
});
