import { expect, it, vi } from 'vitest';

import { createPricingWork } from '../../testkit/pricingWork.js';
import { createDesignBuiltSource, designBuiltActions, type DesignBuiltThread, type SavedDesignBuild } from './designBuiltSource.js';

const work = createPricingWork();
const frameId = Object.keys(work.frames)[0]!;
const saved: SavedDesignBuild = {
    author: { kind: 'person', accountId: 'me' }, selection: { kind: 'revision', revision: { bodyVersion: 4 } },
    views: [
        { id: 'a', frameId, viewportId: 'desktop', modeId: 'light', reference: { width: 1440, height: 2000 },
            built: { width: 2880, height: 1800, seen: { x: 0, y: 300, width: 1440, height: 900 }, capture: { kind: 'desktop', targetLabel: 'Shop' } } },
        { id: 'b', frameId: 'gone', viewportId: 'gone', modeId: 'light', built: { width: 390, height: 844 }, missing: { reference: 'The font was missing.' } },
    ],
    observations: [{ id: 'two', number: 2, viewId: 'a', text: 'Second' }, { id: 'one', number: 1, viewId: 'a', text: 'First' }],
};

it('reads a build when it is opened, a picture when it is shown, and forgets a deleted one', async () => {
    const actions = {
        list: vi.fn(async () => [{ number: 3, createdAt: 3, bytes: 30 }, { number: 1, createdAt: 1, bytes: 10 }]),
        read: vi.fn(async () => saved), picture: vi.fn(async () => ({ data: 'AA==', mime: 'image/png' })), delete: vi.fn(async () => {}),
    };
    const stop = new AbortController();
    const source = createDesignBuiltSource({ actions, work: () => work, accountId: 'me', signal: stop.signal, onChange: vi.fn() });
    expect(source.controls()).toBeUndefined();
    await source.refresh();
    expect(actions.read).not.toHaveBeenCalled();

    const opened = await source.controls()!.open(3, stop.signal);
    expect(actions.picture).not.toHaveBeenCalled();
    expect(source.controls()!.versions[0]).toMatchObject({ number: 3, by: { you: true }, designVersion: 4 });
    // The picture starts 300 of the page's pixels down, and has two of its own for each.
    expect(opened.pairs[0]).toMatchObject({ screen: { width: 1440, height: 900 }, built: { top: 600, source: { kind: 'computer', name: 'Shop' } } });
    expect(opened.pairs[1]).toMatchObject({ screen: { width: 390, height: 844 }, missing: { design: 'The font was missing.' }, built: { source: { kind: 'added' } } });
    expect(opened.pairs[1]!.design).toBeUndefined();
    // Only a person adds a picture. An agent that doesn't say where it looked leaves that open.
    actions.read.mockResolvedValue({ ...saved, author: { kind: 'agent', accountId: 'me', sessionId: 'one' } });
    expect((await source.controls()!.open(1, stop.signal)).pairs.map(({ built }) => built?.source)).toEqual([{ kind: 'computer', name: 'Shop' }, undefined]);
    expect(opened.observations.map(({ id }) => id)).toEqual(['one', 'two']);

    expect(await source.controls()!.picture(3, 'a', 'design', stop.signal)).toBe('data:image/png;base64,AA==');
    expect(actions.picture).toHaveBeenCalledExactlyOnceWith(3, 'a', 'reference', stop.signal);

    await source.controls()!.onDelete!(3);
    expect(source.controls()).toMatchObject({ versions: [{ number: 1 }], lastNumber: 3 });
});

