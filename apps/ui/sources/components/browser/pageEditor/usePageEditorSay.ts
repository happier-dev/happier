import type { ComposerAttachmentDraftV1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { useEffect, useLayoutEffect, useMemo } from 'react';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_TURN_CANCEL_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveBrowserContextPrivacyDenial } from '@happier-dev/protocol/browser/context/privacy';
import { BrowserContextItemV1Schema } from '@happier-dev/protocol/browser/context/v1';
import type { BrowserContextCapabilities } from '@happier-dev/protocol/features/payload/capabilities/browserCapabilities';
import {
    HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1, RawIngressStructuredInputV1Schema, type RawIngressStructuredInputV1,
} from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { readSessionComposerMessageAdmission } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { decodeBase64 } from '@/encryption/base64';
import type { AttachmentDraft } from '@/components/sessions/attachments/attachmentDraftModel';
import { useAttachmentDraftManager } from '@/components/sessions/attachments/useAttachmentDraftManager';
import { useAttachmentsUploadConfig } from '@/components/sessions/attachments/useAttachmentsUploadConfig';
import type { HandleCreateSessionOptions } from '@/components/sessions/new/hooks/useCreateNewSession';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { captureBrowserPageReference, captureBrowserSelectedElementReference, upsertContextItem } from '@/sync/domains/browser/context/actions';
import { attachBrowserContextToComposer, createBrowserContextState } from '@/sync/domains/browser/context/state';
import type { BrowserContextPrivacyState } from '@/sync/domains/browser/context/types';
import type { BrowserControlViewState } from '@/sync/domains/browser/control';
import { createPageEditorSessionBinding, PageEditorSessionError, type PageEditorSessionSubmission } from '@/sync/domains/browser/pageEdits/sessionBinding';
import type { PageEditorPart, PageEditorPartTarget } from '@/sync/domains/browser/pageEdits/types';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { AttachmentsUploadConfig } from '@/sync/domains/transfers/ops/uploadSessionAttachment';
import { randomUUID } from '@/platform/randomUUID';
import { buildBrowserContextMessageMetaOverrides } from '@/sync/domains/session/input/browserContext';

export type PageEditorSayBrowserContext = Readonly<{
    view: Pick<BrowserControlViewState, 'adapterCapabilities' | 'viewId' | 'navigationGeneration' | 'target' | 'currentUrl' | 'title' | 'faviconUrl'>;
    browserContextEnabled: boolean;
} & (
    | { contextCapabilities?: BrowserContextCapabilities; capturePage(signal: AbortSignal): Promise<ActionExecuteResult>; privacyState?: never }
    | { contextCapabilities: BrowserContextCapabilities; capturePage?: never; privacyState: BrowserContextPrivacyState | null }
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
        /** Only makes the Session: its first message needs it to exist, because its files go there first. */
        withoutMessage?: true;
        signal: AbortSignal;
    }>): Promise<PageEditorSessionSubmission>;
}>;

