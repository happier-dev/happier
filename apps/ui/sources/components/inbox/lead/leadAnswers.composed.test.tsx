import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { pendingRequestOccurrenceKey } from '@happier-dev/session-core/pending';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';

import { act, createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { questionCorrectionLocalId, questionCorrectionMessageMeta } from '@/sync/ops/questionCorrection/questionCorrection';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import {
    createPlainSessionByIdResponseFixture, createSessionFixture, createSessionListRenderableSessionFixture,
} from '@/dev/testkit/fixtures/sessionFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { sealArtifactPrivateRevisionMetadata } from '@/sync/domains/artifacts/accountArtifactEnvelope';
import { createWorkflowAutomationHttpBoundary } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import type { LeadAnswerRule } from '@/activity/leadAnswers/leadAnswerTypes';
import { t } from '@/text';
import type { LeadAnswerRuleSentence } from './LeadAnswerRuleSentence';

const route = vi.hoisted(() => ({ params: {} as Record<string, string> }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router'))
    .createExpoRouterMock({ pathname: '/inbox/history', params: () => route.params }).module);
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);

const home = createHomeGovernanceHarness();
const automations = createWorkflowAutomationHttpBoundary();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { Modal, ModalProvider } = await import('@/modal');
const { DecisionHistoryPage } = await import('@/components/inbox/history/DecisionHistoryPage');
const { describeLeadAnswerFailure } = await import('./leadAnswerPresentation');
const { QuestionsLeftToYou, useWhyQuestionsLeftToYou } = await import('./QuestionsLeftToYou');
const { useRoleCatalogEntry } = await import('@/components/roles/catalog/useRoleCatalog');
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } =
    await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');

const accountId = 'lead-owner';
const shop = 'shop-project';
const requestedAt = 50;
const asked = (question: string, questionKind: 'wording' | 'pictures' | 'money' | 'customer_message') => ({
    tool: 'AskUserQuestion', kind: 'user_action', status: 'approved' as const, createdAt: requestedAt, completedAt: 60,
    arguments: { questions: [{ question, options: [{ label: 'Colour' }] }] }, answers: { [question]: ['Colour'] },
    questionV1: { mode: 'wait' as const, lasting: false }, questionKind, answeredBy: { kind: 'person' as const, accountId },
});
let decisions: Record<string, unknown> = {};
let serverId = '';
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

beforeEach(async () => {
    previous = storage.getState();
    applied = getAppliedActiveServerSnapshot();
    available = isAppliedActiveServerRuntimeAvailable();
    route.params = {};
    await home.reset();
    automations.clear();
    serverId = await home.addHome({ name: 'Lead Home', serverUrl: `https://lead-screens-${++homeCount}.test`, accountId });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    decisions = { spelling: asked('Colour or color?', 'wording'), price: asked('What should it cost?', 'money') };
    // The person named the Project; its checkout only has a folder.
    const projectRows = { workspaceRefs: [
        { id: shop, serverId, machineId: 'studio', rootPath: '/work/shop-2026', createdAtMs: 1 } as never,
    ], organizations: [{ key: { kind: 'project-organization', serverId, projectKey: shop }, revision: 0, value: { label: 'Shop', hidden: false } }] };
    home.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: createPlainProjectAccountRowListFixture(projectRows as never) });
    home.answer(serverId, 'POST /v2/sessions/read-batch', { select: input => ({ body: {
        results: SessionReadBatchRequestV1Schema.parse(input).sessionIds.map(sessionId => ({ sessionId, detail: { status: 200, body: {
            session: createPlainSessionByIdResponseFixture(createSessionFixture({
                id: sessionId, agentState: { requests: {}, completedRequests: { [sessionId]: decisions[sessionId] } } as never,
            })).session, observationCursor: 1,
        } } })),
    } }) });
    serveAutomations('/v3/automations');
    serveAutomations('POST /v3/automations/query');
    const ids = Object.keys(decisions);
    storage.setState({
        profileScope: { serverId, accountId }, projectAccountRows: { scope: { serverId, accountId }, status: 'ready', coverage: 'complete', relationships: [], revisionsByPhysicalKey: {}, ...projectRows } as never, sessions: {}, ordinarySessionListMembershipByServerId: { [serverId]: ids },
        sessionListRowsByServerId: { [serverId]: Object.fromEntries(ids.map(id => [id, createSessionListRenderableSessionFixture({ id, projectKey: shop } as never)])) },
    });
});