it('names unopened versions on demand without replacing or reordering the light list', async () => {
    const claude = { kind: 'agent', accountId: 'me', sessionId: 'claude' } as const;
    const gemini = { kind: 'agent', accountId: 'me', sessionId: 'gemini' } as const;
    const row = (number: number) => ({ number, createdAt: number, bytes: 42 });
    let summaries = [row(2), row(1)];
    const attributed = [{ ...row(1), author: claude }, { ...row(2), author: gemini }];
    const readList = vi.fn(async () => ({ builds: summaries }));
    const execute = vi.fn(async (): Promise<unknown> => ({ builds: attributed }));
    const actions = {
        ...designBuiltActions(execute, { serverId: 'home', artifactId: 'design' }, { mayDelete: false, mayAnswer: false, readList }),
        read: vi.fn(async () => ({ ...saved, author: gemini })),
    };
    const stop = new AbortController();
    const onChange = vi.fn();
    const source = createDesignBuiltSource({
        actions, work: () => work, accountId: 'me', signal: stop.signal, onChange,
        session: { read: async id => ({ agent: id === 'claude' ? 'Claude' : 'Gemini', working: false }), watch() {} },
    });
    const versions = () => source.controls()!.versions;
    const openList = () => source.controls()!.onListOpen?.();
    await source.refresh();
    await source.controls()!.open(2, stop.signal);
    await vi.waitFor(() => expect(versions()).toEqual([{ ...row(2), designVersion: 4, by: { name: 'Gemini' } }, row(1)]));
    expect(execute).not.toHaveBeenCalled();

    const openedTwice = [openList(), openList()];
    await Promise.all(openedTwice);
    await vi.waitFor(() => expect(versions()).toEqual([
        { ...row(2), designVersion: 4, by: { name: 'Gemini' } }, { ...row(1), by: { name: 'Claude' } },
    ]));
    expect(execute).toHaveBeenCalledExactlyOnceWith('built/list',
        { designArtifactRef: { kind: 'artifact', serverId: 'home', artifactId: 'design' } }, { signal: stop.signal });
    expect(actions.read).toHaveBeenCalledExactlyOnceWith(2, stop.signal);
    await openList();
    expect(execute).toHaveBeenCalledOnce();

    summaries = [row(3), ...summaries];
    await source.refresh();
    expect(execute).toHaveBeenCalledOnce();
    const before = versions();
    onChange.mockClear();
    execute.mockRejectedValueOnce(new Error('unavailable'));
    await openList();
    expect(execute).toHaveBeenCalledTimes(2);
    expect(versions()).toBe(before);
    expect(onChange).not.toHaveBeenCalled();

    execute.mockResolvedValueOnce({ builds: [{ ...row(3), author: saved.author, pictureBy: 'person' }, ...attributed] });
    await openList();
    expect(versions()).toEqual([{ ...row(3), added: true, by: { name: '', you: true } }, ...before.slice(1)]);
    expect(execute).toHaveBeenCalledTimes(3);
});

it('shows what was answered, asks again when it looks different, and keeps marks with their picture', async () => {
    const threads: DesignBuiltThread[] = [
        { id: 'seen', number: 3, viewId: 'a', side: 'built', strokes: [[{ x: .2, y: .4 }, { x: .5, y: .3 }]], text: 'Wider', mine: true, cleared: false },
        { id: 'other', number: 1, viewId: 'a', side: 'built', strokes: [[{ x: 0, y: 0 }]], text: 'Older', mine: false, cleared: false },
    ];
    let decisions: NonNullable<SavedDesignBuild['decisions']> = { two: { state: 'to_confirm', fromBuild: 2, note: 'Meant so' } };
    const actions = {
        list: async () => [{ number: 3, createdAt: 3, bytes: 30 }], read: async () => ({ ...saved, decisions }), picture: async () => ({ data: 'AA==', mime: 'image/png' }),
        accept: vi.fn(async (_number: number, id: string, accepted: boolean) => { decisions = accepted ? { ...decisions, [id]: { state: 'accepted', fromBuild: 3 } } : {}; }),
        prepareComment: vi.fn(() => async () => {}),
    };
    const stop = new AbortController();
    const source = createDesignBuiltSource({ actions, work: () => work, threads: () => threads, signal: stop.signal, onChange: vi.fn() });
    await source.refresh();
    const before = source.controls()!;
    const opened = await before.open(3, stop.signal);
    expect(opened.observations.map(({ state, fineBefore }) => [state, fineBefore])).toEqual([['open', undefined], ['open', { number: 2, note: 'Meant so' }]]);
    expect(opened.comments).toEqual([expect.objectContaining({ id: 'seen', viewId: 'a', text: 'Wider', place: expect.objectContaining({ x: .2, y: .3 }) })]);

    await before.onFine!(3, 'one', true);
    // A new `open` is how the page learns that an answer changed.
    expect(source.controls()!.open).not.toBe(before.open);
    expect((await source.controls()!.open(3, stop.signal)).observations[0]).toMatchObject({ id: 'one', state: 'fine' });

    await before.prepareSay!(3, { viewId: 'a', drawing: [[[.1, .2]]], place: { x: .1, y: .2, width: 0, height: 0 }, text: 'Here', to: 'design' })();
    expect(actions.prepareComment).toHaveBeenCalledExactlyOnceWith(3, 'a', [[{ x: .1, y: .2 }]], 'Here');
});

