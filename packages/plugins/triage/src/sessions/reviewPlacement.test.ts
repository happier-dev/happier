import { describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { REVIEW_ARTIFACT_KIND_V1, ReviewArtifactBodyV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ProtocolArtifactGetOutputV1Schema } from '@happier-dev/plugin-sdk/protocol';
import type { OpenNewSessionRequest } from '@happier-dev/plugin-sdk/ui';
import { REVIEW_TRIAGE_SOURCE_V1, reviewTriageLocalRefV1 } from '@happier-dev/triage-protocol/v1';

import { TRIAGE_DEFAULT_ACTIONS_V1 } from '../settings/actions.js';
import { testkitLocator } from '../corpus/testkit/observations.test-support.js';
import { REVIEW_ACCOUNT_DATA_INSTANCE_V1 } from '../reviews/source.js';
import { createTriageEntrySessionStartController, type TriageStartHostV1 } from './entrySessionStartController.js';
import { createTriageBulkEntrySessionsController, type TriageBulkHostV1 } from './bulkEntrySessionsController.js';
import { testkitTriageActionId } from './testkit/entrySessionTestkit.test-support.js';

const home = 'home-a';
const machine = 'machine-review';
const previous = { serverId: home, machineId: 'last-used-machine', directory: '/repo-a' };
const fix = TRIAGE_DEFAULT_ACTIONS_V1.find(action => action.actionId === 'fix')!;
const ask = TRIAGE_DEFAULT_ACTIONS_V1.find(action => action.actionId === 'ask')!;
const exactTarget = (directory: string) => ({ kind: 'exactTarget', serverId: home, machineId: machine, directory });

function entry(reviewId: string) {
    return {
        key: reviewId,
        entryRef: { source: REVIEW_TRIAGE_SOURCE_V1, ...reviewTriageLocalRefV1(reviewId) },
        sourceInstance: { source: REVIEW_TRIAGE_SOURCE_V1, sourceInstanceId: REVIEW_ACCOUNT_DATA_INSTANCE_V1.sourceInstanceId },
        display: { locator: testkitLocator(), scopeLabel: 'Review' },
        presentation: { label: reviewId },
        workflowSubject: 'issue' as const,
    };
}

function fixture(input: {
    directories: Readonly<Record<string, string | undefined>>;
    reviewFailure?: 'refused' | 'failed';
    /** The folder each finding says its reviewer worked in; null for a comment a person wrote. */
    findingFolders?: readonly (string | null)[];
    laterFindingFolders?: readonly (string | null)[];
    sessionStartEligible?: boolean;
    profilePlacement?: 'ask' | { fixed: Omit<typeof previous, 'directory'>; directory: string };
}) {
    const openNewSession = vi.fn(async (_seed: OpenNewSessionRequest) => {});
    const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.example.agent', localId: 'example' } };
    const selectActionInput = vi.fn(async (request: {
        hostAction: { projection: string };
        draft?: { executionTarget?: { serverId: string; machineId: string }; directory?: string };
    }) => {
        if (request.hostAction.projection !== 'serverStartDraft') throw new Error('Expected the New Session form');
        const { draft } = request;
        return { kind: 'serverStartDraft', draft: {
            executionTarget: draft?.executionTarget ?? { serverId: previous.serverId, machineId: previous.machineId },
            directory: { kind: 'path', path: draft?.directory ?? previous.directory },
            agentTarget,
        } };
    });
    const executeAction = vi.fn(async (ref: unknown, args: { reviewId?: string; artifactId?: string; allPages?: true }) => {
        switch (testkitTriageActionId(ref)) {
            case 'artifact.get': {
                if (input.reviewFailure === 'refused') throw new PluginError({ code: 'permission_denied' });
                if (input.reviewFailure === 'failed') throw new Error('Review request failed');
                const artifactId = args.artifactId!;
                const directory = input.directories[artifactId];
                const round = (ordinal: number, cwd?: string) => ({
                    ordinal, state: 'completed', startedAt: ordinal, finishedAt: ordinal, reviewerIds: [], runs: [],
                    ...(cwd === undefined ? {} : { comparisonCapture: {
                        target: { kind: 'machine', machineId: machine },
                        input: { cwd, source: { kind: 'workingTree' }, comparisonId: 'a'.repeat(64) },
                    } }),
                });
                const rounds = directory === undefined ? [round(1), round(2), round(3)]
                    : [round(1, '/older-checkout'), round(2, directory), round(3)];
                return ProtocolArtifactGetOutputV1Schema.parse({ artifact: {
                    artifactId, ownerAccountId: 'another-account', access: 'view', publicAudience: 'none',
                    header: { kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: artifactId, title: artifactId },
                    body: JSON.stringify(ReviewArtifactBodyV1Schema.parse({ v: 1, rounds })),
                    seq: 1, createdAt: 1, updatedAt: 2, revision: { headerVersion: 1, bodyVersion: 1 },
                } });
            }
            case 'reviews.comments.list': {
                const firstPage = input.findingFolders ?? [];
                const laterPage = input.laterFindingFolders ?? [];
                const folders = args.allPages ? [...firstPage, ...laterPage] : firstPage;
                return {
                    items: folders.map((path, index) => ({ id: `finding-${index}`, reviewId: args.reviewId,
                        ...(path === null ? {} : { workspace: { machineId: machine, path } }) })),
                    cursor: !args.allPages && laterPage.length > 0 ? 'next-page' : null,
                };
            }
            case 'machines.list':
                return { items: [{ serverId: home, machineId: machine, sessionStartEligible: input.sessionStartEligible ?? true }] };
            case 'projects.list':
                return { items: [], truncated: false };
            case 'sessions.spawn.profiles.list':
                return { items: [{ id: 'profile-a', name: 'Profile', placement: input.profilePlacement }] };
            case 'sessions/start-entry-v1':
                return { kind: 'started', sessionId: 'session' };
            default:
                throw new Error(`Unexpected host Action ${testkitTriageActionId(ref)}`);
        }
    });
    const host = { version: () => ({ methods: ['openNewSession', 'selectActionInput'] }),
        context: async () => ({ accountScope: { serverId: home, accountId: 'requester' }, targetedContributions: null }),
        executeAction, openNewSession, selectActionInput };
    return {
        host, openNewSession, selectActionInput,
        calls: (actionId: string) => executeAction.mock.calls.filter(([ref]) => testkitTriageActionId(ref) === actionId),
    };
}

async function startSingle(f: ReturnType<typeof fixture>, action = fix) {
    const controller = createTriageEntrySessionStartController(f.host as unknown as TriageStartHostV1);
    try {
        controller.getSnapshot().start({ ...entry('review-b'), action });
        await controller.waitForSettled();
    } finally { controller.dispose(); }
}

async function startBulk(f: ReturnType<typeof fixture>, destination: 'attachAllToNewSession' | 'oneSessionPerEntry') {
    const controller = createTriageBulkEntrySessionsController(f.host as unknown as TriageBulkHostV1);
    try {
        controller.getSnapshot().run({ entries: [entry('review-b'), entry('review-c')], action: fix, destination });
        await controller.waitForSettled();
    } finally { controller.dispose(); }
}

describe('Review Fix placement', () => {
    it('opens the newest captured checkout instead of the last-used folder', async () => {
        const f = fixture({ directories: { 'review-b': '/repo-b' } });
        await startSingle(f);
        expect(f.openNewSession.mock.calls[0]?.[0].placement).toEqual(exactTarget('/repo-b'));
        expect(f.calls('artifact.get')).toHaveLength(1);
    });

    it('seeds each per-entry New Session form with its own Review checkout', async () => {
        const f = fixture({ directories: { 'review-b': '/repo-b', 'review-c': '/repo-c' } });
        await startBulk(f, 'oneSessionPerEntry');
        expect(f.selectActionInput.mock.calls.map(([request]) => request.draft)).toMatchObject([
            { directory: '/repo-b', executionTarget: { serverId: home, machineId: machine } },
            { directory: '/repo-c', executionTarget: { serverId: home, machineId: machine } },
        ]);
        expect(f.calls('artifact.get')).toHaveLength(2);
        expect(f.calls('machines.list')).toHaveLength(1);
    });

    it.each([
        { folder: '/repo-b', expected: exactTarget('/repo-b') },
        { folder: '/repo-c', expected: undefined },
    ])('seeds one shared form only when the Reviews agree on a checkout ($folder)', async ({ folder, expected }) => {
        const f = fixture({ directories: { 'review-b': '/repo-b', 'review-c': folder } });
        await startBulk(f, 'attachAllToNewSession');
        expect(f.openNewSession).toHaveBeenCalledOnce();
        expect(f.openNewSession.mock.calls[0]?.[0].placement).toEqual(expected);
        expect(f.calls('artifact.get')).toHaveLength(2);
    });

    it.each([
        { profile: { fixed: { serverId: previous.serverId, machineId: previous.machineId }, directory: previous.directory }, expected: { kind: 'exactTarget', ...previous } },
        { profile: 'ask' as const, expected: undefined },
    ])('honors the Launch Profile without reading the Review ($profile)', async ({ profile, expected }) => {
        const f = fixture({ directories: { 'review-b': '/repo-b' }, profilePlacement: profile });
        await startSingle(f, { ...fix, profileId: 'profile-a' });
        expect(f.openNewSession).toHaveBeenCalledOnce();
        expect(f.openNewSession.mock.calls[0]?.[0].placement).toEqual(expected);
        expect(f.calls('artifact.get')).toHaveLength(0);
    });

    it('keeps reference-only Ask independent of the capture', async () => {
        const f = fixture({ directories: { 'review-b': '/repo-b' } });
        await startSingle(f, ask);
        expect(f.openNewSession).toHaveBeenCalledOnce();
        expect(f.openNewSession.mock.calls[0]?.[0].placement).toBeUndefined();
        expect(f.calls('artifact.get')).toHaveLength(0);
    });

    it('takes the folder of a whole-repository Review from what its reviewer found there', async () => {
        const f = fixture({ directories: { 'review-b': undefined }, findingFolders: [null, '/repo-b'] });
        await startSingle(f);
        expect(f.openNewSession.mock.calls[0]?.[0].placement).toEqual(exactTarget('/repo-b'));
    });

    it('asks when a later page of findings names a different checkout', async () => {
        const f = fixture({ directories: { 'review-b': undefined }, findingFolders: ['/repo-b'], laterFindingFolders: ['/repo-c'] });
        await startSingle(f);
        expect(f.openNewSession.mock.calls[0]?.[0].placement).toBeUndefined();
    });

    it('asks when the findings of one Review name different folders', async () => {
        const f = fixture({ directories: { 'review-b': undefined }, findingFolders: ['/repo-b', '/repo-c'] });
        await startSingle(f);
        expect(f.openNewSession.mock.calls[0]?.[0].placement).toBeUndefined();
    });

    it.each([
        { reason: 'the shared machine cannot start Sessions', directory: '/repo-b', sessionStartEligible: false },
        { reason: 'the Review is refused', directory: '/repo-b', reviewFailure: 'refused' as const },
        { reason: 'reading the Review fails', directory: '/repo-b', reviewFailure: 'failed' as const },
        { reason: 'the whole-repository Review found nothing', directory: undefined },
    ])('opens the ordinary form without an inferred placement when $reason', async ({ directory, ...options }) => {
        const f = fixture({ directories: { 'review-b': directory }, ...options });
        await startSingle(f);
        expect(f.openNewSession).toHaveBeenCalledOnce();
        expect(f.openNewSession.mock.calls[0]?.[0].placement).toBeUndefined();
        expect(f.calls('sessions/start-entry-v1')).toHaveLength(0);
        expect(f.calls('artifact.get')).toHaveLength(1);
    });
});