afterEach(async () => {
    await act(async () => Modal.hideAll());
    await standardCleanup();
    await home.reset();
    storage.setState(previous);
    publishAppliedActiveServerSnapshot(applied, available);
});

type Screen = Awaited<ReturnType<typeof renderScreen>>;
const textOf = (screen: Screen, testID: string) => {
    const found = screen.findByTestId(testID);
    return found ? screen.getTextContent(found) : null;
};
const save = (screen: Screen) => screen.findHostByTestId('lead-answers.save');
const inForce = () => textOf(rendered!, 'lead-answers.open') ?? '';
let rendered: Screen | null = null;
const refused = (errorCode: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode });

/** One Run as the Run owner's store holds it after its read. */
function seedRun(id: string, title: string, agentTarget?: AgentExecutionTargetV1) {
    storage.getState().upsertWorkflowRuns([{ id, revision: 1, updatedAt: 1, summary: null, automation: null,
        metadata: { kind: 'available', value: { title } }, ...(agentTarget ? { detail: { run: { runId: id, revision: 1 }, acceptedContext: { materializedLeaves: [
            { sourceKey: '$root', blockId: 'triage', kind: 'step', selection: { agentTarget } }] } } } : {}) } as never], { serverId, accountId });
}

async function openHistory() {
    const screen = rendered = await renderScreen(<><DecisionHistoryPage /><ModalProvider /></>);
    await vi.waitFor(() => expect(textOf(screen, 'lead-answers.open')).not.toBeNull());
    return screen;
}

/** The testkit's modal hands out the chrome title instead of drawing it, so the sentence's own change is called here. */
async function changeRule(screen: Screen, change: Partial<LeadAnswerRule>) {
    const read = () => screen.findAll(node => typeof node.type === 'string' && node.type === 'ModalChromeFacts')[0]?.props.chrome.title as React.ReactElement<React.ComponentProps<typeof LeadAnswerRuleSentence>>;
    await vi.waitFor(() => expect(read().props.projects).toEqual([{ id: shop, name: 'Shop' }]));
    const sentence = read();
    await act(async () => sentence.props.onChange({ ...sentence.props.rule, ...change }));
}

/** Turns the rule on for wording and pictures in Shop, as a person does it. */
async function turnOn(screen: Screen) {
    await vi.waitFor(async () => {
        await screen.pressByTestIdAsync('lead-answers.open');
        expect(screen.findByTestId('lead-answers')).not.toBeNull();
    });
    await vi.waitFor(() => expect(textOf(screen, 'lead-answers.yours')).toContain('Colour or color?'));
    expect(save(screen)?.props.accessibilityState?.disabled).toBe(true);
    await changeRule(screen, { projectIds: [shop] });
    await vi.waitFor(() => expect(save(screen)?.props.accessibilityState?.disabled).toBe(false));
    expect(textOf(screen, 'lead-answers.theirs')).toContain('Colour or color?');
    expect(textOf(screen, 'lead-answers.yours')).toContain('What should it cost?');
    await screen.pressByTestIdAsync('lead-answers.save');
    await vi.waitFor(() => expect(screen.findByTestId('lead-answers')).toBeNull());
    const [set] = automations.rows.values();
    if (!set) throw new Error('Expected the managed trigger set');
    serveAutomations(`/v3/automations/${set.id}`);
    return set;
}

it('turns the rule on from History, then reads the saved one again when it opens', async () => {
    const screen = await openHistory();
    expect(inForce()).toContain(t('inbox.work.lead.offer'));
    const set = await turnOn(screen);
    expect(automations.rows.get(set.id)?.triggers).toEqual([expect.objectContaining({ enabled: true })]);
    await vi.waitFor(() => expect(inForce()).toContain(t('inbox.work.lead.restIsYours')));
    expect(inForce()).toContain('Shop');
    // Without an Agent of its own the rule is the person's lead, never the Workflow's role.
    expect(inForce()).toContain(t('inbox.work.lead.yourLead'));

    // Another device switches it off: the window says so, and so does the page after it.
    automations.rows.set(set.id, { ...automations.rows.get(set.id)!, triggers: set.triggers.map(trigger => ({ ...trigger, enabled: false })) });
    await screen.pressByTestIdAsync('lead-answers.open');
    await vi.waitFor(() => expect(screen.findByTestId('lead-answers.cancel')).not.toBeNull());
    expect(screen.findByTestId('lead-answers.off')).toBeNull();
    await screen.pressByTestIdAsync('lead-answers.cancel');
    await vi.waitFor(() => expect(inForce()).toContain(t('inbox.work.lead.offer')));
});

