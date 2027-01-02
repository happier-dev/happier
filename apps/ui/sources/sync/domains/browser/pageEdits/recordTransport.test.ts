import { DeploymentVersionSaveInputV1Schema } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { DEPLOYMENT_VERSION_ORIGIN_UNVERIFIED_REASON_V1 } from '@happier-dev/protocol/deployments/deploymentVersionRefusalsV1';
import { describe, expect, it } from 'vitest';

import { projectDeploymentVersionReadRow } from '@/components/projects/deployments/versions/deploymentVersionReadRow';
import { deploymentVersionEvents, projectDeploymentEvents } from '@/components/projects/deployments/versions/projectDeploymentEvents';

import { preparePageEditorPages, preparePageEditorServing } from './publication';
import type { PageEditorRecordDraft } from './record';
import type { PageEditorPublishInput } from './types';
import { createPageEditorRecordTransport, type AdmittedPageEditorVersionActions, type PreparePageEditorPublication } from './recordTransport';

const target = { key: 'checkout-event', environmentId: 'staging' };
const pageAddress = 'https://shop.example/checkout';
const draft: PageEditorRecordDraft = {
    name: 'Checkout events',
    pageAddress,
    where: { pattern: '/checkout' },
    versions: [{
        id: 'a', name: 'Count checkout',
        entries: [
            { id: 'checkout', by: { kind: 'person' }, hidden: false, device: 'both', partKind: null, partName: null,
                payload: { kind: 'event', rule: { kind: 'pageOpen', name: 'checkout' } } },
            { id: 'former', by: { kind: 'agent', sessionId: 'session', agentId: 'agent', turnId: 'turn' },
                hidden: true, device: 'phones', allMatches: true, partKind: null, partName: null,
                payload: { kind: 'css', text: 'main { color: red }' } },
        ],
    }],
};

type Prepared = Parameters<AdmittedPageEditorVersionActions['prepareDraft']>[1];

type Row = Extract<Awaited<ReturnType<AdmittedPageEditorVersionActions['read']>>, { ok: true }>['result'];

function createHomeBoundary(
    priorPublication: { revision: number; accountId: string; publishedAtMs: number } | null,
    existing?: Prepared,
    audience: Exclude<Row, null | { kind: 'approval_request_created' }>['audience']
        = priorPublication ? { us: false, share: 100, people: [], groups: [] } : undefined,
) {
    const updated = { artifactId: 'private-artifact', headerVersion: 1, bodyVersion: 2 };
    let row: Exclude<Row, { kind: 'approval_request_created' }> = existing
        ? { revision: priorPublication?.revision ?? 1, content: updated, latestPublication: priorPublication, audience, serving: null }
        : null;
    let privateCopy = existing;
    const cause = { phase: 'deployment.artifact.revision', errorClass: 'TypeError', errorCode: 'deployment_conflict', httpStatus: null } as const;
    let ignoreVersion = false;
    const actions: AdmittedPageEditorVersionActions = {
        readComparisonAddress: async () => ({ ok: true, result: { environmentName: 'Staging', production: false } }),
        read: async input => ({ ok: true, result: input.key === target.key && input.environmentId === target.environmentId ? row : null }),
        prepareDraft: async (_environmentId, content) => {
            privateCopy = structuredClone(content);
            return { ok: true, result: { content: updated } };
        },
        openDraft: async (_environmentId, ref) => {
            if (ignoreVersion || !privateCopy || ref.bodyVersion !== updated.bodyVersion) {
                return { ok: false, error: 'deployment_conflict', failureCause: cause };
            }
            return { ok: true, title: privateCopy.title ?? '', content: structuredClone(privateCopy) };
        },
        save: async input => {
            if (!DeploymentVersionSaveInputV1Schema.safeParse({ ...input, serverId: 'home' }).success) {
                return { ok: false, error: 'invalid_parameters', errorCode: 'invalid_parameters' };
            }
            if (input.key !== target.key || input.environmentId !== target.environmentId ||
                input.content?.artifactId !== updated.artifactId) {
                return { ok: false, error: 'Wrong effect', errorCode: 'deployment_invalid' };
            }
            if (input.expectedRevision !== (row?.revision ?? priorPublication?.revision ?? null)) {
                return { ok: false, error: 'Stale draft', errorCode: 'deployment_conflict' };
            }
            const revision = (row?.revision ?? priorPublication?.revision ?? 0) + 1;
            row = { revision, content: updated, audience,
                latestPublication: input.serving ? { revision, accountId: 'publisher', publishedAtMs: 54321 } : row?.latestPublication,
                serving: input.serving ? { ...input.serving, test: null } : row?.serving ?? null,
            };
            return { ok: true, result: { ...target, revision } };
        },
        turnOff: async () => ({ ok: false, error: 'Denied', errorCode: 'deployment_access_denied' }),
    };
    return { actions, cause, storedDraft: () => privateCopy, conflictOnOpen: () => { ignoreVersion = true; } };
}

