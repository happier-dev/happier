import { useLayoutEffect, useMemo } from 'react';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_TURN_CANCEL_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { BrowserContextItemV1Schema } from '@happier-dev/protocol/browser/context/v1';
import type { BrowserContextCapabilities } from '@happier-dev/protocol/features/payload/capabilities/browserCapabilities';
import {
    HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1, RawIngressStructuredInputV1Schema, type RawIngressStructuredInputV1,
} from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { readSessionComposerMessageAdmission } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import type { HandleCreateSessionOptions } from '@/components/sessions/new/hooks/useCreateNewSession';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { captureBrowserPageReference, captureBrowserSelectedElementReference, upsertContextItem } from '@/sync/domains/browser/context/actions';
import { attachBrowserContextToComposer, createBrowserContextState } from '@/sync/domains/browser/context/state';
import type { BrowserContextPrivacyState } from '@/sync/domains/browser/context/types';
import type { BrowserControlViewState } from '@/sync/domains/browser/control';
import { createPageEditorSessionBinding, PageEditorSessionError, type PageEditorSessionSubmission } from '@/sync/domains/browser/pageEdits/sessionBinding';
import type { PageEditorPart, PageEditorPartTarget } from '@/sync/domains/browser/pageEdits/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { buildBrowserContextMessageMetaOverrides } from '@/sync/domains/session/input/browserContext';

export type PageEditorSayBrowserContext = Readonly<{
    view: Pick<BrowserControlViewState, 'adapterCapabilities' | 'viewId' | 'navigationGeneration' | 'target' | 'currentUrl' | 'title' | 'faviconUrl'>;
    browserContextEnabled: boolean;
    contextCapabilities: BrowserContextCapabilities;
} & (
    | { capturePage(signal: AbortSignal): Promise<ActionExecuteResult>; privacyState?: never }
    | { capturePage?: never; privacyState: BrowserContextPrivacyState | null }
)>;

export type PageEditorSayAgent = Readonly<{ agentId: string; agentName: string }>;
export type PageEditorSayDraftIdentity = object | string;

export type PageEditorNewSession = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    draftIdentity: PageEditorSayDraftIdentity;
    agent: PageEditorSayAgent | null;
    submit(input: Readonly<{
        text: string;
        structuredInput: RawIngressStructuredInputV1;
        signal: AbortSignal;
    }>): Promise<PageEditorSessionSubmission>;
}>;

/** Keep the incumbent first-input settlement attached to this one page message. */
export function submitPageEditorFirstMessage(
    submit: ((options: HandleCreateSessionOptions) => Promise<void>) | null,
    { text, structuredInput, signal }: Parameters<PageEditorNewSession['submit']>[0],
): Promise<PageEditorSessionSubmission> {
    const retired = { kind: 'blocked', errorCode: 'action_account_scope_changed' } as const;
    if (signal.aborted) return Promise.resolve(retired);
    if (!submit) return Promise.resolve({ kind: 'blocked', errorCode: 'session_authoring_unavailable' });
    return new Promise((resolve, reject) => {
        const abort = () => resolve(retired);
        const release = () => signal.removeEventListener('abort', abort);
        signal.addEventListener('abort', abort, { once: true });
        void submit({
            afterSend: 'open', inputTextOverride: text, initialInputStructuredInput: structuredInput,
            onAfterCreatedSettled(settlement) {
                release();
                if (settlement.status === 'accepted' && settlement.sessionId) {
                    resolve({ kind: 'sent', sessionId: settlement.sessionId });
                } else {
                    resolve({ kind: 'blocked',
                        errorCode: (settlement.status === 'rejected' ? settlement.errorCode : undefined) ?? 'session_first_input_unaccepted',
                        ...(settlement.sessionId ? { sessionId: settlement.sessionId } : {}),
                    });
                }
            },
        }).catch(error => {
            release();
            reject(error);
        });
    });
}

type SessionActionExecute = (id: ActionId, input: unknown, context: Readonly<{
    surface: 'ui'; authority: 'present_user'; serverId: string; expectedAccountId: string; defaultSessionId: string; signal: AbortSignal;
}>) => Promise<ActionExecuteResult>;