it('carries an answer again when somebody else answered in between, and keeps a comment with the picture it was drawn on', async () => {
    const calls: [string, unknown][] = [];
    let taken = true;
    const posted = vi.fn(async () => {});
    const actions = designBuiltActions(async (id, input) => {
        calls.push([id, input]);
        if (id === 'built/accept' && taken) { taken = false; throw Object.assign(new Error('taken'), { code: 'artifact_design_build_decisions_conflict' }); }
        return {};
    }, { serverId: 'home', artifactId: 'design' }, { mayDelete: false, mayAnswer: true, comment: { revision: () => ({ headerVersion: 1, bodyVersion: 4 }), posted } });
    await actions.accept!(3, 'one', false);
    expect(calls.map(([id]) => id)).toEqual(['built/accept', 'built/accept']);
    expect(calls[1]![1]).toMatchObject({ number: 3, observationId: 'one', accepted: false });
    await actions.prepareComment!(3, 'a', [[{ x: .1, y: .2 }]], 'Here')();
    expect(calls[2]).toEqual(['comments/reply', expect.objectContaining({ build: { number: 3, viewId: 'a', picture: 'built', strokes: [[{ x: .1, y: .2 }]] }, content: { v: 1, parts: [{ t: 'text', text: 'Here' }] } })]);
    expect(posted).toHaveBeenCalledOnce();
    expect(designBuiltActions(async () => ({}), { serverId: 'home', artifactId: 'design' }, { mayDelete: false, mayAnswer: false })).not.toHaveProperty('accept');
});

it('reads a Session that built only once somebody looks, then names it for each one, and keeps where a difference is looked at', async () => {
    const observation = { id: 'tone', number: 1, viewId: 'a', text: 'Darker', at: { x: .4, y: .2 }, look: { x: .1, y: .1, width: .5 }, designLook: { x: 0, y: 0, width: .6 }, also: [{ viewId: 'b', place: { x: 0, y: 0, width: .5, height: .1 } }] };
    const actions = {
        list: async () => [
            { number: 3, createdAt: 3, bytes: 30, author: { kind: 'person' as const, accountId: 'me' }, pictureBy: 'person' as const },
            { number: 2, createdAt: 2, bytes: 20, author: { kind: 'agent' as const, accountId: 'me', sessionId: 's' } },
        ],
        read: async () => ({ ...saved, observations: [observation] }), picture: async () => ({ data: 'AA==', mime: 'image/png' }),
    };
    const stop = new AbortController();
    const readSession = vi.fn(async () => ({ agent: 'Claude', working: false }));
    const source = createDesignBuiltSource({
        actions, work: () => work, accountId: 'me', signal: stop.signal, onChange: vi.fn(),
        session: { read: readSession, watch: () => {} },
    });
    await source.refresh();
    expect(readSession).not.toHaveBeenCalled();
    const { id, at, look, designLook, also } = observation;
    expect((await source.controls()!.open(3, stop.signal)).observations).toMatchObject([{ id, at, look, designLook, also }]);
    await vi.waitFor(() => expect(source.controls()!.versions).toMatchObject([
        { number: 3, added: true }, { number: 2, by: { name: 'Claude' } },
    ]));
});

