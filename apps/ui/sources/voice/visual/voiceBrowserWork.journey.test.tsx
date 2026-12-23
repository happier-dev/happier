/// <reference lib="dom" />
// @vitest-environment jsdom
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { BrowserAutomationActionRequestV1Schema } from '@happier-dev/protocol/browser/automation/v1';

import { t } from '@/text';
import { renderScreen } from '@/dev/testkit';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createDeferred } from '@/dev/testkit';
import { createRealtimeBargeInCoordinator } from '../runtime/realtime/createRealtimeBargeInCoordinator';
import type { BrowserRuntimeControlAdapter } from '@/sync/domains/browser/actions/runtimeActionExecutor';
import { createReviewedFormPage } from '../../../../cli/src/daemon/browser/automation/adapters/reviewedForm.testkit';

const machineEffect = vi.fn<(input: unknown, signal?: AbortSignal) => Promise<unknown>>();

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
await loadSyncSingletonForTests();
const { admitVoiceVisualTurn, createVoiceToolHandlers } = await import('../tools/handlers');
const { beginVoiceSessionRuntimePreparation, resetVoiceSessionStoreForTests, setVoiceSessionSnapshot, getVoiceSessionAttemptId } = await import('../session/voiceSessionStore');
const { createVoiceSpokenDecisionLedger, registerActiveVoiceDecisionLedger } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
const { createRealtimeToolBarrierForVoiceHandlers } = await import('../tools/defaultRealtimeToolBarrier');
const { readVoicePrivacySettings } = await import('@/sync/domains/settings/readVoicePrivacySettings');
const { VoiceBrowserWorkCard } = await import('@/components/voice/presence/VoiceBrowserWorkCard');
const { storage } = await import('@/sync/domains/state/storage');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { writeApprovalRequestArtifact } = await import('@/sync/ops/actions/approvalArtifactWriter');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { registerBrowserRuntimeControlAdapter } = await import('@/sync/domains/browser/actions/runtimeControlRegistry');

const DRAFT = `
  <form action="https://mail.example.test/send">
    <label>To <input id="to" name="to"></label>
    <label>Subject <input id="subject" name="subject"></label>
    <button id="send">Send</button>
  </form>`;
const initial = { profileScope: storage.getState().profileScope, settings: storage.getState().settings };

