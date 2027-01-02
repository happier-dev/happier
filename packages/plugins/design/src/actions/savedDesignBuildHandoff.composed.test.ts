import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { SESSION_INPUT_HANDOFF_ACTION_ID_V1, type DesignBuildFailedLookV1, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { createDesignMixFixture, pinned, revision, session, work } from '../../testkit/designMixFixture.js';
import { DesignBuildManifestV1Schema, type DesignBuildSaveInputV1Schema } from '../artifacts/designBuildManifestV1.js';
import { loadDesignBuildPairModel } from '../artifacts/designBuildPairModel.js';
import { createDesignBuiltSource, designBuiltActions } from '../ui/built/designBuiltSource.js';
import { createSavedDesignBuildHandoff } from '../ui/built/savedDesignBuildHandoff.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { designBuildActions } from './designBuildActions.js';
import { DESIGN_BUILD_FOLLOWUP_INSTRUCTION, DESIGN_BUILD_INSTRUCTION, DESIGN_BUILD_MESSAGE } from './designBuildInstruction.js';

type BuildService = NonNullable<PluginAccountActionContext['services']['designBuilds']>;
type SavedBuild = Awaited<ReturnType<BuildService['read']>>;
type Observations = NonNullable<z.input<typeof DesignBuildSaveInputV1Schema>['observations']>;

const designArtifactRef = { kind: 'artifact' as const, serverId: session.serverId, artifactId: 'destination' };
const source = { workFolder: '/home/person/saved-checkout', commit: '1c2d3e4' };
const mobileObservation = { id: 'mobile-padding', number: 7, viewId: 'mobile', text: 'The LoginForm header\nhas a gap.',
    place: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 } };
const imageMetadata = {
    mime: 'image/png' as const, sizeBytes: 120, sha256: 'a'.repeat(64), width: 390, height: 844,
};
const image = {
    mediaId: 'capture', mediaKind: 'image' as const, width: 390, height: 844, sizeBytes: 120,
    file: { path: 'image.png', sessionId: session.sessionId, storage: 'session' as const,
        mimeType: 'image/png' as const, sha256: imageMetadata.sha256 },
};
const mobile = { id: 'mobile', frameId: 'frame', viewportId: 'mobile', modeId: 'light', reference: image, built: image };
const desktop = { ...mobile, id: 'desktop', viewportId: 'desktop' };
const savedBuild = { designArtifactRef, number: 1, viewId: 'mobile', intent: 'repair' as const,
    feedback: { kind: 'observation' as const, observationId: mobileObservation.id } };

async function fixture({ legacyPersonSave = false, includeSource = false, viewer = false,
    beforeAction, sessionSendRefusal, reviewedHandoffInput, refuseDecisionWrite = false, observationText = mobileObservation.text, firstObservations, saveSecond = true, firstOrigin }: Pick<NonNullable<Parameters<typeof createDesignMixFixture>[0]>, 'beforeAction' | 'sessionSendRefusal' | 'reviewedHandoffInput'>
    & { legacyPersonSave?: boolean; includeSource?: boolean; viewer?: boolean; observationText?: string;
        firstObservations?: Observations; saveSecond?: boolean; firstOrigin?: string; refuseDecisionWrite?: boolean } = {}) {
    // The test transport retains the exact manifest produced by built/save. Dispatch
    // passes through the real contributed action and the native Session handoff.
    const retained: SavedBuild[] = [];
    let lastNumber = 0;
    const decisions = new Map<number, NonNullable<SavedBuild['decisionSnapshot']>>();
    const savedRequests = new Map<string, number>();
    const decisionWrites: number[] = [];
    const designBuilds: BuildService = {
        async save(input) {
            const previous = savedRequests.get(input.requestId);
            if (previous !== undefined) return { number: previous };
            const number = ++lastNumber;
            savedRequests.set(input.requestId, number);
            const manifest = input.manifest({ kind: 'person', accountId: 'requester' }, input.images.map((_, index) => ({
                ...imageMetadata, blobId: `3a2eb97c-be3e-4547-bf38-86f6f006cd3${index}`,
            })));
            retained.push({ number, createdAt: Date.now(), bytes: 480, manifest: number === 1 && firstOrigin
                ? { ...DesignBuildManifestV1Schema.parse(manifest), sessionId: firstOrigin } : manifest });
            if (legacyPersonSave) {
                const { sessionId: _sessionId, ...legacyManifest } = DesignBuildManifestV1Schema.parse(manifest);
                retained[retained.length - 1] = { ...retained[retained.length - 1]!, manifest: legacyManifest };
            }
            return { number };
        },
        async savePicked(input) {
            const number = ++lastNumber;
            const manifest = input.manifest({ kind: 'person', accountId: 'requester' }, input.images.map((image, index) =>
                'blobId' in image ? image : { ...imageMetadata, width: image.width, height: image.height,
                    blobId: `3a2eb97c-be3e-4547-bf38-86f6f006cd4${index}` }));
            retained.push({ number, createdAt: Date.now(), bytes: 480, manifest });
            return { number };
        },
        async list() { return [...retained].reverse(); },
        async putDecisions(input) {
            decisionWrites.push(input.number);
            if (refuseDecisionWrite) throw new PluginError({ code: 'artifact_design_build_decisions_conflict' });
            if (viewer) throw new PluginError({ code: 'artifact_view_only' });
            decisions.set(input.number, { version: input.expectedVersion + 1, decisions: input.decisions });
        },
        async read(ref, number, _selectPicture, options) {
            const result = retained.find(build => build.number === number);
            if (!result || ref.artifactId !== designArtifactRef.artifactId || ref.serverId !== session.serverId) {
                throw new PluginError({ code: 'artifact_design_build_not_found' });
            }
            return {
                ...result,
                ...(options?.includeDecisions ? {
                    decisionSnapshot: decisions.get(number) ?? { version: 0 },
                    decisionHistory: { incomplete: false, earlier: retained.flatMap(build => {
                        const earlierDecisions = decisions.get(build.number)?.decisions;
                        return build.number < number && earlierDecisions !== undefined
                            ? [{ number: build.number, manifest: build.manifest, decisions: earlierDecisions }]
                            : [];
                    }) },
                } : {}),
                ...(options?.includeLaterBuilds ? {
                    laterBuilds: { incomplete: false, entries: retained.filter(build => build.number > number) },
                } : {}),
            };
        },
        async delete(_ref, number) {
            const index = retained.findIndex(build => build.number === number);
            if (index < 0) throw new PluginError({ code: 'artifact_design_build_not_found' });
            retained.splice(index, 1);
            decisions.delete(number);
            return { number };
        },
    };
    const f = await createDesignMixFixture({ team: true, designBuilds, beforeAction, sessionSendRefusal, reviewedHandoffInput });
    const first = {
        designArtifactRef, sessionId: session.sessionId, requestId: '3a2eb97c-be3e-4547-bf38-86f6f006cd3b',
        selection: { kind: 'revision', revision }, ...(includeSource ? { source } : {}), views: [desktop, mobile],
        observations: firstObservations ?? [{ ...mobileObservation, text: observationText }, { ...mobileObservation, id: 'desktop-padding', number: 3, viewId: 'desktop' }],
    };
    await f.invoke(DESIGN_ACTION_IDS.builtSave, first);
    if (saveSecond) {
        f.advance('destination', work('Changed design'));
        await f.invoke(DESIGN_ACTION_IDS.builtSave, {
            ...first, requestId: '3a2eb97c-be3e-4547-bf38-86f6f006cd3c',
            selection: { kind: 'revision', revision: f.revisions.get('destination')! },
            ...(includeSource ? { source: { workFolder: '/home/person/later-checkout' } } : {}),
        });
    }
    return Object.assign(f, { first, decisionWrites, seedFailedLook(number: number, failedLook: DesignBuildFailedLookV1) {
        decisions.set(number, { version: 1, decisions: { v: 1, decisions: {}, failedLook } });
    } });
}

