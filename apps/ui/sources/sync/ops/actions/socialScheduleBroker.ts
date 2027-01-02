import type { CloudSocialScheduleBroker } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    brokerPublicationReceipt, brokerScheduledPublicationInput, SOCIAL_BROKER_PUBLISH_ACTION_ID,
} from '@happier-dev/plugins-social/broker-schedule';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationRunCause';
import {
    BROKER_BINARY_CONTENT_TYPE_V1, encodeBrokerBinaryHeaderV1,
    HOME_BROKER_JOBS_PATH_V1, HOME_BROKER_SOCIAL_MEDIA_PATH_V1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { loadAppConfig } from '@/sync/runtime/appConfig';
import { captureLazyActionAccountContext } from './actionAccountContext';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { bindUiBrokerAccount, brokerJobAnswer, withBrokerFailure } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import { enrollInstalledBrokerSchedule, withdrawInstalledBrokerSchedule } from './installedBrokerSchedule';
import { prepareInstalledBrokerPress } from './actionAccountAutomationArming';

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
            answer = await withBrokerFailure(() => bound.post(HOME_BROKER_SOCIAL_MEDIA_PATH_V1, null,
                { contentType: BROKER_BINARY_CONTENT_TYPE_V1, body: body.buffer }, 'outcome_unknown'));
        } else {
            answer = await withBrokerFailure(() => bound.post(HOME_BROKER_JOBS_PATH_V1, job, undefined, 'outcome_unknown'));
        }
        const response = brokerJobAnswer.safeParse(answer);
        const receipt = response.success ? brokerPublicationReceipt.safeParse(response.data.result) : undefined;
        if (!receipt?.success || receipt.data.operationId !== operationId || receipt.data.targets.length > entries.length
            || receipt.data.targets.some((target, index) => target.entryDigest !== entries[index]!.entryDigest)) {
            throw new PluginError({ code: 'outcome_unknown' });
        }
        return receipt.data;
    }
    return {
        async review({ targets, replaces, predecessorStop, automationId, triggerId, triggerRevision, scheduledAt }) {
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
            if (replaces && !predecessorStop) throw new PluginError({ code: 'broker_signer_unavailable' });
            const predecessor = replaces && predecessorStop
                ? { brokerId: bound.pin.brokerId, permission: replaces, stop: predecessorStop } : undefined;
            const permission = await enrollInstalledBrokerSchedule(bound, {
                entries,
                actionId: SOCIAL_BROKER_PUBLISH_ACTION_ID, input: publication,
                subject: { kind: 'schedule', automationId, triggerId: trigger.data, triggerRevision, schedule: { kind: 'once', scheduledAt } },
                endsAt: Number.MAX_SAFE_INTEGER,
            }, predecessor);
            return { ...permission, entryDigests };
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
            if (!bound) throw new PluginError({ code: 'broker_signer_unavailable' });
            await withdrawInstalledBrokerSchedule(bound, scopeAccountId, { brokerId, permission, stop });
        },
    };
}