/** Voice shares a real form with Allow Use; the Machine's Browser adapter works on that document. */
async function shareDraft() {
    const accountId = 'alice';
    const serverId = await home.addHome({ name: 'Mail', serverUrl: 'https://voice-mail.test', serverIdentityId: 'srv_voice_mail', accountId, currentAccount: true });
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId };
    const features = FeaturesResponseSchema.parse({ features: { browser: {
        enabled: true, viewTargets: { enabled: true }, internal: { enabled: true }, sidecar: { enabled: true }, automation: { enabled: true },
    } } });
    home.answer(serverId, '/v1/features', { body: features });
    home.answer(serverId, '/v1/features/authenticated', { body: features });
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId: scope.serverId, snapshot: { status: 'ready', features } });
    storage.setState({ profileScope: scope });
    const page = await createReviewedFormPage();
    document.body.innerHTML = DRAFT;
    const sent: string[] = [];
    const site = { respond: () => {}, yields: true };
    document.querySelector('form')!.addEventListener('submit', event => {
        event.preventDefault();
        sent.push(document.querySelector<HTMLInputElement>('#to')!.value);
        site.respond();
    });
    const controls: string[] = [];
    const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const machineId = 'laptop';
    machineEffect.mockImplementation((input, signal) => page.execute(BrowserAutomationActionRequestV1Schema.parse(input), signal));
    for (const actionId of ['browser.automation.setValue', 'browser.automation.queryElements', 'browser.automation.click',
        'browser.automation.semanticSnapshot'] as const) {
        await answerExternalActionAccountForHome(home, serverId, {
            actionId, machineId, tokenEpoch: 0, requesterInvocation: 'none',
            execute: (input, context) => machineEffect(input, context.signal ?? undefined),
        });
    }
    // The Machine that runs a step also replays it once the person approved it, through the real Action executor.
    const account = await captureLazyActionAccountContext(serverId);
    const read = (artifactId: string) => account.fetchArtifact(artifactId);
    const daemon = createActionExecutor(createActionExecutorBoundaryFixture({
        approvalsGet: async ({ artifactId }) => {
            const artifact = await read(artifactId);
            const matched = artifact?.header && typeof artifact.body === 'string'
                ? approvalArtifactBodyMatchesHeaderV1(artifact.header, artifact.body) : null;
            return matched?.family === 'built_in' ? matched.request : null;
        },
        approvalsUpdate: async ({ artifactId, request }) => {
            const written = await writeApprovalRequestArtifact({ artifactId, request, read,
                write: (basis, header, body) => account.updateArtifact(artifactId, header, body, basis) });
            publishHomeAccountChange(serverId, [artifactId]);
            return written;
        },
        isApprovalExecutionOriginCurrent: async () => true,
        runtimeActionExecute: ({ input, context }) => machineEffect(input, context.signal ?? undefined),
    }));
    await answerExternalActionAccountForHome(home, serverId, {
        actionId: 'approval.request.decide', machineId, tokenEpoch: 0, requesterInvocation: 'none',
        async execute(input, { requestId }) {
            const settled = await daemon.execute('approval.request.decide', input, { serverId, serverIdentityId: 'srv_voice_mail',
                runtimeAccountId: accountId, actionCaller: { kind: 'host' }, actionRequestId: requestId,
                surface: 'ui', authority: 'present_user' });
            return settled.ok ? settled.result : settled;
        },
    });
    for (const kind of ['takeControl', 'handBack'] as const) {
        await answerExternalActionAccountForHome(home, serverId, {
            actionId: `browser.control.${kind}`, machineId, tokenEpoch: 0, requesterInvocation: 'none',
            execute(input) {
                const { commandId } = input as { commandId: string };
                if (!site.yields) {
                    return { v: 1, commandId, status: 'failed', error: { code: 'view_not_found', message: 'The tab is gone' } };
                }
                controls.push(kind);
                return { v: 1, commandId, status: 'dispatched', adapterKind: 'externalUrl', events: [] };
            },
        });
    }

    const snapshot = { adapterId: 'local_conversation', sessionId: 'mail', status: 'connecting', mode: 'idle', canStop: true } as const;
    const preparation = beginVoiceSessionRuntimePreparation(snapshot, { accountScope: scope, conversationScope: null });
    const feature = await preparation.visualFeature;
    if (!feature?.available) throw new Error('Expected the installed visual feature');
    preparation.adopt({ ...snapshot, status: 'connected' });
    const row = { key: 'draft', browserSessionId: page.browserSessionId, viewId: page.viewId,
        navigationGeneration: page.readGeneration(), url: 'https://mail.example.test/', title: 'Mail', platform: 'web' as const };
    const picker = feature.mountVoiceBrowserPicker({
        machineId, accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
        processingDestination: 'Voice', listViews: () => [row], readView: () => row,
    }, new AbortController().signal);
    expect(picker?.disclose({ key: 'draft', access: 'use' })?.share()).toBe(true);
    expect(feature.readVoiceVisualSelection(getVoiceSessionAttemptId())).not.toBeNull();
    // The mounted Browser holds the tab, which has moved on since it was shared.
    const view = { ...row, adapterKind: 'streamedBrowserSurface', currentUrl: 'https://mail.example.test/compose' };
    const unmountBrowser = registerBrowserRuntimeControlAdapter({ browserSessionId: page.browserSessionId, managedAutomationMachineId: machineId,
        control: { accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
            readState: () => ({ viewsById: { [page.viewId]: view } }) } as unknown as BrowserRuntimeControlAdapter }); // The card only reads the view.

    const ledger = createVoiceSpokenDecisionLedger();
    const unregister = registerActiveVoiceDecisionLedger(ledger);
    const said: string[] = [];
    const handlers = createVoiceToolHandlers({ resolveSessionId: () => null, currentServerId: serverId, decisionLedger: ledger,
        playHostText: async ({ text }) => { said.push(text); return { status: 'completed' }; } });
    const barrier = createRealtimeToolBarrierForVoiceHandlers({ handlers,
        readRedactionPrefs: () => readVoicePrivacySettings(storage.getState().settings),
        submitResults: async () => {}, continueResponse: async () => {} });
    let effect = 0;
    let turn = 0;
    /** A new utterance, as the call admits it. */
    const personSpeaks = async () => {
        turn = ledger.beginPersonTurn();
        await admitVoiceVisualTurn(ledger, turn, scope);
    };
    await personSpeaks();
    const call = async (actionId: string, input: unknown): Promise<Record<string, any>> => { // Untyped tool-result JSON.
        const raw = await handlers.action_execute!({ actionId, input },
            { serverId, personTurnSeq: turn, turnOrigin: 'person', effectId: `effect-${++effect}` });
        const settled = JSON.parse(raw);
        return { ...settled.result, ...settled };
    };
    /** The model's own side: a tool call by name, answered with exactly what is delivered to its provider. */
    const tool = async (toolName: string, args: any): Promise<Record<string, any>> => { // Untyped tool JSON.
        const responseId = `response-${++effect}`;
        const { results } = await barrier.run({ responseId, turnOrigin: 'person', personTurnSeq: turn,
            calls: [{ v: 1, responseId, callId: responseId, toolName, order: 0, arguments: args }] });
        return results[0]!;
    };
    return {
        page, sent, site, controls, feature, serverId, work: feature.browserWork, call, tool, said,
        fill: (locator: string, value: string) => call('browser.automation.setValue', { payload: { locator, value }, timeoutMs: 2_000 }),
        /** Voice names the button; what is reviewed comes from the page. */
        askToSend: () => call('browser.automation.click', { timeoutMs: 2_000,
            payload: { reviewedClick: { locator: '#send', field: { locator: '#to', value: 'whatever Voice thinks' } } } }),
        answer: (artifactId: string, decision: 'approve' | 'reject' = 'approve') => call('approval.request.decide', { artifactId, decision }),
        readOut: () => ledger.markObservedRequestsReadOut(),
        personSpeaks,
        endVoice() {
            setVoiceSessionSnapshot({ ...snapshot, status: 'disconnected', canStop: false });
            unregister();
            barrier.dispose();
            unmountBrowser();
            account.dispose();
        },
    };
}
type Draft = Awaited<ReturnType<typeof shareDraft>>;
let draft: Draft;