it('says what is being repaired while its Session works on the newest build, and what went wrong after it', async () => {
    let builds: Record<number, SavedDesignBuild> = {
        2: { ...saved, repairs: [
            { kind: 'repair', sessionId: 'make', at: 5, observationId: 'one' },
            { kind: 'repair', sessionId: 'make', at: 6, rightSinceBuild: 3, drawing: { viewId: 'a', strokes: [[{ x: .8, y: 0 }, { x: .9, y: .1 }]], place: { x: .8, y: 0, width: .1, height: .1 }, words: 'How many are in it?' } },
        ], rightSinceByObservation: { one: 3 } },
        3: { ...saved, author: { kind: 'agent', accountId: 'me', sessionId: 'make' }, repairs: [{ kind: 'repair', sessionId: 'make', at: 7, observationId: 'one' }],
            failedLook: { kind: 'failedLook', sessionId: 'make', at: 8, title: 'The app didn’t start', reason: 'An address is missing.', viewIds: [] } },
    };
    let working = true, changed = () => {};
    const onChange = vi.fn();
    const stop = new AbortController();
    const source = createDesignBuiltSource({
        actions: { list: async () => [3, 2].map((number) => ({ number, createdAt: number, bytes: 1 })), read: async (number) => builds[number]!, picture: async () => ({ data: 'AA==', mime: 'image/png' }) },
        work: () => work, signal: stop.signal, onChange,
        session: { read: async () => ({ agent: 'Claude', working }), watch: (_id, listener) => { changed = listener; }, open: vi.fn() },
    });
    await source.refresh();
    await source.controls()!.open(3, stop.signal);
    await vi.waitFor(() => expect(source.controls()).toMatchObject({ working: { agent: 'Claude' }, versions: [{ by: { name: 'Claude' } }, {}] }));
    const newest = await source.controls()!.open(3, stop.signal);
    expect(newest.observations.map(({ id, state }) => [id, state])).toEqual([['one', 'repairing'], ['two', 'open']]);
    expect(source.controls()!.missed).toBeUndefined();

    const older = await source.controls()!.open(2, stop.signal);
    expect(older.observations.map(({ text, state, rightSince, drawing }) => [text, state, rightSince, drawing?.[0]?.length])).toEqual([
        ['First', 'open', 3, undefined], ['Second', 'open', undefined, undefined], ['How many are in it?', 'open', 3, 2],
    ]);
    expect(older.answersMissing).toBeUndefined();

    // A version whose record can't be read may hold an answer: that is said instead of a bare "open".
    builds[2] = { ...builds[2]!, rightSinceIncomplete: true };
    expect((await source.controls()!.open(2, stop.signal)).answersMissing).toBe(true);

    // Its turn ended without a new build: nothing is at work, and why there is no picture is said.
    working = false;
    const before = source.controls()!.open;
    changed();
    await vi.waitFor(() => expect(source.controls()!.working).toBeUndefined());
    expect(source.controls()!.open).not.toBe(before);
    expect(source.controls()!.missed).toEqual({ title: 'The app didn’t start', reason: 'An address is missing.' });
    expect((await source.controls()!.open(3, stop.signal)).observations[0]).toMatchObject({ id: 'one', state: 'repaired' });
});

