import { isHappierCloudHomeOrigin } from '@happier-dev/cli-common/happierCloud';
import { ActionExecuteFailureAnswerSchema, createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    digestPrivateProvisionBrokerPublicKeyV1,
    PRIVATE_PROVISION_BROKER_ARM_RELAY_HTTP_PATH_V1,
    PRIVATE_PROVISION_BROKER_ARM_WITHDRAWAL_RELAY_HTTP_PATH_V1,
    PRIVATE_PROVISION_BROKER_KEY_RELAY_HTTP_PATH_V1,
    PrivateProvisionBrokerArmAcceptedV1Schema,
    PrivateProvisionBrokerArmWithdrawalReceiptV1Schema,
    PrivateProvisionBrokerPublicKeyV1Schema,
    signPrivateProvisionBrokerArmWithdrawalV1,
    verifyPrivateProvisionBrokerArmWithdrawalReceiptV1,
    type PrivateProvisionBrokerArmReferenceV1,
    type PrivateProvisionBrokerArmV1,
    type PrivateProvisionBrokerPublicKeyV1,
} from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';

import { getRandomBytes } from '@/platform/cryptoRandom';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { settingsParse } from '@/sync/domains/settings/settings';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

type BrokerAccount = Pick<LazyActionAccountContext, 'request' | 'credentials' | 'serverId' | 'assertCurrent'>;

/**
 * Happier Cloud's Broker as this App knows it. A later App may carry a new key: the next save uses it, and an
 * Allow given before stays. Until the Broker has a key, no Workflow can be sealed to it.
 */
const HAPPIER_CLOUD_PROVISION_BROKER: PrivateProvisionBrokerPublicKeyV1 | null = null;

function refuse(code: string): never {
    throw Object.assign(new Error(code), { code });
}

/** The Home passes these on. When the Broker doesn't take one, it answers with one code for all of the Broker's reasons. */
async function askProvisionBroker(account: BrokerAccount, path: string, init: RequestInit): Promise<unknown> {
    account.assertCurrent();
    init.signal?.throwIfAborted();
    const response = await account.request(path, { ...init,
        headers: { Authorization: `Bearer ${account.credentials.token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    }, { includeAuth: false });
    const body: unknown = await response.json();
    account.assertCurrent();
    const failure = ActionExecuteFailureAnswerSchema.safeParse(body);
    if (failure.success) throw createActionExecuteFailureError(failure.data);
    return body;
}

async function readPublishedBroker(account: BrokerAccount, signal?: AbortSignal): Promise<PrivateProvisionBrokerPublicKeyV1> {
    const published = PrivateProvisionBrokerPublicKeyV1Schema.safeParse(
        await askProvisionBroker(account, PRIVATE_PROVISION_BROKER_KEY_RELAY_HTTP_PATH_V1, { ...(signal ? { signal } : {}) }));
    return published.success ? published.data : refuse('automation_hosted_escrow_not_supported');
}

export function readFixedProvisionBroker(serverId: string): Readonly<
    { kind: 'selfHosted' } | { kind: 'available'; broker: PrivateProvisionBrokerPublicKeyV1 }
    | { kind: 'unavailable'; code: 'automation_hosted_escrow_not_supported' }
> {
    if (!isHappierCloudHomeOrigin(getServerProfileById(serverId)?.serverUrl ?? '')) return { kind: 'selfHosted' };
    return HAPPIER_CLOUD_PROVISION_BROKER
        ? { kind: 'available', broker: HAPPIER_CLOUD_PROVISION_BROKER }
        : { kind: 'unavailable', code: 'automation_hosted_escrow_not_supported' };
}

/**
 * What an Allow given now remembers of the Broker's key. A Home without a Broker, or one that can't reach it,
 * has nothing to remember yet: the first Workflow that needs the key does it then.
 */
export async function readBrokerDigestToRemember(account: BrokerAccount, signal?: AbortSignal): Promise<string | null> {
    if (readFixedProvisionBroker(account.serverId).kind !== 'selfHosted') return null;
    try {
        return digestPrivateProvisionBrokerPublicKeyV1(await readPublishedBroker(account, signal));
    } catch {
        account.assertCurrent();
        signal?.throwIfAborted();
        return null;
    }
}

/**
 * The one place that decides which Broker may read an encrypted Workflow. A self-hosted Home names its own, and
 * whoever controls that Home could name another reader, so this Account keeps the first key it saw. Null means
 * the Home now names a different one.
 */
export async function readTrustedProvisionBroker(
    account: BrokerAccount & Pick<LazyActionAccountContext, 'readRawSettings' | 'mutateRawSettings'>, signal?: AbortSignal,
): Promise<PrivateProvisionBrokerPublicKeyV1 | null> {
    const fixed = readFixedProvisionBroker(account.serverId);
    if (fixed.kind === 'available') return fixed.broker;
    if (fixed.kind === 'unavailable') refuse(fixed.code);
    const broker = await readPublishedBroker(account, signal);
    const digest = digestPrivateProvisionBrokerPublicKeyV1(broker);
    const readRemembered = (raw: Readonly<Record<string, unknown>>) => settingsParse(raw).hostedWorkflowCustodyBrokerDigest;
    let remembered = readRemembered(await account.readRawSettings());
    if (remembered === null) {
        await account.mutateRawSettings(raw => {
            // Another device may have saved a Workflow meanwhile: its key was first.
            remembered = readRemembered(raw) ?? digest;
            return { ...raw, hostedWorkflowCustodyBrokerDigest: remembered };
        }, signal ? { signal } : undefined);
    }
    return remembered === digest ? broker : null;
}

/** Hands one signed Workflow to its Broker. Resolves only when the Broker took it. */
export async function registerProvisionArm(account: BrokerAccount, arm: PrivateProvisionBrokerArmV1, signal?: AbortSignal): Promise<void> {
    const accepted = PrivateProvisionBrokerArmAcceptedV1Schema.safeParse(await askProvisionBroker(account,
        PRIVATE_PROVISION_BROKER_ARM_RELAY_HTTP_PATH_V1, { method: 'POST', body: JSON.stringify(arm), ...(signal ? { signal } : {}) }));
    if (!accepted.success) refuse('automation_broker_unavailable');
}

/** Turns one signed Workflow off at its Broker. Resolves only with the Broker's own receipt. */
export async function withdrawProvisionArm(
    account: BrokerAccount & Pick<LazyActionAccountContext, 'accountId' | 'serverIdentityId'>,
    arm: PrivateProvisionBrokerArmReferenceV1, signal?: AbortSignal,
): Promise<void> {
    if (arm.homeId !== account.serverIdentityId || arm.accountId !== account.accountId) refuse('broker_scope_mismatch');
    const withdrawal = await signPrivateProvisionBrokerArmWithdrawalV1(arm, Date.now(), getRandomBytes);
    const receipt = PrivateProvisionBrokerArmWithdrawalReceiptV1Schema.safeParse(await askProvisionBroker(account,
        PRIVATE_PROVISION_BROKER_ARM_WITHDRAWAL_RELAY_HTTP_PATH_V1,
        { method: 'POST', body: JSON.stringify(withdrawal), ...(signal ? { signal } : {}) }));
    if (!receipt.success || !await verifyPrivateProvisionBrokerArmWithdrawalReceiptV1(receipt.data, arm)) {
        refuse('broker_operation_outcome_uncertain');
    }
}
