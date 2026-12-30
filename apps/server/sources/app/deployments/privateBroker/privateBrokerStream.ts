import { openBrokerNdjson } from './privateBrokerNdjson';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';

import type { createFetchPluginHttpRuntime } from '@happier-dev/cli-common/plugins/http';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { buildQualifiedPluginContributionKey, PluginContributionIdentityV1Schema, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';

import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';

import { brokerUnavailable } from './runPrivateBrokerOperation';

export const BROKER_STREAM_PATH = '/v1/broker/stream';

export type BrokerStreamDeclaration = Readonly<{
    authenticationModeId: string;
    installationKey(installation: JsonValue): string | undefined;
    run(input: Readonly<{
        http: ReturnType<typeof createFetchPluginHttpRuntime>;
        signal: AbortSignal;
        emit(keys: readonly string[], event: JsonValue): Promise<void>;
    }>): Promise<JsonValue | void>;
}>;

export async function readBrokerStreamInstallations(
    pool: Pool,
    source: Readonly<{ homeId: string; brokerId: string; contribution: PluginContributionIdentityV1 }>,
    stream: BrokerStreamDeclaration,
): Promise<Set<string>> {
    const { rows } = await pool.query<{ installation: JsonValue }>(`
        SELECT target->'installation' AS installation
        FROM broker_credential_binding
        WHERE scope->>'homeId' = $1 AND scope->>'brokerId' = $2
            AND scope->'ref'->'service'->>'pluginId' = $3 AND scope->'ref'->'service'->>'localId' = $4
            AND scope->>'authenticationModeId' = $5
            AND entry_digest IS NOT NULL AND envelope IS NOT NULL AND NOT withdrawn AND target->>'oauth' = 'connected'
    `, [source.homeId, source.brokerId, source.contribution.pluginId, source.contribution.localId, stream.authenticationModeId]);
    const keys = new Set<string>();
    for (const { installation } of rows) {
        const key = stream.installationKey(installation);
        if (key !== undefined) keys.add(key);
    }
    return keys;
}

export function registerPrivateBrokerStream(app: FastifyInstance, pool: Pool, settings: Readonly<{
    brokerId: string;
    shutdown: AbortController;
    authenticatedHome(request: FastifyRequest): string | undefined;
    http: ReturnType<typeof createFetchPluginHttpRuntime>;
    readStream(contribution: PluginContributionIdentityV1): BrokerStreamDeclaration | Promise<BrokerStreamDeclaration | undefined> | undefined;
}>) {
    type Listener = { close(): void; refresh(): Promise<void> };
    const { shutdown } = settings;
    const listeners = new Map<string, Map<string, Listener>>();
    app.post(BROKER_STREAM_PATH, async (request, reply) => {
        const contribution = PluginContributionIdentityV1Schema.safeParse(request.body);
        const homeId = settings.authenticatedHome(request);
        if (homeId === undefined || !contribution.success) return reply.code(403).send(brokerUnavailable());
        const selected = settings.readStream(contribution.data);
        if (!selected) return reply.code(403).send(brokerUnavailable());

        const byContribution = listeners.get(homeId) ?? new Map<string, Listener>();
        const contributionKey = buildQualifiedPluginContributionKey(contribution.data);
        const previousListener = byContribution.get(contributionKey);

        const controller = new AbortController();
        const signal = AbortSignal.any([createRequestAbortSignal(reply, controller), shutdown.signal]);
        const source = { homeId, brokerId: settings.brokerId, contribution: contribution.data };
        let refresh: (() => Promise<void>) | undefined;
        let output: ReturnType<typeof openBrokerNdjson> | undefined;
        const finish = () => {
            output?.finish();
            output = undefined;
        };
        const close = () => {
            controller.abort();
            finish();
        };
        const listener: Listener = {
            close,
            async refresh() { await refresh?.(); },
        };
        byContribution.set(contributionKey, listener);
        listeners.set(homeId, byContribution);
        previousListener?.close();

        try {
            const stream = await selected;
            if (signal.aborted) return reply.code(409).send(brokerUnavailable());
            if (!stream) return reply.code(403).send(brokerUnavailable());
            const read = () => readBrokerStreamInstallations(pool, source, stream);
            let installations = read();
            refresh = async () => {
                const previous = installations;
                const current = read();
                installations = current;
                try {
                    const [before, after] = await Promise.all([previous, current]);
                    if ([...before].some(key => !after.has(key))) close();
                } catch {
                    close();
                }
            };
            const active = await installations;
            if (signal.aborted) return reply.code(409).send(brokerUnavailable());
            if (active.size === 0) return reply.code(403).send(brokerUnavailable());
            output = openBrokerNdjson(reply, shutdown.signal);
            const writer = output;
            const lastFrame = await stream.run({
                http: settings.http, signal,
                async emit(keys, event) {
                    let pending = installations;
                    let authorized = await pending;
                    while (pending !== installations) {
                        pending = installations;
                        authorized = await pending;
                    }
                    signal.throwIfAborted();
                    if (!keys.some(key => authorized.has(key))) return;
                    writer.write(event);
                    await writer.ready(signal);
                },
            }).catch(() => undefined);
            if (lastFrame !== undefined && !signal.aborted) {
                writer.write(lastFrame);
                await writer.ready(signal).catch(() => undefined);
            }
        } finally {
            if (byContribution.get(contributionKey) === listener) {
                byContribution.delete(contributionKey);
                if (byContribution.size === 0) listeners.delete(homeId);
            }
            finish();
        }
        return reply;
    });

    return async function entriesOfHomeChanged(homeId: string): Promise<void> {
        await Promise.all(Array.from(listeners.get(homeId)?.values() ?? [], listener => listener.refresh()));
    };
}