function buildPage(f: Awaited<ReturnType<typeof fixture>>, sessionReader?: NonNullable<Parameters<typeof createDesignBuiltSource>[0]['session']>) {
    const { signal } = new AbortController();
    const executeAction = (id: string, value: Parameters<typeof f.invoke>[1]) => f.invoke(id, value);
    const handoff = createSavedDesignBuildHandoff({
        executeAction, openNewSession: async () => { throw new Error('Expected the original Session'); },
    });
    const page = createDesignBuiltSource({
        actions: designBuiltActions(executeAction, designArtifactRef, {
            mayDelete: false, mayAnswer: true,
            async ask(request) {
                const result = await handoff(request, { signal });
                return result.kind === 'existing' ? result.handoff.session?.sessionId : undefined;
            },
        }),
        signal, onChange() {}, work: () => f.rows.get(designArtifactRef.artifactId)!, session: sessionReader,
    });
    return { page, signal };
}

function readPair(f: Awaited<ReturnType<typeof fixture>>, number: number) {
    return loadDesignBuildPairModel({ designArtifactRef, number }, {
        readBuild: input => f.invoke(DESIGN_ACTION_IDS.builtRead, input),
        canOpenDesign: async () => true,
    });
}

const namedMark = { ...mobileObservation, number: 1, continuity: { placeId: 'header', conditionId: 'padding' } };
const siblingMark = { ...namedMark, id: 'desktop-padding', number: 8, viewId: 'desktop' };
const failedSave = (f: Awaited<ReturnType<typeof fixture>>, views = [mobile, desktop]) => ({
    ...f.first, requestId: '3a2eb97c-be3e-4547-bf38-86f6f006cd3d', observations: [],
    views: views.map(({ built: _built, ...view }) => ({ ...view, missing: { built: 'No picture' } })),
    failedLook: { title: 'No picture', reason: 'Connection refused', viewIds: views.map(view => view.id) },
});

it('keeps marks open after an ordinary failed look, and reports only the requested repair after the Session stops', async () => {
    const f = await fixture({ saveSecond: false, firstObservations: [namedMark, siblingMark] });
    let working = false;
    let changed = () => {};
    const { page, signal } = buildPage(f, {
        read: async () => ({ working, agent: 'Agent' }),
        watch: (_id, listener) => { changed = listener; },
    });
    try {
        await f.invoke(DESIGN_ACTION_IDS.builtSave, failedSave(f));
        await page.refresh();
        const marks = async () => (await page.controls()!.open(1, signal)).observations.map(({ id, state }) => [id, state]);
        const open = [[namedMark.id, 'open'], [siblingMark.id, 'open']];
        expect(await marks()).toEqual(open);
        f.seedFailedLook(1, { ...failedSave(f).failedLook, kind: 'failedLook', sessionId: session.sessionId, at: 1 });

        await f.invoke(DESIGN_ACTION_IDS.mixHandoff, {
            savedBuild, sessionId: session.sessionId, idempotencyKey: 'repair-before-next-look',
            repairAt: 2,
        });
        expect.soft(await marks()).toEqual(open);

        working = true;
        changed();
        await vi.waitFor(() => expect(page.controls()!.working).toBeDefined());
        await f.invoke(DESIGN_ACTION_IDS.builtSave, {
            ...failedSave(f), requestId: '3a2eb97c-be3e-4547-bf38-86f6f006cd40',
        });
        expect(await marks()).toEqual([[namedMark.id, 'repairing'], [siblingMark.id, 'open']]);

        working = false;
        changed();
        await vi.waitFor(() => expect(page.controls()!.working).toBeUndefined());
        expect(await marks()).toEqual([[namedMark.id, 'repaired'], [siblingMark.id, 'open']]);
    } finally { await f.dispose(); }
});

it('keeps an announced repair open when a different Session could not look', async () => {
    const f = await fixture({ saveSecond: false, firstObservations: [{ ...namedMark, next: 'repair' }, siblingMark] });
    try {
        f.seedFailedLook(1, { ...failedSave(f).failedLook, kind: 'failedLook', at: Date.now(), sessionId: 'other-session' });
        const { page, signal } = buildPage(f, { read: async () => ({ working: false }), watch() {} });
        await page.refresh();
        expect((await page.controls()!.open(1, signal)).observations.map(({ state }) => state)).toEqual(['open', 'open']);
        await f.invoke(DESIGN_ACTION_IDS.builtSave, failedSave(f));
        expect((await page.controls()!.open(1, signal)).observations.map(({ state }) => state)).toEqual(['repaired', 'open']);
    } finally { await f.dispose(); }
});

it('keeps the original marks when a person adds a picture, then settles them after a comparison', async () => {
    const firstMark = { ...namedMark, next: 'repair' as const };
    const f = await fixture({ saveSecond: false, firstObservations: [firstMark, siblingMark] });
    try {
        const { page, signal } = buildPage(f);
        await f.invoke(DESIGN_ACTION_IDS.builtAddPicture, {
            designArtifactRef, requestId: '3a2eb97c-be3e-4547-bf38-86f6f006cd3e',
            reference: { kind: 'saved', number: 1, viewId: mobile.id },
            pickedPicture: { data: 'iVBORw0KGgo=', width: 390, height: 844, mime: 'image/png' },
        });
        await page.refresh();
        const added = await page.controls()!.open(2, signal);
        expect.soft(added.observations).toMatchObject([
            { id: namedMark.id, text: namedMark.text, place: namedMark.place, state: 'open' },
            { id: siblingMark.id, state: 'open' },
        ]);
        const reopened = z.object({ manifest: DesignBuildManifestV1Schema }).parse(await f.invoke(
            DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number: 2 }));
        expect.soft(reopened.manifest).toMatchObject({
            author: { kind: 'person', accountId: 'requester' }, pictureBy: 'person',
            sessionId: session.sessionId, observations: [firstMark, siblingMark],
        });
        expect.soft(await readPair(f, 2)).toMatchObject({ kind: 'ready', cards: [{ state: 'left' }, { state: 'left' }] });
        expect.soft((await page.controls()!.open(1, signal)).observations.map(({ rightSince }) => rightSince))
            .toEqual([undefined, undefined]);

        await f.invoke(DESIGN_ACTION_IDS.builtSave, {
            ...f.first, requestId: '3a2eb97c-be3e-4547-bf38-86f6f006cd3f', observations: [],
        });
        await page.refresh();
        expect((await page.controls()!.open(1, signal)).observations.map(({ rightSince }) => rightSince)).toEqual([3, 3]);
        expect(await readPair(f, 3)).toMatchObject({ kind: 'ready', cards: [{ state: 'repaired' }, { state: 'dropped' }] });
    } finally { await f.dispose(); }
});