it('shows the same delivered correction in the reloaded History and the rule preview', async () => {
    const first = await openHistory();
    await turnOn(first);
    await first.unmount();

    const sessionId = 'spelling';
    const occurrence = { serverId, accountId, sessionId, requestId: sessionId, requestCreatedAt: requestedAt };
    const row = { occurrence };
    const question = 'Colour or color?';
    const corrected = 'Color';
    const draft = { answers: { [question]: [corrected] } };
    const localId = questionCorrectionLocalId(row, draft);
    decisions[sessionId] = {
        ...asked(question, 'wording'),
        arguments: { questions: [{ question, options: [{ label: 'Colour' }, { label: corrected }] }] },
    };
    const batchPath = '/v2/sessions/read-batch';
    const projectionPath = batchPath + '?projection=decision-history';
    const details = createDeferred<void>();
    home.answer(serverId, 'POST ' + projectionPath, { select: input => ({ respondAfter: details.promise, body: {
        results: SessionReadBatchRequestV1Schema.parse(input).sessionIds.map(id => ({
            sessionId: id,
            detail: { status: 200, body: {
                ...createPlainSessionByIdResponseFixture(createSessionFixture({
                    id, agentState: { requests: {}, completedRequests: { [id]: decisions[id] } } as never,
                })),
                observationCursor: 1,
            } },
            ...(id === sessionId ? { questionCorrections: [{
                id: localId, localId, seq: 1, createdAt: 70, messageRole: 'user', turnStartWitnessId: 'turn',
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: corrected },
                    meta: questionCorrectionMessageMeta(row, draft) } },
            }] } : {}),
        })),
    } }) });

    const screen = await openHistory();
    const rowId = `decision-history.row:${pendingRequestOccurrenceKey(occurrence)}`;
    const sessionReads = () => home.requests.filter(request =>
        request.path.startsWith(batchPath) || request.path.includes('/messages')).length;
    let beforeOpening: number;
    try {
        await vi.waitFor(() => expect(home.requests.some(request => request.path === projectionPath)).toBe(true));
        beforeOpening = sessionReads();
        await screen.pressByTestIdAsync('lead-answers.open');
        await vi.waitFor(() => expect(screen.findByTestId('lead-answers')).not.toBeNull());
    } finally {
        details.resolve();
    }
    const said = t('inbox.work.lead.youSaid', { answer: corrected });
    await vi.waitFor(() => expect(textOf(screen, 'lead-answers.theirs')).toContain(said));
    expect(textOf(screen, rowId)).toContain(corrected);
    expect(sessionReads()).toBe(beforeOpening);
});

it('names no Agent for a role setting, because the asking Session may have its own', async () => {
    const agentTargetKey = buildBackendTargetKeyV2({ kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex });
    home.answer(serverId, `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/role-overrides`, { body: { status: 'present', revision: 1, content: { t: 'plain',
        v: { key: 'role-overrides', value: { v: 1, overrides: { scout: { roleId: 'scout', engine: { agentTargetKey } } } } } } } });
    let setting: string | undefined;
    const Setting = () => { setting = useRoleCatalogEntry('scout', serverId).entry?.role.engine?.agentTargetKey; return null; };
    const screen = rendered = await renderScreen(<><Setting /><DecisionHistoryPage /><ModalProvider /></>);
    await vi.waitFor(() => expect(setting).toBe(agentTargetKey));
    await turnOn(screen);
    await vi.waitFor(() => expect(inForce()).toContain(t('inbox.work.lead.restIsYours')));
    expect(inForce()).toContain(t('inbox.work.lead.yourLead'));
});

