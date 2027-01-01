import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { randomUUID } from '@/platform/randomUUID';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { SESSION_TERMINAL_ACTION_INPUT_SCHEMAS, type SessionTerminalActionId } from '@happier-dev/protocol/actions/sessionTerminalActionFamily';
import { SessionTerminalTargetV1Schema, type SessionTerminalMemberV1, type SessionTerminalTargetV1 } from '@happier-dev/protocol/terminal/workspace';
import { DaemonTerminalEnsureResponseSchema } from '@happier-dev/protocol/daemon/terminal';
import { parseSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { resolveProjectTerminalScope } from '@/components/projects/detail/projectTerminalScope';
import { dispatchSessionTerminalWorkspaceCommand, getSplitMeasurementsForScope, initializeSessionTerminalWorkspaceForScope, markSessionTerminalOpenPressed, openSessionTerminalInDetailsForScope, readSessionTerminalWorkspaceForScope, resizeSessionTerminalSplitForScope, resolveViewedSessionTerminalScopeId } from './sessionTerminalWorkspaceRuntime';
import { EMPTY_TERMINAL_WORKSPACE, findSessionTerminalViewMember, reduceSessionTerminalWorkspace, type SessionTerminalWorkspaceCommand } from './sessionTerminalWorkspace';
import { closeOwnedSessionTerminals } from './closeOwnedSessionTerminals';
import { createSessionTerminalLeafHandles } from './strip/sessionTerminalLeafHandles';
import { resolveSessionTerminalRequest } from './sessionTerminalRequest';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { isWorkspacePathWithinRootV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { isManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

/** An attached view can accept keys while its process lifecycle still belongs elsewhere. */
export function canRestartSessionTerminalTarget(kind: SessionTerminalTargetV1['kind'] | undefined): boolean {
    return kind !== undefined && kind !== 'terminal_view';
}

export function sessionTerminalActionFailure(errorCode: string) {
    return { ok: false as const, errorCode, error: errorCode };
}

async function admitOriginalTerminalCreation(scopeId: string, terminal: SessionTerminalMemberV1,
    context: ActionExecutorContext, signal?: AbortSignal) {
    const resolved = await resolveSessionTerminalRequest(scopeId, terminal);
    if (!resolved || !resolved.isCurrent()) return sessionTerminalActionFailure('terminal_target_unavailable');
    if (context.serverId && !areServerProfileIdentifiersEquivalent(context.serverId, resolved.serverId)) {
        return sessionTerminalActionFailure('terminal_scope_unavailable');
    }
    const account = await captureLazyActionAccountContext(resolved.serverId, signal);
    try {
        account.assertCurrent();
        if (resolved.accountId && resolved.accountId !== account.accountId
            || context.runtimeAccountId && context.runtimeAccountId !== account.accountId) {
            return sessionTerminalActionFailure('terminal_scope_unavailable');
        }
        const result = await createFrontDoorActionExecute()('machines.terminal.open', {
            ...resolved.request, serverId: account.serverId, machineId: resolved.machineId,
        }, { ...context, bypassApprovals: false, serverId: account.serverId, expectedAccountId: account.accountId,
            actionRequestId: context.actionRequestId ?? randomUUID(), ...(signal ? { signal } : {}) });
        if (!result.ok) return result;
        account.assertCurrent();
        if (!resolved.isCurrent()) return sessionTerminalActionFailure('terminal_scope_unavailable');
        const pending = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
        if (pending.success) return { ok: true as const, terminal: { ...terminal, pendingActionApproval: {
            scope: account.accountLifetime.scope, artifactId: pending.data.artifactId, actionId: 'machines.terminal.open' as const,
        } } };
        const receipt = DaemonTerminalEnsureResponseSchema.safeParse(result.result);
        if (!receipt.success) return sessionTerminalActionFailure('terminal_invalid_response');
        return receipt.data.ok ? { ok: true as const, terminal } : sessionTerminalActionFailure(receipt.data.errorCode);
    } finally { account.dispose(); }
}

/** Stateless intent adapter over the mounted AppPane owner and daemon PTY authority. */
export async function invokeSessionTerminalAction(request: Readonly<{
    actionId: SessionTerminalActionId;
    input: unknown;
    context?: ActionExecutorContext;
    signal?: AbortSignal;
}>) {
    if (request.signal?.aborted) return sessionTerminalActionFailure('action_cancelled');
    const parsed = SESSION_TERMINAL_ACTION_INPUT_SCHEMAS[request.actionId].safeParse(request.input);
    if (!parsed.success) return sessionTerminalActionFailure('invalid_parameters');
    const data = parsed.data;
    const surface = request.context?.surface;
    const scopeId = surface === 'agent' || surface === 'mcp' || surface === 'cli'
        ? resolveViewedSessionTerminalScopeId(data.scopeId)
        : data.scopeId;
    const sessionAddress = parseSessionPaneScopeId(scopeId)?.address;
    const project = sessionAddress ? null : resolveProjectTerminalScope(scopeId);
    if (!sessionAddress && !project) return sessionTerminalActionFailure('terminal_scope_unavailable');
    const workspace = readSessionTerminalWorkspaceForScope(scopeId, project ? EMPTY_TERMINAL_WORKSPACE : undefined);
    if (!workspace) return sessionTerminalActionFailure('unsupported_action');
    if (request.actionId === 'session.terminals.list') return { ok: true as const, workspace };
    const tabId = 'tabId' in data ? data.tabId : undefined;
    const tab = workspace.tabs.find((item) => item.id === (tabId ?? workspace.activeTabId));
    if ('terminalId' in data && !workspace.tabs.some((item) => item.terminals.some((member) => member.id === data.terminalId))) {
        return sessionTerminalActionFailure('terminal_not_found');
    }
    let command: SessionTerminalWorkspaceCommand | undefined;
    let terminalId: string | undefined;
    switch (request.actionId) {
        case 'session.terminals.open_in_details': {
            const input = SESSION_TERMINAL_ACTION_INPUT_SCHEMAS['session.terminals.open_in_details'].parse(request.input);
            return openSessionTerminalInDetailsForScope(scopeId, input.terminalId) ? { ok: true as const } : sessionTerminalActionFailure('unsupported_action');
        }
        case 'session.terminals.restart': {
            const input = SESSION_TERMINAL_ACTION_INPUT_SCHEMAS['session.terminals.restart'].parse(request.input);
            const member = workspace.tabs.flatMap((item) => item.terminals).find((terminal) => terminal.id === input.terminalId);
            const handle = createSessionTerminalLeafHandles(scopeId).get(input.terminalId);
            if (!canRestartSessionTerminalTarget(member?.target.kind) || !handle) return sessionTerminalActionFailure('terminal_restart_unavailable');
            handle.restart(request.context);
            return { ok: true as const };
        }
        case 'session.terminals.open':
        case 'session.terminals.split':
        case 'session.terminals.run_script': {
            const terminalInput = request.actionId === 'session.terminals.run_script'
                ? SESSION_TERMINAL_ACTION_INPUT_SCHEMAS['session.terminals.run_script'].safeParse(request.input)
                : request.actionId === 'session.terminals.split'
                    ? SESSION_TERMINAL_ACTION_INPUT_SCHEMAS['session.terminals.split'].safeParse(request.input)
                    : SESSION_TERMINAL_ACTION_INPUT_SCHEMAS['session.terminals.open'].safeParse(request.input);
            if (!terminalInput.success) return sessionTerminalActionFailure('invalid_parameters');
            const terminalData = terminalInput.data;
            let target: SessionTerminalTargetV1 = 'target' in terminalData ? terminalData.target
                : { kind: 'machine_shell', machineId: terminalData.machineId, cwd: terminalData.cwd,
                    launch: { kind: 'package_script', runTargetId: terminalData.runTargetId } };
            if (project) {
                if (target.kind === 'session_attach'
                    || isManagedWorkspaceRefV2(project.workspace) && target.kind === 'machine_shell') {
                    return sessionTerminalActionFailure('terminal_target_unavailable');
                }
                const selected = target.kind === 'workspace_shell' || target.kind === 'terminal_view' && target.workspace ? target.workspace
                    : { ...project.workspace, machineId: target.machineId, rootPath: target.cwd };
                const admitted = resolveProjectTerminalScope(scopeId, selected);
                if (!admitted) return sessionTerminalActionFailure('terminal_target_unavailable');
                if (target.kind === 'terminal_view') {
                    if (isManagedWorkspaceRefV2(admitted.workspace) || target.machineId !== admitted.machineId
                        || !isWorkspacePathWithinRootV1(target.cwd, admitted.workspace.rootPath)) return sessionTerminalActionFailure('terminal_target_unavailable');
                    target = { ...target, workspace: admitted.workspace };
                }
                if (target.kind === 'workspace_shell') {
                    const boundTarget = { ...target, workspace: admitted.workspace };
                    if (target.workspace === undefined && target.launch !== undefined && !SessionTerminalTargetV1Schema.safeParse(boundTarget).success) {
                        return sessionTerminalActionFailure('terminal_target_unavailable');
                    }
                    target = boundTarget;
                }
                else if (target.kind === 'machine_shell') {
                    target = { kind: 'workspace_shell', workspace: admitted.workspace,
                        ...(target.launch === undefined ? {} : { launch: target.launch }) };
                }
            }
            terminalId = findSessionTerminalViewMember(workspace, target)?.id ?? randomUUID();
            let terminal: SessionTerminalMemberV1 = { id: terminalId, target, ...(terminalData.title ? { title: terminalData.title } : {}) };
            if (request.actionId === 'session.terminals.split') {
                if (!tab) return sessionTerminalActionFailure('terminal_tab_not_found');
                const measurement = getSplitMeasurementsForScope(scopeId, tab.id);
                if (!measurement) return sessionTerminalActionFailure('terminal_layout_unmeasured');
                command = { type: 'split', tabId: tab.id, terminal, ...measurement };
                if (reduceSessionTerminalWorkspace(workspace, command) === workspace) return sessionTerminalActionFailure('terminal_split_unavailable');
            } else command = { type: 'open', terminal };
            // A mounted present user's intent is admitted by its existing lazy
            // controller. Other verified callers must reach the Machine gate
            // with their ORIGINAL provenance before a mount can invent UI context.
            if (target.kind !== 'terminal_view' && request.context) {
                if (request.context.surface === 'ui' && request.context.authority === 'present_user'
                    && request.context.actionCaller?.kind === 'host') {
                    if (request.actionId !== 'session.terminals.run_script') markSessionTerminalOpenPressed(terminal);
                } else {
                    const admitted = await admitOriginalTerminalCreation(scopeId, terminal, request.context, request.signal);
                    if (!admitted.ok) return admitted;
                    terminal = admitted.terminal;
                    command = { ...command, terminal };
                }
            }
            break;
        }
        case 'session.terminals.focus': {
            const input = SESSION_TERMINAL_ACTION_INPUT_SCHEMAS['session.terminals.focus'].safeParse(request.input);
            if (!input.success) return sessionTerminalActionFailure('invalid_parameters');
            command = { type: 'focus', terminalId: input.data.terminalId };
            break;
        }
        case 'session.terminals.close':
        case 'session.terminals.close_tab':
        case 'session.terminals.close_others': {
            const action = request.actionId;
            const close = action === 'session.terminals.close'
                ? SESSION_TERMINAL_ACTION_INPUT_SCHEMAS['session.terminals.close'].parse(request.input) : null;
            if (!close && !tab) return sessionTerminalActionFailure('terminal_tab_not_found');
            const selected = close
                ? workspace.tabs.flatMap(item => item.terminals).filter(member => member.id === close.terminalId)
                : action === 'session.terminals.close_tab' ? tab!.terminals
                    : workspace.tabs.filter(item => item.id !== tab!.id).flatMap(item => item.terminals);
            const result = await closeOwnedSessionTerminals({ scopeId, terminals: selected, context: request.context, signal: request.signal });
            const failure = result.ok ? null : sessionTerminalActionFailure(result.errorCode);
            const closedIds = result.ok ? selected.map(member => member.id) : result.closedTerminalIds;
            if (failure && closedIds.length === 0) return failure;
            if (project && !project.lifetime.isCurrent()) return failure ?? sessionTerminalActionFailure('terminal_scope_unavailable');
            if (project && !initializeSessionTerminalWorkspaceForScope(scopeId, EMPTY_TERMINAL_WORKSPACE)) {
                return failure ?? sessionTerminalActionFailure('unsupported_action');
            }
            // Only captured members proved closed may leave the workspace after the RPCs.
            for (const id of closedIds) {
                if (!dispatchSessionTerminalWorkspaceCommand(scopeId, { type: 'close', terminalId: id })) {
                    return failure ?? sessionTerminalActionFailure('unsupported_action');
                }
            }
            if (action === 'session.terminals.close_others' && tab
                && readSessionTerminalWorkspaceForScope(scopeId)?.tabs.some(current => current.id === tab.id)) {
                dispatchSessionTerminalWorkspaceCommand(scopeId, { type: 'focus', terminalId: tab.focusedTerminalId });
            }
            return failure ?? { ok: true as const };
        }
        case 'session.terminals.resize': {
            if (!tab || tab.terminals.length < 2) return sessionTerminalActionFailure('terminal_split_unavailable');
            const input = SESSION_TERMINAL_ACTION_INPUT_SCHEMAS['session.terminals.resize'].safeParse(request.input);
            if (!input.success) return sessionTerminalActionFailure('invalid_parameters');
            const resized = resizeSessionTerminalSplitForScope(scopeId, tab.id, input.data.splitId, input.data.ratio);
            return resized === null ? sessionTerminalActionFailure('terminal_layout_unmeasured')
                : resized ? { ok: true as const } : sessionTerminalActionFailure('terminal_split_unavailable');
        }
        case 'session.terminals.detach': {
            const input = SESSION_TERMINAL_ACTION_INPUT_SCHEMAS['session.terminals.detach'].safeParse(request.input);
            if (!input.success) return sessionTerminalActionFailure('invalid_parameters');
            command = { type: 'detach', terminalId: input.data.terminalId, newTabId: randomUUID() };
            break;
        }
        case 'session.terminals.reorder': {
            if (!tab) return sessionTerminalActionFailure('terminal_tab_not_found');
            const input = SESSION_TERMINAL_ACTION_INPUT_SCHEMAS['session.terminals.reorder'].safeParse(request.input);
            if (!input.success) return sessionTerminalActionFailure('invalid_parameters');
            command = { type: 'reorder', tabId: tab.id, index: input.data.index };
            break;
        }
        case 'session.terminals.rename': {
            const input = SESSION_TERMINAL_ACTION_INPUT_SCHEMAS['session.terminals.rename'].safeParse(request.input);
            if (!input.success) return sessionTerminalActionFailure('invalid_parameters');
            command = { type: 'rename', terminalId: input.data.terminalId, title: input.data.title };
            break;
        }
        case 'session.terminals.list_view': {
            const input = SESSION_TERMINAL_ACTION_INPUT_SCHEMAS['session.terminals.list_view'].safeParse(request.input);
            if (!input.success) return sessionTerminalActionFailure('invalid_parameters');
            command = { type: 'showList', showList: input.data.showList };
            break;
        }
        default: return sessionTerminalActionFailure('unsupported_action');
    }
    if (project && !project.lifetime.isCurrent()) return sessionTerminalActionFailure('terminal_scope_unavailable');
    if (project && !initializeSessionTerminalWorkspaceForScope(scopeId, EMPTY_TERMINAL_WORKSPACE)) return sessionTerminalActionFailure('unsupported_action');
    if (!command || !dispatchSessionTerminalWorkspaceCommand(scopeId, command)) return sessionTerminalActionFailure('unsupported_action');
    if (terminalId) {
        const containsMember = () => readSessionTerminalWorkspaceForScope(scopeId)?.tabs
            .some(current => current.terminals.some(member => member.id === terminalId)) === true;
        if (!containsMember() && command.type === 'split') {
            // Closing a captured tab does not cancel a concurrent admitted
            // creation. Keep its actual member/Artifact custody in a new tab
            // when that original split placement disappeared during admission.
            if (!dispatchSessionTerminalWorkspaceCommand(scopeId, { type: 'open', terminal: command.terminal })) {
                return sessionTerminalActionFailure('unsupported_action');
            }
        }
        if (!containsMember()) return sessionTerminalActionFailure('terminal_target_unavailable');
    }
    return terminalId ? { ok: true as const, terminalId } : { ok: true as const };
}