it.each(['added', 'missing reference', 'recovered reference', 'missing built'] as const)(
    'leaves earlier observations and drawings unsettled after a save with %s', async fault => {
        const f = await fixture({ saveSecond: false, firstObservations: [namedMark, siblingMark] });
        try {
            await f.invoke(DESIGN_ACTION_IDS.mixHandoff, {
                savedBuild: { designArtifactRef, number: 1, viewId: desktop.id, intent: 'tell_agent',
                    feedback: { kind: 'drawing', side: 'built', drawing: [[[0.1, 0.1], [0.2, 0.2]]], text: 'Align the header' } },
                sessionId: session.sessionId, idempotencyKey: 'draw-before-next-look', repairAt: Date.now() - 1,
            });
            const view = fault === 'missing reference' ? { ...desktop, reference: undefined, missing: { reference: 'Unavailable' } }
                : fault === 'recovered reference' ? { ...desktop, missing: { reference: 'Unavailable' } }
                : fault === 'missing built' ? { ...desktop, built: undefined, missing: { built: 'Unavailable' } }
                : desktop;
            await f.invoke(DESIGN_ACTION_IDS.builtSave, projectNativeJsonValueForTransport({
                ...f.first, requestId: '3a2eb97c-be3e-4547-bf38-86f6f006cd3e',
                ...(fault === 'added' ? { pictureBy: 'person' } : {}), views: [mobile, view], observations: [],
            }));
            const { page, signal } = buildPage(f);
            await page.refresh();
            const check = async (rightSince?: number) => {
                const opened = await page.controls()!.open(1, signal);
                expect.soft(opened.observations.slice(1).map(mark => mark.rightSince)).toEqual([rightSince, rightSince]);
            };
            await check();
            const card = await readPair(f, 2);
            expect.soft(card.kind === 'ready' && card.cards[1]?.state).toBe('left');
            if (fault === 'added') expect.soft(card.kind === 'ready' && card.cards[0]?.state).toBe('left');

            await f.invoke(DESIGN_ACTION_IDS.builtSave, {
                ...f.first, requestId: '3a2eb97c-be3e-4547-bf38-86f6f006cd3f', observations: [],
            });
            await check(3);
        } finally { await f.dispose(); }
    },
);

it.each(['rewritten', 'placeless'] as const)('leaves a drawing and a location-only mark when a later same-view mark is %s', async kind => {
    const f = await fixture({ saveSecond: false, firstObservations: [mobileObservation] });
    try {
        await f.invoke(DESIGN_ACTION_IDS.mixHandoff, {
            savedBuild: { designArtifactRef, number: 1, viewId: mobile.id, intent: 'tell_agent',
                feedback: { kind: 'drawing', side: 'built', drawing: [[[0.1, 0.2], [0.4, 0.3]]], text: 'Align the header' } },
            sessionId: session.sessionId, idempotencyKey: 'draw-header', repairAt: Date.now() - 1,
        });
        const { place, ...address } = mobileObservation;
        const rewritten = { ...address, id: 'later-header', text: 'Move the login heading' };
        const matching = kind === 'rewritten' ? { ...rewritten, place: { ...place, x: 0.2 } } : rewritten;
        await f.invoke(DESIGN_ACTION_IDS.builtSave, {
            ...f.first, requestId: '3a2eb97c-be3e-4547-bf38-86f6f006cd3e', observations: [matching],
        });
        const { page, signal } = buildPage(f);
        await page.refresh();
        const marks = async () => (await page.controls()!.open(1, signal)).observations.map(mark => mark.rightSince);
        expect.soft(await marks()).toEqual([undefined, undefined]);
        expect.soft(await readPair(f, 2)).toMatchObject({ kind: 'ready', cards: [{ state: 'left' }] });

        await f.invoke(DESIGN_ACTION_IDS.builtSave, {
            ...f.first, requestId: '3a2eb97c-be3e-4547-bf38-86f6f006cd3f',
            observations: [{ ...rewritten, viewId: desktop.id }, { ...rewritten, id: 'footer', number: 2, place: { ...place, y: 0.7 } }],
        });
        expect.soft(await marks()).toEqual([3, 3]);
    } finally { await f.dispose(); }
});

const addFromFirst = {
    designArtifactRef, requestId: '3a2eb97c-be3e-4547-bf38-86f6f006cd3e',
    reference: { kind: 'saved' as const, number: 1, viewId: mobile.id },
    pickedPicture: { data: 'iVBORw0KGgo=', width: 390, height: 844, mime: 'image/png' },
};

it('keeps the announced repair and routes Repair and Try again after deleting the source Built', async () => {
    const f = await fixture({ saveSecond: false, firstObservations: [{ ...namedMark, next: 'repair' }, siblingMark] });
    let working = true;
    let changed = () => {};
    try {
        await f.invoke(DESIGN_ACTION_IDS.builtAddPicture, addFromFirst);
        const { page, signal } = buildPage(f, {
            read: async () => ({ working, agent: 'Agent' }),
            watch: (_id, listener) => { changed = listener; },
        });
        await page.refresh();
        const marks = async () => (await page.controls()!.open(2, signal)).observations.map(({ rightSince, state }) => [rightSince, state]);
        const pending = [[undefined, 'repairing'], [undefined, 'open']];
        await marks();
        await vi.waitFor(() => expect(page.controls()!.working).toMatchObject({ agent: 'Agent' }));
        expect.soft(await marks()).toEqual(pending);
        await expect(f.invoke(DESIGN_ACTION_IDS.builtDelete, { designArtifactRef, number: 1 })).resolves.toEqual({ number: 1 });
        await expect(f.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number: 1 }))
            .rejects.toMatchObject({ code: 'artifact_design_build_not_found' });
        await page.refresh();
        expect.soft(await marks()).toEqual(pending);
        await f.invoke(DESIGN_ACTION_IDS.builtSave, failedSave(f));
        expect.soft(await marks()).toEqual(pending);
        working = false;
        changed();
        await vi.waitFor(() => expect(page.controls()!.working).toBeUndefined());
        expect.soft(await marks()).toEqual([[undefined, 'repaired'], [undefined, 'open']]);

        await page.controls()!.onTryAgain!();
        await page.controls()!.onRepair!(2, namedMark.id);
        expect(f.sends.map(({ session: recipient }) => recipient)).toEqual([session, session]);
    } finally { await f.dispose(); }
});