it('says that the rule is off when changing it fails on the way', async () => {
    const screen = await openHistory();
    const set = await turnOn(screen);
    await vi.waitFor(() => expect(inForce()).toContain(t('inbox.work.lead.restIsYours')));
    const artifacts = home.artifacts(serverId);
    const profileId = home.requestsFor('/v1/artifacts').filter(request => request.method === 'POST')
        .map(request => (request.input as { id: string }).id).find(id => id !== set.workflowDefinitionId)!;
    artifacts.beforeNextUpdate(async () => {
        const profile = artifacts.read(profileId)!;
        const bodyVersion = profile.bodyVersion + 1;
        const provenance = await sealArtifactPrivateRevisionMetadata({
            mode: 'plain', artifactId: profileId, bodyVersion, provenance: { savedBy: { kind: 'person', accountId } },
        });
        artifacts.replaceStoredRow({ ...profile, bodyVersion, provenance });
    });
    await screen.pressByTestIdAsync('lead-answers.open');
    await vi.waitFor(() => expect(screen.findByTestId('lead-answers.off')).not.toBeNull());
    await changeRule(screen, { kinds: ['wording'] });
    await vi.waitFor(() => expect(save(screen)?.props.accessibilityState?.disabled).toBe(false));
    await screen.pressByTestIdAsync('lead-answers.save');

    await vi.waitFor(() => expect(textOf(screen, 'lead-answers.failure') ?? screen.getTextContent()).toBe(
        t('inbox.work.lead.changedElsewhere')));
    expect(automations.rows.get(set.id)?.triggers).toEqual([expect.objectContaining({ enabled: false })]);
    expect(screen.findByTestId('lead-answers.off')).toBeNull();
});

it('shows an answer the lead gave with its reason and the rule that let it, and opens that rule', async () => {
    const first = await openHistory();
    const set = await turnOn(first);
    await first.unmount();
    decisions.spelling = { ...asked('Colour or color?', 'wording'), reason: 'The winter catalogue says colour.',
        answeredBy: { kind: 'automation', workflowRunId: 'run-1', automationId: set.id },
        permissionDecisionActorV1: { kind: 'automation', accountId, triggerId: set.triggers[0]!.id, workflowDefinitionId: set.workflowDefinitionId } };
    // The rule names no Agent, so this answer ran with the asking Session's own.
    seedRun('run-1', 'Let my lead answer', { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex });
    route.params = { decision: pendingRequestOccurrenceKey({ serverId, accountId, sessionId: 'spelling', requestId: 'spelling', requestCreatedAt: requestedAt }) };

    const screen = await openHistory();
    await vi.waitFor(() => expect(textOf(screen, 'decision-history.reason')).toBe('The winter catalogue says colour.'));
    await vi.waitFor(() => expect(textOf(screen, 'decision-history.rule')).toContain('Shop'));
    expect(textOf(screen, 'decision-history.detail')).toContain(t('inbox.work.history.nameAnswer', { name: 'Codex' }));
    expect(screen.findByTestId('decision-history.open-run')).not.toBeNull();
    await screen.pressByTestIdAsync('decision-history.change-rule');
    await vi.waitFor(() => expect(screen.findByTestId('lead-answers.off')).not.toBeNull());
    // Among the last questions it is the lead's answer, not something the person said.
    await vi.waitFor(() => expect(textOf(screen, 'lead-answers.theirs')).toContain(t('inbox.work.history.forYou', { name: t('inbox.work.lead.yourLead') })));
    expect(textOf(screen, 'lead-answers.theirs')).not.toContain(t('inbox.work.lead.youSaid', { answer: 'Colour' }));
});

it('says why a saved rule cannot be opened, and reads it again on request', async () => {
    const first = await openHistory();
    const set = await turnOn(first);
    await first.unmount();
    const profileId = home.requestsFor('/v1/artifacts').filter(request => request.method === 'POST')
        .map(request => (request.input as { id: string }).id).find(id => id !== set.workflowDefinitionId)!;
    home.artifacts(serverId).requireTeamSignIn(profileId, 'lead-team');

    const screen = await openHistory();
    await vi.waitFor(() => expect(inForce()).toContain(describeLeadAnswerFailure(refused('team_authentication_required'))));
    const reads = home.requestsFor('/v3/automations/query').length;
    await screen.pressByTestIdAsync('lead-answers.retry');
    await vi.waitFor(() => expect(home.requestsFor('/v3/automations/query').length).toBeGreaterThan(reads));
});

