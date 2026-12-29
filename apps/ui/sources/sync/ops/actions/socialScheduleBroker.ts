import type { CloudSocialScheduleBroker } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    brokerPublicationReceipt, brokerScheduledPublicationInput, SOCIAL_BROKER_PUBLISH_ACTION_ID,
} from '@happier-dev/plugins-social/broker-schedule';
import {
    BrokerPermissionEnrollmentSuccessV1Schema, BrokerPermissionRefV1Schema,
    HOME_BROKER_PERMISSIONS_PATH_V1, HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationRunCause';
import {
    BROKER_BINARY_CONTENT_TYPE_V1, BrokerJobSuccessV1Schema, encodeBrokerBinaryHeaderV1,
    HOME_BROKER_JOBS_PATH_V1, HOME_BROKER_SOCIAL_MEDIA_PATH_V1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { openAccountScopedBlobCiphertextWithHistory, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { loadAppConfig } from '@/sync/runtime/appConfig';
import { captureLazyActionAccountContext } from './actionAccountContext';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { bindUiBrokerAccount } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import {
    prepareInstalledBrokerPermission, signInstalledBrokerPermissionWithdrawal, verifyInstalledBrokerPermissionWithdrawal,
} from './actionBrokerSchedulePermission';

import { z } from '@happier-dev/protocol/zodRuntimePolicy';
import { prepareInstalledBrokerPress } from './actionAccountAutomationArming';

const stopContent = z.strictObject({
    permission: BrokerPermissionRefV1Schema, receiptPublicKey: z.string(), withdrawalSeed: z.string(),
});
const stopContentKind = 'plugin_collection_private_payload';

export function createUiCloudSocialScheduleBroker(
    scope: ActiveServerAccountScopeLifetime['scope'], signal: AbortSignal,
): CloudSocialScheduleBroker {
    const scopeAccountId = scope.accountId;
    const pin = loadAppConfig().happierCloudBrokerPin;
    let binding: ReturnType<typeof bindAccount> | undefined;
    async function bindAccount() {
        if (!pin) return null;
        const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
        const custody = bindUiBrokerAccount(account, signal, pin);
        return custody.kind === 'bound' ? custody.broker : null;
    }
    const bind = () => binding ??= bindAccount();
    const entries = new Map<string, ReturnType<typeof readEntry>>();
    async function readEntry(ref: QualifiedConnectedAccountRef) {
        const bound = await bind();
        return bound ? bound.persistence.readBrokerCredential(ref) : null;
    }
    function entryFor(ref: QualifiedConnectedAccountRef) {
        const key = JSON.stringify([ref.service.pluginId, ref.service.localId, ref.accountId]);
        const existing = entries.get(key);
        if (existing) return existing;
        const pending = readEntry(ref);
        entries.set(key, pending);
        return pending;
    }
    async function publish(
        { operationId, targets, continuationOperationId, mediaBodies }: Parameters<NonNullable<CloudSocialScheduleBroker['publish']>>[0]
            & { continuationOperationId?: string },
    ) {
        const bound = await bind();
        const selected = await Promise.all(targets.map(({ account }) => entryFor(account)));
        if (!bound || selected.some(entry => !entry)) throw new PluginError({ code: 'broker_signer_unavailable' });
        const entries = selected.flatMap(entry => entry ? [entry] : []);
        const input = brokerScheduledPublicationInput.parse({
            targets: targets.map(({ account, parts }, index) => ({ destination: account, entryDigest: entries[index]!.entryDigest, parts })),
            ...(continuationOperationId ? { continuationOperationId } : {}),
        });
        const job = await prepareInstalledBrokerPress(await bound.authority(), {
            actionId: SOCIAL_BROKER_PUBLISH_ACTION_ID, brokerId: bound.pin.brokerId, entries,
            proofLifetimeMs: bound.pin.proofLifetimeMs, input, operationId,
        });
        if (!job) throw new PluginError({ code: 'broker_signer_unavailable' });
        let answer;
        if (mediaBodies?.length) {
            const chunks = [...encodeBrokerBinaryHeaderV1({ job, delivery: mediaBodies.map(() => null) }), ...mediaBodies];
            const body = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.byteLength, 0));
            let offset = 0;
            for (const chunk of chunks) {
                body.set(chunk, offset);
                offset += chunk.byteLength;
            }
            answer = await bound.post(HOME_BROKER_SOCIAL_MEDIA_PATH_V1, null, { contentType: BROKER_BINARY_CONTENT_TYPE_V1, body: body.buffer });
        } else {
            answer = await bound.post(HOME_BROKER_JOBS_PATH_V1, job);
        }
        const response = BrokerJobSuccessV1Schema.safeParse(answer);
        const receipt = response.success ? brokerPublicationReceipt.safeParse(response.data.result) : undefined;
        if (!receipt?.success || receipt.data.operationId !== operationId || receipt.data.targets.length > entries.length
            || receipt.data.targets.some((target, index) => target.entryDigest !== entries[index]!.entryDigest)) {
            throw new PluginError({ code: 'outcome_unknown' });
        }
        return receipt.data;
    }
    return {
        async review({ targets, replaces, automationId, triggerId, triggerRevision, scheduledAt }) {
            const trigger = AutomationTriggerIdSchema.safeParse(triggerId);
            if (!trigger.success) throw new PluginError({ code: 'broker_signer_unavailable' });
            const bound = await bind();
            const selected = await Promise.all(targets.map(({ account }) => entryFor(account)));
            if (!bound || selected.some(entry => !entry)) throw new PluginError({ code: 'broker_signer_unavailable' });
            const entries = selected.flatMap(entry => entry ? [entry] : []);
            const entryDigests = entries.map(entry => entry.entryDigest);
            const publication = brokerScheduledPublicationInput.parse({
                targets: targets.map(({ account, parts }, index) => ({ destination: account, entryDigest: entryDigests[index], parts })),
            });
            const authority = await bound.authority();
            const permission = await prepareInstalledBrokerPermission(authority, {
                brokerId: bound.pin.brokerId, wrappingKey: bound.pin.wrappingKey, entries,
                actionId: SOCIAL_BROKER_PUBLISH_ACTION_ID, input: publication, replaces,
                ...(replaces ? { withdrawsPredecessor: true } : {}),
                subject: { kind: 'schedule', automationId, triggerId: trigger.data, triggerRevision, schedule: { kind: 'once', scheduledAt } },
                endsAt: Number.MAX_SAFE_INTEGER,
            });
            if (!permission?.withdrawalSeed) throw new PluginError({ code: 'broker_signer_unavailable' });
            const storage = await bound.persistence.content.readStorage('fresh-authority', authority.encryptionMode);
            const payload = { permission: permission.ref, receiptPublicKey: permission.receiptPublicKey,
                withdrawalSeed: permission.withdrawalSeed };
            const stop = storage.mode === 'plain' ? { t: 'plain' as const, v: payload }
                : { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
                    kind: stopContentKind, material: storage.material, writePolicy: storage.writePolicy, payload, randomBytes: getRandomBytes,
                }) };
            const enrollment = BrokerPermissionEnrollmentSuccessV1Schema.safeParse(
                await bound.post(HOME_BROKER_PERMISSIONS_PATH_V1, permission.enrollment));
            if (!enrollment.success || enrollment.data.permissionId !== permission.ref.permissionId
                || enrollment.data.permissionDigest !== permission.ref.permissionDigest) {
                throw new PluginError({ code: 'broker_operation_unavailable' });
            }
            return { brokerId: bound.pin.brokerId, permission: permission.ref, stop, entryDigests };
        },
        publish,
        continuePublication: publish,
        async preparePress({ brokerId, entryDigest, permission, account, parts, continuationOperationId }) {
            const bound = await bind();
            const entry = await entryFor(account);
            if (!bound || bound.pin.brokerId !== brokerId || entry?.entryDigest !== entryDigest) {
                throw new PluginError({ code: 'broker_signer_unavailable' });
            }
            const input = brokerScheduledPublicationInput.parse({
                targets: [{ destination: account, entryDigest, parts }],
                ...(continuationOperationId ? { continuationOperationId } : {}),
            });
            const job = await prepareInstalledBrokerPress(await bound.authority(), {
                actionId: SOCIAL_BROKER_PUBLISH_ACTION_ID, brokerId, entries: [entry], schedulePermission: permission,
                proofLifetimeMs: bound.pin.proofLifetimeMs, input,
            });
            if (!job) throw new PluginError({ code: 'broker_signer_unavailable' });
            return job.press;
        },
        async withdraw({ brokerId, permission, stop }) {
            const bound = await bind();
            if (!bound || brokerId !== bound.pin.brokerId) throw new PluginError({ code: 'broker_signer_unavailable' });
            const storage = await bound.persistence.content.readStorage('fresh-authority');
            const payload = storage.mode === 'plain' && stop.t === 'plain' ? stop.v
                : storage.mode === 'e2ee' && stop.t === 'encrypted'
                    ? (await openAccountScopedBlobCiphertextWithHistory({
                        kind: stopContentKind, ciphertext: stop.c, material: storage.material,
                        readPredecessorHistory: storage.readPredecessorHistory,
                    }))?.value
                    : undefined;
            const parsed = stopContent.safeParse(payload);
            if (!parsed.success || parsed.data.permission.permissionId !== permission.permissionId
                || parsed.data.permission.permissionDigest !== permission.permissionDigest) {
                throw new PluginError({ code: 'broker_signer_unavailable' });
            }
            const scope = { ...permission, v: 1 as const, homeId: bound.pin.homeId, brokerId };
            const withdrawal = await signInstalledBrokerPermissionWithdrawal({ ...scope, ownerAccountId: scopeAccountId }, parsed.data.withdrawalSeed);
            if (!withdrawal || !await verifyInstalledBrokerPermissionWithdrawal({ ...scope, receiptPublicKey: parsed.data.receiptPublicKey },
                await bound.post(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, withdrawal))) {
                throw new PluginError({ code: 'broker_operation_unavailable' });
            }
        },
    };
}
