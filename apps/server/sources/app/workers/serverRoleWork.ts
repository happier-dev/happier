import { isAbsolute } from 'node:path';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';
import { readServerConfig } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import type { Fastify } from '@/app/api/types';
import type { startVoiceBridgeInternalApi } from '@/app/api/voiceBridgeInternalApi';
import { emitAutomationReplyHandoffWake, emitAutomationScheduleWake, emitHostedPresetWake, emitHostedVoiceMintWake,
    startSplitRoleWakes } from '@/app/automations/automationScheduleWake';
import { publishHomeWorkerWake } from '@/app/workers/homeWorkerWake';
import type { startHostedVoiceLeaseSweeper } from '@/app/voice/hostedVoiceLeaseSweeper';
import type { ReadMachineDaemonPresence } from '@/app/machines/machineDaemonPresence';
import type { HostedWorkerRole, ServerRole } from '@/config/backends';
import { log } from '@/utils/logging/log';
import { shutdownSignal } from '@/utils/process/shutdown';
import { delay } from '@/utils/runtime/delay';

type Stop = () => Promise<void>;
type ApiRuntime = Pick<Fastify,
    'machineDaemonPresence' | 'forwardAutomationReplyHandoffToMachine' | 'forwardManagedPluginWebhookToMachine'>;

async function listenPrivately(start: () => Promise<Stop>, module: string): Promise<Stop | undefined> {
    try {
        return await start();
    } catch {
        log({ module, level: 'warn' }, 'Private Unix listener unavailable');
        return undefined;
    }
}

const VOICE_PORT_RETRY_MS = 1_000;

function readErrorCode(error: unknown): string | undefined {
    return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined;
}