it('does not borrow an announcement from an equal comparison made by another Session', async () => {
    const f = await fixture({ saveSecond: false, firstOrigin: 'other-session', firstObservations: [namedMark] });
    try {
        await expect(f.invoke(DESIGN_ACTION_IDS.builtSave, {
            ...f.first, requestId: '3a2eb97c-be3e-4547-bf38-86f6f006cd3c', observations: [{ ...namedMark, next: 'repair' }],
        }, { surface: 'agent', sessionId: session.sessionId })).resolves.toEqual({ number: 2 });
        await f.invoke(DESIGN_ACTION_IDS.builtAddPicture, addFromFirst);
        await f.invoke(DESIGN_ACTION_IDS.builtSave, failedSave(f));
        let working = true;
        let changed = () => {};
        const { page, signal } = buildPage(f, {
            read: async () => ({ working }), watch: (_id, listener) => { changed = listener; },
        });
        await page.refresh();
        const marks = async () => (await page.controls()!.open(3, signal)).observations;
        await marks();
        await vi.waitFor(() => expect(page.controls()!.working).toBeDefined());
        working = false;
        changed();
        await vi.waitFor(() => expect(page.controls()!.working).toBeUndefined());
        expect(await marks()).toMatchObject([{ id: namedMark.id, state: 'open' }]);
    } finally { await f.dispose(); }
});

it('leaves requested repairs and drawings on the Built where they were asked for', async () => {
    const f = await fixture({ saveSecond: false, firstObservations: [namedMark] });
    try {
        const repairAt = Date.now() - 1;
        await f.invoke(DESIGN_ACTION_IDS.mixHandoff, {
            savedBuild, sessionId: session.sessionId, idempotencyKey: 'ask-before-added-picture', repairAt,
        });
        await f.invoke(DESIGN_ACTION_IDS.mixHandoff, {
            savedBuild: { designArtifactRef, number: 1, viewId: mobile.id, intent: 'tell_agent',
                feedback: { kind: 'drawing', side: 'built', drawing: [[[0.1, 0.2], [0.4, 0.3]]], text: 'Align the header' } },
            sessionId: session.sessionId, idempotencyKey: 'draw-before-added-picture', repairAt,
        });
        await f.invoke(DESIGN_ACTION_IDS.builtAddPicture, addFromFirst);
        await f.invoke(DESIGN_ACTION_IDS.builtSave, failedSave(f));
        const { page, signal } = buildPage(f, { read: async () => ({ working: false }), watch() {} });
        await page.refresh();
        expect.soft((await page.controls()!.open(1, signal)).observations).toMatchObject([
            { id: namedMark.id }, { text: 'Align the header', drawing: expect.any(Array) },
        ]);
        expect((await page.controls()!.open(2, signal)).observations).toMatchObject([{ id: namedMark.id, state: 'open' }]);
        expect(page.controls()!.onRepair).toBeDefined();
    } finally { await f.dispose(); }
});

it('refuses to record a failed look through the public answer Action', async () => {
    const f = await fixture({ saveSecond: false });
    try {
        const failed = failedSave(f);
        await expect.soft(f.invoke(DESIGN_ACTION_IDS.builtAccept, { designArtifactRef, number: 1, update: {
            ...failed.failedLook, kind: 'failedLook', at: 1, sessionId: 'other-session',
        } })).rejects.toThrow();
        expect(await f.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number: 1, projection: 'failedLook' }))
            .not.toHaveProperty('failedLook');
    } finally { await f.dispose(); }
});

it('offers no retry when a legacy failure names only retired views', async () => {
    const f = await fixture({ saveSecond: false });
    try {
        f.seedFailedLook(1, {
            kind: 'failedLook', at: 1, sessionId: session.sessionId, title: 'No picture',
            reason: 'Connection refused', viewIds: ['retired'],
        });
        const { page, signal } = buildPage(f);
        await page.refresh();
        await page.controls()!.open(1, signal);
        expect(page.controls()!.onTryAgain).toBeUndefined();
    } finally { await f.dispose(); }
});

it('retries retained views in the Session of a failed look recorded without targets', async () => {
    const f = await fixture({ saveSecond: false, firstOrigin: 'other-session' });
    try {
        f.seedFailedLook(1, {
            kind: 'failedLook', at: 1, sessionId: session.sessionId, title: 'No picture',
            reason: 'Connection refused', viewIds: [mobile.id, desktop.id, 'retired'],
        });
        const { page, signal } = buildPage(f);
        await page.refresh();
        await page.controls()!.open(1, signal);
        await page.controls()!.onTryAgain!();
        expect(f.sends[0]?.session).toEqual(session);
        const [attachment] = (await f.resolveAttachment(f.sends[0]!.input.attachments![0]!)).attachments;
        expect(attachment?.status).toBe('ready');
        const context = attachment?.status === 'ready' && JSON.parse(attachment.context!);
        expect(context && context.savedBuild).toMatchObject({ intent: 'try_again', number: 1, viewIds: [desktop.id, mobile.id] });
        expect(attachment?.status === 'ready' && attachment.instruction).not.toContain('retired');
    } finally { await f.dispose(); }
});

it('retries the failed target from a different design revision even when it has no saved pair', async () => {
    const f = await fixture({ saveSecond: false });
    try {
        const tablet = { ...desktop, id: 'tablet-night', frameId: 'settings', viewportId: 'tablet', modeId: 'night' };
        const before = await f.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number: 1, projection: 'manifest' });
        f.advance('destination', work('Changed design'));
        const selection = { kind: 'revision' as const, revision: f.revisions.get('destination')!, frameRevisions: { settings: 2 } };
        const attempt = { ...failedSave(f, [tablet]), selection };
        await expect(f.invoke(DESIGN_ACTION_IDS.builtSave, attempt, { surface: 'agent', sessionId: session.sessionId }))
            .resolves.toMatchObject({ number: 1, failedLook: attempt.failedLook });
        expect(await f.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number: 1, projection: 'manifest' })).toEqual(before);
        expect(await f.invoke(DESIGN_ACTION_IDS.builtList, { designArtifactRef })).toMatchObject({ builds: [{ number: 1 }] });
        const { page, signal } = buildPage(f);
        await page.refresh();
        expect((await page.controls()!.open(1, signal)).observations.map(mark => mark.id))
            .toEqual(['desktop-padding', mobileObservation.id]);
        await page.controls()!.onTryAgain!();

        const [send] = f.sends;
        expect(send?.session).toEqual(session);
        const [attachment] = (await f.resolveAttachment(send!.input.attachments![0]!)).attachments;
        expect(attachment?.status).toBe('ready');
        const context = attachment?.status === 'ready' && JSON.parse(attachment.context!);
        expect.soft(context && context.savedBuild).toMatchObject({ intent: 'try_again', number: 1, viewId: tablet.id });
        expect.soft(context?.savedBuild).not.toHaveProperty('viewIds');
        expect.soft(context).toMatchObject({ savedBuild: { targets: { selection, views: [{
            id: tablet.id, frameId: tablet.frameId, viewportId: tablet.viewportId, modeId: tablet.modeId,
        }] } } });
        for (const name of [tablet.id, tablet.frameId, tablet.viewportId, tablet.modeId, String(selection.revision.bodyVersion)]) {
            expect.soft(send?.input.text).toContain(name);
        }
    } finally { await f.dispose(); }
});

