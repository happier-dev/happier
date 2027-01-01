import {
    BrokerPermissionEnrollmentSuccessV1Schema, BrokerPermissionRefV1Schema,
    HOME_BROKER_PERMISSIONS_PATH_V1, HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1,
    type BrokerPermissionEnrollmentV1, type BrokerPermissionRefV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import type {
    AutomationStoredContentEnvelopeV1, ENCRYPTED_STORED_CONTENT_SCHEMA, PLAIN_STORED_CONTENT_SCHEMA,
} from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { openAccountScopedBlobCiphertextWithHistory, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { z } from '@happier-dev/protocol/zodRuntimePolicy';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { log } from '@/log';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { getRandomBytes } from '@/platform/cryptoRandom';
import type { bindUiBrokerAccount } from '@/sync/ops/connectedAccounts/connectedAccountBroker';

import {
    prepareInstalledBrokerPermission, signInstalledBrokerPermissionWithdrawal, verifyInstalledBrokerPermissionWithdrawal,
} from './actionBrokerSchedulePermission';

type Bound = Extract<ReturnType<typeof bindUiBrokerAccount>, { kind: 'bound' }>['broker'];
type Draft = Omit<
    Extract<Parameters<typeof prepareInstalledBrokerPermission>[1], { subject: { kind: 'schedule' } }>,
    'brokerId' | 'wrappingKey' | 'replaces' | 'withdrawsPredecessor'
>;
type ScheduleStopInput = Readonly<
    | (Omit<z.output<typeof PLAIN_STORED_CONTENT_SCHEMA>, 'v'> & { v: JsonValue })
    | z.output<typeof ENCRYPTED_STORED_CONTENT_SCHEMA>
>;
type SchedulePermission<Stop = ScheduleStopInput> = Readonly<{
    brokerId: string;
    permission: z.output<typeof BrokerPermissionRefV1Schema>;
    stop: Stop;
}>;

export type InstalledBrokerScheduleStop = Readonly<{
    permission: BrokerPermissionRefV1;
    receiptPublicKey: string;
    withdrawalSeed: string;
    predecessor?: InstalledBrokerScheduleStop;
}>;
export type InstalledBrokerScheduleWithdrawal = 'schedule' | 'candidate';

export const installedBrokerScheduleStopFields = {
    permission: BrokerPermissionRefV1Schema,
    receiptPublicKey: z.string(),
    withdrawalSeed: z.string(),
    predecessor: z.optional(z.lazy((): z.ZodMiniType<InstalledBrokerScheduleStop> => stopContent)),
};
const stopContent = z.strictObject(installedBrokerScheduleStopFields);
const stopContentKind = 'plugin_collection_private_payload';

function brokerScheduleRefusal(code: string): never {
    throw new PluginError({ code });
}

export function sameInstalledBrokerSchedulePermission(left: BrokerPermissionRefV1 | undefined, right: BrokerPermissionRefV1) {
    return left?.permissionId === right.permissionId && left.permissionDigest === right.permissionDigest;
}

export async function postInstalledBrokerScheduleEnrollment(bound: Bound, permission: BrokerPermissionRefV1,
    enrollment: BrokerPermissionEnrollmentV1, refuse = brokerScheduleRefusal, stop?: InstalledBrokerScheduleStop): Promise<void> {
    try {
        const reply = BrokerPermissionEnrollmentSuccessV1Schema.safeParse(await bound.post(HOME_BROKER_PERMISSIONS_PATH_V1, enrollment));
        if (!reply.success || !sameInstalledBrokerSchedulePermission(reply.data, permission)) refuse('broker_operation_unavailable');
    } catch (cause) {
        if (stop?.predecessor) {
            // The caller has yet to offer this candidate to Home. Its predecessor still owns the schedule.
            await postInstalledBrokerScheduleWithdrawal(bound, enrollment.permission.ownerAccountId, stop, refuse, 'candidate')
                .catch(() => log.log('[Workflows] Failed to withdraw a Broker schedule candidate'));
        }
        throw cause;
    }
}

export async function postInstalledBrokerScheduleWithdrawal(bound: Pick<Bound, 'pin' | 'post'>, ownerAccountId: string,
    stop: InstalledBrokerScheduleStop, refuse = brokerScheduleRefusal,
    withdrawalTarget: InstalledBrokerScheduleWithdrawal = 'schedule',
    delivery: 'confirmed' | 'background' = 'confirmed'): Promise<void> {
    let failure: { cause: unknown } | undefined;
    for (let current: InstalledBrokerScheduleStop | undefined = stop; current;
        current = withdrawalTarget === 'schedule' ? current.predecessor : undefined) {
        const { permission, receiptPublicKey, withdrawalSeed } = current;
        const scope = { ...permission, v: 1 as const, homeId: bound.pin.homeId, brokerId: bound.pin.brokerId };
        try {
            const withdrawal = await signInstalledBrokerPermissionWithdrawal({ ...scope, ownerAccountId }, withdrawalSeed);
            if (!withdrawal) refuse('broker_operation_unavailable');
            const receipt = bound.post(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, withdrawal).then(async response => {
                if (!await verifyInstalledBrokerPermissionWithdrawal({ ...scope, receiptPublicKey }, response)) {
                    refuse('broker_operation_unavailable');
                }
            });
            if (delivery === 'background') fireAndForget(receipt);
            else await receipt;
        } catch (cause) {
            failure ??= { cause };
        }
    }
    if (failure) throw failure.cause;
}

export async function enrollInstalledBrokerSchedule(
    bound: Bound, input: Draft, previous?: SchedulePermission,
): Promise<SchedulePermission<AutomationStoredContentEnvelopeV1>> {
    const predecessor = previous && await openInstalledBrokerScheduleStop(bound, previous);
    const authority = await bound.authority();
    const { brokerId, wrappingKey } = bound.pin;
    const permission = await prepareInstalledBrokerPermission(authority, {
        ...input, brokerId, wrappingKey,
        ...(predecessor ? { replaces: predecessor.permission, withdrawsPredecessor: true } : {}),
    });
    if (!permission?.withdrawalSeed) throw new PluginError({ code: 'broker_signer_unavailable' });

    const storage = await bound.persistence.content.readStorage('fresh-authority', authority.encryptionMode);
    const payload = { permission: permission.ref, receiptPublicKey: permission.receiptPublicKey,
        withdrawalSeed: permission.withdrawalSeed, ...(predecessor ? { predecessor } : {}) };
    const stop = storage.mode === 'plain' ? { t: 'plain' as const, v: payload }
        : { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
            kind: stopContentKind, material: storage.material, writePolicy: storage.writePolicy, payload, randomBytes: getRandomBytes,
        }) };
    await postInstalledBrokerScheduleEnrollment(bound, permission.ref, permission.enrollment, brokerScheduleRefusal, payload);
    return { brokerId, permission: permission.ref, stop };
}