function allowSpokenApproval(allowed: boolean) {
    const { settings } = storage.getState();
    storage.setState({ settings: { ...settings, voice: { ...settings.voice, canApproveRequests: allowed } } });
}

describe.runIf(existsSync(join(process.cwd(), '../../packages/voice-visual')) || existsSync(join(process.cwd(), 'packages/voice-visual')))('Voice drafting and sending in a shared Browser tab', () => {
    beforeEach(async () => {
        await home.reset();
        draft = await shareDraft();
        // The tab is shared with "See and use", which covers filling. Send keeps its default Ask, which the review answers.
    });
    afterEach(async () => {
        draft.endVoice();
        draft.page.dispose();
        resetVoiceSessionStoreForTests();
        storage.setState(initial);
        machineEffect.mockReset();
        document.body.innerHTML = '';
        await home.reset();
    });
    afterAll(() => vi.restoreAllMocks());

    it('fills, reviews, asks again after a change, sends on a later yes, keeps a refused draft and reports only a send it saw', async () => {
        allowSpokenApproval(true);
        const { work, sent, site } = draft;
        expect(await draft.fill('#to', 'nora@example.test')).toMatchObject({ ok: true });
        await draft.fill('#subject', 'Kickoff notes');
        expect(work.read()).toMatchObject({ phase: 'working', steps: [
            { actionId: 'browser.automation.setValue', status: 'done' }, { actionId: 'browser.automation.setValue', status: 'done' },
        ] });

        const asked = await draft.askToSend();
        expect(asked).toMatchObject({ ok: true, voiceApprovalGuidance: 'spoken_decision', browserForm: {
            destination: 'https://mail.example.test/send', control: 'Send',
            fields: [{ label: 'To', value: 'nora@example.test' }, { label: 'Subject', value: 'Kickoff notes' }],
        } });
        expect(work.read()).toMatchObject({ phase: 'review', review: { id: asked.artifactId, form: asked.browserForm } });

        // A yes counts only after the read-out, in a later utterance.
        expect(await draft.answer(asked.artifactId)).toMatchObject({ ok: false });
        draft.readOut();
        expect(await draft.answer(asked.artifactId)).toMatchObject({ ok: false });
        expect(sent).toEqual([]);

        // The page changed under the review: the yes sends nothing and the new values are asked.
        document.querySelector<HTMLInputElement>('#to')!.value = 'other@example.test';
        await draft.personSpeaks();
        const again = await draft.answer(asked.artifactId);
        expect(again).toMatchObject({ ok: true, browserForm: { fields: [{ label: 'To', value: 'other@example.test' }, expect.anything()] } });
        expect(again.artifactId).not.toBe(asked.artifactId);
        expect(work.read()).toMatchObject({ phase: 'review', review: { changed: true } });
        expect(sent).toEqual([]);

        site.respond = () => {
            const to = document.querySelector('#to')!;
            to.setAttribute('aria-invalid', 'true');
            to.setAttribute('aria-describedby', 'to-error');
            to.insertAdjacentHTML('afterend', '<p id="to-error" role="alert">This address does not exist</p>');
        };
        draft.readOut();
        await draft.personSpeaks();
        expect(await draft.answer(again.artifactId)).toMatchObject({ ok: false, details: {
            status: 'not_sent', pageMessages: ['To: This address does not exist'],
        } });
        expect(work.read()).toMatchObject({ phase: 'refused', messages: ['To: This address does not exist'] });
        expect(document.querySelector<HTMLInputElement>('#subject')!.value).toBe('Kickoff notes');

        await draft.fill('#to', 'nora.weiss@example.test');
        const corrected = await draft.askToSend();
        site.respond = () => { document.body.innerHTML = '<p role="status">Message sent</p>'; };
        draft.readOut();
        await draft.personSpeaks();
        expect(await draft.answer(corrected.artifactId)).toMatchObject({ ok: true, status: 'sent', pageMessages: ['Message sent'] });
        expect(work.read()).toMatchObject({ phase: 'accepted', messages: ['Message sent'], review: null });
        expect(sent).toEqual(['other@example.test', 'nora.weiss@example.test']);
    });

    it('takes the form from read to sent on nothing but what Voice is told, with each fill approved on the card', async () => {
        allowSpokenApproval(true);
        await home.setActionPolicy(draft.serverId, 'browser.automation.setValue', 'voice', 'ask');
        const { work, sent, site, tool, said } = draft;
        const told = draft.feature.readSharedContext()!;
        /** The model builds an input from the schema it is given; a name the schema doesn't have, or misses, fails here. */
        const build = async (actionId: string, operands: Readonly<Record<string, unknown>>) => {
            expect(told).toContain(actionId);
            const answer = await tool('getActionSpec', { id: actionId });
            expect(answer).toMatchObject({ status: 'success' });
            const { payload } = answer.output.actionSpec.inputSchema.properties;
            expect(Object.keys(payload.properties)).toEqual(expect.arrayContaining(Object.keys(operands)));
            expect(Object.keys(operands)).toEqual(expect.arrayContaining(payload.required ?? []));
            const required: readonly string[] = answer.output.actionSpec.inputSchema.required ?? [];
            expect(required.filter(name => name !== 'payload')).toEqual([]);
            return required.length ? { payload: operands } : {};
        };
        const perform = (actionId: string, input: unknown) => tool('action_execute', { actionId, input });

        const read = await perform('browser.automation.semanticSnapshot', await build('browser.automation.semanticSnapshot', {}));
        expect(read).toMatchObject({ status: 'success' });
        const elements: readonly { role: string; name?: string; selector: string }[] = read.output.result.resultSummary.elements;
        const named = (name: string) => elements.find(element => element.name === name)!.selector;

        const guessed = await perform('browser.automation.setValue', { payload: { fields: [{ label: 'To', value: 'nora@example.test' }] } });
        expect(guessed).toMatchObject({ status: 'error', errorCode: 'invalid_tool_call' });
        expect(guessed.errorDetails.issues).toContainEqual(expect.objectContaining({ path: ['payload', 'locator'] }));
        expect(work.read()).toBeNull();
        expect(home.artifacts(draft.serverId).list()).toEqual([]);

        const card = await renderScreen(<VoiceBrowserWorkCard onStop={() => { void draft.feature.controlSharedWork('stop'); }} />);
        const answerCard = async (decision: 'approve' | 'decline') => {
            await vi.waitFor(() => expect(card.findByTestId(`voice-browser-work-approval-${decision}`)).not.toBeNull());
            const shown = card.getTextContent();
            await card.pressByTestIdAsync(`voice-browser-work-approval-${decision}`);
            await vi.waitFor(() => expect(card.findByTestId('voice-browser-work-approval')).toBeNull());
            return shown;
        };
        const fill = async (name: string, value: string) => perform('browser.automation.setValue',
            await build('browser.automation.setValue', { locator: `role=textbox[name="${name}"]`, value }));
        const page = (id: string) => document.querySelector<HTMLInputElement>(id)!.value;

        const filling = fill('To', 'nora@example.test');
        const shown = await answerCard('approve');
        for (const fact of ['Fill in To · nora@example.test', 'mail.example.test/compose']) expect(shown).toContain(fact);
        expect(await filling).toMatchObject({ status: 'success', output: { result: { status: 'succeeded' } } });
        expect(page('#to')).toBe('nora@example.test');
        expect(said).toHaveLength(1);

        const declining = fill('Subject', 'Wrong subject');
        await answerCard('decline');
        expect(await declining).toMatchObject({ status: 'error', errorCode: 'approval_rejected' });
        expect(page('#subject')).toBe('');
        expect(work.read()?.steps.map(step => step.status)).toEqual(['done', 'failed']);

        // A field the page doesn't have: Voice hears why, and the card says what failed and what to do.
        const missing = fill('Cc', 'leo@example.test');
        await answerCard('approve');
        expect(await missing).toMatchObject({ status: 'error', errorCode: 'selector_not_found' });
        expect(card.getTextContent()).toContain('Fill in Cc');
        expect(card.getTextContent()).toContain(t('voicePresence.browserWork.changed'));

        const last = fill('Subject', 'Kickoff notes');
        await answerCard('approve');
        expect(await last).toMatchObject({ status: 'success' });

        const asked = await perform('browser.automation.click', await build('browser.automation.click', {
            reviewedClick: { locator: named('Send'), field: { locator: named('To'), value: 'nora@example.test' } },
        }));
        expect(asked).toMatchObject({ status: 'success', output: { result: { browserForm: {
            fields: [{ label: 'To', value: 'nora@example.test' }, { label: 'Subject', value: 'Kickoff notes' }],
        } } } });
        // The answer itself says that nothing was sent and what the person has to do.
        expect(asked.summary).toMatch(/nothing has happened yet.*say yes/i);
        site.respond = () => { document.body.innerHTML = '<p role="status">Message sent</p>'; };
        draft.readOut();
        await draft.personSpeaks();
        const settled = await perform('approval.request.decide', { artifactId: asked.output.result.artifactId, decision: 'approve' });
        expect(settled).toMatchObject({ status: 'success', output: { result: { status: 'sent' } } });
        expect(settled.summary).toMatch(/the page received it/i);
        expect(sent).toEqual(['nora@example.test']);
        await card.unmount();
    });

    it('tells Voice how to follow a link it asked to send, without claiming a draft on the card', async () => {
        const { work, tool } = draft;
        document.body.innerHTML = '<a id="new" href="https://mail.example.test/new">New request</a>';
        const answer = await tool('action_execute', { actionId: 'browser.automation.click', input: {
            payload: { reviewedClick: { locator: '#new', field: { locator: '#new', value: '' } } } } });
        expect(answer).toMatchObject({ status: 'error', errorCode: 'unsupported_action' });
        expect(JSON.stringify(answer)).toContain('browser.automation.tap');
        const card = await renderScreen(<VoiceBrowserWorkCard onStop={() => {}} />);
        try {
            expect(card.getTextContent()).not.toContain(t('voicePresence.browserWork.notSent'));
            expect(card.getTextContent()).not.toContain(t('voicePresence.browserWork.draftKept'));
            expect(work.read()).toMatchObject({ phase: 'working', review: null });
        } finally {
            await card.unmount();
        }
    });

    it('needs one tap when Voice may not approve requests, and never sends twice', async () => {
        allowSpokenApproval(false);
        const { work, sent, site } = draft;
        await draft.fill('#to', 'nora@example.test');
        const asked = await draft.askToSend();
        expect(asked).toMatchObject({ ok: true, voiceApprovalGuidance: 'tap_required' });
        draft.readOut();
        await draft.personSpeaks();
        expect(await draft.answer(asked.artifactId)).toMatchObject({ ok: false });
        expect(sent).toEqual([]);
        site.respond = () => { document.body.innerHTML = '<p role="status">Message sent</p>'; };
        const card = await renderScreen(<VoiceBrowserWorkCard onStop={() => { void draft.feature.controlSharedWork('stop'); }} />);
        try {
            expect(card.getTextContent()).toContain('nora@example.test');
            expect(card.getTextContent()).toContain('mail.example.test/send');
            await card.pressByTestIdAsync('voice-browser-work-send');
            expect(card.findByTestId('voice-browser-work-send')).toBeNull();
            await vi.waitFor(() => expect(work.read()).toMatchObject({ phase: 'accepted' }));
            expect(await work.decide(asked.artifactId, 'approve', 'tap')).toMatchObject({ ok: false });
        } finally {
            await card.unmount();
        }
        expect(sent).toEqual(['nora@example.test']);
    });

    it('waits while paused, stops on Cancel, and reviews again what the person changed after taking over', async () => {
        const { work, sent, site, controls } = draft;
        const card = await renderScreen(<VoiceBrowserWorkCard onStop={() => { void draft.feature.controlSharedWork('stop'); }} />);
        const press = (name: string) => card.pressByTestIdAsync(`voice-browser-work-${name}`);
        await act(async () => { await draft.fill('#to', 'nora@example.test'); });
        await press('pause');
        const waiting = draft.fill('#subject', 'Kickoff notes');
        await new Promise(resolve => { setTimeout(resolve, 20); });
        expect(document.querySelector<HTMLInputElement>('#subject')!.value).toBe('');
        expect(work.read()).toMatchObject({ hold: 'paused' });
        await press('continue');
        expect(await waiting).toMatchObject({ ok: true });
        expect(document.querySelector<HTMLInputElement>('#subject')!.value).toBe('Kickoff notes');

        let asked: Record<string, any> = {}; // Untyped tool-result JSON.
        await act(async () => { asked = await draft.askToSend(); });
        site.yields = false;
        await press('edit');
        await vi.waitFor(() => expect(work.read()).toMatchObject({ hold: 'paused', messages: [expect.any(String)] }));
        site.yields = true;
        await press('take');
        await vi.waitFor(() => expect(work.read()).toMatchObject({ hold: 'taken', review: null, messages: [] }));
        expect(await work.decide(asked.artifactId, 'approve', 'tap')).toMatchObject({ ok: false });
        document.querySelector<HTMLInputElement>('#to')!.value = 'mine@example.test';
        await press('hand-back');
        await vi.waitFor(() => expect(work.read()).toMatchObject({ phase: 'review' }));
        expect(controls).toEqual(['takeControl', 'handBack']);
        expect(work.read()).toMatchObject({ phase: 'review', hold: null,
            review: { form: { fields: [{ value: 'mine@example.test' }, { value: 'Kickoff notes' }] } } });

        await press('cancel');
        expect(work.read()).toMatchObject({ phase: 'cancelled', review: null });
        expect(sent).toEqual([]);
        expect(document.querySelector<HTMLInputElement>('#to')!.value).toBe('mine@example.test');
        await card.unmount();
    });

    it('does not call a step done while its own approval is still open', async () => {
        await home.setActionPolicy(draft.serverId, 'browser.automation.setValue', 'voice', 'ask');
        const filling = draft.fill('#to', 'nora@example.test');
        await vi.waitFor(() => expect(draft.work.read()).toMatchObject({ phase: 'working', steps: [{ status: 'asked' }] }));
        // The person's own Stop takes the request back; nothing is left to approve and nothing was filled.
        draft.work.cancel();
        expect(await filling).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
        expect(draft.work.read()).toMatchObject({ phase: 'cancelled', messages: [] });
        expect(document.querySelector<HTMLInputElement>('#to')!.value).toBe('');
    });

    it('goes on with what the person asks for after they stopped it between two steps', async () => {
        await draft.fill('#to', 'nora@example.test');
        await draft.feature.controlSharedWork('stop');
        // The reply that was stopped learns it from its next step.
        await draft.personSpeaks();
        expect(await draft.fill('#subject', 'Kickoff notes')).toMatchObject({ ok: true });
        expect(document.querySelector<HTMLInputElement>('#subject')!.value).toBe('Kickoff notes');
    });

    it('forgets the work when the share ends', async () => {
        const { work } = draft;
        await draft.fill('#to', 'nora@example.test');
        work.pause();
        const waiting = draft.fill('#subject', 'Never');
        draft.endVoice();
        expect(await waiting).toMatchObject({ ok: false });
        expect(work.read()).toBeNull();
    });

    it.each(['confirmed', 'unknown'] as const)('stops the next Browser step on spoken Stop with a %s in-flight result', async (outcome) => {
        const original = machineEffect.getMockImplementation()!;
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        machineEffect.mockImplementationOnce(async (input, signal) => {
            entered.resolve();
            await release.promise;
            return outcome === 'confirmed' ? original(input, signal) : { v: 1, status: 'interrupted', completion: 'unknown' };
        });
        const reply = vi.fn(async () => {});
        const speech = createRealtimeBargeInCoordinator({
            beginOutputInterruptionCandidate: () => 'retained',
            resolveOutputInterruptionCandidate: () => {},
            interrupt: async () => {},
            onStop: () => draft.feature.controlSharedWork('stop'),
            continueAfterConfirmedSpeech: reply,
            transitionToSpeaking: () => {},
            transitionToConnected: () => {},
            getControlSessionId: () => 'mail',
            getInterruptionPolicy: () => 'client_two_stage',
        });
        const running = draft.fill('#to', 'nora@example.test');
        try {
            await Promise.race([
                entered.promise,
                running.then(result => { throw new Error(`The Browser step did not enter the Machine: ${JSON.stringify(result)}`); }),
            ]);
            await speech.onTranscript({ role: 'user', type: 'voice.transcript.final', text: 'Stop.' });
        } finally {
            release.resolve();
            speech.reset();
        }
        if (outcome === 'confirmed') {
            expect(await running).toMatchObject({ ok: true });
            expect(document.querySelector<HTMLInputElement>('#to')!.value).toBe('nora@example.test');
        } else {
            expect(await running).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
        }
        expect(await draft.fill('#subject', 'Later')).toMatchObject({ ok: false });
        expect(document.querySelector<HTMLInputElement>('#subject')!.value).toBe('');
        expect(draft.work.read()).toMatchObject({ phase: 'cancelled', steps: [{ status: outcome === 'confirmed' ? 'done' : 'failed' }] });
        expect(draft.work.read()?.messages).toHaveLength(outcome === 'confirmed' ? 0 : 1);
        expect(reply).not.toHaveBeenCalled();
    });
});
