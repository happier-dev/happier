import { SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_TURN_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { expect, it } from 'vitest';

import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { buildBrowserAdapterCapabilities } from '@/sync/domains/browser/adapters/capabilities';
import type { PageEditorPart } from '@/sync/domains/browser/pageEdits/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { createPageEditorSay, submitPageEditorFirstMessage, usePageEditorSay, type PageEditorSayBrowserContext } from './usePageEditorSay';

function fixture() {
    let active = true;
    const retirement = new AbortController();
    const lifetime: ServerAccountScopeLifetime = {
        scope: { serverId: 'page-home', accountId: 'page-requester' },
        isCurrent: () => active,
        onRetire(listener) {
            retirement.signal.addEventListener('abort', listener);
            return { dispose: () => retirement.signal.removeEventListener('abort', listener) };
        },
    };
    const browser: PageEditorSayBrowserContext = {
        browserContextEnabled: true,
        contextCapabilities: {
            enabled: true, available: true, supportedAdapterKinds: ['chromiumSidecar'],
            supportedContextKinds: ['browserPageReference', 'browserSelectedElement'],
            screenshot: { supported: false, requiresAttachmentUploads: true },
            text: { maxSelectionChars: 2048, maxSummaryChars: 8192 }, disabledReasons: [], policyDeniedReasons: [],
        },
        privacyState: null,
        view: {
            viewId: 'page-view', navigationGeneration: 3, currentUrl: 'https://page.example/editor?key=private-value',
            title: 'The page', faviconUrl: null,
            target: { kind: 'localServicePreview', targetId: 'preview', sessionId: 'preview-owner', machineId: 'checkout-machine' },
            adapterCapabilities: buildBrowserAdapterCapabilities({ adapterKind: 'chromiumSidecar',
                supportedTargetKinds: ['localServicePreview'], supportedRenderEngines: ['streamedSurface'] }),
        },
    };
    const part: PageEditorPart = {
        kind: 'text', tag: 'h1', partName: 'Heading', target: { kind: 'id', id: 'hero:heading', matchCount: 1 },
        words: 'Heading', styles: {}, rect: { x: 2, y: 3, width: 100, height: 24 }, fallback: null, matchCount: 1,
        parents: [], previous: null, next: null, pageColors: [], linkAddress: null, imageAddress: null, sameParts: 1,
    };
    return { lifetime, browser, part, retire() { active = false; retirement.abort(); } };
}

it('keeps the first page and selected part in Browser input and addresses later Send and Stop to the created Session', async () => {
    const { browser, lifetime, part, retire } = fixture();
    const firstInputs: unknown[] = [];
    const delivered: Array<{ actionId: string; input: unknown; scope: unknown }> = [];
    const say = createPageEditorSay({ lifetime, readBrowser: () => browser,
        readNewSession: () => ({ agent: { agentId: 'codex', agentName: 'Codex' },
            submit(input) {
                return submitPageEditorFirstMessage(async options => {
                    firstInputs.push(options);
                    options.onAfterCreatedSettled?.({ status: 'accepted', sessionId: 'created-from-page' });
                }, input);
            } }),
        executeAction: async (actionId, input, { serverId, expectedAccountId }): Promise<ActionExecuteResult> => {
            delivered.push({ actionId, input, scope: { serverId, accountId: expectedAccountId } });
            return { ok: true, result: { status: 'accepted', localId: 'message-receipt' } };
        },
    });

    await expect(say.session.say('Change the heading', part)).resolves.toEqual({ sessionId: 'created-from-page' });
    expect(firstInputs[0]).toMatchObject({ inputTextOverride: 'Change the heading', initialInputStructuredInput: { browserContext: { contexts: [
        { kind: 'browserPageReference', title: 'The page' }, { kind: 'browserSelectedElement', selectorPath: '[id="hero:heading"]' },
    ] } } });
    expect(JSON.stringify(firstInputs[0])).not.toContain('private-value');
    await expect(say.session.say('Again', null)).resolves.toEqual({ sessionId: 'created-from-page' });
    await say.stop();
    expect(delivered).toMatchObject([
        { actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, scope: lifetime.scope, input: { sessionId: 'created-from-page', message: 'Again',
            structuredInput: { browserContext: { contexts: [{ kind: 'browserPageReference' }] } } } },
        { actionId: SESSION_TURN_CANCEL_ACTION_ID_V1, scope: lifetime.scope, input: { sessionId: 'created-from-page' } },
    ]);
    expect(delivered[0]?.input).not.toHaveProperty(HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1);
    retire();
    await expect(say.stop()).rejects.toMatchObject({ code: 'action_account_scope_changed' });
    expect(delivered).toHaveLength(2);
});

it('carries the Browser privacy refusal before submitting a page-editor message', async () => {
    const { browser, lifetime, part } = fixture();
    const say = createPageEditorSay({ lifetime, readBrowser: () => ({ ...browser, privacyState: 'sensitiveFieldsPresent' }),
        readNewSession: () => { throw new Error('The composer must receive no private Browser context'); },
        executeAction: async () => { throw new Error('Session Send must receive no private Browser context'); },
    });
    await expect(say.session.say('Change the heading', part)).rejects.toMatchObject({ code: 'browser_context_sensitive_fields_present' });
});

it('uses the admitted managed page receipt and preserves a later privacy refusal', async () => {
    const { browser, lifetime, part } = fixture();
    const { privacyState: _privacyState, ...facts } = browser;
    const submitted: unknown[] = [];
    let allowed = true;
    const say = createPageEditorSay({
        lifetime,
        readBrowser: () => ({ ...facts, async capturePage() {
            return { ok: true, result: {
                v: 1, contextId: 'managed-page', kind: 'browserPageReference',
                sourceViewId: 'page-view', navigationGeneration: 3, sourceAdapterKind: 'chromiumSidecar',
                capturedAtMs: 1, fidelity: 'cdp', redactionLevel: allowed ? 'metadataOnly' : 'blocked',
                ...(allowed ? { lifecycleState: 'available', title: 'Admitted page' } : {
                    lifecycleState: 'sensitiveFieldsPresent', disabledReason: 'browser_context_sensitive_fields_present',
                }),
            } };
        } }),
        readNewSession: () => ({ agent: null, async submit(input) {
            submitted.push(input.structuredInput);
            return { kind: 'sent', sessionId: 'managed-page-session' };
        } }),
        executeAction: async () => { throw new Error('A refused capture must not reach Session Send'); },
    });
    await expect(say.session.say('Change the heading', part)).resolves.toEqual({ sessionId: 'managed-page-session' });
    expect(submitted).toMatchObject([{ browserContext: { contexts: [
        { contextId: 'managed-page', title: 'Admitted page' }, { kind: 'browserSelectedElement' },
    ] } }]);
    allowed = false;
    await expect(say.session.say('Try again', part)).rejects.toMatchObject({ code: 'browser_context_sensitive_fields_present' });
});

it('keeps the committed Session when its first input is refused', async () => {
    const { browser, lifetime } = fixture();
    const laterTargets: unknown[] = [];
    const failure = { ok: false, errorCode: 'session_input_storage_unavailable', error: 'First input refused',
        requestId: 'original-send' } as const;
    const laterFailure = { ok: false, errorCode: 'action_account_scope_changed', error: 'Scope changed',
        requestId: 'later-send' } as const;
    const say = createPageEditorSay({
        lifetime,
        readBrowser: () => browser,
        readNewSession: () => ({ agent: { agentId: 'codex', agentName: 'Codex' },
            submit(input) {
                return submitPageEditorFirstMessage(async options => {
                    options.onAfterCreatedSettled?.({
                        status: 'rejected', sessionId: 'committed-before-refusal', errorCode: failure.errorCode, failure,
                    });
                }, input);
            } }),
        executeAction: async (_id, input) => {
            laterTargets.push(input);
            if (laterTargets.length === 1) return laterFailure;
            return { ok: true, result: { status: 'accepted', localId: 'later-receipt' } };
        },
    });

    await expect(say.session.say('A refused message', null)).rejects.toMatchObject({ code: failure.errorCode, failure });
    await expect(say.session.say('A later refused message', null)).rejects.toMatchObject({ code: laterFailure.errorCode, failure: laterFailure });
    await expect(say.session.say('An allowed message', null)).resolves.toEqual({ sessionId: 'committed-before-refusal' });
    expect(laterTargets).toMatchObject([
        { sessionId: 'committed-before-refusal', message: 'A later refused message' },
        { sessionId: 'committed-before-refusal', message: 'An allowed message' },
    ]);
});

it('retires sends on draft replacement and ignores the earlier draft’s composer while the new composer loads', async () => {
    const { browser, lifetime } = fixture();
    const draftIdentity = {};
    const newSession = { lifetime, draftIdentity, agent: { agentId: 'codex', agentName: 'Codex' },
        async submit() { return { kind: 'sent', sessionId: 'previous-editor-session' } as const; } };
    type EditorIdentity = Pick<Parameters<typeof usePageEditorSay>[0], 'lifetime' | 'draftIdentity'>;
    const hook = await renderHook<ReturnType<typeof usePageEditorSay>, EditorIdentity>((input) =>
        usePageEditorSay({ ...input, readBrowser: () => browser, newSession }), { initialProps: { lifetime, draftIdentity } });
    const previous = hook.getCurrent().session!;
    expect(hook.getCurrent().agent).toEqual({ agentId: 'codex', agentName: 'Codex' });

    await hook.rerender({ lifetime, draftIdentity: {} });
    expect(hook.getCurrent().agent).toBeNull();
    await expect(previous.say('A stale send', null)).rejects.toMatchObject({ code: 'action_account_scope_changed' });
    await expect(hook.getCurrent().session?.say('No composer yet', null)).rejects.toMatchObject({ code: 'session_authoring_unavailable' });
    await hook.rerender({ lifetime: null, draftIdentity: null });
    expect(hook.getCurrent()).toMatchObject({ session: null, agent: null, stop: null });
    await hook.unmount();
});
