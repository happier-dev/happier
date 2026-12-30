import { BROKER_NDJSON_CONTENT_TYPE, readBrokerNdjson } from '@/app/deployments/privateBroker/privateBrokerNdjson';
import { BROKER_STREAM_PATH } from '@/app/deployments/privateBroker/privateBrokerStream';
import type { z } from 'zod/mini';

import { openPrivateBrokerResponse } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { log } from '@/utils/logging/log';
import { delay } from '@/utils/runtime/delay';

import { discordGatewayFrameSchema, discordGatewayStopFrameSchema } from './discordGatewayDispatch';
import { logDiscordGatewayUnavailable } from './logDiscordGatewayUnavailable';

type Frame = z.output<typeof discordGatewayFrameSchema>;
type DiscordGateway = typeof import('@happier-dev/plugins-channel-discord/home-gateway');

export async function runHomeBrokerDiscordGateway(params: Readonly<{
    discord: DiscordGateway;
    env: NodeJS.ProcessEnv;
    signal: AbortSignal;
    admit(frame: Frame, signal: AbortSignal): Promise<void>;
}>) {
    const { env, signal, admit, discord } = params;
    let reconnectAttempt = 0;
    while (!signal.aborted) {
        const connection = new AbortController();
        const connectionSignal = AbortSignal.any([signal, connection.signal]);
        try {
            const opened = await openPrivateBrokerResponse(BROKER_STREAM_PATH, discord.DISCORD_HOME_GATEWAY_CONTRIBUTION, connectionSignal, env);
            if (opened.ok && opened.response.ok && opened.response.body
                && opened.response.headers.get('content-type') === BROKER_NDJSON_CONTENT_TYPE) {
                for await (const value of readBrokerNdjson(opened.response.body)) {
                    connectionSignal.throwIfAborted();
                    const stop = discordGatewayStopFrameSchema.safeParse(value);
                    if (stop.success) {
                        logDiscordGatewayUnavailable(stop.data.outcome);
                        return;
                    }
                    const frame = discordGatewayFrameSchema.parse(value);
                    reconnectAttempt = 0;
                    try {
                        await admit(frame, connectionSignal);
                    } catch (error) {
                        if (!connectionSignal.aborted) {
                            log({ module: 'webhooks', kind: 'historyGap', reason: 'applicationAdmissionLost' },
                                'Home Discord Gateway unavailable');
                        }
                        throw error;
                    }
                }
            }
        } catch {
            // Disconnects and malformed streams reconnect through the same provider backoff.
        } finally {
            connection.abort();
        }
        if (!signal.aborted) {
            await delay(discord.calculateDiscordReconnectDelayMs(reconnectAttempt++, discord.DISCORD_DEFAULT_RECONNECT_DELAY_BOUNDS), signal);
        }
    }
}
