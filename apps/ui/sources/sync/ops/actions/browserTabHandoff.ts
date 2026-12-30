import { BROWSER_BRIDGE_ATTACH_TAB_ACTION_ID } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { BrowserBridgeAttachTabResultV1Schema, type BrowserBridgeTabReferenceV1 } from '@happier-dev/protocol/actions/browserBridgeActions';
import { buildBrowserCaptureComposerAttachment } from '@happier-dev/protocol/browser/context/composerAttachment';
import type { SessionAuthoringOpenV1 } from '@happier-dev/protocol/plugins/ui';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';

import { createSessionSelectionPageReader } from '@/components/sessions/selection/readSessionSelectionPage';
import { openOrdinaryNewSessionSeed } from '@/components/sessions/new/newSessionSeedNavigation';
import { presentSessionAddressSelection } from '@/components/sessions/transcript/messageSelection/presentSessionAddressSelection';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import { formatActionFailureDetails } from '@/utils/errors/alertActionFailure';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { showDesktopMainWindow } from '@/activity/adapters/desktop/runtime/desktopActivityOverlayBridge';
import { createLazyDefaultActionExecutor } from './lazyDefaultActionExecutor';

export async function executeBrowserTabAttach(input: Readonly<{
    scope: ServerAccountScope;
    sessionId: string;
    browserTab: BrowserBridgeTabReferenceV1;
    sessionLabel?: string;
    signal: AbortSignal;
}>) {
    const actionRequestId = randomUUID();
    const session = readSessionListRowForServerId(storage.getState().sessionListRowsByServerId, input.scope.serverId, input.sessionId);
    const sessionLabel = input.sessionLabel?.trim() || (session ? getSessionName(session, input.scope.serverId) : undefined);
    const result = await createLazyDefaultActionExecutor().execute(BROWSER_BRIDGE_ATTACH_TAB_ACTION_ID, {
        ...input.browserTab, browserSessionId: input.sessionId, ...(sessionLabel ? { sessionLabel } : {}),
    }, {
        surface: 'ui', authority: 'present_user', serverId: input.scope.serverId,
        expectedAccountId: input.scope.accountId, defaultSessionId: input.sessionId, actionRequestId, signal: input.signal,
        externalActionTarget: { kind: 'machine', machineId: input.browserTab.machineId },
    }).catch(error => ({ ok: false as const, ...normalizeActionExecutorThrownError(error) }));
    if (!result.ok) {
        return { errorCode: result.failureCause?.errorCode ?? result.errorCode, requestId: result.requestId ?? actionRequestId };
    }
    const parsed = BrowserBridgeAttachTabResultV1Schema.safeParse(result.result);
    if (!parsed.success) return { errorCode: 'invalid_action_output', requestId: actionRequestId };
    if (parsed.data.status !== 'failed') return null;
    const { errorCode, message } = parsed.data;
    return {
        errorCode,
        message: errorCode === 'tab_not_found' ? t('browserSurface.targetSwitcher.tabClosed') : message,
        requestId: actionRequestId,
    };
}

export async function presentBrowserTabHandoff(
    input: Extract<SessionAuthoringOpenV1, { browserTab: unknown }>,
    lifetime: ServerAccountScopeLifetime,
): Promise<void> {
    if (!lifetime.isCurrent()) return;
    if (isDesktopHost()) fireAndForget(showDesktopMainWindow(), { tag: 'browserTabHandoff.showDesktopMainWindow' });
    const { scope } = lifetime;
    const controller = new AbortController();
    const signal = controller.signal;
    const retirement = lifetime.onRetire(() => controller.abort());
    try {
        let sessionId = input.sessionId;
        if (!sessionId) {
            const reader = createSessionSelectionPageReader(scope, { workspace: 'any' });
            const first = await reader.read(null, signal);
            if (signal.aborted) return;
            if (first.rows.length > 0 || first.nextCursor !== null) {
                const picker = presentSessionAddressSelection(scope.serverId, undefined, {
                    excludedSessionId: '', capability: 'submitAgentInput',
                    title: t('sessionGettingStarted.title.selectSession'), allowNewSession: true,
                }, undefined, {
                    serverId: reader.serverId,
                    read: (cursor, readSignal) => cursor === null ? Promise.resolve(first) : reader.read(cursor, readSignal),
                });
                const close = lifetime.onRetire(picker.close);
                try {
                    const selection = await picker.result;
                    if (signal.aborted || !selection || selection.kind === 'bulk') return;
                    if (selection.kind === 'existingSession') sessionId = selection.sessionId;
                } finally {
                    close.dispose();
                }
            }
        }
        if (sessionId) {
            const failure = await executeBrowserTabAttach({ scope, sessionId, browserTab: input.browserTab, signal });
            if (failure && !signal.aborted) {
                Modal.alert(t('common.error'), [failure.message, formatActionFailureDetails({
                    code: failure.errorCode, context: { requestId: failure.requestId },
                })].filter(Boolean).join('\n'));
            }
            return;
        }

        const draft = await openOrdinaryNewSessionSeed({
            seed: {}, scope, signal, isCurrent: lifetime.isCurrent,
            browserTabAttachment: {
                tab: input.browserTab,
                chip: buildBrowserCaptureComposerAttachment(input.browserContext, randomUUID(), t('browserSurface.title')),
            },
        });
        if (draft.kind !== 'opened' && !signal.aborted) {
            Modal.alert(t('common.error'), formatActionFailureDetails({ code: draft.reason }));
        }
    } catch (error) {
        if (!signal.aborted) {
            Modal.alert(t('common.error'), formatActionFailureDetails({ code: normalizeActionExecutorThrownError(error).errorCode }));
        }
    } finally {
        retirement.dispose();
    }
}