/** Keep the incumbent first-input settlement attached to this one page message. */
export function submitPageEditorFirstMessage(
    submit: ((options: HandleCreateSessionOptions) => Promise<void>) | null,
    { text, structuredInput, withoutMessage, signal }: Parameters<PageEditorNewSession['submit']>[0],
): Promise<PageEditorSessionSubmission> {
    const retired = { kind: 'blocked', errorCode: 'action_account_scope_changed' } as const;
    if (signal.aborted) return Promise.resolve(retired);
    if (!submit) return Promise.resolve({ kind: 'blocked', errorCode: 'session_authoring_unavailable' });
    return new Promise((resolve, reject) => {
        const abort = () => resolve(retired);
        const release = () => signal.removeEventListener('abort', abort);
        signal.addEventListener('abort', abort, { once: true });
        void submit({
            afterSend: 'open',
            ...(withoutMessage ? { initialMessage: 'skip' as const } : { inputTextOverride: text, initialInputStructuredInput: structuredInput }),
            onAfterCreatedSettled(settlement) {
                release();
                if (settlement.status === 'accepted' && settlement.sessionId) {
                    resolve({ kind: 'sent', sessionId: settlement.sessionId });
                } else {
                    resolve({ kind: 'blocked',
                        errorCode: (settlement.status === 'rejected' ? settlement.errorCode : undefined) ?? 'session_first_input_unaccepted',
                        ...(settlement.sessionId ? { sessionId: settlement.sessionId } : {}),
                        ...(settlement.status === 'rejected' && settlement.failure ? { failure: settlement.failure } : {}),
                        ...(settlement.status === 'rejected' && settlement.personTold ? { personTold: true } : {}),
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
}>, withFiles?: SentFiles) => Promise<ActionExecuteResult>;

type SentFiles = Readonly<{ drafts: readonly AttachmentDraft[]; config: AttachmentsUploadConfig }>;

/** The files beside the words. They stay there until a message has taken them. */
type StagedFiles = Readonly<{
    prepare(): Promise<SentFiles>;
    taken(drafts: readonly AttachmentDraft[]): void;
}>;

export type PageEditorRoundMessage = Readonly<{ pageAddress: string; attachment: ComposerAttachmentDraftV1 }>;

type SayOptions = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    draftKey?: string;
    readBrowser: () => PageEditorSayBrowserContext | null;
    readNewSession: () => Pick<PageEditorNewSession, 'agent' | 'submit'> | null;
    files?: StagedFiles;
    readRound?: () => PageEditorRoundMessage | null;
    takeRound?: (round: PageEditorRoundMessage) => void;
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
    const facts = { browserContextEnabled, adapterCapabilities };
    const privacyState = browser.privacyState ?? null;
    let state = createBrowserContextState();
    let pageId: string;
    if (browser.capturePage) {
        const reply = await browser.capturePage(signal);
        if (!reply.ok) return { ok: false, code: reply.errorCode, failure: reply } as const;
        const parsed = BrowserContextItemV1Schema.safeParse(reply.result);
        if (!parsed.success || parsed.data.kind !== 'browserPageReference') {
            return { ok: false, code: 'browser_context_capture_failed' } as const;
        }
        const page = parsed.data;
        if (page.sourceViewId !== viewId || page.navigationGeneration !== navigationGeneration || signal.aborted) {
            return { ok: false, code: 'browser_context_navigation_stale' } as const;
        }
        if (page.lifecycleState !== 'available' || page.redactionLevel === 'blocked') {
            const lifecycle = page.lifecycleState;
            const privacy = lifecycle === 'sensitiveOrigin' || lifecycle === 'sensitiveFieldsPresent' || lifecycle === 'ephemeralOnly'
                ? resolveBrowserContextPrivacyDenial(lifecycle) : null;
            return { ok: false, code: privacy?.reasonCode ?? (lifecycle === 'adapterUnavailable'
                ? 'browser_context_capability_unavailable' : 'browser_context_denied') } as const;
        }
        state = upsertContextItem(state, page);
        pageId = page.contextId;
    } else {
        const page = captureBrowserPageReference({ ...facts, contextCapabilities: browser.contextCapabilities, state, viewId, target,
            page: { url: currentUrl, title, faviconUrl, navigationGeneration, capturedAtMs, privacyState } });
        if (page.status !== 'captured') return { ok: false, code: page.reason.reasonCode } as const;
        pageId = page.itemId;
        state = page.state;
    }
    const references = [pageId];
    if (part) {
        if (!contextCapabilities) return { ok: false, code: 'browser_context_capability_unavailable' } as const;
        const selected = captureBrowserSelectedElementReference({ ...facts, contextCapabilities, state, capturedAtMs, privacyState,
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
export function createPageEditorSay({ lifetime, draftKey, readBrowser, readNewSession, files, readRound, takeRound, executeAction }: SayOptions) {
    const runAction: SessionActionExecute = executeAction ?? (async (id, input, context, withFiles) => {
        if (withFiles) {
            const { createSessionDraftMessageExecute } = await import('@/components/sessions/composer/submitSessionDraft');
            const sessionId = context.defaultSessionId;
            return createSessionDraftMessageExecute({
                sessionTarget: { ...lifetime.scope, sessionId }, sourceComposerRef: { kind: 'session', sessionId },
                drafts: withFiles.drafts, config: withFiles.config, originalMessage: (input as { message: string }).message,
                isCurrent: () => lifetime.isCurrent(), signal: context.signal,
            })(id, input, context);
        }
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        return createFrontDoorActionExecute()(id, input, context);
    });
    const context = (sessionId: string, signal: AbortSignal) => ({
        surface: 'ui' as const, authority: 'present_user' as const, serverId: lifetime.scope.serverId,
        expectedAccountId: lifetime.scope.accountId, defaultSessionId: sessionId, signal,
    });
    /** One message keeps its id until it is taken, so a try whose answer was lost doesn't arrive twice. */
    let attempt: Readonly<{ message: string; localId: string }> | null = null;
    const session = createPageEditorSessionBinding({ lifetime, draftKey, readPageAddress: () => readBrowser()?.view.currentUrl ?? readRound?.()?.pageAddress ?? null,
        readNavigationKey: () => {
            const view = readBrowser()?.view;
            return view ? JSON.stringify([view.viewId, view.navigationGeneration]) : null;
        },
        async submit({ sessionId, pageAddress, text, part, signal, prepareDraft }) {
            const round = readRound?.();
            const browser = readBrowser();
            let structuredInput: RawIngressStructuredInputV1;
            if (round) {
                structuredInput = { v: 1, composerAttachments: [round.attachment] };
            } else {
                if (!browser || browser.view.currentUrl !== pageAddress) return { kind: 'blocked', errorCode: 'browser_context_navigation_stale' };
                const captured = await buildPageContext(browser, part, signal);
                if (!captured.ok) return { kind: 'blocked', errorCode: captured.code,
                    ...('failure' in captured && captured.failure ? { failure: captured.failure } : {}) };
                structuredInput = captured.input;
            }
            const staged = await files?.prepare();
            if (round && readRound?.() !== round) return { kind: 'blocked', errorCode: 'browser_context_navigation_stale' };
            if (prepareDraft) {
                const facts = await prepareDraft(signal);
                if (signal.aborted) return { kind: 'blocked', errorCode: 'action_account_scope_changed' };
                const current = readBrowser()?.view;
                if (round ? readRound?.() !== round : !browser || !current || current.viewId !== browser.view.viewId
                    || current.navigationGeneration !== browser.view.navigationGeneration) {
                    return { kind: 'blocked', errorCode: 'browser_context_navigation_stale' };
                }
                structuredInput = { ...structuredInput, pageEditorDraft: { serverId: lifetime.scope.serverId, ...facts } };
            }
            const withFiles = staged && staged.drafts.length > 0 ? staged : undefined;
            let target = sessionId;
            if (!target) {
                const made = await readNewSession()?.submit({ text, structuredInput, signal, ...(withFiles ? { withoutMessage: true } : {}) })
                    ?? { kind: 'blocked', errorCode: 'session_authoring_unavailable' } as const;
                if (made.kind === 'blocked') return made;
                if (!withFiles) {
                    if (round) takeRound?.(round);
                    return made;
                }
                if (signal.aborted || (round && readRound?.() !== round)) {
                    return { kind: 'blocked', errorCode: 'browser_context_navigation_stale', sessionId: made.sessionId };
                }
                target = made.sessionId;
            }
            if (withFiles) {
                const message = JSON.stringify([text, part?.target ?? null, withFiles.drafts.map(({ id, sourceRevision }) => [id, sourceRevision])]);
                if (attempt?.message !== message) attempt = { message, localId: randomUUID() };
            }
            // From here on the Session exists: a refusal keeps it, so the next try goes to the same one.
            const sent = await runAction(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId: target, message: text,
                ...(withFiles && attempt ? { localId: attempt.localId } : {}),
                structuredInput: withFiles ? { ...structuredInput, sessionAttachments: [] } : structuredInput }, context(target, signal), withFiles);
            if (!sent.ok) return { kind: 'blocked', errorCode: sent.errorCode, sessionId: target, failure: sent };
            const admission = readSessionComposerMessageAdmission(sent.result);
            if (admission.kind === 'unaccepted') return { kind: 'blocked', errorCode: admission.code, sessionId: target };
            if (round) takeRound?.(round);
            if (withFiles) { files?.taken(withFiles.drafts); attempt = null; }
            return { kind: 'sent', sessionId: target };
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

export function usePageEditorSay(input: Pick<SayOptions, 'readBrowser' | 'readRound' | 'takeRound' | 'draftKey'> & Readonly<{
    lifetime: ServerAccountScopeLifetime | null;
    draftIdentity: PageEditorSayDraftIdentity | null;
    newSession: PageEditorNewSession | null;
}>) {
    const { lifetime, draftIdentity, draftKey, newSession } = input;
    const owner = newSession?.lifetime === lifetime && newSession.draftIdentity === draftIdentity ? newSession : null;
    const readBrowser = useEventCallback(input.readBrowser);
    const readRound = useEventCallback(() => input.readRound?.() ?? null);
    const takeRound = useEventCallback((round: PageEditorRoundMessage) => input.takeRound?.(round));
    const readNewSession = useEventCallback(() => owner);
    const config = useAttachmentsUploadConfig(lifetime?.scope);
    // The page's Home takes the files, which isn't always the one in front.
    const enabled = useFeatureEnabled('attachments.uploads', lifetime ? { scopeKind: 'spawn', serverId: lifetime.scope.serverId } : undefined);
    const { filePickerRef, agentInputAttachments, addPickedAttachments, addWebFiles, pasteClipboardImage, clearDrafts, prepareDraftsForSubmit, removeSubmittedDrafts } =
        useAttachmentDraftManager({ enabled, maxFileBytes: config.maxFileBytes });
    const prepare = useEventCallback(async () => ({ drafts: await prepareDraftsForSubmit(), config }));
    const taken = useEventCallback((drafts: readonly AttachmentDraft[]) => { removeSubmittedDrafts(drafts); });
    useEffect(() => clearDrafts, [draftIdentity, clearDrafts]);
    const files = useMemo(() => enabled ? { attachments: agentInputAttachments, filePickerRef, addPicked: addPickedAttachments, addWebFiles, pasteImage: pasteClipboardImage } : null,
        [enabled, agentInputAttachments, filePickerRef, addPickedAttachments, addWebFiles, pasteClipboardImage]);
    const stageRoundPicture = useEventCallback((picture: string | null) => {
        const prefix = 'data:image/png;base64,';
        if (!enabled || !picture?.startsWith(prefix)) return [];
        try {
            const bytes = decodeBase64(picture.slice(prefix.length));
            return addWebFiles([], { sources: [{ kind: 'memory', bytes, mimeType: 'image/png', name: 'Page.png', previewUri: picture }] });
        } catch {
            return [];
        }
    });
    const binding = useMemo(() => {
        if (!lifetime || draftIdentity === null) return null;
        let retirement = new AbortController();
        const scopedLifetime: ServerAccountScopeLifetime = {
            scope: lifetime.scope,
            accountLifetime: readServerAccountScopeOwnerLifetime(lifetime),
            isCurrent: () => !retirement.signal.aborted && lifetime.isCurrent(),
            onRetire(listener) {
                const { signal } = retirement;
                if (signal.aborted) listener();
                else signal.addEventListener('abort', listener, { once: true });
                return { dispose: () => signal.removeEventListener('abort', listener) };
            },
        };
        return {
            ...createPageEditorSay({ lifetime: scopedLifetime, draftKey, readBrowser, readNewSession, readRound, takeRound, files: { prepare, taken } }),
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
    }, [lifetime, draftIdentity, draftKey, readBrowser, readNewSession, readRound, takeRound, prepare, taken]);
    useLayoutEffect(() => binding?.attach(), [binding]);
    return { session: binding?.session ?? null, stop: binding?.stop ?? null, agent: binding ? owner?.agent ?? null : null, files: binding ? files : null, stageRoundPicture, removeRoundPicture: taken };
}

export type PageEditorSayFiles = NonNullable<ReturnType<typeof usePageEditorSay>['files']>;
