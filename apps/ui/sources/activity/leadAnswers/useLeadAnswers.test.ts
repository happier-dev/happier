import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { ArtifactReadBatchInputV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import type { SessionPendingRequest } from '@happier-dev/session-core/pending';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { act, flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { sealArtifactPrivateRevisionMetadata } from '@/sync/domains/artifacts/accountArtifactEnvelope';
import { createWorkflowAutomationHttpBoundary } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';

import type { LeadAnswerRule } from './leadAnswerTypes';

const home = createHomeGovernanceHarness();
const automations = createWorkflowAutomationHttpBoundary();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { useLeadAnswers } = await import('./useLeadAnswers');
const { useWaitingLeadAnswers } = await import('./useWaitingLeadAnswers');
const { storage } = await import('@/sync/domains/state/storageStore');
const { getWorkflowDefinition, updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
const { updateWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } =
    await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');

const accountId = 'lead-owner';
const original: LeadAnswerRule = { kinds: ['wording'], projectIds: ['shop'] };
const edited: LeadAnswerRule = { kinds: ['pictures'], projectIds: ['studio'] };
let serverId: string;
let homeCount = 0;
let previous = storage.getState();
let applied = getAppliedActiveServerSnapshot();
let available = isAppliedActiveServerRuntimeAvailable();

function serveAutomations(path: string) {
    home.answer(serverId, path, { select: async (_input, request) => {
        const response = await automations.handle(new URL(request.url), request.init);
        if (!response) throw new Error('Expected the Home Automation persistence boundary');
        return { status: response.status, body: await response.json() as unknown };
    } });
}

async function open() {
    const hook = await renderHook(() => useLeadAnswers({ serverId, accountId }));
    await vi.waitFor(() => expect(`${hook.getCurrent().status}:${hook.getCurrent().failure?.errorCode ?? ''}`).toBe('ready:'));
    return hook;
}

async function arm(hook: Awaited<ReturnType<typeof open>>) {
    await act(async () => {
        const { save } = hook.getCurrent();
        expect(await Promise.all([save(original), save(original)])).toEqual([{ kind: 'saved' }, { kind: 'saved' }]);
    });
    expect(hook.getCurrent().rule).toEqual(original);
    expect(automations.creates).toHaveLength(1);
    expect(automations.rows.size).toBe(1);
    const [set] = automations.rows.values();
    if (!set) throw new Error('Expected the managed trigger set');
    expect(set.scopeSessionId).toBeNull();
    expect(set.assignments).toEqual([]);
    expect(set.triggers).toEqual([expect.objectContaining({ kind: 'sessionLifecycle', enabled: true })]);
    const artifactCreates = home.requestsFor('/v1/artifacts').filter(request => request.method === 'POST');
    expect(artifactCreates).toHaveLength(2);
    const profileId = artifactCreates.map(request => request.input).find(input => input
        && typeof input === 'object' && 'id' in input && input.id !== set.workflowDefinitionId);
    if (!profileId || typeof profileId !== 'object' || !('id' in profileId) || typeof profileId.id !== 'string') {
        throw new Error('Expected the attached approval profile');
    }
    const triggerCreateIndex = home.requests.findIndex(request => request.method === 'POST'
        && new URL(request.path, request.serverUrl).pathname === '/v3/automations');
    expect(triggerCreateIndex).toBeGreaterThan(home.requests.indexOf(artifactCreates[0]!));
    expect(artifactCreates[0]?.input).toMatchObject({ id: profileId.id });
    serveAutomations(`/v3/automations/${set.id}`);
    return { set, profileId: profileId.id };
}

beforeEach(async () => {
    previous = storage.getState();
    applied = getAppliedActiveServerSnapshot();
    available = isAppliedActiveServerRuntimeAvailable();
    await home.reset();
    automations.clear();
    serverId = await home.addHome({ name: 'Lead Home', serverUrl: `https://lead-answers-${++homeCount}.test`, accountId });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    storage.setState({ profileScope: { serverId, accountId } });
    serveAutomations('/v3/automations');
    serveAutomations('POST /v3/automations/query');
});

afterEach(async () => {
    await standardCleanup();
    await home.reset();
    storage.setState(previous);
    publishAppliedActiveServerSnapshot(applied, available);
});

describe('Lead Answers owner roundtrip', () => {
    it('leaves the managed trigger disabled when saving its profile loses a revision race', async () => {
        const hook = await open();
        const { set, profileId } = await arm(hook);
        const artifacts = home.artifacts(serverId);
        artifacts.beforeNextUpdate(async () => {
            const profile = artifacts.read(profileId);
            if (!profile || profile.bodyVersion === undefined) throw new Error('Expected the attached approval profile revision');
            const bodyVersion = profile.bodyVersion + 1;
            const provenance = await sealArtifactPrivateRevisionMetadata({
                mode: 'plain', artifactId: profileId, bodyVersion, provenance: { savedBy: { kind: 'person', accountId } },
            });
            artifacts.replaceStoredRow({ ...profile, bodyVersion, provenance });
        });

        await act(async () => {
            await expect(hook.getCurrent().save(edited)).resolves.toMatchObject({ kind: 'failed', failure: { errorCode: 'currentness_conflict' } });
        });
        expect(automations.rows.get(set.id)?.triggers).toEqual([expect.objectContaining({ enabled: false })]);
        expect(hook.getCurrent().rule).toBeNull();
    });

    it('refuses a stale off-state save before changing the profile and rereads the enabled rule', async () => {
        const first = await open();
        const { set, profileId } = await arm(first);
        await act(async () => {
            await expect(first.getCurrent().turnOff()).resolves.toEqual({ kind: 'saved' });
        });
        const second = await open();
        expect(second.getCurrent().rule).toBeNull();

        const disabled = automations.rows.get(set.id);
        const child = disabled?.triggers[0];
        if (!disabled || !child) throw new Error('Expected the managed trigger to be off');
        await act(async () => {
            await updateWorkflowTrigger({
                automationId: set.id, triggerId: child.id, expectedRevision: disabled.templateVersion, patch: { enabled: true },
            });
        });
        const enabled = automations.rows.get(set.id);
        expect(enabled?.triggers[0]?.enabled).toBe(true);
        const artifacts = home.artifacts(serverId);
        const committedProfile = artifacts.read(profileId);
        if (!committedProfile) throw new Error('Expected the profile used by the enabled trigger');

        await act(async () => {
            const refused = await second.getCurrent().save(edited);
            expect.soft(refused).toMatchObject({
                kind: 'failed',
                failure: {
                    ok: false, errorCode: 'currentness_conflict', details: { revision: enabled?.templateVersion },
                    failureCause: { phase: 'workflow.trigger.update', errorClass: 'Error', errorCode: null },
                },
            });
        });
        expect.soft(artifacts.read(profileId)).toEqual(committedProfile);
        expect(second.getCurrent().rule).toEqual(original);
    });

    it('reads the trigger from its owner again when the window reopens after an external change', async () => {
        const first = await open();
        const { set } = await arm(first);
        expect(first.getCurrent().handler).toBeNull();
        await first.unmount();

        const { definitionId, definition, metadata, revision } = await getWorkflowDefinition({ definitionId: set.workflowDefinitionId! });
        const agentTarget = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex } as const;
        await updateWorkflowDefinition({ definitionId, metadata, expectedRevision: revision, definition: {
            ...definition, blocks: definition.blocks.map(block => block.kind === 'step' && block.execution?.roleId
                ? { ...block, execution: { agentTarget } } : block),
        } });

        const source = automations.rows.get(set.id);
        if (!source) throw new Error('Expected the existing managed trigger');
        automations.rows.set(set.id, { ...source, triggers: source.triggers.map(trigger => ({ ...trigger, enabled: false })) });

        const reopened = await open();
        expect(reopened.getCurrent().rule).toBeNull();
        expect(reopened.getCurrent().handler).toEqual({ name: 'Codex' });
        expect(reopened.getCurrent().suggested).toEqual(original);
    });

    it('reports the Artifact owner’s sign-in refusal when the attached profile cannot open', async () => {
        const first = await open();
        const { profileId } = await arm(first);
        await first.unmount();
        home.artifacts(serverId).requireTeamSignIn(profileId, 'lead-team');

        const reopened = await renderHook(() => useLeadAnswers({ serverId, accountId }));
        await vi.waitFor(() => expect(reopened.getCurrent()).toMatchObject({
            status: 'unavailable', rule: null,
            failure: { ok: false, errorCode: 'team_authentication_required', details: { signInTeamId: 'lead-team' } },
        }));
    });
});


function waitingQuestion(questionKind: SessionPendingRequest['questionKind'], createdAt: number | null,
    questionV1: SessionPendingRequest['questionV1'] = { mode: 'wait', type: 'decision', lasting: false }) {
    return {
        request: { kind: 'user_action', tool: 'AskUserQuestion', arguments: {}, questionV1, questionKind, createdAt } as const,
        projectId: 'shop',
    };
}

function ruleReads() {
    return home.requestsFor('/v3/automations/query').length;
}

describe('waiting questions and the Lead Answers rule', () => {
    it('uses the owner reason and trigger time with one read for all eligible questions at the Home', async () => {
        const owner = await open();
        const { set } = await arm(owner);
        await owner.unmount();
        automations.rows.set(set.id, {
            ...set, updatedAt: 30, triggers: set.triggers.map(trigger => ({ ...trigger, updatedAt: 20 })),
        });

        const before = ruleReads();
        const waiting = [
            waitingQuestion('money', 40),
            waitingQuestion('customer_message', 41),
            waitingQuestion('wording', 41),
            waitingQuestion(undefined, 41),
            waitingQuestion('money', 19),
            waitingQuestion('customer_message', 29),
            waitingQuestion('money', null),
            waitingQuestion('money', 42, { mode: 'wait', type: 'decision', lasting: true }),
        ];
        const hook = await renderHook(() => useWaitingLeadAnswers({ serverId, accountId }, waiting));
        await vi.waitFor(() => expect(hook.getCurrent()).toEqual([
            { because: 'money', name: null },
            { because: 'customer_message', name: null },
            null, null, null, null, null, null,
        ]));
        expect(ruleReads() - before).toBe(1);
    });

    it('leaves the Home unread when every question lacks a relevant recorded kind', async () => {
        const before = home.requests.length;
        const waiting = [waitingQuestion(undefined, 41), waitingQuestion('wording', 41)];
        const hook = await renderHook(() => useWaitingLeadAnswers({ serverId, accountId }, waiting));
        expect(hook.getCurrent()).toEqual([null, null]);
        expect(home.requests).toHaveLength(before);
    });

    it('gives no reason when the Home rule is off or its profile is unavailable', async () => {
        const owner = await open();
        const { set, profileId } = await arm(owner);
        await act(async () => { await expect(owner.getCurrent().turnOff()).resolves.toEqual({ kind: 'saved' }); });
        await owner.unmount();
        const waiting = [waitingQuestion('money', 41)];
        const profileReads = () => home.requestsFor('/v1/artifacts/read').filter(request =>
            ArtifactReadBatchInputV1Schema.parse(request.input).artifactIds.includes(profileId)).length;
        const beforeOff = profileReads();
        const off = await renderHook(() => useWaitingLeadAnswers({ serverId, accountId }, waiting));
        await vi.waitFor(() => expect(profileReads()).toBeGreaterThan(beforeOff));
        await flushHookEffects();
        expect(off.getCurrent()).toEqual([null]);
        await off.unmount();

        automations.rows.set(set.id, set);
        home.artifacts(serverId).requireTeamSignIn(profileId, 'lead-team');
        const beforeUnavailable = profileReads();
        const unavailable = await renderHook(() => useWaitingLeadAnswers({ serverId, accountId }, waiting));
        await vi.waitFor(() => expect(profileReads()).toBeGreaterThan(beforeUnavailable));
        await flushHookEffects();
        expect(unavailable.getCurrent()).toEqual([null]);
    });
});
