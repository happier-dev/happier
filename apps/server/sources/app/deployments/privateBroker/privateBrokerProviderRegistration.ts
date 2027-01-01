import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod/mini';

import type { BrokerPressV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import {
    BROKER_PROVIDER_REGISTRATIONS_PATH_V1, BrokerProviderRegistrationChangeV1Schema,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { StrictJsonValueSchema, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isPluginError } from '@happier-dev/protocol/plugins/errorPredicate';

import { admitBrokerAccount } from './privateBrokerAccountStore';
import type { BrokerPinnedEntryRow, connectPrivateBrokerStore } from './privateBrokerStore';
import { brokerFailure, brokerUnavailable, brokerUncertain } from './runPrivateBrokerOperation';

const ProviderResultSchema = z.strictObject({
    target: StrictJsonValueSchema,
    providerId: z.string().check(z.minLength(1)),
});

type Store = Awaited<ReturnType<typeof connectPrivateBrokerStore>>;
type Identity = { actionId: BrokerPressV1['actionId']; pluginId: string; entryDigest: string };
type Registration = Identity & z.output<typeof ProviderResultSchema>;
type Removal = 'removed' | 'removal_unconfirmed';
type Change = { operation: 'remove' | 'renew'; registrationRef: string };
type RegistrationRow = {
    registration: Registration & { removal?: 'removed' };
    registration_ref: string;
};

const removed = (outcome: Removal) => ({ ok: true as const, outcome });

function refusedSetup(pluginId: string, errorCode: 'broker_credential_withdrawn' | 'broker_credential_replaced') {
    return { ...brokerFailure(errorCode), details: { outcome: 'removal_unconfirmed', pluginId } };
}

/** Consume before provider I/O, then serialize only the result write with credential withdrawal. */
export async function registerProviderResource(
    store: Store,
    { operationId, row, pluginId, actionId }: { operationId: string; row: BrokerPinnedEntryRow } & Omit<Identity, 'entryDigest'>,
    invoke: () => Promise<{ ok: true; result: unknown } | { ok: false; errorCode: string; error: string }>,
) {
    const { homeId, accountId } = row.scope;
    if (!accountId) return brokerUnavailable();
    const result = await invoke();
    if (!result.ok) return result;
    const provider = ProviderResultSchema.safeParse(result.result);
    if (!provider.success) return brokerUncertain();

    return await admitBrokerAccount(store.pool, { homeId, accountId }, async client => {
        const [current] = await store.readEntries([row.pinned_digest], { client, exactEntry: true });
        if (current?.credential_failure === 'broker_credential_replaced') return refusedSetup(pluginId, current.credential_failure);
        if (!current?.envelope || current.withdrawn || current.credential_failure === 'broker_credential_withdrawn') {
            return refusedSetup(pluginId, 'broker_credential_withdrawn');
        }
        const receipt = { ok: true as const, result: { registrationRef: operationId } };
        const registration: Registration = {
            ...provider.data, pluginId, actionId, entryDigest: row.entry_digest,
        };
        const written = await client.query(
            'UPDATE broker_operation SET registration = $2, result = $3 WHERE operation_id = $1 AND result IS NULL',
            [operationId, registration, receipt],
        );
        if (!written.rowCount) throw new Error('Broker provider registration could not be recorded');
        return receipt;
    }) ?? refusedSetup(pluginId, 'broker_credential_withdrawn');
}

const registrationSelect = `SELECT operation_id AS registration_ref, registration
    FROM broker_operation JOIN broker_credential_binding AS binding USING (resource_id)
    WHERE registration IS NOT NULL`;

export function registerBrokerProviderRegistrationChanges(app: FastifyInstance, store: Store, options: {
    authenticatedHome(request: FastifyRequest): string | undefined;
    signal: AbortSignal;
    openChange(registration: Registration, row: BrokerPinnedEntryRow, reference: string, signal: AbortSignal, allowRefresh: boolean):
        Promise<{ ok: true; remove(): Promise<void>; renew?: () => Promise<{ expiresAt: number }> }
            | { ok: false; error: string; errorCode: string }>;
}) {
    async function read(reference: string, homeId: string) {
        const { rows } = await store.pool.query<RegistrationRow>(`${registrationSelect}
            AND operation_id = $1 AND binding.scope->>'homeId' = $2`, [reference, homeId]);
        return rows[0];
    }

    async function change(record: RegistrationRow, operation: Change['operation'], allowRefresh: boolean) {
        const { registration, registration_ref: reference } = record;
        if (registration.removal) {
            return operation === 'remove' ? removed(registration.removal) : brokerFailure('broker_credential_withdrawn');
        }
        try {
            const [entry] = await store.readEntries([registration.entryDigest], { exactEntry: true });
            const admitted = entry?.credential_failure ? brokerFailure(entry.credential_failure)
                : entry?.envelope && !entry.withdrawn
                    ? await options.openChange(registration, entry, reference, options.signal, allowRefresh)
                    : brokerFailure('broker_credential_withdrawn');
            if (admitted.ok) {
                if (operation === 'renew') {
                    if (!admitted.renew) return brokerUnavailable();
                    const { expiresAt } = await admitted.renew();
                    return { ok: true as const, outcome: 'renewed' as const, expiresAt };
                }
                await admitted.remove();
            } else {
                return operation === 'renew' ? admitted : removed('removal_unconfirmed');
            }
        } catch (error) {
            if (operation === 'renew') return isPluginError(error) ? brokerFailure(error.code) : brokerUnavailable();
            return removed('removal_unconfirmed');
        }
        await rememberRemoval(reference);
        return removed('removed');
    }

    async function rememberRemoval(reference: string) {
        await store.pool.query(`UPDATE broker_operation
            SET registration = registration || jsonb_build_object('removal', 'removed')
            WHERE operation_id = $1 AND registration IS NOT NULL AND NOT (registration ? 'removal')`, [reference]);
    }

    app.post(BROKER_PROVIDER_REGISTRATIONS_PATH_V1, async (request, reply) => {
        const homeId = options.authenticatedHome(request);
        const body = BrokerProviderRegistrationChangeV1Schema.safeParse(request.body);
        if (!body.success || !homeId) return reply.code(403).send(brokerUnavailable());
        const { operation, registrationRef } = body.data;
        const saved = await read(registrationRef, homeId);
        if (!saved) return reply.code(403).send(brokerUnavailable());

        const result = await change(saved, operation, operation === 'renew');
        return reply.code(result.ok ? 200 : 409).send(result);
    });

    return async function removeBeforeWithdrawal(resourceId: string, entryDigest: string) {
        const { rows } = await store.pool.query<RegistrationRow>(`${registrationSelect}
            AND resource_id = $1 AND registration->>'entryDigest' = $2
            AND NOT (registration ? 'removal') ORDER BY operation_id`, [resourceId, entryDigest]);
        await Promise.all(rows.map(record => change(record, 'remove', false)));
    };
}

type RegistrationChangeInput<Credential, Http> = {
    target: JsonValue;
    providerId: string;
    credential: Credential;
    http: Http;
    signal: AbortSignal;
};

export type BrokerProviderRegistration<Credential, Http> = Readonly<{
    remove(input: RegistrationChangeInput<Credential, Http>): Promise<void>;
    renew?(input: RegistrationChangeInput<Credential, Http>): Promise<{ expiresAt: number }>;
}>;
