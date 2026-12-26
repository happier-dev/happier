import * as React from 'react';

import type { RemoteHostActionIdV1 } from '@happier-dev/protocol/remoteHosts/remoteHostActionIdsV1';

import type { SystemTaskRunner } from '@/components/systemTasks/types';
import { confirmSshHostKey } from '@/components/ssh/SshHostKeyTrustSheet';
import { useSystemTaskSnapshot } from '@/components/systemTasks/useSystemTaskSnapshot';
import { readLatestSystemTaskPrompt } from '@/components/systemTasks/prompts/readLatestSystemTaskPrompt';
import { useSshSystemTaskPromptModals } from '@/components/systemTasks/ssh/useSshSystemTaskPromptModals';
import { resolveSystemTaskFailureMessage } from '@/components/systemTasks/resolveSystemTaskFailureMessage';
import { Modal } from '@/modal';
import { t } from '@/text';
import type { RemoteHost } from '@/sync/domains/remoteHosts/remoteHostModel';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { resolveRemoteHostActionRefusal } from './resolveRemoteHostActionRefusal';
import {
    setNativeSshTunnelAuthPromptResolver,
    setNativeSshTunnelHostKeyPromptResolver,
} from '@/sync/runtime/nativeSshTunnels/runtime';
import { startNativeLoopbackTunnelRuntimeAppStateLifecycle } from '@/sync/runtime/nativeLoopbackTunnels/runtime';

export function useRemoteHostNativeTunnelPrompts(runner: SystemTaskRunner) {
    const nativeLoopbackTunnelAvailable = runner.mode === 'native'
        && runner.capabilities?.nativeSsh?.available === true
        && runner.capabilities.nativeSsh.supportsLoopbackTunnel === true;
    React.useEffect(() => {
        if (!nativeLoopbackTunnelAvailable) {
            setNativeSshTunnelHostKeyPromptResolver(null);
            setNativeSshTunnelAuthPromptResolver(null);
            return;
        }
        setNativeSshTunnelHostKeyPromptResolver(async (event) => {
            const isReplacement = event.status === 'changed';
            const accepted = await confirmSshHostKey({
                host: event.host,
                keyType: event.algorithm ?? null,
                fingerprint: event.fingerprintSha256,
                existingFingerprint: isReplacement ? event.existingFingerprintSha256 ?? null : null,
            });
            return accepted
                ? {
                    decision: 'accept-once',
                    fingerprintSha256: event.fingerprintSha256,
                }
                : {
                    decision: 'reject',
                    reason: 'SSH host trust was declined.',
                };
        });
        setNativeSshTunnelAuthPromptResolver(async (event) => {
            if (event.kind === 'private-key-passphrase') {
                const passphrase = await Modal.prompt(
                    t('settings.remoteHostsPrivateKeyPassphraseTitle'),
                    event.host || undefined,
                    { inputType: 'secure-text', confirmText: t('common.continue'), cancelText: t('common.cancel') },
                );
                return passphrase == null
                    ? {
                        decision: 'cancel',
                        reason: 'cancelled',
                    }
                    : {
                        decision: 'submit',
                        value: passphrase,
                    };
            }

            const answers: Array<{ id: string; value: string }> = [];
            for (const prompt of event.prompts) {
                const value = await Modal.prompt(
                    prompt.label || t('settings.remoteHostsKeyboardInteractivePromptLabel'),
                    t('settings.remoteHostsKeyboardInteractiveTitle'),
                    {
                        inputType: prompt.echo ? 'default' : 'secure-text',
                        confirmText: t('common.continue'),
                        cancelText: t('common.cancel'),
                    },
                );
                if (value == null) {
                    return {
                        decision: 'cancel',
                        reason: 'cancelled',
                    };
                }
                answers.push({ id: prompt.id, value });
            }
            return {
                decision: 'submit',
                answers,
            };
        });
        startNativeLoopbackTunnelRuntimeAppStateLifecycle();
        return () => {
            setNativeSshTunnelHostKeyPromptResolver(null);
            setNativeSshTunnelAuthPromptResolver(null);
        };
    }, [nativeLoopbackTunnelAvailable]);
}

