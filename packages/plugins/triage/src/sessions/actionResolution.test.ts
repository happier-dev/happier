import { describe, expect, it } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { getActionSpec, type ActionId } from '@happier-dev/protocol';
import { projectProjectListV1 } from '@happier-dev/protocol/projects/projectListProjectionV1';

import {
    TRIAGE_PROMPT_INVOCATION_RESOLVE_ACTION_ID_V1,
    TRIAGE_PROMPT_INVOCATIONS_LIST_ACTION_ID_V1,
    TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1,
    readTriageLaunchProfilesV1,
    readTriageActionPlacementV1,
    readTriageActionProfileV1,
    readTriagePromptInvocationsV1,
    resolveTriageActionInstructionV1,
    resolveTriageActionReferencesV1,
    type TriageActionResolutionHostV1,
} from './actionResolution.js';
import { triagePromptInvocationEditorOptionsV1 } from '../ui/actions/editorModel.js';
import type { TriageActionV1 } from '../settings/actions.js';

/**
 * A host that answers the three catalog Actions and records what was asked.
 *
 * The host boundary is the only thing stood in for; the resolution, the verdict
 * vocabulary and the ordering are the real implementation.
 *
 * It admits a request the way the real host does — against that Action's OWN
 * published input schema — rather than answering anything asked of it. A fake
 * that recorded only the action id let this module ship a profiles read the host
 * rejects on every call: the plugin saw a throw, reported `unavailable`, and
 * every test stayed green. Standing in for a boundary means standing in for its
 * refusals too.
 */
function createHost(answers: Readonly<Record<string, unknown | (() => never)>>): Readonly<{
    host: TriageActionResolutionHostV1;
    asked: readonly string[];
    requests: readonly Readonly<{ action: string; input: unknown }>[];
}> {
    const asked: string[] = [];
    const requests: Readonly<{ action: string; input: unknown }>[] = [];
    return {
        asked,
        requests,
        host: {
            async executeAction(action, input) {
                asked.push(action);
                requests.push({ action, input });
                const admitted = getActionSpec(action as ActionId).inputSchema.safeParse(input);
                if (!admitted.success) {
                    throw new Error(`invalid_parameters:${action}:${
                        admitted.error.issues.map((issue) => issue.message).join('; ')
                    }`);
                }
                const answer = answers[action];
                if (typeof answer === 'function') answer();
                if (answer === undefined) throw new Error(`unreachable: ${action}`);
                return answer;
            },
        },
    };
}

const PROFILES = {
    items: [
        { id: 'profile-1', name: 'Focused', placement: 'ask', checkout: 'create_worktree' },
        { id: 'profile-2', name: 'Fast' },
    ],
    coverage: 'complete',
};

