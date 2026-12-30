import { describe, expect, it } from 'vitest';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import type { DesignBuildManifestV1 } from '../artifacts/designBuildManifestV1.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { designBuildActions } from './designBuildActions.js';

const { [DESIGN_ACTION_IDS.builtRead]: read, [DESIGN_ACTION_IDS.builtAccept]: accept } = designBuildActions;
type BuildHost = NonNullable<PluginAccountActionContext['services']['designBuilds']>;
type HistoryEntry = NonNullable<Awaited<ReturnType<BuildHost['read']>>['decisionHistory']>['earlier'][number];

const designArtifactRef = { kind: 'artifact', serverId: 'home', artifactId: 'design' } as const;

function manifest(sha256: string, id: string, text: string): DesignBuildManifestV1 {
    return {
        v: 1, design: designArtifactRef,
        author: { kind: 'person', accountId: 'author' },
        selection: { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 } },
        views: [{
            id: 'view', frameId: 'frame', viewportId: 'phone', modeId: 'light',
            reference: { blobId: '8d277ec0-01ed-4db4-b4ac-a73c780a7fa4', width: 10, height: 10, mime: 'image/png', sizeBytes: 10, sha256 },
        }],
        observations: [
            { id, number: 1, text, viewId: 'view', continuity: { placeId: 'header', conditionId: 'wrapping' } },
            { id: 'other', number: 2, text: 'Can we improve the spacing?', viewId: 'view' },
        ],
    };
}

const accepted = (...ids: string[]) => ({ v: 1, decisions: Object.fromEntries(ids.map(id => [id, 'accepted'])) });

function context(designBuilds: Pick<BuildHost, 'read'> & Partial<Pick<BuildHost, 'putDecisions'>>) {
    return { services: { designBuilds } } as PluginAccountActionContext;
}