it('sends each answer to the Session that built it, and shows it at work at once', async () => {
    const asked: unknown[] = [];
    let builds: Record<number, SavedDesignBuild> = { 3: { ...saved, author: { kind: 'agent', accountId: 'me', sessionId: 'make' },
        failedLook: { kind: 'failedLook', sessionId: 'make', at: 8, title: 'It didn’t start', reason: 'An address is missing.', viewIds: ['b'] } } };
    let working = false, changed = () => {}, designVersion = 4, reached: string | undefined = 'make';
    const open = vi.fn(), accept = vi.fn(async () => {}), changeDesign = vi.fn(async () => {});
    const stop = new AbortController();
    const revision = { headerVersion: 1, bodyVersion: 7 }, nextSelection = { ref: { serverId: 'home', artifactId: 'design' }, revision, frameId: Object.keys(work.frames)[0]!, frameRevision: 2 };
    const source = createDesignBuiltSource({
        actions: { list: async () => [{ number: 3, createdAt: 3, bytes: 1 }], read: async (number) => builds[number]!, picture: async () => ({ data: 'AA==', mime: 'image/png' }), accept,
            findChange: async () => ({ number: 3, observationId: 'one' }),
            ask: async (request) => { asked.push(request); return reached; } },
        work: () => work, designVersion: () => designVersion, pin: async () => nextSelection, changeDesign, signal: stop.signal, onChange: vi.fn(),
        session: { read: async () => ({ agent: 'Claude', working }), watch: (_id, listener) => { changed = listener; }, open },
    });
    const rest = async () => { working = false; changed(); await vi.waitFor(() => expect(source.controls()!.working).toBeUndefined()); };
    await source.refresh();
    await source.controls()!.open(3, stop.signal);
    expect(source.controls()!.audiences).toEqual(['agent']);

    await source.controls()!.onTryAgain!();
    expect(asked.at(-1)).toEqual({ intent: 'try_again', number: 3, viewId: 'b', failedLookAt: 8 });
    expect(source.controls()).toMatchObject({ working: { agent: 'Claude' } });
    expect(source.controls()!.missed).toBeUndefined();
    await rest();
    expect(source.controls()!.missed).toBeDefined();

    await source.controls()!.onRepair!(3, 'one');
    expect(asked.at(-1)).toEqual({ intent: 'repair', number: 3, viewId: 'a', feedback: { kind: 'observation', observationId: 'one' } });
    await rest();
    await source.controls()!.prepareSay!(3, { viewId: 'a', drawing: [[[.1, .2], [.3, .4]]], place: { x: .1, y: .2, width: .2, height: .2 }, text: 'CTA is cut off', to: 'agent' })();
    expect(asked.at(-1)).toEqual({ intent: 'tell_agent', number: 3, viewId: 'a', feedback: { kind: 'drawing', side: 'built', drawing: [[[.1, .2], [.3, .4]]], text: 'CTA is cut off' } });
    await rest();

    const first = vi.fn();
    await source.controls(first)!.onBuild!();
    expect(first).not.toHaveBeenCalled();
    expect(asked.at(-1)).toEqual({ intent: 'build_again', number: 3, viewId: 'a', nextSelection });
    expect(source.controls()!.working).toMatchObject({ anew: true });
    expect(open).toHaveBeenCalledExactlyOnceWith('make');
    await rest();

    // It still waits for the person, or that Session is gone: nothing is at work.
    reached = undefined;
    await source.controls()!.onRepair!(3, 'one');
    expect(source.controls()!.working).toBeUndefined();

    await source.controls()!.onChangeDesign!(3, 'one');
    expect(changeDesign).toHaveBeenCalledExactlyOnceWith({ number: 3, observationId: 'one', frameId: expect.any(String), text: 'First', sessionId: 'make' });
    designVersion = 5;
    await source.takenOver({ sourceSessionId: 'make', sourceInputId: 'input' }, 5);
    expect(accept).toHaveBeenCalledExactlyOnceWith(3, 'one', true);
    expect(source.controls()!.designChanged).toMatchObject({ by: { you: true }, takenOver: true });
    // Any later change is an ordinary one.
    designVersion = 6;
    expect(source.controls()!.designChanged).toBeUndefined();
});