describe('entry placement project reads', () => {
    it('can place into the only reachable checkout when the registry also contains a managed checkout', async () => {
        const forge = { kind: 'github', deployment: 'https://github.com', repository: 'example/target' } as const;
        const projection = projectProjectListV1({ serverId: 'home', workspaceRefs: [
            { id: 'target', serverId: 'home', machineId: 'machine', rootPath: '/work/target', createdAtMs: 1 },
            { v: 2, kind: 'managed', id: 'managed', serverId: 'home', managedId: 'guest',
                controller: { machineId: 'machine', installationId: 'controller' }, rootPath: '/work/managed', createdAtMs: 1 },
        ] });
        const items = projection.items.map(({ ref, ...item }) => ({
            ...item, reachable: item.machineId === undefined ? null : true,
            worktrees: null, ...(ref.id === 'target' ? { forge } : {}),
        }));
        const action = { workspaceMode: 'repository' } as const;
        const place = (rows: unknown[]) => readTriageActionPlacementV1(createHost({
            'projects.list': { items: rows, truncated: projection.truncated, coverage: projection.coverage },
        }).host, action, undefined, forge);

        await expect(place(items)).resolves.toMatchObject({ kind: 'launch', candidate: { rootPath: '/work/target' } });
        const malformed = items.map((item) => item.machineId === undefined
            ? { ...item, workspaceAddress: { kind: 'managed' } } : item);
        await expect(place(malformed)).resolves.toMatchObject({ kind: 'prefill', reason: 'incompleteRegistry' });
    });

    it.each([19, 200])('skips all %i unrelated projects for an entry without repository identity', async (count) => {
        const forge = { kind: 'github', deployment: 'https://github.com', repository: 'example/target' } as const;
        const unrelated = Array.from({ length: count }, (_, index) => ({
            projectKey: { id: `other-${index}` }, serverId: 'home', machineId: 'machine',
            rootPath: `/work/other-${index}`, reachable: true,
            forge: { ...forge, repository: `example/other-${index}` },
        }));
        const target = { ...unrelated[0]!, rootPath: '/work/target', forge };
        const { host, asked } = createHost({ 'projects.list': { items: [...unrelated, target], truncated: false } });
        const action = { workspaceMode: 'reference_only' } as const;
        expect(await readTriageActionPlacementV1(host, action, undefined, undefined)).toMatchObject({
            kind: 'prefill', reason: 'noForgeIdentity', candidates: [],
        });
        expect(asked).toEqual([]);
        expect(await readTriageActionPlacementV1(host, action, undefined, forge)).toMatchObject({
            kind: 'launch', candidate: { rootPath: '/work/target' },
        });
        expect(asked).toEqual(['projects.list']);
    });
});

