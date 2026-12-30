import { readSessionRuntimeFailureCause } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { isPluginError } from '@happier-dev/plugin-sdk';

import type { Fastify } from '@/app/api/types';
import { subscribeToExpiredSessions } from '@/app/presence/timeout';
import { debug, log, warn } from '@/utils/logging/log';

import { createHomeCloudPublisherHost } from './createHomeCloudPublisherHost';

type HostOptions = Parameters<typeof createHomeCloudPublisherHost>[0];
const logModule = 'home-cloud-publisher';

function classifyRuntimeIssue(
    event: Parameters<HostOptions['operations']['host']['classifyRuntimeIssue']>[0]
        & Pick<Parameters<HostOptions['classifyTurnFailure']>[0], 'agentTurnId'>,
): ReturnType<HostOptions['classifyTurnFailure']> {
    const failureCause = readSessionRuntimeFailureCause(event.diagnostic, 'turn');
    return {
        v: 1, scope: 'primary_session', status: 'failed', code: 'agent_session_error',
        source: 'agent_session_error', occurredAt: event.emittedAtMs,
        ...(event.agentTurnId ? { agentTurnId: event.agentTurnId } : {}),
        ...(failureCause ? { failureCause } : {}),
    };
}

/** The Home API process owns these publishers for the lifetime of its socket service. */
export function startHomeCloudPublisherHost(app: Fastify, presence: HostOptions['presence']) {
    const host = createHomeCloudPublisherHost({
        presence,
        poolTransport: app.machineDaemonPresence ? { io: app.machineDaemonPresence } : undefined,
        operations: {
            host: {
                logger: {
                    debug: message => debug({ module: logModule }, message),
                    warn: message => warn({ module: logModule }, message),
                    infoFile: message => debug({ module: logModule }, message),
                },
                classifyRuntimeIssue,
            },
        },
        classifyTurnFailure: classifyRuntimeIssue,
        logSink: {
            write(record) {
                log({
                    module: logModule, level: record.level === 'diagnostic' ? 'info' : record.level,
                    ...record.context, diagnosticCode: record.diagnostic?.code,
                }, 'Cloud Agent invocation');
            },
        },
        reportCleanupFailure(error) {
            const errorCode = isPluginError(error) ? error.code : undefined;
            warn({ module: logModule, errorCode, errorName: error instanceof Error ? error.name : undefined }, 'Cloud Session publication or cleanup failed');
        },
    });
    app.openHomeCloudPublisher = host.openPublisher;
    app.stopHomeCloudPublisher = host.stopPublisher;
    app.cancelHomeCloudTurn = host.cancelAdmittedTurn;
    const takeUp = (sessionIds?: readonly string[]) => {
        void host.takeUpRunningTurns(sessionIds).catch(error =>
            warn({ module: logModule, error }, 'Taking up running Cloud turns failed'));
    };
    const unsubscribeExpired = subscribeToExpiredSessions(takeUp);
    takeUp();
    return {
        ...host,
        async close() {
            unsubscribeExpired();
            await host.close();
        },
    };
}