type SayOptions = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    readBrowser: () => PageEditorSayBrowserContext | null;
    readNewSession: () => Pick<PageEditorNewSession, 'agent' | 'submit'> | null;
    executeAction?: SessionActionExecute;
}>;

function quoteSelectorValue(value: string) {
    return `"${value.replace(/["\\\u0000-\u001f\u007f]/g, character => `\\${character.charCodeAt(0).toString(16)} `)}"`;
}

function partSelector(target: PageEditorPartTarget): string {
    switch (target.kind) {
        case 'id': return `[id=${quoteSelectorValue(target.id)}]`;
        case 'data': return `[${target.attribute}=${quoteSelectorValue(target.value)}]`;
        case 'selector': return target.selector;
    }
}

async function buildPageContext(browser: PageEditorSayBrowserContext, part: PageEditorPart | null, signal: AbortSignal) {
    const { view, browserContextEnabled, contextCapabilities } = browser;
    const { viewId, navigationGeneration, currentUrl, title, faviconUrl, adapterCapabilities, target } = view;
    const capturedAtMs = Date.now();
    const facts = { browserContextEnabled, contextCapabilities, adapterCapabilities };
    const privacyState = browser.privacyState ?? null;
    let state = createBrowserContextState();
    let pageId: string;
    if (browser.capturePage) {
        const reply = await browser.capturePage(signal);
        if (!reply.ok) return { ok: false, code: reply.errorCode } as const;
        const parsed = BrowserContextItemV1Schema.safeParse(reply.result);
        if (!parsed.success || parsed.data.kind !== 'browserPageReference') {
            return { ok: false, code: 'browser_context_capture_failed' } as const;
        }
        const page = parsed.data;
        if (page.sourceViewId !== viewId || page.navigationGeneration !== navigationGeneration || signal.aborted) {
            return { ok: false, code: 'browser_context_navigation_stale' } as const;
        }
        if (page.lifecycleState !== 'available' || page.redactionLevel === 'blocked') {
            return { ok: false, code: page.disabledReason ?? 'browser_context_denied' } as const;
        }
        state = upsertContextItem(state, page);
        pageId = page.contextId;
    } else {
        const page = captureBrowserPageReference({ ...facts, state, viewId, target,
            page: { url: currentUrl, title, faviconUrl, navigationGeneration, capturedAtMs, privacyState } });
        if (page.status !== 'captured') return { ok: false, code: page.reason.reasonCode } as const;
        pageId = page.itemId;
        state = page.state;
    }
    const references = [pageId];
    if (part) {
        const selected = captureBrowserSelectedElementReference({ ...facts, state, capturedAtMs, privacyState,
            selection: { status: 'selected', viewId, navigationGeneration, selectorPath: partSelector(part.target),
                ...(part.partName ? { accessibleName: part.partName } : {}), rect: part.rect } });
        if (selected.status !== 'captured') return { ok: false, code: selected.reason.reasonCode } as const;
        references.push(selected.itemId);
        state = selected.state;
    }
    for (const contextId of references) {
        const attached = attachBrowserContextToComposer(state, { contextId, attachmentId: `browser_context_attachment:${contextId}` });
        if (attached.status !== 'attached') return { ok: false, code: attached.reason.reasonCode } as const;
        state = attached.state;
    }
    const meta = buildBrowserContextMessageMetaOverrides({ state });
    if (!meta.ok) return { ok: false, code: meta.reasonCode } as const;
    const input = RawIngressStructuredInputV1Schema.safeParse(meta.metaOverrides[HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]);
    return input.success ? { ok: true, input: input.data } as const : { ok: false, code: 'browser_context_attachment_unavailable' } as const;
}