it('routes repair and change-design to the requested Built even when the observation id recurs', async () => {
    const old = { ...saved, author: { kind: 'agent', accountId: 'me', sessionId: 'old-author' } as const,
        observations: [{ id: 'one', number: 1, viewId: 'b', text: 'What was in Built 2' }] };
    const ask = vi.fn(async () => undefined), changeDesign = vi.fn(async () => {});
    const signal = new AbortController().signal;
    const source = createDesignBuiltSource({
        actions: { list: async () => [3, 2].map((number) => ({ number, createdAt: number, bytes: 1 })),
            read: async (number) => number === 2 ? old : saved, picture: async () => ({ data: 'AA==', mime: 'image/png' }), ask },
        work: () => work, signal, changeDesign, onChange() {},
    });
    await source.refresh();
    await source.controls()!.open(3, signal);
    await source.controls()!.open(2, signal);
    await source.controls()!.onRepair!(2, 'one');
    await source.controls()!.onChangeDesign!(2, 'one');
    expect.soft(ask).toHaveBeenCalledWith({ intent: 'repair', number: 2, viewId: 'b', feedback: { kind: 'observation', observationId: 'one' } });
    expect(changeDesign).toHaveBeenCalledWith({ number: 2, observationId: 'one', frameId: 'gone', text: 'What was in Built 2', sessionId: 'old-author' });
});

it.each(['unrelated', 'author'])('opens the pair while the %s Session read is pending, then publishes repair and agent details', async (pending) => {
    const author = { kind: 'agent', accountId: 'me', sessionId: 'author' } as const;
    const other = { ...author, sessionId: 'unrelated' };
    const details = Promise.withResolvers<{ agent: string; working: boolean }>();
    const never = new Promise<null>(() => {});
    const signal = new AbortController().signal;
    const source = createDesignBuiltSource({
        actions: { list: async () => [{ number: 3, createdAt: 3, bytes: 1, author }, { number: 2, createdAt: 2, bytes: 1, author: other }],
            read: async () => ({ ...saved, author, repairs: [{ kind: 'repair', sessionId: 'author', at: 1, observationId: 'one' }] }),
            picture: async () => ({ data: 'AA==', mime: 'image/png' }) },
        work: () => work, signal, onChange() {},
        session: { read: (id) => pending === 'unrelated'
            ? id === 'unrelated' ? never : Promise.resolve({ agent: 'Claude', working: true })
            : id === 'author' ? details.promise : Promise.resolve(null), watch() {} },
    });
    await source.refresh();
    const opened = vi.fn();
    void source.controls()!.open(3, signal).then(opened);
    await vi.waitFor(() => expect(opened).toHaveBeenCalledWith(expect.objectContaining({ pairs: expect.arrayContaining([expect.objectContaining({ id: 'a' })]) })));
    const before = source.controls()!.open;
    if (pending === 'author') {
        expect(opened.mock.calls[0]?.[0].observations[0].state).toBe('open');
        details.resolve({ agent: 'Claude', working: true });
    }
    await vi.waitFor(() => expect(source.controls()).toMatchObject({ working: { agent: 'Claude' }, versions: [{ by: { name: 'Claude' } }, {}] }));
    if (pending === 'author') expect(source.controls()!.open).not.toBe(before);
    expect((await source.controls()!.open(3, signal)).observations[0]).toMatchObject({ id: 'one', state: 'repairing' });
});

it('projects frozen labels and screen geometry after the design changes a breakpoint with the same id', async () => {
    const currentWork = { ...work, viewports: work.viewports.map((viewport) => viewport.id === 'desktop'
        ? { ...viewport, name: 'Current desktop', width: 1200, height: 600 }
        : viewport) };
    const seen = saved.views[0]!;
    const record = { ...saved, views: [seen, {
        ...seen, id: 'named', label: 'Original desktop',
        built: { ...seen.built!, measuredViewport: { width: 1440, height: 810 } },
    }] };
    const actions = {
        list: async () => [{ number: 2, createdAt: 2, bytes: 20 }, { number: 1, createdAt: 1, bytes: 10 }],
        read: async () => record,
        picture: async () => ({ data: 'AA==', mime: 'image/png' }),
    };
    const { signal } = new AbortController();
    const source = createDesignBuiltSource({ actions, work: () => currentWork, signal, onChange() {} });
    await source.refresh();

    const opened = await source.controls()!.open(1, signal);
    expect(opened.pairs).toMatchObject([
        { label: '1440', screen: { width: 1440, height: 900 }, design: { width: 1440, height: 2000 } },
        { label: 'Original desktop', screen: { width: 1440, height: 810 }, design: { width: 1440, height: 2000 } },
    ]);
});
