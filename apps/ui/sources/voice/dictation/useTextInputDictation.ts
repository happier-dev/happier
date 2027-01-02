import * as React from 'react';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { presentProviderError } from '@/providers/connection/errorPresentation';
import { t } from '@/text';
import { useVoiceDictation } from './useVoiceDictation';
import type { VoiceDictationController, VoiceDictationDelivery, VoiceDictationMountedDelivery } from './VoiceDictationController';
import { presentVoiceDictationFailure, resolveVoiceDictationStartErrorTranslationKey,
    voiceDictationFailureNeedsSetup } from './voiceDictationErrorCopy';
import { useCurrentUiContextFocusedCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { isActionApprovalDeclinedErrorCode, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { isDeferredApprovalResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import { alertActionExecutionFailure } from '@/sync/ops/actions/alertActionExecutionFailure';
import { presentActionTurnedOffNoticeIfOff } from '@/sync/ops/actions/actionTurnedOffNotice';
import { resolveActionSurfaceAvailability } from '@happier-dev/protocol/actions/actionSurfaceAvailability';
import { useSettingsSelector } from '@/sync/store/settingsReadHooks';
import type { CurrentUiContextMountedEnrichment } from '@/components/appShell/currentUiContext/currentUiContextModel';
import { captureActiveServerAccountScopeLifetime, type ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { checkMicrophonePermission, resolveMicrophoneSettingsOpener } from '@/utils/platform/microphonePermissions';
import { VoiceDictationActionResultSchema, VoiceSetupMicrophonePermissionActionResultSchema,
    type VoiceDictationActionResult, type VoiceDictationOperation } from '@happier-dev/protocol/actions/voiceConversationActionFamily';

/**
 * A dictation that could not happen and kept no recording (a refused microphone, a setup problem, no
 * speech): the field's one recovery line says why, with its one next step. A failure that kept its
 * recording is `failure` (Retry/Discard) instead; the two never show at once and never as a dialog.
 */
export type TextInputDictationNotice = Readonly<{
    kind: 'microphone' | 'setup' | 'message';
    title: string;
    action: Readonly<{ label: string; onPress(): void }> | null;
}>;

export type TextInputDictation = Readonly<{
    status: ReturnType<typeof useVoiceDictation>['status'];
    available: boolean;
    cancelsListening: boolean;
    failure: ReturnType<typeof useVoiceDictation>['failure'];
    notice: TextInputDictationNotice | null;
    onDismissNotice(): void;
    /** Dictation's settings, where a setup failure is fixed. */
    onOpenSetup(): void;
    onRetry(): Promise<ActionExecuteResult>;
    onDiscard(): Promise<ActionExecuteResult>;
    onPress(): Promise<void>;
    /** The real field/button focus lends its exact target to current-UI Actions. */
    onFocus(): Promise<boolean>;
}>;

/** Shared composer/author-input delivery adapter; capture, engine, language and permission stay canonical. */
export function useTextInputDictation(input: Readonly<{
    controlId: string;
    fieldLabel?: string;
    enabled: boolean;
    presented: boolean;
    editable: boolean;
    transcriptionSessionId: string | null;
    onTranscription(text: string): void | boolean | ((signal: AbortSignal, canWrite: () => boolean) => Promise<boolean>);
    onDictationHandback?(text: string): boolean;
    releaseOnUnmount?: VoiceDictationController['releaseComposer'];
}>): TextInputDictation {
    const authorityRef = React.useRef(input);
    React.useLayoutEffect(() => {
        authorityRef.current = input;
    });
    React.useLayoutEffect(() => () => {
        if (authorityRef.current.controlId !== input.controlId) return;
        authorityRef.current = { ...authorityRef.current, controlId: '', enabled: false, presented: false, editable: false };
    }, [input.controlId]);
    const [notice, setNotice] = React.useState<TextInputDictationNotice | null>(null);
    const showMessage = React.useCallback((title: string) => setNotice({ kind: 'message', title, action: null }), []);
    const deliverToField = React.useCallback((
        { text, cleanupFailure }: Parameters<VoiceDictationDelivery>[0],
        handBack: typeof input.onDictationHandback,
    ) => {
        const isCurrent = () => {
            const owner = authorityRef.current;
            return owner.controlId === input.controlId && owner.enabled && owner.editable;
        };
        if (!text || !isCurrent()) return false;
        const accepted = (written: boolean) => {
            if (written && cleanupFailure && isCurrent()) {
                showMessage(t(presentProviderError(cleanupFailure.providerError ?? cleanupFailure.errorCode).titleKey));
            }
            return written;
        };
        const result = handBack ? handBack(text) : authorityRef.current.onTranscription(text);
        if (typeof result === 'function') {
            return async (signal: AbortSignal) => accepted(await result(signal, () => isCurrent() && authorityRef.current.presented));
        }
        return accepted(result !== false);
    }, [input.controlId, showMessage]);
    const deliver = React.useCallback<VoiceDictationMountedDelivery>((completion) => {
        const owner = authorityRef.current;
        return deliverToField(completion, owner.presented ? undefined : owner.onDictationHandback);
    }, [deliverToField]);
    const handBack = React.useCallback<VoiceDictationDelivery>((completion) =>
        deliverToField(completion, authorityRef.current.onDictationHandback) === true, [deliverToField]);
    const dictation = useVoiceDictation(input.controlId || undefined, input.presented, input.editable, input.transcriptionSessionId, {
        deliver,
        handBack,
        enabled: input.enabled,
        releaseOnUnmount: input.releaseOnUnmount,
    });
    const cancelsListening = useSettingsSelector(settings => {
        const available = (operation: 'finish' | 'cancel') => resolveActionSurfaceAvailability({
            actionId: `ui.voice_global.dictation.${operation}`, surface: 'ui', settings: settings.actionsSettingsV1,
        }).available;
        return !available('finish') && available('cancel');
    }, ['actionsSettingsV1']);
    const available = useSettingsSelector(settings => resolveActionSurfaceAvailability({
        actionId: dictation.status === 'listening' && !cancelsListening ? 'ui.voice_global.dictation.finish'
            : dictation.status === 'listening' || dictation.status === 'transcribing'
                ? 'ui.voice_global.dictation.cancel' : 'ui.voice_global.dictation.start',
        surface: 'ui', settings: settings.actionsSettingsV1,
    }).available, ['actionsSettingsV1']);
    const dictationRef = React.useRef(dictation);
    dictationRef.current = dictation;
    // Keep the mounted field's detailed capture feedback local; public Actions
    // return the existing structural failure codes.
    const captureErrorRef = React.useRef<unknown>(null);
    // Set while a press starts after its own microphone request was granted: some browsers can't look that up.
    const microphoneGrantedRef = React.useRef(false);
    const commands = useCurrentUiContextFocusedCommands(input.controlId);
    const execute = React.useMemo(() => createFrontDoorActionExecute(), []);
    const router = useRouter();
    const onDismissNotice = React.useCallback(() => setNotice(null), []);
    const onOpenSetup = React.useCallback(() => {
        setNotice(null);
        router.push(SETTINGS_ROUTES.voiceDictation as never);
    }, [router]);
    const pressRef = React.useRef<() => Promise<void>>(async () => {});
    const showMicrophoneRefused = React.useCallback((account = captureActiveServerAccountScopeLifetime()) => {
        setNotice({ kind: 'microphone', title: t('voiceMoments.setupMicrophoneDeniedTitle'), action: resolveMicrophoneSettingsOpener() === null
            // A browser can ask again from the same press; a device's refusal is undone in its settings.
            ? { label: t('voiceMoments.setupMicrophoneAction'), onPress: () => { setNotice(null); void pressRef.current(); } }
            : { label: t('voiceMoments.setupOpenSystemSettings'), onPress: () => {
                setNotice(null);
                void execute('ui.voice_global.setup.system_settings.open', {}, { surface: 'ui', authority: 'present_user',
                    serverId: account?.scope.serverId, expectedAccountId: account?.scope.accountId });
            } } });
    }, [execute]);
    const focus = React.useRef<Readonly<{ account: ActiveServerAccountScopeLifetime; enrichment: CurrentUiContextMountedEnrichment; dispose(): void }> | null>(null);
    React.useEffect(() => () => {
        focus.current?.dispose(); focus.current = null;
        commands?.clear();
    }, [commands]);
    React.useEffect(() => {
        // The Account's end must still reach a recording this hidden field keeps, so only the commands are withdrawn.
        if (!input.enabled || !input.presented || !input.editable) commands?.clear();
    }, [input.enabled, input.presented, input.editable, commands]);

    const invokeField = React.useCallback(async (
        operation: VoiceDictationOperation, key: string, account: ActiveServerAccountScopeLifetime, invocation: ActionExecutorContext,
    ): Promise<VoiceDictationActionResult> => {
        const { signal } = invocation;
        captureErrorRef.current = null;
        const unavailable = (code: Extract<VoiceDictationActionResult, { status: 'unavailable' }>['code']): VoiceDictationActionResult => ({ status: 'unavailable', code });
        // An admitted Finish can write into this field while it is hidden.
        const writable = () => account.isCurrent() && authorityRef.current.controlId === key
            && authorityRef.current.enabled && authorityRef.current.editable;
        const current = () => writable() && !signal?.aborted && authorityRef.current.presented;
        if (!current()) return unavailable('dictation_field_unavailable');
        const controller = dictationRef.current;
        if (operation === 'cancel') { await controller.discard(); return { status: 'completed', dictationStatus: 'idle', inserted: false }; }
        if (operation === 'dismiss') {
            const failure = controller.getSnapshot().failure;
            if (failure) controller.dismissFailure(failure.id);
            return { status: 'completed', dictationStatus: controller.getSnapshot().status, inserted: false };
        }
        if (operation === 'start' && !microphoneGrantedRef.current) {
            const permission = await checkMicrophonePermission();
            if (!current()) return unavailable('dictation_field_unavailable');
            if (!permission.granted) return unavailable(permission.unavailable ? 'dictation_microphone_unavailable' : 'dictation_consent_required');
        }
        // Never let an explicit Start become toggle's Finish (or Finish acquire a mic).
        const before = controller.getSnapshot();
        const retry = operation === 'retry';
        if (operation === 'start' ? before.status !== 'idle'
            : operation === 'finish' && before.status !== 'listening') return unavailable('dictation_state_changed');
        const cancel = () => { if (controller.getSnapshot().status !== 'transcribing') void controller.cancel(); };
        signal?.addEventListener('abort', cancel, { once: true });
        try {
            const result = await (retry ? controller.retry(invocation) : controller.toggle(invocation, current));
            if (!(operation === 'start' ? current() : writable()) || result.kind === 'cancelled') return unavailable('dictation_cancelled');
            const inserted = result.kind === 'completed' && Boolean(result.text);
            const snapshot = controller.getSnapshot();
            if (result.kind === 'completed' && !inserted && !snapshot.failure && current()) {
                showMessage(t('voiceAssistant.dictationNoSpeech'));
            }
            return { status: 'completed', dictationStatus: snapshot.status, inserted };
        } catch (error) {
            captureErrorRef.current = error;
            if (error instanceof Error && error.message === 'mic_permission_denied') return unavailable('dictation_consent_required');
            if (error instanceof Error && error.message === 'mic_unavailable') return unavailable('dictation_microphone_unavailable');
            return unavailable(resolveVoiceDictationStartErrorTranslationKey(error) ? 'dictation_capture_unavailable' : 'dictation_failed');
        } finally { signal?.removeEventListener('abort', cancel); }
    }, [showMessage]);

    const onFocus = React.useCallback(async (): Promise<boolean> => {
        const field = authorityRef.current;
        const account = captureActiveServerAccountScopeLifetime();
        if (!commands || !account || !field.controlId || !field.enabled || !field.presented || !field.editable) return false;
        if (focus.current?.account !== account) {
            focus.current?.dispose();
            const key = input.controlId;
            const retirement = account.onRetire(() => commands.clear());
            focus.current = { account, dispose: () => retirement.dispose(), enrichment: {
                commands: (['start', 'finish', 'cancel', 'dismiss', 'retry'] as const).map(operation => ({
                    title: t(operation === 'start' ? 'voiceAssistant.startDictation' : operation === 'finish' ? 'voiceAssistant.endDictation'
                        : operation === 'cancel' ? 'common.cancel' : operation === 'retry' ? 'common.retry' : 'common.close'),
                    command: {
                        kind: 'voiceDictation', operation, account,
                        readFieldLabel: () => authorityRef.current.controlId === key ? authorityRef.current.fieldLabel : undefined,
                        invoke: ({ signal, context }) => invokeField(operation, key, account, { ...context, signal }),
                    },
                })),
            } };
        }
        return commands.activate(focus.current.enrichment.commands ?? []);
    }, [input.controlId, commands, invokeField]);

    const invokeAction = React.useCallback(async (
        operation: VoiceDictationOperation,
        key = authorityRef.current.controlId,
        account = captureActiveServerAccountScopeLifetime(),
    ): Promise<ActionExecuteResult> => {
        if (!key || !account?.isCurrent()) return { ok: true, result: { status: 'unavailable', code: 'dictation_field_unavailable' } };
        const actionId = `ui.voice_global.dictation.${operation}` as const;
        const executeField = createFrontDoorActionExecute(undefined, {
            mountedDictationField: { actionId, commandId: key, invoke: context => invokeField(operation, key, account, context) },
        });
        return await executeField(actionId, { commandId: key }, { surface: 'ui', authority: 'present_user',
            serverId: account.scope.serverId, expectedAccountId: account.scope.accountId });
    }, [invokeField]);
    const invokeRecovery = React.useCallback(async (operation: 'retry' | 'cancel') => {
        const key = authorityRef.current.controlId;
        const account = captureActiveServerAccountScopeLifetime();
        const outcome = await invokeAction(operation, key, account);
        if (!outcome.ok && account?.isCurrent() && authorityRef.current.controlId === key
            && authorityRef.current.presented && !isActionApprovalDeclinedErrorCode(outcome.errorCode)
            && !presentActionTurnedOffNoticeIfOff(outcome, `ui.voice_global.dictation.${operation}`)) {
            alertActionExecutionFailure(outcome);
        }
        return outcome;
    }, [invokeAction]);
    const onRetry = React.useCallback(() => invokeRecovery('retry'), [invokeRecovery]);
    const onDiscard = React.useCallback(() => invokeRecovery('cancel'), [invokeRecovery]);

    React.useEffect(() => {
        if (!dictation.failure) return;
        // Retained recordings belong to the field's persistent Retry/Discard
        // presentation; their custody is never dismissed here.
        if (dictation.failure.canRetry !== undefined) {
            setNotice(null);
            return;
        }
        const { failure } = dictation;
        if (failure.kind === 'mic_permission_denied') showMicrophoneRefused();
        else if (voiceDictationFailureNeedsSetup(failure.reason)) setNotice({ kind: 'setup',
            title: presentVoiceDictationFailure(failure),
            action: { label: t('voicePresence.recovery.setUp'), onPress: onOpenSetup } });
        else showMessage(presentVoiceDictationFailure(failure));
        dictation.dismissFailure(failure.id);
    }, [dictation.dismissFailure, dictation.failure, onOpenSetup, showMessage, showMicrophoneRefused]);

    const onPress = React.useCallback(async () => {
        const current = authorityRef.current;
        const admittedKey = input.controlId;
        if (!current.enabled || !current.presented || !admittedKey) return;
        const account = captureActiveServerAccountScopeLifetime();
        if (!account || !current.editable) {
            showMessage(t('common.unavailable'));
            return;
        }
        const status = dictationRef.current.getSnapshot().status;
        if (status !== 'idle' && status !== 'listening') return;
        const operation = status === 'idle' ? 'start' : cancelsListening ? 'cancel' : 'finish';
        setNotice(null);
        const actionId = `ui.voice_global.dictation.${operation}` as const;
        try {
            let outcome = await invokeAction(operation, admittedKey, account);
            if (!outcome.ok && presentActionTurnedOffNoticeIfOff(outcome, actionId)) return;
            if (!outcome.ok && isActionApprovalDeclinedErrorCode(outcome.errorCode)) return;
            requireActionSuccess(outcome);
            if (isDeferredApprovalResult(outcome)) return;
            let result = VoiceDictationActionResultSchema.parse(outcome.result);
            if (operation === 'start' && result.status === 'unavailable' && result.code === 'dictation_consent_required') {
                if (!account.isCurrent()) return;
                const permissionAction = 'ui.voice_global.setup.microphone.permission.request';
                const permissionOutcome = await execute(permissionAction, {}, { surface: 'ui', authority: 'present_user',
                    serverId: account?.scope.serverId, expectedAccountId: account?.scope.accountId });
                if (!permissionOutcome.ok && presentActionTurnedOffNoticeIfOff(permissionOutcome, permissionAction)) return;
                requireActionSuccess(permissionOutcome);
                const permission = VoiceSetupMicrophonePermissionActionResultSchema.parse(permissionOutcome.result);
                if (!account.isCurrent()) return;
                if (permission.status !== 'completed') {
                    if (permission.permission === 'unavailable') showMessage(t('voiceAssistant.dictationErrors.captureFailed'));
                    else showMicrophoneRefused(account);
                    return;
                }
                microphoneGrantedRef.current = true;
                try { outcome = await invokeAction('start', admittedKey, account); } finally { microphoneGrantedRef.current = false; }
                if (!outcome.ok && presentActionTurnedOffNoticeIfOff(outcome, actionId)) return;
                requireActionSuccess(outcome);
                if (isDeferredApprovalResult(outcome)) return;
                result = VoiceDictationActionResultSchema.parse(outcome.result);
            }
            const owner = authorityRef.current;
            if (!account.isCurrent() || owner.controlId !== admittedKey || !owner.presented) return;
            // A failure the controller holds (a kept recording) is already the field's recovery line.
            if (dictationRef.current.getSnapshot().failure) return;
            if (result.status === 'unavailable') {
                if (result.code === 'dictation_consent_required') showMicrophoneRefused(account);
                else if (result.code === 'dictation_field_unmounted' || result.code === 'dictation_field_unavailable') showMessage(t('common.unavailable'));
                else if (result.code === 'dictation_failed' || result.code === 'dictation_microphone_unavailable' || result.code === 'dictation_capture_unavailable') {
                    showMessage(t(resolveVoiceDictationStartErrorTranslationKey(captureErrorRef.current) ?? 'errors.dictationFailed'));
                }
                return;
            }
        } catch (error) {
            if (!account.isCurrent() || authorityRef.current.controlId !== admittedKey || !authorityRef.current.presented) return;
            if (dictationRef.current.getSnapshot().failure) return;
            if (error instanceof Error && error.message === 'mic_permission_denied') {
                showMicrophoneRefused(account);
                return;
            }
            const key = resolveVoiceDictationStartErrorTranslationKey(error);
            showMessage(t(key ?? 'errors.dictationFailed'));
        }
    }, [cancelsListening, execute, invokeAction, input.controlId, showMessage, showMicrophoneRefused]);
    pressRef.current = onPress;
    return { status: dictation.status, available, cancelsListening, failure: dictation.failure, notice, onDismissNotice, onOpenSetup,
        onPress, onFocus, onRetry, onDiscard };
}
