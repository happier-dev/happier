import { useLayoutEffect } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { CREW_GET_ACTION_ID_V1, CREW_LIST_ACTION_ID_V1, CREW_UPDATE_ACTION_ID_V1, CrewActionInputSchemasV1 } from '@happier-dev/protocol/sessions';
import { act, createDeferred, renderHook, standardCleanup } from '@/dev/testkit';

import { createCrewEditorActions } from './crewEditorActions';
import { useCrewCollection, useCrewDetail } from './useCrewCollection';
import { useCrewEditor } from './useCrewEditor';
import { CREW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

afterEach(standardCleanup);

it('withdraws a previous Home immediately and ignores its page even when both Homes have the same cursor and Crew id', async () => {
    const crewId = 'delivery';
    const cursor = 'same-cursor';
    const previousPage = createDeferred<ActionExecuteResult>();
    const currentHome = createDeferred<void>();
    const item = (name: string) => ({ crewId, name, startable: false, marks: [], access: 'owner' });
    const firstPage = (name: string): ActionExecuteResult => ({
        ok: true, result: { items: [item(name)], nextCursor: cursor },
    });
    const detail = (name: string): ActionExecuteResult => ({
        ok: true, result: { crewId, access: 'owner', crew: { name, members: [] }, revision: { headerVersion: 1, bodyVersion: 1 } },
    });
    // These are replies from two separately qualified Action transports.
    const previous = createCrewEditorActions(async (action, input) => {
        if (action === CREW_GET_ACTION_ID_V1) return detail('Previous Crew');
        if (action === CREW_LIST_ACTION_ID_V1) return CrewActionInputSchemasV1[CREW_LIST_ACTION_ID_V1].parse(input).cursor !== undefined
            ? previousPage.promise : firstPage('Previous Crew');
        throw new Error('Unexpected Action');
    });
    const current = createCrewEditorActions(async action => {
        await currentHome.promise;
        if (action === CREW_GET_ACTION_ID_V1) return detail('Current Crew');
        if (action === CREW_LIST_ACTION_ID_V1) return firstPage('Current Crew');
        throw new Error('Unexpected Action');
    });

    const currentHomePaints: Array<{ names: string[]; detail: string | null }> = [];
    const hook = await renderHook(api => {
        const collection = useCrewCollection(api, true);
        const { result } = useCrewDetail(api, crewId, true);
        useLayoutEffect(() => {
            if (api === current) currentHomePaints.push({
                names: collection.items.map(item => item.name),
                detail: result?.ok ? result.value.crew.name : null,
            });
        });
        return { collection, result };
    }, { initialProps: previous });
    expect(hook.getCurrent().result).toMatchObject({ ok: true, value: { crew: { name: 'Previous Crew' } } });

    let more: Promise<void> | undefined;
    await act(async () => { more = hook.getCurrent().collection.more(); });
    await hook.rerender(current);
    expect(currentHomePaints.length).toBeGreaterThan(0);
    for (const paint of currentHomePaints) expect(paint).toEqual({ names: [], detail: null });

    await act(async () => currentHome.resolve());
    expect(hook.getCurrent().collection.items.map(item => item.name)).toEqual(['Current Crew']);
    expect(hook.getCurrent().result).toMatchObject({ ok: true, value: { crew: { name: 'Current Crew' } } });
    await act(async () => {
        previousPage.resolve({ ok: true, result: { items: [{ ...item('Late previous Crew'), crewId: 'previous-page' }] } });
        await more;
    });
    expect(hook.getCurrent().collection.items.map(item => item.name)).toEqual(['Current Crew']);
});

it('keeps the Crews on screen when reading them again fails, and shows the failure when nothing was read yet', async () => {
    let reachable = false;
    const api = createCrewEditorActions(async () => reachable
        ? { ok: true, result: { items: [{ crewId: 'delivery', name: 'Delivery', startable: false, marks: [], access: 'owner' }] } }
        : { ok: false, errorCode: 'action_failed', error: 'Home did not answer' });
    const hook = await renderHook(() => useCrewCollection(api, true));
    expect(hook.getCurrent()).toMatchObject({ items: [], pending: false, failure: { errorCode: 'action_failed' } });

    reachable = true;
    await act(async () => hook.getCurrent().refresh());
    expect(hook.getCurrent()).toMatchObject({ items: [{ name: 'Delivery' }], pending: false });
    expect(hook.getCurrent().failure).toBeUndefined();

    reachable = false;
    await act(async () => hook.getCurrent().refresh());
    expect(hook.getCurrent()).toMatchObject({ items: [{ name: 'Delivery' }], pending: false });
    expect(hook.getCurrent().failure).toBeUndefined();
});

it('adopts a Crew revision delivered from its Home before saving another edit', async () => {
    const crewId = 'delivery';
    const binding = { scope: { serverId: 'crew-detail-home', accountId: 'owner' }, isCurrent: () => true };
    let revision = { headerVersion: 1, bodyVersion: 1 };
    let name = 'Original';
    const api = createCrewEditorActions(async (action, input) => {
        if (action === CREW_GET_ACTION_ID_V1) {
            return { ok: true, result: { crewId, access: 'owner', crew: { name, members: [] }, revision } };
        }
        if (action === CREW_UPDATE_ACTION_ID_V1) {
            const update = CrewActionInputSchemasV1[CREW_UPDATE_ACTION_ID_V1].parse(input);
            if (update.expectedRevision.bodyVersion !== revision.bodyVersion) {
                return { ok: false, errorCode: 'version_mismatch', error: 'Crew revision changed' };
            }
            name = update.crew.name;
            revision = { headerVersion: 3, bodyVersion: 3 };
            return { ok: true, result: { crewId, revision } };
        }
        throw new Error('Unexpected Action');
    });
    const detailHook = await renderHook(() => useCrewDetail(api, crewId, true, binding));
    const first = detailHook.getCurrent().result;
    if (!first?.ok) throw new Error('Crew did not load');
    const editor = await renderHook(() => {
        const result = detailHook.getCurrent().result;
        const value = result?.ok ? result.value : first.value;
        return useCrewEditor({ crew: value.crew, saved: value }, api, () => {}, () => {});
    });
    expect(editor.getCurrent().current.crew.name).toBe('Original');

    name = 'Changed elsewhere';
    revision = { headerVersion: 2, bodyVersion: 2 };
    await act(async () => publishHomeAccountChange(binding.scope.serverId, [crewId], {
        source: 'snapshot', changeKinds: ['artifact'], artifactKinds: [CREW_ARTIFACT_KIND_V1],
    }));
    await editor.rerender();
    expect(editor.getCurrent().current.crew.name).toBe('Changed elsewhere');

    await act(async () => {
        expect(await editor.getCurrent().commit('identity', crew => ({ ...crew, name: 'Saved here' }))).toBeNull();
    });
    expect({ name, revision }).toEqual({ name: 'Saved here', revision: { headerVersion: 3, bodyVersion: 3 } });
});
