import { afterEach, expect, it, vi } from 'vitest';

import { buildAskMeApprovalProfileIdV1 } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { PermissionMode } from '@/sync/domains/permissions/permissionTypes';

import { useSessionApprovalInvolvement } from './useSessionApprovalInvolvement';

afterEach(() => { standardCleanup(); });

type Params = Parameters<typeof useSessionApprovalInvolvement>[0];

const setUp = async (overrides: Partial<Params> = {}, answers: Record<string, unknown> = {}) => {
    const calls: { actionId: string; input: unknown }[] = [];
    const onFailure = vi.fn();
    const execute = (async (actionId: string, input: unknown) => {
        calls.push({ actionId, input });
        return answers[actionId] ?? { ok: true, result: {} };
    }) as unknown as Params['execute'];
    const metadata = { path: '/tmp', host: 'mac', permissionMode: 'default' } as unknown as Params['metadata'];
    const hook = await renderHook(() => useSessionApprovalInvolvement({
        offered: true, session: createSessionFixture({ id: 's1', metadataVersion: 7 }), serverId: 'home', metadata,
        permissionMode: 'default' as PermissionMode, execute, onFailure, ...overrides,
    }));
    return { hook, calls, onFailure };
};

it('saves the level first and then stages the Agent’s mode for the next message', async () => {
    const { hook, calls, onFailure } = await setUp();
    expect(hook.getCurrent()).toMatchObject({ value: 'imp', notes: [] });
    await act(async () => { hook.getCurrent()?.onChange('own'); });
    expect(calls.map(call => call.actionId)).toEqual(['session.approval_profile.set', 'session.permission_mode.set']);
    expect(calls[0]?.input).toEqual({ sessionId: 's1', serverId: 'home', expectedMetadataRevision: 7, approvalInvolvement: 'own' });
    expect(calls[1]?.input).toMatchObject({ applyTiming: 'next_prompt', permissionMode: 'safe-yolo' });
    expect(onFailure).not.toHaveBeenCalled();
});

it('leaves the Agent’s mode alone when the level isn’t saved, and says so', async () => {
    const { hook, calls, onFailure } = await setUp({}, { 'session.approval_profile.set': { ok: false, errorCode: 'conflict', error: 'conflict' } });
    await act(async () => { hook.getCurrent()?.onChange('own'); });
    expect(calls).toHaveLength(1);
    expect(onFailure).toHaveBeenCalledTimes(1);
});

it('says a failed mode and keeps the saved level', async () => {
    const { hook, calls, onFailure } = await setUp({}, { 'session.permission_mode.set': { ok: false, errorCode: 'failed', error: 'failed' } });
    await act(async () => { hook.getCurrent()?.onChange('own'); });
    expect(calls).toHaveLength(2);
    expect(onFailure).toHaveBeenCalledTimes(1);
});

const withProfile = (approvalProfileId: string, derived = false) =>
    ({ path: '/tmp', host: 'mac', approvalProfileId, approvalProfileTeamOrGroupDerived: derived }) as unknown as Params['metadata'];

it('shows the level the next message counts with, also before its mode has reached the Agent', async () => {
    const { hook } = await setUp({ permissionMode: 'safe-yolo' });
    expect(hook.getCurrent()).toMatchObject({ value: 'own' });
});

it('uses a chosen level instead of a profile somebody put on this Session, and keeps a Team’s', async () => {
    const mine = await setUp({ metadata: withProfile('careful') });
    expect(mine.hook.getCurrent()).toMatchObject({ value: 'own_rules', notes: [expect.any(String)] });
    await act(async () => { mine.hook.getCurrent()?.onChange('imp'); });
    expect(mine.calls[0]?.input).toMatchObject({ approvalInvolvement: 'imp', approvalProfileId: null });

    const team = await setUp({ metadata: withProfile('team-policy', true) });
    expect(team.hook.getCurrent()).toMatchObject({ value: 'imp' });
    await act(async () => { team.hook.getCurrent()?.onChange('ask'); });
    expect(team.calls[0]?.input).not.toHaveProperty('approvalProfileId');

    // Under Ask me the profile below isn't shown, so taking Ask me off must not drop it unseen.
    const onTop = await setUp({ metadata: withProfile(buildAskMeApprovalProfileIdV1('careful')) });
    expect(onTop.hook.getCurrent()).toMatchObject({ value: 'ask' });
    await act(async () => { onTop.hook.getCurrent()?.onChange('imp'); });
    expect(onTop.calls[0]?.input).not.toHaveProperty('approvalProfileId');
});

it('has no control for a guest', async () => {
    const guest = await setUp({ offered: false });
    expect(guest.hook.getCurrent()).toBeUndefined();
});