describe('resolveTriageActionReferencesV1', () => {
    it.each([
        ['profile', TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1],
        ['prompt', TRIAGE_PROMPT_INVOCATION_RESOLVE_ACTION_ID_V1],
    ] as const)('retains the %s owner refusal before an action can start', async (reference, actionId) => {
        const failure = { codes: ['plugin_action_generation_retired'], requestId: 'reference-request' };
        const { host, asked } = createHost({
            [actionId]: () => { throw new PluginError({ code: failure.codes[0], details: { requestId: failure.requestId } }); },
        });
        const result = await resolveTriageActionReferencesV1(host, {
            profileId: reference === 'profile' ? 'reference-id' : null,
            target: { promptInvocationId: reference === 'prompt' ? 'reference-id' : null },
        });
        expect(result).toEqual({ status: 'referenceUnavailable', reference, id: 'reference-id', failure });
        expect(asked).toEqual([actionId]);
    });

    it.each([
        [TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1, readTriageLaunchProfilesV1],
        [TRIAGE_PROMPT_INVOCATIONS_LIST_ACTION_ID_V1, readTriagePromptInvocationsV1],
    ] as const)('retains the %s refusal for the editor', async (actionId, read) => {
        const failure = { codes: ['plugin_action_handler_missing'], requestId: 'catalog-request' };
        const { host } = createHost({
            [actionId]: () => { throw new PluginError({ code: failure.codes[0], details: { requestId: failure.requestId } }); },
        });
        await expect(read(host)).resolves.toEqual({ status: 'unavailable', failure });
    });

    it('retains managed directory intent from the Profile catalog boundary', async () => {
        const placement = { fixed: { serverId: 'server-1', machineId: 'machine-1' }, directoryIntent: { kind: 'managed' } };
        const { host } = createHost({ [TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1]: {
            items: [{ id: 'managed-profile', name: 'Managed', placement, checkout: 'reuse_workspace' }], coverage: 'complete',
        } });
        expect(await readTriageActionProfileV1(host, 'managed-profile')).toMatchObject({ status: 'read',
            preferences: { placement, checkout: 'reuse_workspace' } });
    });

    it('passes stored static arguments to the Prompt Library invocation owner', async () => {
        const { host, requests } = createHost({
            [TRIAGE_PROMPT_INVOCATION_RESOLVE_ACTION_ID_V1]: {
                status: 'resolved',
                text: 'Review the authentication changes.',
            },
        });

        await resolveTriageActionReferencesV1(host, {
            actionId: 'review-auth',
            profileId: null,
            target: {
                kind: 'agent',
                promptInvocationId: 'invocation-1',
                promptArgsText: 'authentication',
                delivery: 'compose',
            },
        });

        expect(requests).toEqual([{
            action: TRIAGE_PROMPT_INVOCATION_RESOLVE_ACTION_ID_V1,
            input: { invocationId: 'invocation-1', argsText: 'authentication' },
        }]);
    });

    it('resolves both references before anything can be created', async () => {
        const { host, asked } = createHost({
            [TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1]: PROFILES,
            [TRIAGE_PROMPT_INVOCATION_RESOLVE_ACTION_ID_V1]: {
                status: 'resolved',
                text: 'Review this change.',
            },
        });

        const resolved = await resolveTriageActionReferencesV1(host, {
            profileId: 'profile-1',
            target: { promptInvocationId: 'invocation-1' },
        });

        expect(resolved).toEqual({
            status: 'resolved',
            profile: {
                status: 'read',
                profileId: 'profile-1',
                preferences: { placement: 'ask', checkout: 'create_worktree' },
            },
            prompt: { status: 'resolved', invocationId: 'invocation-1', text: 'Review this change.' },
        });
        expect(asked).toEqual([
            TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1,
            TRIAGE_PROMPT_INVOCATION_RESOLVE_ACTION_ID_V1,
        ]);
    });

    it('treats an unconfigured reference as the approved default, not as a failure', async () => {
        const { host, asked } = createHost({});

        expect(await resolveTriageActionReferencesV1(host, {
            profileId: null,
            target: { promptInvocationId: null },
        })).toEqual({ status: 'resolved' });
        // Nothing was asked, because nothing was configured.
        expect(asked).toEqual([]);
    });

    it('refuses a deleted profile as referenceMissing without resolving the prompt', async () => {
        // The deciding case. A profile the catalog does not hold used to read as
        // "no preference": the Session was created with the very defaults the
        // person configured away from, and nothing said so.
        const { host, asked } = createHost({
            [TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1]: PROFILES,
            [TRIAGE_PROMPT_INVOCATION_RESOLVE_ACTION_ID_V1]: {
                status: 'resolved',
                text: 'Never asked for.',
            },
        });

        expect(await resolveTriageActionReferencesV1(host, {
            profileId: 'profile-deleted',
            target: { promptInvocationId: 'invocation-1' },
        })).toEqual({
            status: 'referenceMissing',
            reference: 'profile',
            id: 'profile-deleted',
        });
        expect(asked).toEqual([
            TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1,
            TRIAGE_PROMPT_INVOCATION_RESOLVE_ACTION_ID_V1,
        ]);
    });

    it('separates a catalog that did not answer from one that answered "no"', async () => {
        const { host } = createHost({
            [TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1]: () => { throw new Error('offline'); },
        });

        expect(await resolveTriageActionReferencesV1(host, {
            profileId: 'profile-1',
            target: { promptInvocationId: null },
        })).toEqual({
            status: 'referenceUnavailable',
            reference: 'profile',
            id: 'profile-1',
        });
    });

    it('refuses a deleted prompt as referenceMissing rather than after the Session exists', async () => {
        const { host } = createHost({
            [TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1]: PROFILES,
            [TRIAGE_PROMPT_INVOCATION_RESOLVE_ACTION_ID_V1]: { status: 'unknownInvocation' },
        });

        expect(await resolveTriageActionReferencesV1(host, {
            profileId: 'profile-2',
            target: { promptInvocationId: 'invocation-gone' },
        })).toEqual({
            status: 'referenceMissing',
            reference: 'prompt',
            id: 'invocation-gone',
        });
    });

    it('refuses an empty resolution as terminal invalid input rather than a retryable outage', async () => {
        const { host } = createHost({
            [TRIAGE_PROMPT_INVOCATION_RESOLVE_ACTION_ID_V1]: { status: 'resolved', text: '   ' },
        });

        expect(await resolveTriageActionReferencesV1(host, {
            profileId: null,
            target: { promptInvocationId: 'invocation-empty' },
        })).toEqual({
            status: 'referenceInvalid',
            reference: 'prompt',
            id: 'invocation-empty',
        });
    });
});