export type ServerRoleVoiceMint = Readonly<{
    voiceBridgeCallbacksReady: (signal: AbortSignal) => boolean | Promise<boolean>;
    onHostedVoiceLeaseCommitted: (deadlineMs: number) => void;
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
    const workerPaths = automationPaths.filter(validSocketPath);
    const validVoicePath = voicePath && validSocketPath(voicePath) ? voicePath : null;
    let sweeper: ReturnType<typeof startHostedVoiceLeaseSweeper> | undefined;
    let callbacks: Awaited<ReturnType<typeof startVoiceBridgeInternalApi>> = null;
    const voiceReady = () => callbacks?.server.listening === true;
    const onHostedVoiceLeaseCommitted = (deadlineMs: number) => {
        if (role === 'api') emitHostedVoiceMintWake(deadlineMs);
        else sweeper?.wake(deadlineMs);
    };

    const wakes = redisChannelPrefix && (role === 'api' ||
        (role === 'worker' && (roles.has('runtime_worker') || roles.has('connection_worker'))))
        ? startSplitRoleWakes(redisChannelPrefix, role === 'worker' ? (deadlineMs) => sweeper?.wake(deadlineMs) : undefined)
        : undefined;

    async function automationRuntime(api?: ApiRuntime) {
        const { automationWorkerRuntimeFromApi, connectAutomationWorkerRuntime } = await import('@/app/api/socket/workerSocket');
        return api ? automationWorkerRuntimeFromApi(api) : connectAutomationWorkerRuntime(workerPaths, shutdownSignal);
    }

    return {
        stopWakes: wakes?.stop,
        voiceMint: {
            voiceBridgeCallbacksReady: role === 'api'
                ? async (signal: AbortSignal) => {
                    if (!validVoicePath) return false;
                    const { createWorkerSocketClient } = await import('@/app/api/socket/workerSocket');
                    const voiceClient = createWorkerSocketClient([validVoicePath]);
                    const response = await voiceClient({ kind: 'voiceReady' }, AbortSignal.any([signal, shutdownSignal]));
                    return response.kind === 'reply' && response.value === true;
                }
                : voiceReady,
            onHostedVoiceLeaseCommitted,
        },
        /** Which computers answer: this process's own sockets, or the API's over the private socket. */
        async machinePresenceReader(api?: ApiRuntime): Promise<ReadMachineDaemonPresence> {
            return (await automationRuntime(api)).readMachinePresence;
        },
        async managedWebhookForwarder(api?: ApiRuntime) {
            if (api || workerPaths.length > 0) return (await automationRuntime(api)).forwardManagedPluginWebhook;
        },
        async start(api?: ApiRuntime): Promise<Stop> {
            const stops: Stop[] = [];
            if (shutdownSignal.aborted) return async () => {};
            let localAutomation: ReturnType<(typeof import('@/app/api/socket/workerSocket'))['automationWorkerRuntimeFromApi']> | undefined;
            if (api && (
                (role === 'api' && automationPaths.length === 1 && automationPaths[0] && validSocketPath(automationPaths[0]))
                || (roles.has('connection_worker') && role !== 'worker')
            )) {
                const { automationWorkerRuntimeFromApi } = await import('@/app/api/socket/workerSocket');
                localAutomation = automationWorkerRuntimeFromApi(api);
            }
            if (role === 'api' && api && automationPaths.length) {
                const [path] = automationPaths;
                if (automationPaths.length === 1 && path && validSocketPath(path) && localAutomation) {
                    const { startAutomationWorkerSocket } = await import('@/app/api/socket/workerSocket');
                    const stop = await listenPrivately(() => startAutomationWorkerSocket(path, localAutomation!), 'automation-worker-socket');
                    if (stop) stops.push(stop);
                } else {
                    log({ module: 'automation-worker-socket', level: 'warn' }, 'The API requires one absolute Unix socket path');
                }
            }
            if (roles.has('runtime_worker')) {
                const { startHostedVoiceLeaseSweeper } = await import('@/app/voice/hostedVoiceLeaseSweeper');
                const voice = startHostedVoiceLeaseSweeper();
                sweeper = voice;
                const listening = new AbortController();
                let waitingForPort: Promise<void> | undefined;
                if (env.VOICE_BRIDGE_INTERNAL_PORT?.trim()) {
                    const { startVoiceBridgeInternalApi } = await import('@/app/api/voiceBridgeInternalApi');
                    let warned = false;
                    /** True when another process has the port, which the Home before this one gives up as it ends. */
                    const listen = async (): Promise<boolean> => {
                        try {
                            callbacks = await startVoiceBridgeInternalApi(env, voice.wake);
                            if (warned) log({ module: 'voice' }, 'Voice bridge internal listener available');
                            return false;
                        } catch (error) {
                            const errorCode = readErrorCode(error);
                            const portTaken = errorCode === 'EADDRINUSE';
                            if (!warned || !portTaken) log({ module: 'voice', level: 'warn', errorCode }, portTaken
                                ? 'Voice bridge internal listener waits for its port'
                                : 'Voice bridge internal listener unavailable');
                            warned = true;
                            return portTaken;
                        }
                    };
                    if (await listen()) {
                        const signal = AbortSignal.any([listening.signal, shutdownSignal]);
                        waitingForPort = (async () => {
                            do await delay(VOICE_PORT_RETRY_MS, signal).catch(() => {});
                            while (!signal.aborted && await listen());
                        })();
                    }
                }
                if (role === 'worker' && validVoicePath) {
                    const { startWorkerSocket } = await import('@/app/api/socket/workerSocket');
                    const stop = await listenPrivately(() => startWorkerSocket(validVoicePath, { voiceReady }), 'voice-worker-socket');
                    if (stop) stops.push(stop);
                }
                stops.push(async () => {
                    listening.abort();
                    await waitingForPort;
                    const listener = callbacks;
                    callbacks = null;
                    sweeper = undefined;
                    const results = await Promise.allSettled([listener?.close(), voice.stop()]);
                    for (const result of results) if (result.status === 'rejected') throw result.reason;
                });
            }
            if (roles.has('connection_worker')) {
                const automation = role === 'worker'
                    ? await automationRuntime()
                    : localAutomation;
                if (automation) {
                    const [
                        { startAutomationScheduleWorker },
                        { startAutomationReplyHandoffWorker },
                    ] = await Promise.all([
                        import('@/app/automations/automationScheduleWorker'),
                        import('@/app/automations/automationReplyHandoffWorker'),
                    ]);
                    const schedules = startAutomationScheduleWorker(automation);
                    const replies = startAutomationReplyHandoffWorker({ dispatch: automation.dispatchReplyHandoff });
                    stops.push(schedules.stop, replies.stop);
                }
            }
            if (role === 'api' && wakes) {
                // A previous API may have committed work without delivering its wake.
                // The worker still owns the durable reads and claims.
                emitAutomationScheduleWake();
                emitAutomationReplyHandoffWake();
                emitHostedVoiceMintWake();
                emitHostedPresetWake();
                publishHomeWorkerWake('deployment');
                publishHomeWorkerWake('growth');
                publishHomeWorkerWake('monitor');
                publishHomeWorkerWake('billing-grants');
                publishHomeWorkerWake('discord');
            }
            return async () => {
                const results = await Promise.allSettled(stops.map(stop => stop()));
                for (const result of results) if (result.status === 'rejected') throw result.reason;
            };
        },
    };
}
