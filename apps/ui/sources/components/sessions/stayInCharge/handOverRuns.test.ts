import { afterEach, expect, it, vi } from 'vitest';

import { createSessionFixture } from '@/dev/testkit';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getStorage } from '@/sync/domains/state/storage';

import { describeHandOverRuns, moveHandOverRun, type HandOverRun, type RunHandOver } from './handOverRuns';

const boundary = vi.hoisted(() => ({ read: vi.fn(), send: vi.fn() }));
// The calls that leave for the Home and the Run's computer.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorActionExecute: () => Object.assign(boundary.read, { confirmed: boundary.send }) }));

const run = (key: string, over: Partial<HandOverRun> = {}): HandOverRun => ({ key, title: key, runId: key, kind: 'execution', recipientSessionId: 'lead', reachable: true, ...over });
const runs = [run('catalogue', { kind: 'workflow' }), run('review'), run('prices'), run('stock', { reachable: false, machineName: 'Shop' })];
const describeRuns = (moves: Readonly<Record<string, RunHandOver>>, onTryAgain = vi.fn()) =>
    describeHandOverRuns({ runs, stays: new Set(['prices']), readMove: key => moves[key], onTryAgain, serverId: 'home' });

const kept = getStorage().getState().sessions;
afterEach(() => { getStorage().setState({ sessions: kept }); });

it('names every Run once, and keeps those whose computer is off apart', () => {
    const cards = describeRuns({});
    expect(cards.map(card => [card.state, card.fixed ?? false, card.helpers?.map(({ key, stays }) => [key, stays])])).toEqual([
        ['here', false, [['catalogue', false], ['review', false], ['prices', true]]],
        ['here', true, [['stock', true]]],
    ]);
    for (const card of cards) expect(card.helpers?.map(({ title }) => title)).not.toContain(card.title);
    // Whoever is left here isn't counted among those that go.
    expect(cards.map(card => card.title)).toEqual(['2 runs', '1 run']);
});

it('puts Runs that fare alike together and tries each again from its own answer', () => {
    const away = (recipientSessionId: string): RunHandOver => ({ state: 'failed', failure: { ok: false, errorCode: 'target_unavailable', error: 'x' }, retry: { recipientSessionId } });
    const onTryAgain = vi.fn();
    const moves = { catalogue: away('lead'), review: away('other'), prices: { state: 'over' } } as const;
    const cards = describeRuns(moves, onTryAgain);
    expect(cards.map(card => [card.state, card.helpers?.map(({ key }) => key)])).toEqual([['failed', ['catalogue', 'review']], ['over', ['prices']], ['here', ['stock']]]);
    cards[0]!.onTryAgain?.();
    expect(onTryAgain.mock.calls).toEqual([[runs[0], moves.catalogue], [runs[1], moves.review]]);
});

it('lets a refused Run be tried again, and keeps the refusal while the Run cannot be read', async () => {
    const lifetime = { scope: { serverId: 'home', accountId: 'me' }, isCurrent: () => true } as ServerAccountScopeLifetime;
    const move = (previous?: Extract<RunHandOver, { failure: unknown }>) => moveHandOverRun({ run: run('catalogue', { kind: 'workflow' }), from: 'lead', to: 'next', lifetime, previous });
    const refusal = { ok: false, errorCode: 'action_not_admitted', error: 'x' };
    boundary.send.mockResolvedValueOnce(refusal);
    const refused = await move();
    if (!('failure' in refused)) throw new Error('Expected a refusal');
    expect(describeRuns({ catalogue: refused })[0]).toMatchObject({ state: 'failed', onTryAgain: expect.any(Function) });
    boundary.read.mockResolvedValueOnce({ ok: false, errorCode: 'server_unreachable', error: 'x' });
    expect(await move(refused)).toMatchObject({ state: 'failed', failure: refusal });
    expect(boundary.send).toHaveBeenCalledOnce();
});

it('says who has a Run that somebody moved meanwhile', () => {
    getStorage().setState({ sessions: { postage: createSessionFixture({ id: 'postage', serverId: 'home', metadata: { path: '/shop', host: 'studio', summary: { text: 'Postage', updatedAt: 1 } } }) } });
    const cards = describeRuns({ review: { state: 'failed', failure: { ok: false, errorCode: 'currentness_conflict', error: 'x' }, retry: { recipientSessionId: 'postage' } } });
    expect(cards.find(card => card.state === 'failed')?.line).toContain('Postage');
});