describe('Design Build Actions', () => {
    it.each([0, 20])('opens an exact picture without requesting decisions across %i earlier Builds', async earlierCount => {
        const selected = manifest('b'.repeat(64), 'current', 'This picture remains readable');
        const image = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
        let decisionRecordsRead = 0;
        const host = context({
            async read(design, number, selectPicture, options) {
                expect(design).toEqual(designArtifactRef);
                expect(number).toBe(25);
                if (options?.includeDecisions) {
                    decisionRecordsRead += earlierCount;
                    if (earlierCount > 0) throw new Error('an earlier decision is unreadable');
                }
                expect(options).toBeUndefined();
                const { blobId, sha256, sizeBytes, mime } = selected.views[0]!.reference!;
                expect(selectPicture?.(selected)).toEqual({ blobId, sha256, sizeBytes, mime });
                return { number, createdAt: 0, bytes: image.length, manifest: selected, picture: image };
            },
        });
        await expect(read.run({ designArtifactRef, number: 25, picture: { viewId: 'view', kind: 'reference' } }, host))
            .resolves.toEqual({ number: 25, manifest: selected, picture: { data: 'iVBORw==', mime: 'image/png' } });
        expect(decisionRecordsRead).toBe(0);
    });

    it.each(['unreadable transport', 'invalid manifest', 'invalid decisions'] as const)(
        'opens the selected Build and preserves its direct answer with %s in its earlier history', async failure => {
            const first = manifest('b'.repeat(64), 'old', 'An inherited answer');
            const selected = manifest('b'.repeat(64), 'new', 'A different current answer');
            const earlier: HistoryEntry[] = [{ number: 1, manifest: first, decisions: accepted('old') }];
            if (failure === 'invalid manifest') earlier.push({ number: 2, manifest: null, decisions: accepted('old') });
            if (failure === 'invalid decisions') earlier.push({ number: 2, manifest: first, decisions: { v: 2 } });
            let version = 7;
            let stored: unknown = accepted('other');
            const host = context({
                async read(_design, number, selectPicture, options) {
                    expect(selectPicture).toBeUndefined();
                    expect(options).toMatchObject({ includeDecisions: true });
                    return { number, createdAt: 0, bytes: 0, manifest: selected,
                        decisionSnapshot: { version, decisions: stored },
                        decisionHistory: { earlier, incomplete: failure === 'unreadable transport' } };
                },
                async putDecisions(input) {
                    expect(input.expectedVersion).toBe(version);
                    stored = structuredClone(input.decisions);
                    version++;
                },
            });
            const address = { designArtifactRef, number: 3 };
            const other = { state: 'accepted', fromBuild: 3, note: 'Can we improve the spacing?' };
            await expect(read.run(address, host)).resolves.toEqual({
                number: 3, manifest: selected, decisions: { other }, decisionsIncomplete: true,
            });
            const decisions = { other, new: { state: 'accepted', fromBuild: 3, note: 'A different current answer' } };
            await expect(accept.run({ ...address, observationId: 'new' }, host)).resolves.toEqual({
                number: 3, decisions, decisionsIncomplete: true,
            });
            expect(stored).toEqual(accepted('other', 'new'));
            await expect(read.run(address, host)).resolves.toEqual({
                number: 3, manifest: selected, decisions, decisionsIncomplete: true,
            });
        },
    );

    it.each(['unreadable', 'invalid'] as const)('opens the Build and refuses to replace an %s current answer', async failure => {
        const selected = manifest('b'.repeat(64), 'current', 'Keep the current snapshot readable');
        const host = context({
            async read(_design, number) {
                return { number, createdAt: 0, bytes: 0, manifest: selected,
                    ...(failure === 'invalid' ? { decisionSnapshot: { version: 5, decisions: { v: 2 } } } : {}),
                    decisionHistory: { earlier: [], incomplete: false } };
            },
            async putDecisions() { throw new Error('the unreadable snapshot must not be overwritten'); },
        });
        const address = { designArtifactRef, number: 3 };
        await expect(read.run(address, host)).resolves.toEqual({
            number: 3, manifest: selected, decisions: {}, decisionsIncomplete: true,
        });
        await expect(accept.run({ ...address, observationId: 'current' }, host))
            .rejects.toMatchObject({ code: 'artifact_content_unavailable' });
    });

    it('preserves multiple answers from earlier Builds when the person answers a new question', async () => {
        const first = manifest('a'.repeat(64), 'older-wrap', 'Earlier wrap');
        const second = manifest('a'.repeat(64), 'new-wrap', 'Same wrap');
        const selected = manifest('a'.repeat(64), 'current-wrap', 'Still the same wrap');
        const spacing = { id: 'spacing', number: 3, viewId: 'view', text: 'Keep this spacing',
            continuity: { placeId: 'main', conditionId: 'spacing' } };
        second.observations!.push(spacing);
        selected.observations!.push(spacing);
        let stored: unknown;
        const host = context({
            async read(_design, number, _selectPicture, options) {
                expect(options).toMatchObject({ includeDecisions: true });
                return { number, createdAt: 0, bytes: 0, manifest: selected,
                    decisionSnapshot: { version: stored === undefined ? 0 : 1, decisions: stored },
                    decisionHistory: { earlier: [
                        { number: 1, manifest: first, decisions: accepted('older-wrap') },
                        { number: 2, manifest: second, decisions: accepted('spacing') },
                    ], incomplete: false } };
            },
            async putDecisions(input) {
                expect(input.expectedVersion).toBe(0);
                stored = structuredClone(input.decisions);
            },
        });
        const address = { designArtifactRef, number: 3 };
        const inherited = {
            'current-wrap': { state: 'accepted', fromBuild: 1, note: 'Earlier wrap' },
            spacing: { state: 'accepted', fromBuild: 2, note: 'Keep this spacing' },
        };
        await expect(read.run(address, host)).resolves.toEqual({ number: 3, manifest: selected, decisions: inherited });
        await accept.run({ ...address, observationId: 'other' }, host);
        expect(stored).toEqual(accepted('other'));
        await expect(read.run(address, host)).resolves.toEqual({
            number: 3, manifest: selected,
            decisions: { ...inherited, other: { state: 'accepted', fromBuild: 3, note: 'Can we improve the spacing?' } },
        });
    });
    it('reopens the saved observation from the later public Build and preserves the other open question', async () => {
        const first = manifest('a'.repeat(64), 'first', 'Keep the earlier wrap');
        const next = manifest('b'.repeat(64), 'next', 'The wrap has changed');
        const saved = new Map<number, { version: number; decisions: unknown }>();
        // Boundary fixture for the invocation host. Each read is a new opening of saved content.
        const host = context({
            async read(_design, number) {
                return { number, createdAt: 0, bytes: 0, manifest: number === 1 ? first : next,
                    decisionSnapshot: { version: saved.get(number)?.version ?? 0, decisions: saved.get(number)?.decisions },
                    decisionHistory: { incomplete: false,
                        earlier: number === 1 ? [] : [{ number: 1, manifest: first, decisions: saved.get(1)?.decisions }] } };
            },
            async putDecisions(input) {
                const version = input.expectedVersion + 1;
                saved.set(input.number, { version, decisions: structuredClone(input.decisions) });
            },
        });
        await accept.run({ designArtifactRef, number: 1, observationId: 'first' }, host);
        await expect(read.run({ designArtifactRef, number: 2 }, host)).resolves.toMatchObject({
            number: 2, manifest: next, decisions: { next: { state: 'to_confirm', fromBuild: 1, note: 'Keep the earlier wrap' } },
        });
        await expect(accept.run({ designArtifactRef, number: 2, observationId: 'next' }, host)).resolves.toEqual({
            number: 2, decisions: { next: { state: 'accepted', fromBuild: 2, note: 'The wrap has changed' } },
        });
        await expect(accept.run({ designArtifactRef, number: 2, observationId: 'next', accepted: false }, host)).resolves.toEqual({
            number: 2, decisions: {},
        });
        await expect(read.run({ designArtifactRef, number: 2 }, host)).resolves.toEqual({
            number: 2, manifest: next, decisions: {},
        });
    });
});