describe('page editor record transport', () => {
    it('keeps an unchecked address distinct from an Action refusal and leaves the draft unpublished', async () => {
        const { actions, storedDraft } = createHomeBoundary(null);
        const unchecked = createPageEditorRecordTransport(target, actions, async () => ({
            ok: false, reason: 'addressNotChecked',
        }));
        const inputs: PageEditorPublishInput = { audience: 'onlyUs', share: null, compareWithToday: false, name: draft.name ?? '' };
        expect(await unchecked.publish(null, draft, 'a', inputs)).toEqual({ kind: 'refused', reason: 'addressNotChecked' });
        expect(storedDraft()).toBeUndefined();

        const denial = { ok: false, errorCode: 'deployment_access_denied', error: 'Denied', requestId: 'home-denial' } as const;
        const denied = createPageEditorRecordTransport(target, actions, async () => denial);
        expect(await denied.publish(null, draft, 'a', inputs)).toEqual({ kind: 'refused', failure: denial });

        const originFailure = { ...denial, details: { reason: DEPLOYMENT_VERSION_ORIGIN_UNVERIFIED_REASON_V1 } } as const;
        const originActions: AdmittedPageEditorVersionActions = { ...actions, save: async () => originFailure };
        const origin = createPageEditorRecordTransport(target, originActions, async () => ({ ok: true, result: {
            pageFiles: [], serving: { versions: [{ id: 'original', value: { kind: 'text', text: 'Today' } }], originalVersionId: 'original', rules: [], allowedOrigins: [] },
        } }));
        expect(await origin.publish(null, draft, 'a', inputs)).toEqual({ kind: 'refused', reason: 'addressNotChecked' });
    });

    it('reopens a first private draft by the event key with authors and hidden entries intact', async () => {
        const { actions } = createHomeBoundary(null);
        const first = createPageEditorRecordTransport(target, actions);
        expect(await first.save(null, draft)).toEqual({ kind: 'ok', value: { ...target, revision: 1 } });

        const reopened = createPageEditorRecordTransport(target, actions);
        expect(await reopened.reopen()).toEqual({ kind: 'ok', value: { draft, revision: 1, publication: null } });
        const elsewhere = createPageEditorRecordTransport({ ...target, key: 'different-event' }, actions);
        expect(await elsewhere.reopen()).toEqual({ kind: 'ok', value: null });
    });

    it('leaves the publication revision in place after a private save and preserves an exact Artifact refusal', async () => {
        const { actions, cause, conflictOnOpen } = createHomeBoundary({ revision: 2, accountId: 'publisher', publishedAtMs: 54321 }, existing);
        const editor = createPageEditorRecordTransport(target, actions);
        expect(await editor.save(2, draft)).toMatchObject({ kind: 'ok', value: { revision: 3 } });
        expect(await editor.reopen()).toEqual({
            kind: 'ok',
            value: { revision: 3, draft, publication: { audience: 'everybody', revision: 2, share: 100, named: [] } },
        });
        conflictOnOpen();
        expect(await editor.reopen()).toEqual({
            kind: 'changed',
            failure: { ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict', failureCause: cause },
        });
    });
});

const existing: Prepared = {
    title: draft.name,
    sentence: 'Record summary',
    choices: [{ id: 'outside-editor', name: 'External version', sentence: null },
        { id: 'a', name: 'Count checkout', sentence: 'Choice summary' }],
    pageEditor: { pageAddress, where: draft.where, versions: draft.versions.map(version => ({ ...version, entries: [...version.entries] })) },
    pageAddress: 'https://shop.example/other',
    pageEvents: [],
    pages: [],
    links: { session: { id: 'builder-session' } },
    testReading: {
        decision: 'manual',
        comparison: {
            versions: [{ version: 'a', share: 5000, needed: 50 }, { version: 'outside-editor', share: 5000, needed: 50 }],
            goal: { id: 'goal', kind: 'rate', direction: 'higher', unit: 'rate', windowMs: 10, step: { event: 'checkout' } },
            furtherGoals: [], limits: [],
        },
    },
};

const preparePublication: PreparePageEditorPublication = async (input, current) => {
    const pages = preparePageEditorPages({ ...input, homeUrl: 'https://home.example' });
    if (!pages) throw new Error('Expected published page files');
    return { ok: true, result: preparePageEditorServing({ ...input, pages, current, domainId: 'shop-domain' }) };
};
const publicationInput: PageEditorPublishInput = { name: 'Checkout opened', audience: 'everybody', share: null, compareWithToday: false };
const checkoutEvent = { versionId: 'a', ruleId: 'checkout', name: 'checkout', meaning: publicationInput.name, address: pageAddress, pathIndex: 0 };
const outsideEvent = { ...checkoutEvent, versionId: 'outside-editor', ruleId: 'outside-rule', name: 'outside', address: 'https://shop.example/other' };
const withOtherVersion: PageEditorRecordDraft = { ...draft, versions: [
    { ...draft.versions[0]!, entries: [...draft.versions[0]!.entries, {
        ...draft.versions[0]!.entries[0]!, hidden: true, id: 'hidden-rule', payload: { kind: 'event', rule: { kind: 'pageOpen', name: 'hidden' } },
    }] },
    { id: 'b', entries: [{ ...draft.versions[0]!.entries[0]!, id: 'confirm-rule', payload: { kind: 'event', rule: { kind: 'pageOpen', name: 'confirm' } } }] },
] };
const otherVersionEvent = { ...checkoutEvent, versionId: 'b', ruleId: 'confirm-rule', name: 'confirm' };

it('updates declarations only when publishing and keeps events from versions outside the editor', async () => {
    const { actions, storedDraft } = createHomeBoundary(null, { ...existing,
        pageEvents: [outsideEvent, otherVersionEvent],
        pageEditor: { ...existing.pageEditor!, versions: withOtherVersion.versions.map(version => ({ ...version, entries: [...version.entries] })) },
    });
    const editor = createPageEditorRecordTransport(target, actions, preparePublication);
    expect(await editor.publish(1, withOtherVersion, 'a', publicationInput)).toMatchObject({ kind: 'ok', value: { revision: 2 } });
    expect.soft(storedDraft()?.pageEvents).toEqual([outsideEvent, checkoutEvent]);

    const withoutEvents = { ...withOtherVersion, versions: withOtherVersion.versions.map(version => ({ ...version, entries: [] })) };
    expect(await editor.save(2, withoutEvents)).toMatchObject({ kind: 'ok', value: { revision: 3 } });
    expect.soft(storedDraft()?.pageEvents).toEqual([outsideEvent, checkoutEvent]);
    expect(await editor.publish(3, withoutEvents, 'a', publicationInput)).toMatchObject({ kind: 'ok', value: { revision: 4 } });
    expect(storedDraft()?.pageEvents).toEqual([outsideEvent]);
});

it('does not name an event after a change that also rewrites the page', async () => {
    const { actions, storedDraft } = createHomeBoundary(null);
    const editor = createPageEditorRecordTransport(target, actions, preparePublication);
    const rewritten = { ...draft, versions: [{ ...draft.versions[0]!, entries: [...draft.versions[0]!.entries, {
        ...draft.versions[0]!.entries[0]!, id: 'accent', payload: { kind: 'css' as const, text: 'button { color: red }' } }] }] };
    expect(await editor.publish(null, rewritten, 'a', { ...publicationInput, name: 'Winter checkout' })).toMatchObject({ kind: 'ok' });
    expect(storedDraft()?.pageEvents).toEqual([{ ...checkoutEvent, meaning: null }]);
});

it('prepares declarations for each comparison page without saving them', async () => {
    const { actions, storedDraft } = createHomeBoundary(null);
    const editor = createPageEditorRecordTransport(target, actions, preparePublication);
    const prepared = await editor.prepareComparison(null, withOtherVersion, 'a', { ...publicationInput, compareWithToday: true });
    expect(prepared).toMatchObject({ kind: 'ok', value: { draft: { pageEvents: [checkoutEvent, otherVersionEvent] } } });
    expect(storedDraft()).toBeUndefined();
});

it('lists a published page event with zero arrivals', async () => {
    const { actions, storedDraft } = createHomeBoundary(null);
    const editor = createPageEditorRecordTransport(target, actions, preparePublication);
    expect(await editor.publish(null, draft, 'a', publicationInput)).toMatchObject({ kind: 'ok' });
    const read = await actions.read(target);
    if (!read.ok || !read.result || 'kind' in read.result || !read.result.serving) throw new Error('Expected a published row');
    const serving = read.result.serving;
    const projected = projectDeploymentVersionReadRow({
        ...read.result, ...target, environmentName: 'Staging', production: false, mayChange: true,
        changedAtMs: 1, lastAskedOnDay: null, serving,
    }, serving, storedDraft() ?? null);
    const { references, declarations } = deploymentVersionEvents([{ projectSourceId: 'shop', key: target.key,
        title: projected.title, sentence: projected.sentence, environments: [projected.environment] }], target.environmentId);
    expect(projectDeploymentEvents([], [], references, declarations)).toMatchObject([{
        name: 'checkout', meaning: publicationInput.name, source: 'page', total: 0, waitsForFirst: true, place: { address: pageAddress, key: target.key },
    }]);
});

it('preserves the rest of the draft when saving reopened editor changes', async () => {
    const { actions, storedDraft } = createHomeBoundary(null, existing);
    const editor = createPageEditorRecordTransport(target, actions);
    const reopened = await editor.reopen();
    if (reopened.kind !== 'ok' || !reopened.value) throw new Error('Expected the stored editor draft');
    const changed = { ...reopened.value.draft, name: 'Renamed', versions: [{ ...draft.versions[0]!, name: 'Renamed choice' }] };
    expect(await editor.save(reopened.value.revision, changed)).toMatchObject({ kind: 'ok', value: { revision: 2 } });
    expect(storedDraft()).toEqual({ ...existing, title: changed.name,
        choices: [existing.choices[0], { ...existing.choices[1], name: 'Renamed choice' }],
        pageEditor: { pageAddress, where: draft.where, versions: changed.versions },
    });
});

it('refuses to write when the existing draft could not be opened', async () => {
    const { actions, conflictOnOpen, storedDraft } = createHomeBoundary(null, existing);
    const editor = createPageEditorRecordTransport(target, actions);
    conflictOnOpen();
    const refusal = await editor.reopen();
    expect(refusal).toMatchObject({ kind: 'changed' });
    expect(await editor.save(1, draft)).toEqual(refusal);
    expect(storedDraft()).toEqual(existing);
});

it('saves again once a draft that could not be opened can be read', async () => {
    const { actions } = createHomeBoundary(null, existing);
    let away = true;
    const openDraft: typeof actions.openDraft = async (...input) => away
        ? { ok: false, error: 'offline', errorCode: 'offline' } : actions.openDraft(...input);
    const editor = createPageEditorRecordTransport(target, { ...actions, openDraft });
    expect((await editor.reopen()).kind).not.toBe('ok');
    away = false;
    expect(await editor.save(1, draft)).toMatchObject({ kind: 'ok', value: { revision: 2 } });
});

it.each([
    { when: 'before its first day', startedAtMs: Date.now() + 86_400_000, expected: { revision: 2, audience: 'everybody', share: 100, named: [] } },
    { when: 'once it began', startedAtMs: Date.now() - 1, expected: { revision: 2, audience: 'share', share: 50, named: [] } },
])('lets a test decide who sees the change only $when', async ({ startedAtMs, expected }) => {
    const { actions } = createHomeBoundary({ revision: 2, accountId: 'publisher', publishedAtMs: 54321 }, existing);
    const editor = createPageEditorRecordTransport(target, { ...actions, read: async (input, signal) => {
        const read = await actions.read(input, signal);
        if (!read.ok || read.result === null || 'kind' in read.result) return read;
        return { ok: true, result: { ...read.result, serving: { originalVersionId: 'original', allowedOrigins: [], versions: [],
            rules: [{ id: 'everyone', kind: 'everyone', versionId: 'a', off: false }],
            test: { id: 'test', ruleId: 'everyone', round: 1, allocationRevision: 1, state: 'running', startedAtMs, newVisitorsUntilMs: null, resultOnMs: null, endedAtMs: null, keptVersionId: null,
                shares: [{ versionId: 'original', percent: 50 }, { versionId: 'a', percent: 50 }] } } } };
    } });
    expect(await editor.reopen()).toMatchObject({ kind: 'ok', value: { publication: expected } });
});

it('reopens an audience that only has conditions as one to keep', async () => {
    const restricted = [{ rule: { id: 'kept', kind: 'group' as const, versionId: 'new', off: false, groupIds: ['group'], within: { scopes: [{ visitors: { device: 'phones' as const } }] } }, groups: [{ id: 'group', name: 'Support' }] }];
    const { actions } = createHomeBoundary({ revision: 2, accountId: 'publisher', publishedAtMs: 54321 }, existing, { us: false, share: 0, people: [], groups: [], restricted });
    expect(await createPageEditorRecordTransport(target, actions).reopen()).toMatchObject({
        kind: 'ok', value: { publication: { revision: 2, audience: null, share: null, named: [], restricted } },
    });
});

it('reopens the current named audience and share reported by Home', async () => {
    const { actions } = createHomeBoundary({ revision: 2, accountId: 'publisher', publishedAtMs: 54321 }, existing, {
        us: false, share: 35, people: [{ id: 'person', name: 'Taylor' }], groups: [{ id: 'group', name: 'Support' }],
    });
    const editor = createPageEditorRecordTransport(target, actions);
    expect(await editor.reopen()).toMatchObject({
        kind: 'ok', value: { publication: { revision: 2, audience: null, share: 35, named: ['Taylor', 'Support'] } },
    });
});