it('delivers the old pair and its observation to the Session of a person-authored save', async () => {
    const f = await fixture();
    try {
        await expect(f.invoke(DESIGN_ACTION_IDS.mixHandoff, {
            savedBuild, sessionId: session.sessionId, idempotencyKey: 'repair-retained-build',
        })).resolves.toMatchObject({ kind: 'sendResult', result: { status: 'accepted' } });
        const [send] = f.sends;
        expect(send?.session).toEqual(session);
        expect(send?.input.text).toBe('Repair this: the LoginForm header has a gap.');
        const resolved = await f.resolveAttachment(send!.input.attachments![0]!);
        expect(resolved.attachments).toMatchObject([{
            status: 'ready', instruction: DESIGN_BUILD_FOLLOWUP_INSTRUCTION + '\n\n' + DESIGN_BUILD_INSTRUCTION,
        }]);
        expect(resolved.attachments.map(item => item.status === 'ready' && JSON.parse(item.context!))).toEqual([{
            intent: 'automatic_design_build',
            savedBuild: { designArtifactRef, number: 1, viewId: 'mobile', intent: 'repair',
                feedback: { kind: 'observation', observation: mobileObservation } },
        }]);
    } finally { await f.dispose(); }
});

it('carries a person’s answer into the next Built using continuity read by the Session', async () => {
    const repaired = { id: 'desktop-padding', viewId: 'desktop', number: 2, text: 'Desktop header is too wide',
        continuity: { placeId: 'desktop-header', conditionId: 'too-wide' } };
    const f = await fixture({ saveSecond: false, firstObservations: [
        { ...mobileObservation, continuity: { placeId: 'mobile-header', conditionId: 'gap' } }, repaired,
    ] });
    try {
        await f.invoke(DESIGN_ACTION_IDS.builtAccept, {
            designArtifactRef, number: 1, observationId: mobileObservation.id, accepted: true,
        });
        await f.invoke(DESIGN_ACTION_IDS.mixHandoff, {
            savedBuild: { ...savedBuild, viewId: repaired.viewId, feedback: { ...savedBuild.feedback, observationId: repaired.id } },
            sessionId: session.sessionId, idempotencyKey: 'repair-with-prior-answer',
        });
        const resolved = await f.resolveAttachment(f.sends[0]!.input.attachments![0]!);
        const [attachment] = resolved.attachments;
        const instruction = attachment?.status === 'ready' ? attachment.instruction : undefined;

        const agent = { surface: 'agent', sessionId: session.sessionId } as const;
        const { builds: [previous] } = z.object({ builds: z.array(z.object({ number: z.number() })) })
            .parse(await f.invoke(DESIGN_ACTION_IDS.builtList, { designArtifactRef }, agent));
        expect(previous?.number).toBe(1);
        const { manifest, decisions } = z.object({
            manifest: DesignBuildManifestV1Schema,
            decisions: z.record(z.string(), z.object({ state: z.string() })),
        }).parse(await f.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number: previous!.number }, agent));
        const accepted = manifest.observations?.find(({ id }) => decisions[id]?.state === 'accepted');
        expect(accepted?.id).toBe(mobileObservation.id);
        expect(accepted?.continuity).toBeDefined();
        const recurring = { ...accepted!, id: 'mobile-header-gap', text: 'The header still has extra space' };

        await expect(f.invoke(DESIGN_ACTION_IDS.builtSave, {
            ...f.first, requestId: '3a2eb97c-be3e-4547-bf38-86f6f006cd3c', observations: [recurring],
        }, agent)).resolves.toEqual({ number: 2 });
        await expect(f.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number: 2 }, agent))
            .resolves.toMatchObject({ decisions: { [recurring.id]: { state: 'accepted', fromBuild: 1 } } });
        const firstBuild = z.object({ rightSinceByObservation: z.record(z.string(), z.number()) })
            .parse(await f.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number: 1 }, agent));
        expect(firstBuild.rightSinceByObservation).toEqual({ [repaired.id]: 2 });

        expect(instruction).toMatch(/built\/list[^.]*built\/read/u);
        expect(instruction).toMatch(/continuity[^.]*unchanged/u);
        expect(designBuildActions[DESIGN_ACTION_IDS.builtAddPicture].inputSchema)
            .toHaveProperty('properties.pickedPicture.properties.mime');
        expect(designBuildActions[DESIGN_ACTION_IDS.builtSave].inputSchema)
            .toHaveProperty('properties.observations.items.properties.continuity.description', expect.stringContaining('built/read'));
    } finally { await f.dispose(); }
});

it('posts exact drawing feedback and labels only an older Built with its retained number', async () => {
    const f = await fixture();
    try {
        const feedback = { kind: 'drawing' as const, side: 'built' as const,
            drawing: [[[0.100031, 0.20001], [0.1005, 0.2], [0.20004, 0.30001]]] as const, text: '  Align the header with this edge.\nKeep this bit as it is.  ' };
        const marked = { designArtifactRef, viewId: 'mobile', intent: 'tell_agent' as const };
        for (const number of [1, 2]) {
            await expect(f.invoke(DESIGN_ACTION_IDS.mixHandoff, {
                savedBuild: { ...marked, number, feedback },
                sessionId: session.sessionId, idempotencyKey: `tell-agent-built-${number}`,
            })).resolves.toMatchObject({ kind: 'sendResult', result: { status: 'accepted' } });
        }
        const [older, newer] = f.sends.map(({ input }) => input);
        expect(older?.text).toBe(feedback.text);
        expect(newer?.text).toBe(feedback.text);
        const normalized = { ...feedback, drawing: [[[0.1, 0.2], [0.2, 0.3]]] };
        await expect(f.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number: 1 }))
            .resolves.toMatchObject({ repairs: [{ drawing: {
                strokes: [[{ x: 0.1, y: 0.2 }, { x: 0.2, y: 0.3 }]], words: feedback.text,
            } }] });
        const oldMark = older?.attachments?.[0];
        expect(oldMark?.value.presentation.description).toBe('On Built 1');
        expect(newer?.attachments?.[0]?.value.presentation.description).toBeUndefined();
        const resolved = await f.resolveAttachment(oldMark!);
        expect(resolved.attachments.map(item => item.status === 'ready' && JSON.parse(item.context!))).toMatchObject([{
            savedBuild: { ...marked, number: 1, feedback: normalized },
        }]);
        const [context] = resolved.attachments;
        expect(context?.status === 'ready' && JSON.parse(context.context!).savedBuild.feedback).toEqual(normalized);
    } finally { await f.dispose(); }
});

