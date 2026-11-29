import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { VoiceTrackedSessionAddressV1Schema } from '@happier-dev/protocol/sessions/follow/voiceTrackedSessionAddressV1';
import type { CurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import type { CurrentUiContextMountedCommand } from '@/components/appShell/currentUiContext/currentUiContextModel';
import { executeMountedCurrentUiContextCommand } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import type { InputTypePickerHostContext } from './InputTypePickerHostProvider';
import { captureActiveServerAccountScopeLifetime, type ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areSessionAddressesEqual, sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { presentActionExecutionResult } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { readSessionActionCommandIdentity } from './sessionMenuCommands';
import type { useNavigateToSession } from '@/hooks/session/useNavigateToSession';

type SessionCommandTargetParams = Readonly<{
    commandId: string;
    title: string;
    reader: CurrentUiContextReader;
    pickerContext?: InputTypePickerHostContext;
    navigateToSession?: ReturnType<typeof useNavigateToSession>;
    execute(actionId: 'ui.current_context.read' | 'ui.current_context.command.invoke', input: unknown): Promise<ActionExecuteResult>;
}>;

/** The chosen Session's ordinary mounted presenter still owns availability, dialogs and effects. */
export async function openSessionCommandTarget(params: SessionCommandTargetParams): Promise<void> {
    if (!params.navigateToSession) {
        presentActionExecutionResult({ ok: false, errorCode: 'unsupported_action', error: 'current_ui_command_unavailable' });
        return;
    }
    const accountLifetime = params.pickerContext?.accountLifetime ?? captureActiveServerAccountScopeLifetime();
    const [{ createActionInputForm }, { presentActionInputForm }] = await Promise.all([
        import('@/components/plugins/actions/actionInputForm'), import('@/components/plugins/actions/presentActionInputForm'),
    ]);
    let settle: (target: SessionAddress | null) => void = () => {};
    const selected = new Promise<SessionAddress | null>(resolve => { settle = resolve; });
    const form = createActionInputForm({
        presentation: { title: params.title, description: null, inputHints: {
            fields: [{ path: 'session', title: t('usage.summary.export.session'), widget: 'select',
                inputType: { hostType: 'session' }, required: true }],
            submitLabel: t('common.continue'),
        } },
        accountLifetime,
        initialInput: params.pickerContext?.sessionId && params.pickerContext.serverId
            ? { session: { serverId: params.pickerContext.serverId, sessionId: params.pickerContext.sessionId } } : {},
        submit: async input => {
            const target = VoiceTrackedSessionAddressV1Schema.safeParse(input.session);
            if (!target.success) return { ok: false, code: 'invalid_action_input' };
            settle(target.data);
            return { ok: true };
        },
        onRetire: () => settle(null),
    });
    presentActionInputForm({ form, pickerContext: params.pickerContext });
    const target = await selected;
    if (!target) return;
    const mounted = waitForTargetSessionCommand(params.reader, params.commandId, target, accountLifetime);
    const routeSuffix = readSessionActionCommandIdentity(params.commandId)?.routeSuffix;
    if (routeSuffix || !areSessionAddressesEqual(params.reader.readCurrentSessionAddress?.(), target)) {
        await params.navigateToSession(target.sessionId, { serverId: target.serverId, ...(routeSuffix ? { suffix: routeSuffix } : {}) });
    }
    const result = await mounted;
    presentActionExecutionResult(result.ok ? await executeMountedCurrentUiContextCommand({ reader: params.reader,
        command: result.command, execute: params.execute }) : result);
}

type TargetSessionCommandResult = Readonly<{ ok: true; command: CurrentUiContextMountedCommand | undefined }> | ActionExecuteFailure;

function waitForTargetSessionCommand(reader: CurrentUiContextReader, commandId: string,
    target: SessionAddress, accountLifetime: ActiveServerAccountScopeLifetime | null): Promise<TargetSessionCommandResult> {
    return new Promise(resolve => {
        let selectedSessionPresented = false;
        let unsubscribe = () => {};
        let retirement: Readonly<{ dispose(): void }> | undefined;
        let settled = false;
        const finish = (result: TargetSessionCommandResult = { ok: true, command: undefined }) => {
            if (settled) return;
            settled = true;
            unsubscribe(); retirement?.dispose(); resolve(result);
        };
        const check = () => {
            if (accountLifetime && !accountLifetime.isCurrent()) { finish(); return; }
            const snapshot = reader.readCurrentUiContext();
            if (!snapshot) { finish(); return; }
            if (snapshot?.navigation.area === 'modal') return;
            const hydration = reader.readCurrentSessionRouteHydration?.();
            const targetHydration = hydration?.serverId && areSessionAddressesEqual({
                serverId: hydration.serverId, sessionId: hydration.sessionId,
            }, target) ? hydration : null;
            if (targetHydration?.kind === 'missing') {
                finish({ ok: false, errorCode: targetHydration.cause, error: targetHydration.cause,
                    details: { sessionId: target.sessionId, serverId: target.serverId } });
                return;
            }
            if (!areSessionAddressesEqual(reader.readCurrentSessionAddress?.(), target)) {
                if (targetHydration) selectedSessionPresented = true;
                else if (selectedSessionPresented) finish();
                return;
            }
            selectedSessionPresented = true;
            const routeSuffix = readSessionActionCommandIdentity(commandId)?.routeSuffix ?? '';
            if (snapshot.navigation.screen !== `session/:id${routeSuffix}`) return;
            const commands = snapshot?.commands.flatMap(descriptor => {
                const resolved = reader.resolveCurrentUiCommand(descriptor.id);
                const key = resolved?.command.kind === 'hostLocal' ? resolved.command.key : undefined;
                const identity = key ? readSessionActionCommandIdentity(key) : null;
                return resolved && !resolved.retirementSignal.aborted && resolved.command.kind === 'hostLocal'
                    && resolved.command.contextKey === sessionAddressKey(target)
                    && identity?.routeSuffix === routeSuffix && !key?.startsWith('session.list.action:') ? [resolved.command] : [];
            }) ?? [];
            // A mounted Header inventory is the availability decision, including a missing operation.
            if (commands.length > 0) {
                finish({ ok: true, command: commands.find(command => command.key && readSessionActionCommandIdentity(command.key)?.id === commandId) });
            }
        };
        unsubscribe = reader.subscribe(check);
        retirement = accountLifetime?.onRetire(() => finish());
        if (settled) { unsubscribe(); retirement?.dispose(); }
        else check();
    });
}