/** Use the same input attachment and admission owners as ordinary Session Send. */
export function createPageEditorSay({ lifetime, readBrowser, readNewSession, executeAction }: SayOptions) {
    const runAction: SessionActionExecute = executeAction ?? (async (id, input, context) => {
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        return createFrontDoorActionExecute()(id, input, context);
    });
    const context = (sessionId: string, signal: AbortSignal) => ({
        surface: 'ui' as const, authority: 'present_user' as const, serverId: lifetime.scope.serverId,
        expectedAccountId: lifetime.scope.accountId, defaultSessionId: sessionId, signal,
    });
    const session = createPageEditorSessionBinding({ lifetime, readPageAddress: () => readBrowser()?.view.currentUrl ?? null,
        readNavigationKey: () => {
            const view = readBrowser()?.view;
            return view ? JSON.stringify([view.viewId, view.navigationGeneration]) : null;
        },
        async submit({ sessionId, pageAddress, text, part, signal }) {
            const browser = readBrowser();
            if (!browser || browser.view.currentUrl !== pageAddress) return { kind: 'blocked', errorCode: 'browser_context_navigation_stale' };
            const captured = await buildPageContext(browser, part, signal);
            if (!captured.ok) return { kind: 'blocked', errorCode: captured.code };
            if (!sessionId) {
                return await readNewSession()?.submit({ text, structuredInput: captured.input, signal })
                    ?? { kind: 'blocked', errorCode: 'session_authoring_unavailable' };
            }
            const sent = await runAction(SESSION_MESSAGE_SEND_ACTION_ID_V1,
                { sessionId, message: text, structuredInput: captured.input }, context(sessionId, signal));
            if (!sent.ok) return { kind: 'blocked', errorCode: sent.errorCode };
            const admission = readSessionComposerMessageAdmission(sent.result);
            if (admission.kind === 'unaccepted') return { kind: 'blocked', errorCode: admission.code };
            return { kind: 'sent', sessionId };
        },
    });
    return { session, stop: async () => {
        if (!lifetime.isCurrent()) throw new PageEditorSessionError('action_account_scope_changed');
        const sessionId = session.getSessionId();
        if (!sessionId) throw new PageEditorSessionError('session_unavailable');
        const abort = new AbortController();
        const retirement = lifetime.onRetire(() => abort.abort());
        try {
            const result = await runAction(SESSION_TURN_CANCEL_ACTION_ID_V1, { sessionId }, context(sessionId, abort.signal));
            if (!result.ok) throw new PageEditorSessionError(result.errorCode);
        } finally {
            retirement.dispose();
        }
    } };
}

export function usePageEditorSay(input: Pick<SayOptions, 'readBrowser'> & Readonly<{
    lifetime: ServerAccountScopeLifetime | null;
    draftIdentity: PageEditorSayDraftIdentity | null;
    newSession: PageEditorNewSession | null;
}>) {
    const { lifetime, draftIdentity, newSession } = input;
    const owner = newSession?.lifetime === lifetime && newSession.draftIdentity === draftIdentity ? newSession : null;
    const readBrowser = useEventCallback(input.readBrowser);
    const readNewSession = useEventCallback(() => owner);
    const binding = useMemo(() => {
        if (!lifetime || draftIdentity === null) return null;
        let retirement = new AbortController();
        const scopedLifetime: ServerAccountScopeLifetime = {
            scope: lifetime.scope,
            isCurrent: () => !retirement.signal.aborted && lifetime.isCurrent(),
            onRetire(listener) {
                const { signal } = retirement;
                if (signal.aborted) listener();
                else signal.addEventListener('abort', listener, { once: true });
                return { dispose: () => signal.removeEventListener('abort', listener) };
            },
        };
        return {
            ...createPageEditorSay({ lifetime: scopedLifetime, readBrowser, readNewSession }),
            attach() {
                if (retirement.signal.aborted) retirement = new AbortController();
                const current = retirement;
                const upstream = lifetime.onRetire(() => current.abort());
                if (!lifetime.isCurrent()) current.abort();
                return () => {
                    upstream.dispose();
                    current.abort();
                };
            },
        };
    }, [lifetime, draftIdentity, readBrowser, readNewSession]);
    useLayoutEffect(() => binding?.attach(), [binding]);
    return { session: binding?.session ?? null, stop: binding?.stop ?? null, agent: binding ? owner?.agent ?? null : null };
}
