import { describe, expect, it } from 'vitest';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { createPageEditorRecord, type PageEditorRecordDraft, type PageEditorRecordPorts } from './record';

const target = { environmentId: 'staging', key: 'checkout-heading' };
const draft: PageEditorRecordDraft = {
    name: 'Checkout heading',
    pageAddress: 'https://shop.example/checkout',
    where: 'thisPage',
    versions: [{
        id: 'a',
        name: 'Shorter heading',
        entries: [
            { id: 'wording', by: { kind: 'person' }, hidden: false, device: 'both', partKind: 'text', partName: 'Heading',
                payload: { kind: 'text', target: { kind: 'id', id: 'title', matchCount: 1 }, text: 'Checkout' } },
            { id: 'style', by: { kind: 'agent', sessionId: 'session', agentId: 'agent', turnId: 'turn' },
                hidden: false, device: 'computers', partKind: null, partName: null, payload: { kind: 'css', text: '#title { color: green }' } },
        ],
    }],
};

function createHomeBoundary(publication: PageEditorRecordPorts['publish'] = undefined) {
    let privateHalf: PageEditorRecordDraft | undefined;
    let revision: number | null = null;
    const conflict = { ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict', requestId: 'request-stale' } satisfies ActionExecuteFailure;
    const ports: PageEditorRecordPorts = {
        save: async input => {
            if (input.key !== target.key || input.environmentId !== target.environmentId || input.expectedRevision !== revision) return conflict;
            privateHalf = structuredClone(input.draft);
            revision = (revision ?? 0) + 1;
            return { ok: true, result: { revision } };
        },
        reopen: async input => ({ ok: true, result: privateHalf && revision !== null && input.key === target.key
            && input.environmentId === target.environmentId ? { draft: structuredClone(privateHalf), publication: null, revision } : null }),
        ...(publication ? { publish: publication } : {}),
        turnOff: async input => {
            if (input.key !== target.key || input.environmentId !== target.environmentId || input.expectedRevision !== revision) return conflict;
            revision = (revision ?? 0) + 1;
            return { ok: true, result: { revision } };
        },
    };
    return { ports, conflict };
}

describe('page editor record', () => {
    it('reopens the private ordered entries with their authors and keeps a stale turn-off refusal unchanged', async () => {
        const home = createHomeBoundary();
        const editor = createPageEditorRecord(target, home.ports);
        expect(await editor.reopen()).toEqual({ kind: 'ok', value: null });
        expect(await editor.save(null, draft)).toEqual({ kind: 'ok', value: { revision: 1 } });

        const reopened = createPageEditorRecord(target, home.ports);
        expect(await reopened.reopen()).toEqual({ kind: 'ok', value: { draft, publication: null, revision: 1 } });
        expect(await reopened.turnOff(2)).toEqual({ kind: 'changed', failure: home.conflict });
        expect(await reopened.turnOff(1)).toEqual({ kind: 'ok', value: { revision: 2 } });
        expect(await reopened.reopen()).toEqual({ kind: 'ok', value: { draft, publication: null, revision: 2 } });
    });

    it('leaves a saved draft private when no immutable publication owner is available', async () => {
        const home = createHomeBoundary();
        const editor = createPageEditorRecord(target, home.ports);
        expect(await editor.save(null, draft)).toEqual({ kind: 'ok', value: { revision: 1 } });
        expect(await editor.publish(1, draft, 'a', { name: 'Review first', audience: 'onlyUs', share: null, compareWithToday: false }))
            .toEqual({ kind: 'unavailable', block: 'revisionPublishingUnavailable' });
        expect(await editor.reopen()).toEqual({ kind: 'ok', value: { draft, publication: null, revision: 1 } });
    });

    it('passes the chosen page, version, audience, name and revision through the publisher and keeps its refusal', async () => {
        const refusal = { ok: false, errorCode: 'deployment_access_denied', error: 'deployment_access_denied', requestId: 'request-denied' } satisfies ActionExecuteFailure;
        const editor = createPageEditorRecord(target, createHomeBoundary(async input => {
            expect(input).toEqual({ ...target, expectedRevision: 7, draft: { ...draft, name: 'For colleagues' },
                versionId: 'a', audience: 'share', share: 37, compareWithToday: true });
            return refusal;
        }).ports);
        expect(await editor.publish(7, draft, 'a', { name: 'For colleagues', audience: 'share', share: 37, compareWithToday: true }))
            .toEqual({ kind: 'refused', failure: refusal });
    });

    it('refuses a share percentage outside the allowed audience or whole-number range', async () => {
        const editor = createPageEditorRecord(target, createHomeBoundary(async () => ({ ok: true, result: { revision: 1 } })).ports);
        const input = { name: 'Partial rollout', compareWithToday: false };
        for (const share of [null, 0, 100, 1.5, NaN]) {
            expect(await editor.publish(null, draft, 'a', { ...input, audience: 'share', share }))
                .toEqual({ kind: 'refused', reason: 'invalidShare' });
        }
        for (const audience of ['onlyUs', 'everybody'] as const) {
            expect(await editor.publish(null, draft, 'a', { ...input, audience, share: 10 }))
                .toEqual({ kind: 'refused', reason: 'invalidShare' });
        }
        for (const share of [1, 99]) {
            expect(await editor.publish(null, draft, 'a', { ...input, audience: 'share', share }))
                .toEqual({ kind: 'ok', value: { revision: 1 } });
        }
    });
});