async function openInstalledBrokerScheduleStop(bound: Bound, { brokerId, permission, stop }: SchedulePermission) {
    if (brokerId !== bound.pin.brokerId) throw new PluginError({ code: 'broker_signer_unavailable' });
    const storage = await bound.persistence.content.readStorage('fresh-authority');
    const payload = storage.mode === 'plain' && stop.t === 'plain' ? stop.v
        : storage.mode === 'e2ee' && stop.t === 'encrypted'
            ? (await openAccountScopedBlobCiphertextWithHistory({
                kind: stopContentKind, ciphertext: stop.c, material: storage.material,
                readPredecessorHistory: storage.readPredecessorHistory,
            }))?.value
            : undefined;
    const parsed = stopContent.safeParse(payload);
    if (!parsed.success || !sameInstalledBrokerSchedulePermission(parsed.data.permission, permission)) {
        throw new PluginError({ code: 'broker_signer_unavailable' });
    }
    return parsed.data;
}

export async function withdrawInstalledBrokerSchedule(
    bound: Bound, ownerAccountId: string, permission: SchedulePermission, withdrawalTarget?: InstalledBrokerScheduleWithdrawal,
): Promise<void> {
    const stop = await openInstalledBrokerScheduleStop(bound, permission);
    await postInstalledBrokerScheduleWithdrawal(bound, ownerAccountId, stop, brokerScheduleRefusal, withdrawalTarget);
}
