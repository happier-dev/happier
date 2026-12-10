import { isAbsolute } from 'node:path';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';
import { readServerConfig } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import {
    automationWorkerRuntimeFromApi,
    connectAutomationWorkerRuntime,
    createWorkerSocketClient,
    startAutomationWorkerSocket,
    startWorkerSocket,
} from '@/app/api/socket/workerSocket';
import { startVoiceBridgeInternalApi } from '@/app/api/voiceBridgeInternalApi';
import { startAutomationReplyHandoffWorker } from '@/app/automations/automationReplyHandoffWorker';
import { startAutomationScheduleWorker } from '@/app/automations/automationScheduleWorker';
import { emitHostedVoiceMintWake, startSplitRoleWakes } from '@/app/automations/automationScheduleWake';
import { startHostedVoiceLeaseSweeper } from '@/app/voice/hostedVoiceLeaseSweeper';
import type { HostedWorkerRole, ServerRole } from '@/config/backends';
import { log } from '@/utils/logging/log';
import { shutdownSignal } from '@/utils/process/shutdown';

type Stop = () => Promise<void>;
type ApiRuntime = Parameters<typeof automationWorkerRuntimeFromApi>[0];

async function listenPrivately(start: () => Promise<Stop>, module: string): Promise<Stop | undefined> {
    try {
        return await start();
    } catch {
        log({ module, level: 'warn' }, 'Private Unix listener unavailable');
        return undefined;
    }
}

export type ServerRoleVoiceMint = Readonly<{
    voiceBridgeCallbacksReady: (signal: AbortSignal) => boolean | Promise<boolean>;
    onHostedVoiceLeaseCommitted: () => void;
}>;

export function prepareServerRoleWork({ env, role, roles, redisChannelPrefix }: Readonly<{
    env: NodeJS.ProcessEnv;
    role: ServerRole;
    roles: ReadonlySet<HostedWorkerRole>;
    redisChannelPrefix?: string;
}>) {
    const automationPaths = readServerConfig(env, SERVER_CONFIG.HAPPIER_AUTOMATION_WORKER_API_SOCKETS) ?? [];
    const voicePath = readServerConfig(env, SERVER_CONFIG.HAPPIER_VOICE_WORKER_SOCKET);
    const validSocketPath = (path: string) => process.platform !== 'win32' && isAbsolute(path);
    const voiceClient = createWorkerSocketClient(voicePath && validSocketPath(voicePath) ? [voicePath] : []);
    let sweeper: ReturnType<typeof startHostedVoiceLeaseSweeper> | undefined;
    let callbacks: Awaited<ReturnType<typeof startVoiceBridgeInternalApi>> = null;
    const voiceReady = () => callbacks?.server.listening === true;
    const onHostedVoiceLeaseCommitted = () => {
        if (role === 'api') emitHostedVoiceMintWake();
        else sweeper?.wake();
    };

    const wakes = redisChannelPrefix && (role === 'api' ||
        (role === 'worker' && (roles.has('runtime_worker') || roles.has('connection_worker'))))
        ? startSplitRoleWakes(redisChannelPrefix, role === 'worker' ? () => sweeper?.wake() : undefined)
        : undefined;

    return {
        stopWakes: wakes?.stop,
        voiceMint: {
            voiceBridgeCallbacksReady: role === 'api'
                ? async (signal: AbortSignal) => {
                    const response = await voiceClient({ kind: 'voiceReady' }, AbortSignal.any([signal, shutdownSignal]));
                    return response.kind === 'reply' && response.value === true;
                }
                : voiceReady,
            onHostedVoiceLeaseCommitted,
        },
        async start(api?: ApiRuntime): Promise<Stop> {
            const localAutomation = api && automationWorkerRuntimeFromApi(api);
            const stops: Stop[] = [];
            // Once subscribed, the owners' startup passes cover all earlier commits.
            await wakes?.ready;
            if (shutdownSignal.aborted) return async () => {};
            if (role === 'api' && localAutomation && automationPaths.length) {
                const [path] = automationPaths;
                if (automationPaths.length === 1 && path && validSocketPath(path)) {
                    const stop = await listenPrivately(() => startAutomationWorkerSocket(path, localAutomation), 'automation-worker-socket');
                    if (stop) stops.push(stop);
                } else {
                    log({ module: 'automation-worker-socket', level: 'warn' }, 'The API requires one absolute Unix socket path');
                }
            }
            if (roles.has('runtime_worker')) {
                const voice = startHostedVoiceLeaseSweeper();
                sweeper = voice;
                callbacks = await startVoiceBridgeInternalApi(env, voice.wake).catch(() => {
                    log({ module: 'voice', level: 'warn' }, 'Voice bridge internal listener unavailable');
                    return null;
                });
                if (role === 'worker' && voicePath && validSocketPath(voicePath)) {
                    const stop = await listenPrivately(() => startWorkerSocket(voicePath, { voiceReady }), 'voice-worker-socket');
                    if (stop) stops.push(stop);
                }
                stops.push(async () => {
                    const listener = callbacks;
                    callbacks = null;
                    sweeper = undefined;
                    const results = await Promise.allSettled([listener?.close(), voice.stop()]);
                    for (const result of results) if (result.status === 'rejected') throw result.reason;
                });
            }
            if (roles.has('connection_worker')) {
                const automation = role === 'worker'
                    ? connectAutomationWorkerRuntime(automationPaths.filter(validSocketPath), shutdownSignal)
                    : localAutomation;
                if (automation) {
                    const schedules = startAutomationScheduleWorker(automation);
                    const replies = startAutomationReplyHandoffWorker({ dispatch: automation.dispatchReplyHandoff });
                    stops.push(schedules.stop, replies.stop);
                }
            }
            return async () => {
                const results = await Promise.allSettled(stops.map(stop => stop()));
                for (const result of results) if (result.status === 'rejected') throw result.reason;
            };
        },
    };
}
