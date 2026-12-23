/// <reference lib="dom" />
// @vitest-environment jsdom
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { BrowserAutomationActionRequestV1Schema } from '@happier-dev/protocol/browser/automation/v1';

import { renderScreen } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createDeferred } from '@/dev/testkit';
import { createRealtimeBargeInCoordinator } from '../runtime/realtime/createRealtimeBargeInCoordinator';
import { createReviewedFormPage } from '../../../../cli/src/daemon/browser/automation/adapters/reviewedForm.testkit';

const machineEffect = vi.fn<(input: unknown, signal?: AbortSignal) => Promise<unknown>>();

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
await loadSyncSingletonForTests();
const { admitVoiceVisualTurn, createVoiceToolHandlers } = await import('../tools/handlers');
const { beginVoiceSessionRuntimePreparation, resetVoiceSessionStoreForTests, setVoiceSessionSnapshot, getVoiceSessionAttemptId } = await import('../session/voiceSessionStore');
const { createVoiceSpokenDecisionLedger, registerActiveVoiceDecisionLedger } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
const { VoiceBrowserWorkCard } = await import('@/components/voice/presence/VoiceBrowserWorkCard');
const { storage } = await import('@/sync/domains/state/storage');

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
    const scope = { serverId, accountId };
    const features = FeaturesResponseSchema.parse({ features: { browser: {
        enabled: true, viewTargets: { enabled: true }, internal: { enabled: true }, sidecar: { enabled: true }, automation: { enabled: true },
    } } });
    home.answer(serverId, '/v1/features', { body: features });
    home.answer(serverId, '/v1/features/authenticated', { body: features });
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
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

    const ledger = createVoiceSpokenDecisionLedger();
    const unregister = registerActiveVoiceDecisionLedger(ledger);
    const handlers = createVoiceToolHandlers({ resolveSessionId: () => null, currentServerId: serverId, decisionLedger: ledger });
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
    return {
        page, sent, site, controls, feature, serverId, work: feature.browserWork, call,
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
        // Filling follows the person's ordinary Action choice; Send keeps its default Ask, which the review answers.
        await home.setActionPolicy(draft.serverId, 'browser.automation.setValue', 'voice', 'allowed');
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
        expect(await draft.fill('#to', 'nora@example.test')).toMatchObject({ kind: 'approval_request_created' });
        expect(document.querySelector<HTMLInputElement>('#to')!.value).toBe('');
        expect(draft.work.read()).toMatchObject({ phase: 'working', steps: [{ status: 'asked' }] });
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
        await home.setActionPolicy(draft.serverId, 'browser.automation.setValue', 'voice', 'allowed');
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