it('records and retracts repair entries alongside a fine answer and a failed look', async () => {
    const selected = manifest('b'.repeat(64), 'label', 'Label wraps');
    let version = 0;
    let stored: unknown;
    const host = context({
        async read(_design, number) {
            return { number, createdAt: 0, bytes: 0, manifest: selected,
                decisionSnapshot: { version, decisions: stored },
                decisionHistory: { earlier: [], incomplete: false } };
        },
        async putDecisions(input) {
            expect(input.expectedVersion).toBe(version++);
            stored = structuredClone(input.decisions);
        },
    });
    const address = { designArtifactRef, number: 2 };
    const repair = { kind: 'repair', sessionId: 'session', at: 1, observationId: 'label' };
    const drawing = { kind: 'repair', sessionId: 'session', at: 2,
        drawing: { viewId: 'view', strokes: [[{ x: 0.1, y: 0.2 }]], place: { x: 0.1, y: 0.2, width: 0, height: 0 }, words: 'This label' } };
    const failedLook = { kind: 'failedLook', sessionId: 'agent', at: 3, title: 'The app did not start', reason: 'Missing simulator', viewIds: [] };
    await accept.run({ ...address, update: repair }, host);
    await accept.run({ ...address, update: drawing }, host);
    await accept.run({ ...address, observationId: 'label' }, host);
    await accept.run({ ...address, update: failedLook }, host);
    await expect(read.run(address, host)).resolves.toMatchObject({
        repairs: [repair, drawing], failedLook, decisions: { label: { state: 'accepted' } },
    });
    await expect(accept.run({ ...address, update: repair, remove: true }, host)).resolves.toMatchObject({
        repairs: [drawing], failedLook, decisions: { label: { state: 'accepted' } },
    });
    const lastWrite = { ...failedLook, at: 2, reason: 'Missing device' };
    await accept.run({ ...address, update: lastWrite }, host);
    await expect(read.run(address, host)).resolves.toMatchObject({ failedLook: lastWrite });
    await expect(accept.run({ ...address, update: { ...repair, observationId: 'missing' } }, host))
        .rejects.toMatchObject({ code: 'artifact_design_build_observation_not_found' });
});

it('projects the first later Builds by continuity and by the drawing repair Session', async () => {
    const selected = manifest('b'.repeat(64), 'label', 'This wraps');
    const first = manifest('b'.repeat(64), 'renamed', 'It still wraps');
    const views = selected.views.map(view => ({ ...view, built: view.reference }));
    const unrelated = { ...selected, views, sessionId: 'other-agent', observations: [] };
    const fixed = { ...selected, views, sessionId: 'repair-agent', observations: [] };
    const repair = { kind: 'repair', sessionId: 'repair-agent', at: 50,
        drawing: { strokes: [[{ x: 0.1, y: 0.2 }]], place: { x: 0.1, y: 0.2, width: 0, height: 0 }, words: 'This label' } };
    const host = context({
        async read(_design, number, _selectPicture, options) {
            expect(options).toMatchObject({ includeDecisions: true, includeLaterBuilds: true });
            return { number, createdAt: 0, bytes: 0, manifest: selected,
                decisionSnapshot: { version: 1, decisions: { v: 1, decisions: {}, repairs: [repair] } },
                decisionHistory: { earlier: [], incomplete: false },
                laterBuilds: { entries: [
                    { number: 5, createdAt: 80, manifest: fixed },
                    { number: 2, createdAt: 10, manifest: { ...first, sessionId: 'repair-agent' } },
                    { number: 3, createdAt: 60, manifest: unrelated },
                    { number: 4, createdAt: 70, manifest: fixed },
                ], incomplete: false } };
        },
    });
    await expect(read.run({ designArtifactRef, number: 1 }, host)).resolves.toMatchObject({
        rightSinceByObservation: { label: 3 }, repairs: [{ ...repair, rightSinceBuild: 4 }],
    });
});