it('retains a capitalized acronym at the start of the repair observation', async () => {
    const f = await fixture({ observationText: 'CTA is cut off' });
    try {
        await f.invoke(DESIGN_ACTION_IDS.mixHandoff, {
            savedBuild, sessionId: session.sessionId, idempotencyKey: 'repair-observation-with-acronym',
        });
        expect(f.sends[0]?.input.text).toBe('Repair this: CTA is cut off.');
    } finally { await f.dispose(); }
});

it('refuses an observation from another view before sending anything', async () => {
    const f = await fixture();
    try {
        await expect(f.invoke(DESIGN_ACTION_IDS.mixHandoff, {
            savedBuild: { ...savedBuild, viewId: 'desktop' }, sessionId: session.sessionId, idempotencyKey: 'repair-wrong-view',
        })).rejects.toMatchObject({ code: 'design_build_observation_not_found' });
        expect(f.sends).toEqual([]);
    } finally { await f.dispose(); }
});

it('reports an unavailable origin and opens the retained draft only by explicit request', async () => {
    const f = await fixture({ includeSource: true });
    try {
        const drafts: Parameters<PluginUiHostApi['openNewSession']>[0][] = [];
        let draftRequested = false;
        const open = createSavedDesignBuildHandoff({
            executeAction(id, value) {
                if (id === DESIGN_ACTION_IDS.mixHandoff) {
                    if (draftRequested) throw new Error('Contacted the origin for an explicit draft');
                    throw new PluginError({ code: 'session_target_unavailable' });
                }
                return f.invoke(id, value);
            },
            async openNewSession(request) { drafts.push(request); },
        });
        const feedback = { kind: 'drawing' as const, side: 'built' as const,
            drawing: [[[0.1, 0.2], [0.2, 0.3]]] as const, text: 'Align the header with this edge.' };
        const request = { designArtifactRef, number: 1, viewId: 'mobile', intent: 'tell_agent' as const,
            feedback };
        const signal = new AbortController().signal;
        await expect(open(request, { signal })).resolves.toEqual({ kind: 'origin_unavailable' });
        expect(drafts).toEqual([]);
        draftRequested = true;
        await expect(open(request, { signal, destination: 'new_session_draft' }))
            .resolves.toEqual({ kind: 'new_draft_opened' });
        expect(drafts).toMatchObject([{
            prompt: 'Align the header with this edge.', directoryIntent: { kind: 'path', path: source.workFolder },
            attachments: [{ value: {
                value: { savedBuild: { designArtifactRef, number: 1, viewId: 'mobile', intent: 'tell_agent', feedback }, source },
            } }],
        }]);
        expect(f.sends).toEqual([]);
    } finally { await f.dispose(); }
});

it('offers an explicit draft for an older person-authored Built with no retained origin', async () => {
    const f = await fixture({ legacyPersonSave: true });
    try {
        const drafts: Parameters<PluginUiHostApi['openNewSession']>[0][] = [];
        const open = createSavedDesignBuildHandoff({
            executeAction: (id, value) => f.invoke(id, value),
            async openNewSession(request) { drafts.push(request); },
        });
        const request = { designArtifactRef, number: 1, viewId: 'mobile', intent: 'try_again' as const };
        const signal = new AbortController().signal;
        await expect(open(request, { signal })).resolves.toEqual({ kind: 'origin_unavailable' });
        expect(drafts).toEqual([]);
        await expect(open(request, { signal, destination: 'new_session_draft' })).resolves.toEqual({ kind: 'new_draft_opened' });
        expect(drafts).toHaveLength(1);
        expect(drafts[0]?.prompt).toContain('Choose a folder for this build.');
        expect(drafts[0]?.directoryIntent).toBeUndefined();
        expect(drafts[0]?.attachments).toMatchObject([{ value: { value: { savedBuild: request } } }]);
    } finally { await f.dispose(); }
});

it('uses the short Build message for a saved pair retry without authored feedback', async () => {
    const f = await fixture();
    try {
        await expect(f.invoke(DESIGN_ACTION_IDS.mixHandoff, {
            savedBuild: { designArtifactRef, number: 1, viewId: 'mobile', intent: 'try_again' },
            sessionId: session.sessionId, idempotencyKey: 'retry-retained-build',
        })).resolves.toMatchObject({ kind: 'sendResult', result: { status: 'accepted' } });
        const [send] = f.sends;
        expect(send?.input.text).toBe(DESIGN_BUILD_MESSAGE);
        const resolved = await f.resolveAttachment(send!.input.attachments![0]!);
        expect(resolved.attachments).toMatchObject([{
            status: 'ready', instruction: DESIGN_BUILD_FOLLOWUP_INSTRUCTION + '\n\n' + DESIGN_BUILD_INSTRUCTION,
        }]);
        expect(resolved.attachments.map(item => item.status === 'ready' && JSON.parse(item.context!))).toMatchObject([{
            savedBuild: { designArtifactRef, number: 1, viewId: 'mobile', intent: 'try_again' },
        }]);
    } finally { await f.dispose(); }
});

it('keeps the typed Home refusal and opens no draft when Session availability is unknown', async () => {
    const f = await fixture();
    try {
        const outage = new PluginError({ code: 'home_unreachable', retryable: true });
        const open = createSavedDesignBuildHandoff({
            executeAction(id, value) {
                if (id === DESIGN_ACTION_IDS.mixHandoff) throw outage;
                return f.invoke(id, value);
            },
            async openNewSession() { throw new Error('Opened a draft before knowing the origin was gone'); },
        });
        await expect(open({ designArtifactRef, number: 1, viewId: 'mobile', intent: 'try_again' },
            { signal: new AbortController().signal })).rejects.toBe(outage);
        expect(f.sends).toEqual([]);
    } finally { await f.dispose(); }
});

it('builds the later displayed revision using the original pair and checkout as evidence', async () => {
    const f = await fixture();
    try {
        const nextSelection = { ...pinned('destination'), revision: f.revisions.get('destination')! };
        await expect(f.invoke(DESIGN_ACTION_IDS.mixHandoff, {
            savedBuild: { designArtifactRef, number: 1, viewId: 'mobile', intent: 'build_again', nextSelection },
            sessionId: session.sessionId, idempotencyKey: 'build-retained-next-revision',
        })).resolves.toMatchObject({ kind: 'sendResult', result: { status: 'accepted' } });
        const [send] = f.sends;
        expect(send?.input.text).toBe(`The design has changed. Build it again from version ${nextSelection.revision.bodyVersion}.`);
        const resolved = await f.resolveAttachment(send!.input.attachments![0]!);
        expect(resolved.attachments).toMatchObject([{
            status: 'ready', instruction: DESIGN_BUILD_FOLLOWUP_INSTRUCTION + '\n\n' + DESIGN_BUILD_INSTRUCTION,
        }]);
        expect(resolved.attachments.map(item => item.status === 'ready' && JSON.parse(item.context!))).toEqual([{
            intent: 'automatic_design_build',
            savedBuild: { designArtifactRef, number: 1, viewId: 'mobile', intent: 'build_again', nextSelection },
        }]);
    } finally { await f.dispose(); }
});