describe('the action instruction', () => {
    it('returns no instruction when neither a prompt nor a fallback is configured', () => {
        expect(resolveTriageActionInstructionV1({
            target: { kind: 'agent', promptInvocationId: null, delivery: 'compose' },
        }, null)).toBeNull();
    });

    it('uses the configured fallback independent of action identity', () => {
        const configured = {
            target: {
                kind: 'agent',
                promptInvocationId: null,
                seededFallbackInstruction: 'Fix this.',
                delivery: 'compose',
            },
        } satisfies Pick<TriageActionV1, 'target'>;

        expect(resolveTriageActionInstructionV1(configured, null)).toBe('Fix this.');
    });

    it('keeps the Prompt Library body byte-for-byte when one resolved', () => {
        expect(resolveTriageActionInstructionV1({
            target: {
                kind: 'agent',
                promptInvocationId: 'prompt-1',
                seededFallbackInstruction: 'This must not win.',
                delivery: 'compose',
            },
        }, '  Explain this exact failure.\n')).toBe('  Explain this exact failure.\n');
    });
});

describe('readTriageLaunchProfilesV1', () => {
    it('offers the profiles a person can pick by name, keyed by the stable id', async () => {
        const { host } = createHost({ [TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1]: PROFILES });

        expect(await readTriageLaunchProfilesV1(host)).toEqual({
            status: 'read',
            coverage: 'complete',
            profiles: [
                { id: 'profile-1', name: 'Focused' },
                { id: 'profile-2', name: 'Fast' },
            ],
        });
    });

    it('asks the catalog for every profile, with no agent scope and no bound', async () => {
        // The request shape IS the contract here. Scoping this read by an agent
        // is what made it unanswerable — a Triage action selects the profile
        // first and the profile then supplies the agent — and bounding it is
        // what makes an absent row ambiguous.
        const { host, requests } = createHost({
            [TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1]: PROFILES,
        });

        await readTriageLaunchProfilesV1(host);

        expect(requests).toEqual([
            { action: TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1, input: {} },
        ]);
    });

    it('keeps a nameless profile rather than hiding one a person may have configured', async () => {
        const { host } = createHost({
            [TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1]: { items: [{ id: 'profile-3' }, { name: 'no id' }] },
        });

        expect(await readTriageLaunchProfilesV1(host)).toEqual({
            status: 'read',
            coverage: 'complete',
            profiles: [{ id: 'profile-3', name: 'profile-3' }],
        });
    });

    it('reports an unreachable catalog rather than an empty one', async () => {
        const { host } = createHost({
            [TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1]: () => { throw new Error('offline'); },
        });

        expect(await readTriageLaunchProfilesV1(host)).toEqual({ status: 'unavailable' });
    });

    it('carries a bounded answer as incomplete rather than as the whole account', async () => {
        const { host } = createHost({
            [TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1]: {
                items: [{ id: 'profile-1', name: 'Focused' }],
                totalCount: 2,
                truncated: true,
            },
        });

        expect(await readTriageLaunchProfilesV1(host)).toEqual({
            status: 'read',
            coverage: 'truncated',
            profiles: [{ id: 'profile-1', name: 'Focused' }],
        });
    });
});

describe('a profile hidden by a newer schema', () => {
    it('is unreadable, never genuinely missing or merely truncated away', async () => {
        const { host } = createHost({
            [TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1]: {
                items: [{ id: 'profile-1', name: 'Focused' }],
                coverage: 'unreadable',
            },
        });

        expect(await resolveTriageActionReferencesV1(host, {
            profileId: 'profile-future',
            target: { promptInvocationId: null },
        })).toEqual({
            status: 'referenceNotVisible',
            reference: 'profile',
            id: 'profile-future',
            reason: 'unreadable',
        });
    });
});