it('does not name the rule’s Workflow when it cannot tell whether the lead answered', async () => {
    const first = await openHistory();
    const set = await turnOn(first);
    await first.unmount();
    decisions.spelling = { ...asked('Colour or color?', 'wording'),
        answeredBy: { kind: 'automation', workflowRunId: 'run-1', automationId: set.id },
        permissionDecisionActorV1: { kind: 'automation', accountId, triggerId: set.triggers[0]!.id, workflowDefinitionId: set.workflowDefinitionId } };
    seedRun('run-1', 'Triage session questions');
    const profileId = home.requestsFor('/v1/artifacts').filter(request => request.method === 'POST')
        .map(request => (request.input as { id: string }).id).find(id => id !== set.workflowDefinitionId)!;
    home.artifacts(serverId).requireTeamSignIn(profileId, 'lead-team');
    const key = pendingRequestOccurrenceKey({ serverId, accountId, sessionId: 'spelling', requestId: 'spelling', requestCreatedAt: requestedAt });
    route.params = { decision: key };

    const screen = await openHistory();
    await vi.waitFor(() => expect(inForce()).toContain(describeLeadAnswerFailure(refused('team_authentication_required'))));
    const row = `decision-history.row:${key}`;
    await vi.waitFor(() => expect(textOf(screen, row)).toContain(t('inbox.work.history.forYou', { name: t('message.provenanceWorkflow') })));
    await vi.waitFor(() => expect(textOf(screen, 'decision-history.detail')).toContain(t('inbox.work.history.nameAnswer', { name: t('message.provenanceWorkflow') })));
    expect(screen.getTextContent()).not.toContain('Triage session questions');
});

it('names the Workflow that answered when the answer was not the lead’s', async () => {
    decisions.spelling = { ...asked('Colour or color?', 'wording'),
        answeredBy: { kind: 'automation', workflowRunId: 'other-run', automationId: 'other-set' },
        permissionDecisionActorV1: { kind: 'automation', accountId, triggerId: 'other-trigger', workflowDefinitionId: 'other-workflow' } };
    seedRun('other-run', 'Nightly triage');
    const key = pendingRequestOccurrenceKey({ serverId, accountId, sessionId: 'spelling', requestId: 'spelling', requestCreatedAt: requestedAt });
    route.params = { decision: key };

    const screen = await openHistory();
    await vi.waitFor(() => expect(textOf(screen, `decision-history.row:${key}`)).toContain('Nightly triage'));
    expect(textOf(screen, `decision-history.row:${key}`)).not.toContain(t('inbox.work.lead.yourLead'));
    await vi.waitFor(() => expect(textOf(screen, 'decision-history.detail')).toContain(t('inbox.work.history.nameAnswer', { name: 'Nightly triage' })));
    expect(screen.findByTestId('decision-history.rule')).toBeNull();
    await vi.waitFor(() => expect(screen.findByTestId('decision-history.change-rule')).not.toBeNull());
});

it('says beside a waiting question that it is about money, and nothing where the rule gave no reason', async () => {
    const set = await turnOn(await openHistory());
    const at = Math.max(set.updatedAt ?? 0, ...set.triggers.map(trigger => trigger.updatedAt)) + 1;
    const waiting = (id: string, questionKind?: 'money' | 'wording', createdAt = at) => ({ id, tool: 'AskUserQuestion', kind: 'user_action' as const,
        arguments: { questions: [{ question: id, options: [{ label: 'Yes' }] }] }, questionV1: { mode: 'wait' as const, lasting: false }, createdAt, ...(questionKind ? { questionKind } : {}) });
    const requests = [waiting('Print 300 or 500?', 'money'), waiting('Colour or color?', 'wording'), waiting('Blue?'), waiting('Asked before the rule', 'money', at - 2)];
    const groups = [{ items: [{ kind: 'session', entry: { pendingUserActions: requests,
        candidate: { sessionId: 'price', serverId, session: { id: 'price', projectKey: shop } } } }] }] as never;
    let why: readonly (string | null)[] = [];
    const Rows = () => { const read = useWhyQuestionsLeftToYou(); why = requests.map(request => read(request as never)); return null; };
    await renderScreen(<QuestionsLeftToYou serverId={serverId} groups={groups}><Rows /></QuestionsLeftToYou>);
    await vi.waitFor(() => expect(why).toEqual([t('inbox.work.lead.leftToYouUnnamed.money'), null, null, null]));
});