export function useRemoteHostOutcomeActions(options: Readonly<{
    runner: SystemTaskRunner;
    scope: ServerAccountScope | null;
    catalogRevision?: number | 'absent' | null;
    onSshTunnelEnsured?: () => void;
}>) {
    const actionExecutor = React.useRef<Promise<ReturnType<typeof createDefaultActionExecutor>> | null>(null);
    const [activeTaskId, setActiveTaskId] = React.useState<string | null>(null);
    const [activeTaskTitle, setActiveTaskTitle] = React.useState<string | null>(null);
    const [activeTaskKind, setActiveTaskKind] = React.useState<'setupAsMachine' | 'connectFromThisDevice' | null>(null);
    const activeTaskSnapshot = useSystemTaskSnapshot(options.runner, activeTaskId);
    const latestPrompt = React.useMemo(() => readLatestSystemTaskPrompt(activeTaskSnapshot), [activeTaskSnapshot]);

    useSshSystemTaskPromptModals({
        runner: options.runner,
        taskId: activeTaskId,
        snapshot: activeTaskSnapshot,
        prompt: latestPrompt,
    });

    const executeHostAction = React.useCallback(async (actionId: Extract<RemoteHostActionIdV1,
        'remote_hosts.setup_as_machine' | 'remote_hosts.relay.use' | 'remote_hosts.connect'>,
        hostId: string, expectedRevision = options.catalogRevision) => {
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!options.scope || typeof expectedRevision !== 'number'
            || !lifetime || !areServerAccountScopesEqual(lifetime.scope, options.scope)) {
            Modal.alert(t('common.error'), t('errors.operationFailed'));
            return null;
        }
        actionExecutor.current ??= import('@/sync/ops/actions/defaultActionExecutor').then(owner => owner.createDefaultActionExecutor());
        const executor = await actionExecutor.current;
        if (!lifetime.isCurrent()) {
            Modal.alert(t('common.error'), t('errors.operationFailed'));
            return null;
        }
        const result = await executor.execute(actionId,
            { hostId, expectedRevision },
            { surface: 'ui', authority: 'present_user', serverId: options.scope.serverId, expectedAccountId: options.scope.accountId });
        if (!lifetime.isCurrent()) return null;
        const refusal = resolveRemoteHostActionRefusal(result);
        if (refusal) Modal.alert(t('common.error'), refusal);
        return result.ok && !refusal ? result.result : null;
    }, [options.catalogRevision, options.scope]);

    const cancelTask = React.useCallback((taskId: string) => {
        void options.runner.cancel(taskId);
    }, [options.runner]);

    const setupAsMachine = React.useCallback(async (
        hostId: string,
        expectedRevision = options.catalogRevision,
        onStarted?: (task: Readonly<{ taskId: string; title: string; cancel: () => void }>) => void,
    ) => {
        const result = await executeHostAction('remote_hosts.setup_as_machine', hostId, expectedRevision);
        if (result && typeof result === 'object' && 'status' in result && result.status === 'task_started'
            && 'taskId' in result && typeof result.taskId === 'string') {
            const { taskId } = result;
            const title = t('settings.remoteHostsSetupAsMachineTitle');
            // Present progress before the runner replays any outstanding SSH prompt.
            onStarted?.({ taskId, title, cancel: () => cancelTask(taskId) });
            setActiveTaskId(taskId);
            setActiveTaskTitle(title);
            setActiveTaskKind('setupAsMachine');
        }
    }, [cancelTask, executeHostAction, options.catalogRevision]);

    const configureRelayAccess = React.useCallback(async (remoteHost: RemoteHost) => {
        await executeHostAction('remote_hosts.relay.use', remoteHost.id);
    }, [executeHostAction]);

    const connectFromThisDevice = React.useCallback(async (remoteHost: RemoteHost) => {
        const result = await executeHostAction('remote_hosts.connect', remoteHost.id);
        if (!result || typeof result !== 'object' || !('status' in result)) return;
        if (result.status === 'connected') { options.onSshTunnelEnsured?.(); return; }
        if (result.status === 'task_started' && 'taskId' in result && typeof result.taskId === 'string') {
            setActiveTaskId(result.taskId);
            setActiveTaskTitle(t('settings.remoteHostsConnectFromThisDeviceTitle'));
            setActiveTaskKind('connectFromThisDevice');
        }
    }, [executeHostAction, options.onSshTunnelEnsured]);

    React.useEffect(() => {
        const result = activeTaskSnapshot?.result;
        if (!result) return;

        if (activeTaskKind === 'connectFromThisDevice') {
            if (result.ok) {
                options.onSshTunnelEnsured?.();
            } else {
                const message = result.error.message || t('settings.remoteHostsConnectFromThisDeviceFailed');
                Modal.alert(t('common.error'), message);
            }
            setActiveTaskId(null);
            setActiveTaskTitle(null);
            setActiveTaskKind(null);
            return;
        }

        if (!result.ok && activeTaskSnapshot.status !== 'canceled') {
            const message = resolveSystemTaskFailureMessage(result.error) ?? t('settings.remoteHostsSetupAsMachineFailed');
            Modal.alert(t('common.error'), message);
        }

        setActiveTaskId(null);
        setActiveTaskTitle(null);
        setActiveTaskKind(null);
    }, [
        activeTaskKind,
        activeTaskSnapshot?.result,
        activeTaskSnapshot?.status,
        options.onSshTunnelEnsured,
    ]);

    return {
        activeTaskSnapshot,
        activeTaskTitle,
        cancelTask,
        connectFromThisDevice,
        setupAsMachine,
        configureRelayAccess,
    };
}