describe('a profile absent from a bounded answer', () => {
    it('is unavailable, never "no longer in your account"', async () => {
        // The false verdict this replaces was non-retryable: it told somebody
        // to repoint a reference to a profile their account still holds.
        const { host } = createHost({
            [TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1]: {
                items: [{ id: 'profile-1', name: 'Focused' }],
                totalCount: 2,
                truncated: true,
            },
        });

        expect(await resolveTriageActionReferencesV1(host, {
            profileId: 'profile-2',
            target: { promptInvocationId: null },
        })).toEqual({
            status: 'referenceNotVisible',
            reference: 'profile',
            id: 'profile-2',
            reason: 'truncated',
        });
    });
});

describe('readTriagePromptInvocationsV1', () => {
    it('says which offered shortcut works only in a Session', async () => {
        const { host } = createHost({
            [TRIAGE_PROMPT_INVOCATIONS_LIST_ACTION_ID_V1]: {
                items: [
                    { id: 'global', token: '/review', title: 'Review', allowArgs: true, availableIn: 'global' },
                    { id: 'session', token: '/follow-up', title: 'Follow up', allowArgs: false, availableIn: 'session_only' },
                ],
                coverage: 'complete',
            },
        });
        const read = await readTriagePromptInvocationsV1(host);
        if (read.status !== 'read') throw new Error('Expected prompt inventory');
        const options = {
            ...read,
            noPromptLabel: 'No prompt',
            missingPromptLabel: 'Prompt no longer in your library',
            sessionOnlyPromptLabel: 'Requires an existing Session',
        };

        expect(triagePromptInvocationEditorOptionsV1({ ...options, heldInvocationId: null })).toEqual([
            { value: '', label: 'No prompt' },
            { value: 'global', label: '/review — Review' },
            { value: 'session', label: '/follow-up — Follow up (Requires an existing Session)' },
        ]);
    });

    it('keeps absence inconclusive when the inventory is truncated', async () => {
        const { host } = createHost({
            [TRIAGE_PROMPT_INVOCATIONS_LIST_ACTION_ID_V1]: {
                items: [{ id: 'prompt-1', token: '/review', title: 'Review', allowArgs: false, availableIn: 'global' }],
                coverage: 'truncated',
            },
        });

        expect(await readTriagePromptInvocationsV1(host)).toMatchObject({
            status: 'read',
            coverage: 'truncated',
        });
    });

    it('dispatches profile and prompt reference reads concurrently in resolveTriageActionReferencesV1', async () => {
        const asked: string[] = [];
        let resolveProfiles!: (value: unknown) => void;
        let resolvePrompt!: (value: unknown) => void;
        const host: TriageActionResolutionHostV1 = {
            executeAction(action) {
                asked.push(String(action));
                if (action === TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1) {
                    return new Promise((resolve) => { resolveProfiles = resolve; });
                }
                if (action === TRIAGE_PROMPT_INVOCATION_RESOLVE_ACTION_ID_V1) {
                    return new Promise((resolve) => { resolvePrompt = resolve; });
                }
                throw new Error(`Unexpected action: ${String(action)}`);
            },
        };

        const pending = resolveTriageActionReferencesV1(host, {
            profileId: 'profile-1',
            target: { promptInvocationId: 'prompt-1', promptArgsText: 'arg' },
        });
        await Promise.resolve();
        // Cost contract (R2-UI-4): both reads must be in flight concurrently before either settles.
        expect(asked).toEqual([
            TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1,
            TRIAGE_PROMPT_INVOCATION_RESOLVE_ACTION_ID_V1,
        ]);

        resolveProfiles(PROFILES);
        resolvePrompt({ status: 'resolved', text: 'Resolved prompt text' });
        await expect(pending).resolves.toMatchObject({
            status: 'resolved',
            profile: { profileId: 'profile-1' },
            prompt: { text: 'Resolved prompt text' },
        });
    });
});
