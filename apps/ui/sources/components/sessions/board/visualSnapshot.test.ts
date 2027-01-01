import { openPlainArtifactRevisionDetailsV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { describe, expect, it } from 'vitest';
import { projectArtifactVisualSnapshotWordsV1 } from '@happier-dev/protocol/artifacts/artifactHtmlDocumentV1';

import { createVisualSnapshotArtifactBoundary } from '@/dev/testkit/harness/visualSnapshotArtifact';

import { openVisualSnapshot } from './visualSnapshot';

const source = { sessionId: 'live-session', itemId: 'live-item', revision: 'r1' };
const fixtureHtml = (value: string) => `<!doctype html><h1>Live account</h1><p>Count ${value}</p>
    <a href="https://example.test/reading">Reading</a><a href="javascript:void(0)">Invalid link</a>`;

describe('Visual snapshot from preview to reopened Artifact', () => {
    it.each(['plain', 'e2ee'] as const)('freezes the preview and recovers a lost create answer in a %s Account', async (mode) => {
        const { create, store, reopen, ids, loseNextCreateAnswer } = await createVisualSnapshotArtifactBoundary(mode);
        let liveValue = '47';
        const capture = { kind: 'hostedHtml' as const,
            read: async () => ({ ok: true as const, html: fixtureHtml(liveValue), unavailablePlaces: 2 }) };
        const opened = await openVisualSnapshot({ source, title: 'Snapshot', create, capture });
        expect(opened).toMatchObject({ ok: true, preview: {
            unavailablePlaces: 2, words: { text: expect.stringContaining('Count 47'), links: [{ label: 'Reading', href: 'https://example.test/reading' }] },
        } });
        if (!opened.ok) throw new Error(opened.code);

        loseNextCreateAnswer();
        const firstPost = opened.post();
        const secondPress = opened.post();
        expect(await firstPost).toEqual({ ok: false, failure: { code: 'outcome_unknown' } });
        expect(await secondPress).toEqual({ ok: false, failure: { code: 'outcome_unknown' } });
        expect(store.list()).toHaveLength(1);
        liveValue = '99'; // The mounted page now displays a new value.
        const retry = await opened.post();
        expect(retry).toMatchObject({ ok: true, value: { artifactId: ids[0] } });
        expect(new Set(ids).size).toBe(1);
        expect(store.list()).toHaveLength(1);

        const artifactId = ids[0]!;
        const { artifact, bundle } = await reopen(artifactId);
        expect(artifact).toMatchObject({ storageMode: mode, rawHeader: { visualSnapshot: { unavailablePlaces: 2 } },
            provenance: { returned: {
                v: 1, at: Date.parse(opened.preview.asOf), by: { kind: 'account', id: 'owner', sessionId: source.sessionId },
                source: { itemId: source.itemId, revision: source.revision },
            } },
        });
        expect(artifact!.rawHeader).not.toHaveProperty('returned');
        expect(bundle).toEqual(opened.preview.bundle);
        expect(projectArtifactVisualSnapshotWordsV1(bundle)).toEqual(opened.preview.words);
        if (mode === 'e2ee') {
            expect(store.read(artifactId)?.header).not.toContain('live-session');
            expect(store.read(artifactId)?.body).not.toContain('Count 47');
        }

        // A new decision to capture the same record revision can keep a different live value.
        const newCapture = await openVisualSnapshot({ source, title: 'Snapshot', create, capture });
        if (!newCapture.ok) throw new Error(newCapture.code);
        expect(newCapture.preview.words.text).toContain('Count 99');
        expect(await newCapture.post()).toMatchObject({ ok: true, value: { artifactId: ids[2] } });
        expect(ids[2]).not.toBe(artifactId);
        expect(store.list()).toHaveLength(2);
    });


    it('uses the admitted person and the source Session Project when input names another Account', async () => {
        const { createPlainArtifactHomeFixture } = await import('@/dev/testkit/harness/artifactStoreBoundary');
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { getStorage } = await import('@/sync/domains/state/storage');
        const { createArtifactActionsClient } = await import('@/components/artifacts/artifactActionsClient');
        const { decodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
        const fixture = await createPlainArtifactHomeFixture('https://snapshot-maker.test', {
            accountId: 'snapshot-admitted-account', currentAccount: true,
        });
        try {
            getStorage().setState({ sessions: {
                [source.sessionId]: createSessionFixture({ id: source.sessionId, serverId: fixture.home.id, projectKey: 'source-project' }),
            } });
            const client = createArtifactActionsClient({ serverId: fixture.home.id, accountId: 'snapshot-admitted-account' });
            const artifactId = 'c0d2f28b-25c7-4e8d-a852-7e64d8ef0739';
            const opened = await openVisualSnapshot({ source, title: 'Snapshot',
                capture: { kind: 'hostedHtml', read: async () => ({ ok: true, html: fixtureHtml('47'), unavailablePlaces: 0 }) },
                create: (input, operation) => client.createArtifact({
                    ...input, artifactId,
                    header: { ...input.header, projectKey: 'pretend-project', returned: {
                        v: 1, at: 1, by: { kind: 'account', id: 'other-account', sessionId: 'other-session' },
                        forSessionId: 'other-session', source: { itemId: 'other-item', revision: 'other-revision' },
                    } },
                }, operation),
            });
            if (!opened.ok) throw new Error(opened.code);
            expect(await opened.post()).toMatchObject({ ok: true });
            const row = fixture.boundary.read(artifactId);
            expect(row).not.toBeNull();
            const details = openPlainArtifactRevisionDetailsV1({ artifactId, bodyVersion: 1, provenance: row!.provenance });
            expect(details).toMatchObject({
                projectKey: 'source-project',
                returned: {
                    v: 1, at: Date.parse(opened.preview.asOf),
                    by: { kind: 'account', id: 'snapshot-admitted-account', sessionId: source.sessionId },
                    source: { itemId: source.itemId, revision: source.revision },
                },
            });
            expect(details).not.toHaveProperty('returned.forSessionId');
            expect(Object.keys(decodePlainArtifactStoredContent(row!.header) as object)).not.toEqual(expect.arrayContaining(['projectKey']));
        } finally { await fixture.dispose(); }
    });

    it('uses the existing frozen preview for a declarative card and surfaces the capture owner failure', async () => {
        const create = async () => { throw new Error('Capture must not write an Artifact'); };
        const unavailable = await openVisualSnapshot({ source, title: 'Snapshot', create, capture: { kind: 'hostedHtml' } });
        expect(unavailable).toEqual({ ok: false, code: 'frame_missing' });
        const opened = await openVisualSnapshot({
            source, title: 'Snapshot', create,
            capture: { kind: 'declarative', read: () => ({
                document: { version: 1, root: { kind: 'group', title: 'Readings', children: [
                    { kind: 'metric', label: 'Count', data: { kind: 'value', value: { count: 47 } },
                        value: { path: ['count'], type: 'number' } },
                ] } },
                frozenByPath: new Map(), digests: [], readIdentity: 'reading-1', readAuthorized: true, current: true,
                refresh: async () => {},
            }) },
        });
        expect(opened).toMatchObject({ ok: true, preview: {
            declarative: { asOf: expect.any(String) },
            words: { text: expect.stringMatching(/Readings[\s\S]+Count[\s\S]+47/u), links: [] },
        } });
    });

    it('keeps the counted groups of a visual', async () => {
        const { create } = await createVisualSnapshotArtifactBoundary('plain');
        const text = (key: string) => ({ path: [key], type: 'string' as const });
        const opened = await openVisualSnapshot({
            source, title: 'Snapshot', create,
            capture: { kind: 'declarative', read: () => ({
                document: { version: 1, root: { kind: 'countedGroups', label: 'Questions', rows: [],
                    data: { kind: 'value', value: [{ name: 'Deliveries', count: 12, example: 'Where is my parcel?', state: 'needsYou' }] },
                    name: text('name'), count: { path: ['count'], type: 'number' }, example: text('example'), state: text('state') } },
                frozenByPath: new Map(), digests: [], readIdentity: 'reading-2', readAuthorized: true, current: true,
                refresh: async () => {},
            }) },
        });
        if (!opened.ok) throw new Error(opened.code);
        expect(opened.preview.words.text).toMatch(/Questions[\s\S]+Deliveries[\s\S]+12[\s\S]+Where is my parcel\?/u);
    });
});