it('uses the approved Action to send the answer without a second approval', async () => {
    const input = { savedBuild, sessionId: session.sessionId, idempotencyKey: 'one-approved-answer' };
    const f = await fixture({ reviewedHandoffInput: input });
    try {
        await expect(f.invoke(DESIGN_ACTION_IDS.mixHandoff, input)).resolves.toMatchObject({
            kind: 'sendResult', session, result: { status: 'accepted' },
        });
        expect(f.sends).toMatchObject([{ session }]);
        await expect(f.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number: 1 }))
            .resolves.toMatchObject({ repairs: [{ observationId: mobileObservation.id }] });
    } finally { await f.dispose(); }
});

it.each(['accepted', 'refused', 'aborted', 'viewer'] as const)('settles record and send in one Action: %s', async outcome => {
    const f = await fixture({
        viewer: outcome === 'viewer',
        sessionSendRefusal: () => outcome === 'refused'
            ? { ok: false, errorCode: 'session_input_disabled', error: 'Session input is disabled' } : undefined,
        async beforeAction(id) {
            if (id !== SESSION_INPUT_HANDOFF_ACTION_ID_V1) return;
            await expect(f.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number: 1 }))
                .resolves.toMatchObject({ repairs: [{ observationId: mobileObservation.id }] });
            if (outcome === 'aborted') throw new PluginError({ code: 'aborted' });
        },
    });
    try {
        const send = f.invoke(DESIGN_ACTION_IDS.mixHandoff, {
            savedBuild, sessionId: session.sessionId, idempotencyKey: 'one-repair',
        });
        if (outcome === 'viewer' || outcome === 'aborted') {
            await expect(send).rejects.toMatchObject({ code: outcome === 'viewer' ? 'artifact_view_only' : 'aborted' });
        } else {
            await expect(send).resolves.toMatchObject({ kind: outcome === 'accepted' ? 'sendResult' : 'failed' });
        }
        const record = await f.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number: 1 });
        if (outcome === 'viewer') expect(record).not.toHaveProperty('repairs');
        else expect(record).toMatchObject({
            repairs: outcome === 'refused' ? [] : [expect.objectContaining({ observationId: mobileObservation.id })],
        });
        expect(f.sends).toHaveLength(outcome === 'accepted' ? 1 : 0);
    } finally { await f.dispose(); }
});

it('retains a failed look on the newest Built without appending a comparison', async () => {
    const f = await fixture();
    try {
        const failedLook = { title: 'The site did not open', reason: 'The test route returned 404', viewIds: ['mobile'] };
        await expect(f.invoke(DESIGN_ACTION_IDS.builtSave, {
            ...f.first, requestId: '3a2eb97c-be3e-4547-bf38-86f6f006cd3d',
            observations: [], failedLook, views: [{
                id: mobile.id, frameId: mobile.frameId, viewportId: mobile.viewportId, modeId: mobile.modeId,
                reference: mobile.reference, missing: { built: 'HTTP 404' },
            }],
        })).resolves.toEqual({ number: 2, failedLook });
        await expect(f.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number: 2 }))
            .resolves.toMatchObject({ failedLook: { ...failedLook, kind: 'failedLook', sessionId: session.sessionId, at: expect.any(Number) } });
        await expect(f.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number: 3 }))
            .rejects.toMatchObject({ code: 'artifact_design_build_not_found' });
    } finally { await f.dispose(); }
});

const failedMobile = { id: mobile.id, frameId: mobile.frameId, viewportId: mobile.viewportId, modeId: mobile.modeId,
    reference: mobile.reference, missing: { built: 'HTTP 404' } };
const partialLook = { title: 'The mobile view did not open', reason: 'The route returned 404', viewIds: [mobile.id] };

it('reopens a partial Built and retries only its failed view on that Built', async () => {
    const f = await fixture({ saveSecond: false });
    try {
        const partial = { ...f.first, requestId: '3a2eb97c-be3e-4547-bf38-86f6f006cd3d',
            observations: [{ ...siblingMark, next: 'repair' as const }], failedLook: partialLook, views: [desktop, failedMobile] };
        await expect.soft(f.invoke(DESIGN_ACTION_IDS.builtSave, partial)).resolves.toEqual({ number: 2, failedLook: partialLook });
        await expect.soft(f.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number: 2 })).resolves.toMatchObject({
            failedLook: { ...partialLook, targets: { views: [{
                id: mobile.id, frameId: mobile.frameId, viewportId: mobile.viewportId, modeId: mobile.modeId,
            }] } },
        });
        const watchers = new Map<string, () => void>();
        const { page, signal } = buildPage(f, {
            read: async () => ({ working: false }),
            watch: (id, changed) => { watchers.set(id, changed); },
        });
        const open = async (number: number) => {
            await page.refresh();
            return page.controls()!.open(number, signal);
        };
        const opened = await open(2);
        expect.soft(opened.observations).toMatchObject([{ id: siblingMark.id, state: 'open' }]);
        expect(opened.pairs).toMatchObject([
            { id: desktop.id, built: { width: image.width } },
            { id: mobile.id, missing: { built: 'HTTP 404' } },
        ]);
        expect.soft(page.controls()!.missed).toMatchObject({ title: partialLook.title, reason: partialLook.reason });
        const retry = async (attempt: number) => {
            await page.controls()!.onTryAgain!();
            const sent = f.sends[attempt]!.input;
            expect(sent.text).toContain('- mobile:');
            expect(sent.text).not.toContain('- desktop:');
            const [resolved] = (await f.resolveAttachment(sent.attachments![0]!)).attachments;
            expect(resolved?.status).toBe('ready');
            expect(resolved?.status === 'ready' && JSON.parse(resolved.context!)).toMatchObject({
                savedBuild: { viewId: mobile.id, targets: { views: [{ id: mobile.id }] } },
            });
            watchers.get(session.sessionId)!();
            await vi.waitFor(() => expect(page.controls()!.working).toBeUndefined());
        };
        await retry(0);

        const { failedLook: _failedLook, ...next } = partial;
        await f.invoke(DESIGN_ACTION_IDS.builtSave, {
            ...next, requestId: '3a2eb97c-be3e-4547-bf38-86f6f006cd3e', views: [desktop],
        });
        await open(3);
        expect(page.controls()!.missed).toBeUndefined();
        expect(page.controls()!.onTryAgain).toBeUndefined();
        await expect(f.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number: 2, projection: 'failedLook' }))
            .resolves.toMatchObject({ failedLook: partialLook });

        await f.invoke(DESIGN_ACTION_IDS.builtSave, {
            ...next, requestId: '3a2eb97c-be3e-4547-bf38-86f6f006cd3f', observations: [], views: [mobile],
        });
        await open(4);
        expect(page.controls()!.missed).toBeUndefined();
        expect(page.controls()!.onTryAgain).toBeUndefined();
        await f.invoke(DESIGN_ACTION_IDS.builtSave, {
            ...next, requestId: '3a2eb97c-be3e-4547-bf38-86f6f006cd40', views: [desktop],
        });
        await open(5);
        expect(page.controls()!.missed).toBeUndefined();
    } finally { await f.dispose(); }
});

