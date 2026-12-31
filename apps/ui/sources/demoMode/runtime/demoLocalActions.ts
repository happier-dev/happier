import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ACTION_ID_FAMILIES_V1, INBOX_GET_ACTION_ID_V1, SESSION_OPEN_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { AppShellActionInputSchemas } from '@happier-dev/protocol/actions/appShellActionFamily';
import { APP_SHELL_ACTION_IDS, isNewSessionDraftEditActionIdV1 } from '@happier-dev/protocol/actions/appShellActionIdsV1';
import { CLIPBOARD_ACTION_IDS } from '@happier-dev/protocol/actions/clipboardActionIdsV1';
import { EXTERNAL_LINK_ACTION_IDS } from '@happier-dev/protocol/actions/externalLinkActionIdsV1';
import { SCOPE_ACTION_IDS } from '@happier-dev/protocol/actions/scopeActionIdsV1';
import { ScopeActionInputSchemas } from '@happier-dev/protocol/actions/scopeActionFamily';
import { SESSION_TERMINAL_ACTION_IDS } from '@happier-dev/protocol/actions/sessionTerminalActionIdsV1';
import { THEME_ACTION_IDS } from '@happier-dev/protocol/actions/themeActionIdsV1';
import { WORKSPACE_ACTION_IDS } from '@happier-dev/protocol/actions/workspaceActionIdsV1';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { applyWorkspaceFileViewerPreferenceMutationV1 } from '@happier-dev/protocol/account/settings/workspaceFileViewerPreferencesV1';
import { invokeNextPendingRequest } from '@/activity/source/pendingNavigationRuntime';
import { executeCommandPaletteAction } from '@/components/appShell/commandPalette/commandPaletteActionRuntime';
import { executeCurrentUiContextAction } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import { invokeWorkspaceAction } from '@/components/appShell/workspace/workspaceActionRuntime';
import { executePromptHistoryAction } from '@/components/sessions/agentInput/commandMenu/promptHistoryActionRuntime';
import { executePromptPickerAction, executePromptPickerOpenAction } from '@/components/sessions/agentInput/commandMenu/promptPickerActionRuntime';
import { invokeSessionTerminalAction } from '@/components/sessions/terminal/sessionTerminalActions';
import { executeFindAction } from '@/keyboard/findActionRuntime';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { appendToActiveSessionDraft, createAppShellAction, openMaterializedNewSessionDraft } from '@/sync/ops/actions/appShellAction';
import { ensureSessionDraftRepositoryHydrated } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { invokeMountedWorkRead } from '@/sync/ops/actions/mountedWorkReadAction';
import { createUiPetChooseAction } from '@/sync/ops/actions/petChooseAction';
import { invokeScopeAction } from '@/sync/ops/actions/scopeActionFamily';
import { openSessionAuthoringDraft } from '@/sync/ops/actions/sessionAuthoringOpenAction';
import { demoUnavailableResult } from '@/sync/runtime/demoUnavailable';
import { setClipboardStringSafe } from '@/utils/ui/clipboard';
import { openExternalUrl } from '@/utils/url/openExternalUrl';
import { openSessionForVoiceTool } from '@/voice/tools/actionImpl/openSession';
import type { DemoBackend } from './demoBackend';

export function registerDemoLocalActions(backend: DemoBackend, scope: ServerAccountScope,
    themeAction: NonNullable<ActionExecutorDeps['themeAction']>): void {
    const executor = createActionExecutor({
        externalUrlOpen: async ({ url, signal }) => {
            signal?.throwIfAborted();
            return await openExternalUrl(url) ? { status: 'opened' }
                : { ok: false, errorCode: 'external_link_unavailable', error: 'external_link_unavailable' };
        },
        clipboardWrite: async ({ signal, ...content }) => {
            signal?.throwIfAborted();
            const copied = await setClipboardStringSafe(content);
            signal?.throwIfAborted();
            return copied ? { status: 'copied' } : { ok: false, errorCode: 'clipboard_unavailable', error: 'clipboard_unavailable' };
        },
        workspaceAction: invokeWorkspaceAction,
        sessionTerminalAction: invokeSessionTerminalAction,
    });
    for (const id of [...EXTERNAL_LINK_ACTION_IDS, ...CLIPBOARD_ACTION_IDS, ...WORKSPACE_ACTION_IDS]) {
        if (id === 'workspace.files.link.get') continue;
        backend.registerAction(id, (input, context) => executor.execute(id, input, { ...context, surface: 'ui', authority: 'present_user' }));
    }
    for (const id of SESSION_TERMINAL_ACTION_IDS) {
        backend.registerAction(id, (input, context) => context?.surface === 'ui'
            && context.authority === 'present_user' && context.actionCaller?.kind === 'host'
            ? executor.execute(id, input, context) : demoUnavailableResult());
    }

    const appShellAction = createAppShellAction();
    const registerMounted = (id: ActionId) => backend.registerAction(id, (input, context, options) => {
        // Some UI producers supply only a surface. Bind missing facts to this tab's sole Home.
        if (context?.surface !== 'ui' || (context.authority && context.authority !== 'present_user')
            || (context.actionCaller && context.actionCaller.kind !== 'host')
            || (context.serverId && !areServerProfileIdentifiersEquivalent(context.serverId, scope.serverId))
            || (context.expectedAccountId && context.expectedAccountId !== scope.accountId)
            || (context.runtimeAccountId && context.runtimeAccountId !== scope.accountId)) return demoUnavailableResult();
        const mounted = createActionExecutor({
            scopeAction: async ({ actionId, input, context }) => {
                if (actionId !== 'file.view.preference.set') return invokeScopeAction(actionId, input, context, options?.scopeActionOwner);
                const requested = ScopeActionInputSchemas[actionId].parse(input);
                const state = storage.getState();
                const version = state.settingsVersion ?? 0;
                if (requested.expectedSettingsVersion !== undefined && requested.expectedSettingsVersion !== version) {
                    return { ok: false, errorCode: 'settings_conflict', error: 'settings_conflict' };
                }
                const patch = applyWorkspaceFileViewerPreferenceMutationV1(state.settings, requested.mutation);
                state.applySettingsForScope(scope, { ...state.settings, ...patch }, version + 1);
                return { status: 'applied', settingsVersion: version + 1 };
            },
            workspaceAction: invokeWorkspaceAction,
            appShellAction: async request => {
                const { actionId, input, context } = request;
                if (actionId === INBOX_GET_ACTION_ID_V1) {
                    const read = AppShellActionInputSchemas[actionId].parse(input);
                    if ('projection' in read) {
                        if (read.projection === 'decisions') return { status: 'unavailable' };
                        return { status: 'automation_attention', runs: [], nextCursor: null };
                    }
                    return invokeMountedWorkRead(request);
                }
                if (actionId === 'session.work.get') return invokeMountedWorkRead(request);
                if (actionId === 'session.draft.open' || actionId === 'session.draft.append') {
                    const lifetime = captureActiveServerAccountScopeLifetime();
                    if (!lifetime) return { status: 'unavailable' };
                    if (actionId === 'session.draft.open') {
                        const { draftId } = AppShellActionInputSchemas[actionId].parse(input);
                        await ensureSessionDraftRepositoryHydrated(scope);
                        return openMaterializedNewSessionDraft(draftId, lifetime, context.signal);
                    }
                    const append = AppShellActionInputSchemas[actionId].parse(input);
                    if ('discussionSource' in append && append.discussionSource && !areServerProfileIdentifiersEquivalent(append.discussionSource.serverId, scope.serverId)) {
                        return { status: 'unavailable' };
                    }
                    return appendToActiveSessionDraft(append, lifetime, Date.now(), context.signal);
                }
                return appShellAction(request);
            },
            uiCommandPaletteAction: executeCommandPaletteAction,
            uiFindAction: executeFindAction,
            uiCurrentContextAction: request => options?.uiCurrentContextAction
                ? options.uiCurrentContextAction(request)
                : executeCurrentUiContextAction(request, { execute: backend.dispatchAction, context: request.context }),
            uiPromptPickerOpen: executePromptPickerOpenAction,
            uiPromptPickerAction: executePromptPickerAction,
            uiPromptHistory: executePromptHistoryAction,
            themeAction,
            uiPetChooseAction: createUiPetChooseAction(null, options?.openRoute),
            sessionAuthoringOpen: async request => 'sourceSession' in request.input
                ? { kind: 'unavailable', reason: 'origin_unavailable' }
                : openSessionAuthoringDraft(request, undefined, options?.sessionAuthoringPresentation),
            sessionOpen: async ({ sessionId, serverId, intent, approvedNewDirectoryCreation, presentation }) => {
                if (intent === 'resume' || approvedNewDirectoryCreation || presentation === 'overlay'
                    || !areServerProfileIdentifiersEquivalent(serverId, scope.serverId)) return demoUnavailableResult();
                if (options?.openSession) {
                    await options.openSession(sessionId, { serverId: scope.serverId });
                    return { ok: true, status: 'opened', sessionId, serverId: scope.serverId, address: { sessionId, serverId: scope.serverId } };
                }
                return openSessionForVoiceTool({ sessionId, serverId: scope.serverId });
            },
            nextPendingSession: context => invokeNextPendingRequest({ expectedServerId: context.serverId, signal: context.signal }),
            // A palette command re-enters the demo dispatch table, including its backend refusals.
            executeOrdinaryChildAction: ({ actionId, input, context }) => backend.dispatchAction(actionId, input, context, options),
        });
        return mounted.execute(id, input, {
            ...context, authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: scope.serverId, expectedAccountId: scope.accountId, runtimeAccountId: scope.accountId,
        });
    });

    for (const id of SCOPE_ACTION_IDS) {
        if (id !== 'file.editor.save' && id !== 'file.editor.resolve') registerMounted(id);
    }
    for (const id of APP_SHELL_ACTION_IDS) {
        if (id === 'session.work.get' || id === INBOX_GET_ACTION_ID_V1 || id === 'session.draft.open'
            || id === 'session.draft.append' || isNewSessionDraftEditActionIdV1(id)) registerMounted(id);
    }
    for (const id of [
        ...ACTION_ID_FAMILIES_V1.command_palette, ...ACTION_ID_FAMILIES_V1.find,
        ...ACTION_ID_FAMILIES_V1.current_ui_context, ...ACTION_ID_FAMILIES_V1.prompt_picker,
    ] as const) registerMounted(id);
    registerMounted(SESSION_OPEN_ACTION_ID_V1);
    registerMounted('session.authoring.open');
    registerMounted('session.pending.next');
    registerMounted('ui.pet.choose');
    for (const id of [
        THEME_ACTION_IDS.list, THEME_ACTION_IDS.get, THEME_ACTION_IDS.tryOn, THEME_ACTION_IDS.revert,
        THEME_ACTION_IDS.apply, THEME_ACTION_IDS.undo, THEME_ACTION_IDS.export,
    ] as const) registerMounted(id);
}