it('lets the open partial Built retry at the same address after the Agent repeats its save', async () => {
    const f = await fixture({ saveSecond: false });
    const clock = vi.spyOn(Date, 'now');
    try {
        const input = { ...f.first, requestId: '3a2eb97c-be3e-4547-bf38-86f6f006cd3d',
            observations: [], failedLook: partialLook, views: [desktop, failedMobile] };
        const now = Date.now();
        clock.mockReturnValue(now);
        await f.invoke(DESIGN_ACTION_IDS.builtSave, input);
        const { page, signal } = buildPage(f);
        await page.refresh();
        await page.controls()!.open(2, signal);
        const retry = page.controls()!.onTryAgain!;
        clock.mockReturnValue(now + 100);
        await expect(f.invoke(DESIGN_ACTION_IDS.builtSave, input)).resolves.toEqual({ number: 2, failedLook: partialLook });
        await expect.soft(retry()).resolves.toBeUndefined();
        expect.soft(f.decisionWrites).toEqual([2]);
        expect(f.sends).toHaveLength(1);
    } finally { clock.mockRestore(); await f.dispose(); }
});

it('returns the saved number when keeping the partial look fails', async () => {
    const f = await fixture({ saveSecond: false, refuseDecisionWrite: true });
    try {
        await expect(f.invoke(DESIGN_ACTION_IDS.builtSave, {
            ...f.first, requestId: '3a2eb97c-be3e-4547-bf38-86f6f006cd3d',
            observations: [], failedLook: partialLook, views: [desktop, failedMobile],
        })).resolves.toEqual({ number: 2 });
        const opened = await f.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number: 2 });
        expect(opened).toMatchObject({ manifest: { views: [{ id: desktop.id, built: imageMetadata }, { id: mobile.id }] } });
        expect(opened).not.toHaveProperty('failedLook');
        expect(f.decisionWrites).toEqual([2]);
    } finally { await f.dispose(); }
});

it('reopens cross-size evidence and lists the provenance of a person’s picture', async () => {
    const f = await fixture();
    try {
        const observation = {
            ...mobileObservation, at: { x: 0.2, y: 0.4 },
            look: { x: 0.1, y: 1.3, width: 0.5 }, designLook: { x: 0.2, y: 0.7, width: 0.6 },
            also: [{ viewId: 'desktop', place: { x: 0.2, y: 0.1, width: 0.25, height: 0.2 } }],
        };
        const capture = { kind: 'simulator', platform: 'ios', deviceId: 'phone', targetLabel: 'iPhone 17 Pro' } as const;
        const saved = await f.invoke(DESIGN_ACTION_IDS.builtSave, {
            ...f.first, requestId: '3a2eb97c-be3e-4547-bf38-86f6f006cd3e', pictureBy: 'person',
            views: [desktop, { ...mobile, capture }], observations: [observation],
        });
        expect(saved).toEqual({ number: 3 });
        await expect(f.invoke(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number: 3 })).resolves.toMatchObject({
            manifest: { pictureBy: 'person', observations: [observation], views: [{}, { built: { capture } }] },
        });
        await expect(f.invoke(DESIGN_ACTION_IDS.builtList, { designArtifactRef })).resolves.toMatchObject({
            builds: [{ number: 3, author: { kind: 'person', accountId: 'requester' }, pictureBy: 'person' },
                { number: 2, author: { kind: 'person', accountId: 'requester' } }, { number: 1 }],
        });
    } finally { await f.dispose(); }
});

it('reuses the input after an uncertain send and assigns a new input to a later answer', async () => {
    let first = true;
    const f = await fixture({
        beforeAction(id) {
            if (id === SESSION_INPUT_HANDOFF_ACTION_ID_V1 && first) {
                first = false;
                throw new PluginError({ code: 'aborted' });
            }
        },
    });
    try {
        const attempts: unknown[] = [];
        const open = createSavedDesignBuildHandoff({
            executeAction(id, value) {
                if (id === DESIGN_ACTION_IDS.mixHandoff) attempts.push(value);
                return f.invoke(id, value);
            },
            async openNewSession() { throw new Error('an existing Session should be used'); },
        });
        const signal = new AbortController().signal;
        await expect(open(savedBuild, { signal })).rejects.toMatchObject({ code: 'aborted' });
        await expect(open(savedBuild, { signal })).resolves.toMatchObject({ kind: 'existing', handoff: { delivered: true } });
        await expect(open(savedBuild, { signal })).resolves.toMatchObject({ kind: 'existing', handoff: { delivered: true } });
        expect(attempts[1]).toEqual(attempts[0]);
        expect(attempts[2]).not.toEqual(attempts[1]);
        expect(f.sends).toHaveLength(2);
    } finally { await f.dispose(); }
});

it('keeps overlapping Repair presses on one request and uses a fresh key after the approval receipt', async () => {
    const f = await fixture();
    try {
        const keys: string[] = [];
        const approval = { kind: 'approval_request_created', artifactId: 'repair-approval', actionId: DESIGN_ACTION_IDS.mixHandoff };
        const release = Promise.withResolvers<typeof approval>();
        const firstSend = Promise.withResolvers<void>();
        const laterRead = Promise.withResolvers<void>();
        let reads = 0;
        const open = createSavedDesignBuildHandoff({
            executeAction(id, value) {
                if (id !== DESIGN_ACTION_IDS.mixHandoff) {
                    return ++reads === 1 ? f.invoke(id, value) : laterRead.promise.then(() => f.invoke(id, value));
                }
                if (!value || typeof value !== 'object' || !('idempotencyKey' in value) || typeof value.idempotencyKey !== 'string') {
                    throw new Error('Repair must include an idempotency key');
                }
                keys.push(value.idempotencyKey);
                firstSend.resolve();
                return release.promise;
            },
            async openNewSession() { throw new Error('an existing Session should be used'); },
        });
        const signal = new AbortController().signal;
        const first = open(savedBuild, { signal });
        const repeat = open(savedBuild, { signal });
        await firstSend.promise;
        release.resolve(approval);
        await first;
        laterRead.resolve();
        for (const result of await Promise.all([first, repeat])) {
            expect(result).toMatchObject({ kind: 'existing', handoff: { approvalPending: approval } });
        }
        expect(keys).toHaveLength(1);
        await open(savedBuild, { signal });
        expect(keys).toHaveLength(2);
        expect(keys[1]).not.toBe(keys[0]);
    } finally { await f.dispose(); }
});
