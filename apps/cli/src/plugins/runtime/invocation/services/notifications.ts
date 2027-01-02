import { createHash, randomUUID } from 'node:crypto';

import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { resolvePluginLocalizedStringV2Text as localizedFallback } from '@happier-dev/protocol/plugins/contributions/public-types';
import { createPluginContributionIdentity, PluginContributionIdentityV1Schema } from '@happier-dev/protocol/plugins/contribution-identity';
import { AccountNoticeActivityV1Schema, AccountNoticeInvestigationV1Schema, AccountNoticeItemTypeV1Schema, PluginNoticePageV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import type { PluginNotificationPushContextV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { ReviewAttentionV1Schema } from '@happier-dev/protocol/reviews/reviewAttentionV1';
import { resolveAttentionDeliveryPolicyDecision } from '@happier-dev/protocol/account/settings/attentionDeliveryPolicyDecision';
import type { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import type { Disposable, JsonValue, PluginApi, PluginContributionRef } from '@happier-dev/plugin-sdk';
import {
    type NotificationPreferences as PluginNotificationPreferences,
    type NotificationAttachment,
    type NotificationsService as PluginNotificationsService,
} from '@happier-dev/plugin-sdk/notifications';

import type {
    ResolvedNotificationCategoryContribution,
    ResolvedNotificationChannelContribution,
} from '@/plugins/projection/registry/types';
import { clonePluginPlainData } from '@/plugins/runtime/plainData';
import {
    evaluateContributionAvailability,
    resolveInvocationContributionPolicyFacts,
} from '@/plugins/runtime/policy/evaluate';

import type { PluginInvocationServicesSeed } from './types';

const NOTIFICATION_SENDER_RETIRED = Symbol('notification-sender-retired');
const REQUEST_ALLOWED_KEYS: ReadonlySet<string> = new Set([
    'clientRequestId', 'categoryId', 'title', 'body', 'html', 'attachments', 'channelIds',
    'data', 'buttonInputs', 'itemId', 'type', 'page', 'resolved', 'healthPhase',
    'investigation', 'reviewAttention', 'noticeActivity',
]);
const SENDER_RESULT_ALLOWED_KEYS: ReadonlySet<string> = new Set([
    'deliveryId', 'channelId', 'status', 'evidence', 'code', 'retryable',
]);

type QualifiedRef = Readonly<{ pluginId: string; localId: string }>;
type NotificationContributionReference = NonNullable<
    ResolvedNotificationCategoryContribution['definition']['defaultChannels']
>[number];
type PluginNotificationSender = Parameters<
    PluginApi['notifications']['registerChannel']
>[1];
type PluginNotificationSendRequest = Parameters<PluginNotificationSender>[0];
type PluginNotificationDeliveryResult = Awaited<ReturnType<PluginNotificationSender>>;
type PluginNotificationBatchResult = Awaited<
    ReturnType<PluginNotificationsService['send']>
>;

export type PluginNotificationSenderBinding = Readonly<{
    occurrenceId: string;
    retirementSignal?: AbortSignal;
    isCurrent(): boolean | Promise<boolean>;
    send(request: PluginNotificationSendRequest, signal: AbortSignal, actionContext?: ActionExecutorContext,
        requesterAccount?: PluginInvocationServicesSeed['requesterAccount']): unknown | Promise<unknown>;
}>;

export type PluginNativeNotificationRequest = Readonly<{
    pluginNotification?: PluginNotificationPushContextV1;
    title: string;
    body?: string;
    type?: 'decision' | 'approval' | 'blocked' | 'update' | 'mention';
    eventId: string;
    data?: JsonValue;
    notice?: Readonly<{ artifactId: string; itemId: string; page?: Readonly<{ pageId: string; subPath?: string }> }>;
}>;

export type StablePluginNotificationsHost = Readonly<{
    categories: readonly NotificationCategoryDeclaration[];
    channels: readonly ResolvedNotificationChannelContribution[];
    readFailedActivationPluginIds?(): ReadonlySet<string>;
    activateChannel(ref: PluginContributionRef): Promise<void>;
    readChannel(ref: PluginContributionRef, seed?: PluginInvocationServicesSeed): PluginNotificationSenderBinding | null;
    /** Who else than this runtime's own Account the notification belongs to. */
    readOtherRequesterId?(seed: PluginInvocationServicesSeed): string | null;
    /** The delivery choices of the person who asked; refuses when they can't be read here. */
    readAttentionPolicy?(seed: PluginInvocationServicesSeed, signal: AbortSignal): unknown;
    sendNative?(seed: PluginInvocationServicesSeed, request: PluginNativeNotificationRequest, signal: AbortSignal): Promise<Readonly<{
        attemptedChannels: number; deliveredChannels: number;
        unavailableCode?: 'notification_channel_catalog_unavailable';
    }>>;
    resolveNoticeArtifacts?(seed: PluginInvocationServicesSeed): Promise<Readonly<{
        accountId: string; store: Readonly<{
            writeNotice(input: Omit<Parameters<ReturnType<typeof createAccountArtifactStore>['writeNotice']>[0], 'page'>
                & Readonly<{ page?: ReturnType<typeof PluginNoticePageV1Schema.parse> }>): ReturnType<ReturnType<typeof createAccountArtifactStore>['writeNotice']>;
        }>;
    }> | null>;
    preferencePolicy?: Readonly<{
        read(params: Readonly<{
            pluginId: string;
            categoryId: string;
            eventIds: readonly string[];
            channelId: string;
            channelKind: ResolvedNotificationChannelContribution['definition']['kind'];
            requesterAccount?: PluginInvocationServicesSeed['requesterAccount'];
            admittedRequesterAccountId?: PluginInvocationServicesSeed['admittedRequesterAccountId'];
        }>): Readonly<{ enabled: boolean; revision: string }>;
        watch(params: Readonly<{
            pluginId: string;
            categoryId: string;
            occurrenceId: string;
            requesterAccount?: PluginInvocationServicesSeed['requesterAccount'];
            admittedRequesterAccountId?: PluginInvocationServicesSeed['admittedRequesterAccountId'];
            listener(): void;
        }>): Disposable;
    }>;
    watchPreferences?(params: Readonly<{
        pluginId: string;
        contributionId: string;
        occurrenceId: string;
        categoryId: string;
        listener(preferences: PluginNotificationPreferences): void;
    }>): Disposable;
}>;

type OperationRecord = Readonly<{
    fingerprint: string;
    result: Promise<PluginNotificationBatchResult>;
}>;

function notificationError(code: string, message: string, retryable = false): PluginError {
    return new PluginError({ code, message, ...(retryable ? { retryable: true } : {}) });
}

function resolveRef(ownerPluginId: string, reference: NotificationContributionReference): QualifiedRef {
    return Object.freeze(typeof reference === 'string'
        ? { pluginId: ownerPluginId, localId: reference }
        : { pluginId: reference.pluginId, localId: reference.localId });
}

function qualifiedKey(ref: QualifiedRef): string {
    return buildQualifiedPluginContributionKey(createPluginContributionIdentity(ref));
}

function operationKey(seed: PluginInvocationServicesSeed, categoryId: string, requestId: string): string {
    return `${seed.plugin.id}\u0000${seed.contribution.qualifiedId}\u0000${categoryId}\u0000${requestId}`;
}

function canonicalJson(value: JsonValue): string {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    const record = value as Readonly<Record<string, JsonValue>>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key]!)}`).join(',')}}`;
}

function fingerprint(value: JsonValue): string {
    return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

function ensureCurrent(seed: PluginInvocationServicesSeed, signal?: AbortSignal): void {
    if (seed.signal.aborted || signal?.aborted || !seed.isOccurrenceCurrent()) {
        throw notificationError('plugin_notification_generation_retired', 'Notification invocation occurrenceId is no longer current');
    }
}

function notificationWaitAborted(operationIdBound: boolean): PluginError {
    return new PluginError({
        code: 'plugin_notification_wait_aborted',
        message: 'Notification caller wait was aborted',
        details: { operationIdBound },
    });
}

async function waitForOperationResult<T>(result: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
    if (!signal) return await result;
    if (signal.aborted) throw notificationWaitAborted(true);
    return await new Promise<T>((resolve, reject) => {
        const onAbort = () => {
            signal.removeEventListener('abort', onAbort);
            reject(notificationWaitAborted(true));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        result.then(
            (value) => {
                signal.removeEventListener('abort', onAbort);
                resolve(value);
            },
            (error: unknown) => {
                signal.removeEventListener('abort', onAbort);
                reject(error);
            },
        );
    });
}

function readPageOptions(options: { cursor?: string; limit?: number; signal?: AbortSignal } | undefined, itemCount: number): Readonly<{
    offset: number;
    limit: number;
}> {
    const limit = options?.limit ?? Math.max(1, itemCount);
    if (!Number.isSafeInteger(limit) || limit < 1) {
        throw notificationError('plugin_notification_invalid_page', 'Notification page limit is invalid');
    }
    if (options?.cursor === undefined) return { offset: 0, limit };
    if (typeof options.cursor !== 'string') {
        throw notificationError('plugin_notification_invalid_page', 'Notification page cursor is invalid');
    }
    const match = /^notification:(\d+)$/u.exec(options.cursor);
    if (!match) throw notificationError('plugin_notification_invalid_page', 'Notification page cursor is invalid');
    const offset = Number(match[1]);
    if (!Number.isSafeInteger(offset) || offset < 0) {
        throw notificationError('plugin_notification_invalid_page', 'Notification page cursor is invalid');
    }
    return { offset, limit };
}

function page<T>(items: readonly T[], options?: { cursor?: string; limit?: number }): Readonly<{
    items: readonly T[];
    nextCursor?: string;
}> {
    const { offset, limit } = readPageOptions(options, items.length);
    const selected = Object.freeze(items.slice(offset, offset + limit));
    const nextOffset = offset + selected.length;
    return Object.freeze({
        items: selected,
        ...(nextOffset < items.length ? { nextCursor: `notification:${nextOffset}` } : {}),
    });
}

function readChannelIds(value: unknown): readonly string[] | undefined {
    if (value === undefined) return undefined;
    if (!Array.isArray(value)) {
        throw notificationError('plugin_notification_invalid_request', 'Notification channel ids are invalid');
    }
    if (!value.every((item): item is string => typeof item === 'string')) {
        throw notificationError('plugin_notification_invalid_request', 'Notification channel ids are invalid');
    }
    return Object.freeze([...value]);
}

function readNotificationAttachments(value: unknown): readonly NotificationAttachment[] | undefined {
    if (value === undefined) return undefined;
    if (!Array.isArray(value)) throw notificationError('plugin_notification_invalid_request', 'Notification attachments are invalid');
    return Object.freeze(value.map((attachment) => {
        if (!attachment || typeof attachment !== 'object' || Array.isArray(attachment)
            || typeof attachment.filename !== 'string' || !attachment.filename
            || typeof attachment.mime !== 'string' || !attachment.mime
            || (attachment.cid !== undefined && (typeof attachment.cid !== 'string' || !attachment.cid))
            || /[\r\n\x00]/u.test(attachment.filename)
            || /[\r\n\x00]/u.test(attachment.mime)
            || (attachment.cid !== undefined && /[\r\n\x00]/u.test(attachment.cid))
            || !(attachment.bytes instanceof Uint8Array)) {
            throw notificationError('plugin_notification_invalid_request', 'Notification attachment is invalid');
        }
        return Object.freeze({ ...(attachment.cid === undefined ? {} : { cid: attachment.cid }),
            filename: attachment.filename, mime: attachment.mime, bytes: Uint8Array.from(attachment.bytes) });
    }));
}

function readRequest(request: Parameters<PluginNotificationsService['send']>[0]): Readonly<{
    clientRequestId: string;
    categoryId: string;
    title: string;
    body?: string;
    html?: string;
    attachments?: readonly Readonly<{ cid?: string; filename: string; mime: string; bytes: Uint8Array }>[];
    channelIds?: readonly string[];
    data?: JsonValue;
    buttonInputs?: Readonly<Record<string, JsonValue>>;
    itemId?: string;
    type?: 'decision' | 'approval' | 'blocked' | 'update' | 'mention';
    page?: Readonly<{ pageId: string; subPath?: string }>;
    resolved?: boolean;
    healthPhase?: 'open' | 'recovered';
    investigation?: Parameters<PluginNotificationsService['send']>[0]['investigation'];
    reviewAttention?: Parameters<PluginNotificationsService['send']>[0]['reviewAttention'];
    noticeActivity?: Parameters<PluginNotificationsService['send']>[0]['noticeActivity'];
}> {
    try {
        if (!request || typeof request !== 'object' || Array.isArray(request)) {
            throw notificationError('plugin_notification_invalid_request', 'Notification request is invalid');
        }
        for (const key in request) {
            if (Object.prototype.hasOwnProperty.call(request, key) && !REQUEST_ALLOWED_KEYS.has(key)) {
                throw notificationError('plugin_notification_invalid_request', 'Notification request contains unknown fields');
            }
        }
        const { clientRequestId, categoryId, title, body, html } = request;
        const attachments = readNotificationAttachments(request.attachments);
        const channelIds = readChannelIds(request.channelIds);
        const rawData = request.data;
        const buttonInputs = request.buttonInputs === undefined ? undefined : clonePluginPlainData(request.buttonInputs, {
            path: 'notification button inputs', invalid: message => notificationError('plugin_notification_invalid_request', message),
        });
        if (buttonInputs !== undefined && (!buttonInputs || typeof buttonInputs !== 'object' || Array.isArray(buttonInputs))) {
            throw notificationError('plugin_notification_invalid_request', 'Notification button inputs must be an object');
        }
        const { itemId, resolved, healthPhase } = request;
        const itemType = request.type === undefined ? undefined : AccountNoticeItemTypeV1Schema.parse(request.type);
        const itemPage = request.page === undefined ? undefined : PluginNoticePageV1Schema.parse(request.page);
        const investigation = request.investigation === undefined ? undefined : AccountNoticeInvestigationV1Schema.parse(request.investigation);
        const reviewAttention = request.reviewAttention === undefined ? undefined : ReviewAttentionV1Schema.parse(request.reviewAttention);
        const noticeActivity = request.noticeActivity === undefined ? undefined : AccountNoticeActivityV1Schema.parse(request.noticeActivity);
        if (typeof clientRequestId !== 'string'
            || clientRequestId.length < 1
            || typeof categoryId !== 'string'
            || typeof title !== 'string'
            || title.length < 1
            || (body !== undefined && typeof body !== 'string')
            || (html !== undefined && typeof html !== 'string')
            || (itemId !== undefined && (typeof itemId !== 'string' || itemId.trim().length === 0))
            || (resolved !== undefined && typeof resolved !== 'boolean')
            || (healthPhase !== undefined && healthPhase !== 'open' && healthPhase !== 'recovered')
            || (itemId === undefined && (itemPage !== undefined || resolved !== undefined || healthPhase !== undefined || investigation !== undefined || reviewAttention !== undefined || noticeActivity !== undefined))) {
            throw notificationError('plugin_notification_invalid_request', 'Notification request is invalid');
        }
        const data = rawData === undefined
            ? undefined
            : clonePluginPlainData(rawData, {
                path: 'notification data',
                invalid: (message) => notificationError('plugin_notification_invalid_request', message),
            }) as JsonValue;
        return Object.freeze({
            clientRequestId,
            categoryId,
            title,
            ...(body === undefined ? {} : { body }),
            ...(html === undefined ? {} : { html }),
            ...(attachments === undefined ? {} : { attachments }),
            ...(channelIds === undefined ? {} : { channelIds }),
            ...(data === undefined ? {} : { data }),
            ...(buttonInputs === undefined ? {} : { buttonInputs }),
            ...(itemType === undefined ? {} : { type: itemType }),
            ...(itemId === undefined ? {} : { itemId, type: itemType ?? 'update', resolved: resolved ?? false }),
            ...(itemPage === undefined ? {} : { page: Object.freeze(itemPage) }),
            ...(healthPhase === undefined ? {} : { healthPhase }),
            ...(investigation === undefined ? {} : { investigation }),
            ...(reviewAttention === undefined ? {} : { reviewAttention }),
            ...(noticeActivity === undefined ? {} : { noticeActivity }),
        });
    } catch (error) {
        if (isPluginError(error)) throw error;
        throw notificationError('plugin_notification_invalid_request', 'Notification request is invalid');
    }
}

function readSenderResult(
    value: unknown,
    deliveryId: string,
    channelId: string,
): PluginNotificationDeliveryResult {
    const outcomeUnknown = (): PluginNotificationDeliveryResult => Object.freeze({
        deliveryId,
        channelId,
        status: 'outcomeUnknown',
        code: 'plugin_notification_outcome_unknown',
    });
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return outcomeUnknown();
    }
    const record = value as Readonly<Record<string, unknown>>;
    let fieldCount = 0;
    for (const key in record) {
        if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
        if (!SENDER_RESULT_ALLOWED_KEYS.has(key)) return outcomeUnknown();
        fieldCount += 1;
    }
    if (record.deliveryId !== deliveryId || record.channelId !== channelId) {
        return outcomeUnknown();
    }
    const status = record.status;
    if (status === 'accepted') {
        const evidence = record.evidence;
        return fieldCount === 4 && (evidence === 'hostAdapter' || evidence === 'provider' || evidence === 'authoritativeReceipt')
            ? Object.freeze({ deliveryId, channelId, status, evidence })
            : outcomeUnknown();
    }
    if (status === 'outcomeUnknown'
        && fieldCount === 4
        && record.code === 'plugin_notification_outcome_unknown') {
        return Object.freeze({ deliveryId, channelId, status, code: 'plugin_notification_outcome_unknown' });
    }
    const code = record.code;
    if ((status === 'suppressed' || status === 'failed')
        && typeof code === 'string'
        && code.length >= 1) {
        const retryable = record.retryable;
        if (status === 'suppressed' && fieldCount !== 4) return outcomeUnknown();
        if (status === 'failed' && fieldCount !== (retryable === undefined ? 4 : 5)) return outcomeUnknown();
        if (status === 'failed' && retryable !== undefined && typeof retryable !== 'boolean') {
            return outcomeUnknown();
        }
        if (status === 'suppressed') {
            return Object.freeze({ deliveryId, channelId, status, code });
        }
        return Object.freeze({
            deliveryId,
            channelId,
            status,
            ...(typeof retryable === 'boolean' ? { retryable } : {}),
            code,
        });
    }
    return outcomeUnknown();
}

async function isSenderBindingCurrent(binding: PluginNotificationSenderBinding): Promise<boolean> {
    try {
        return await binding.isCurrent();
    } catch {
        return false;
    }
}

async function waitForNotificationSender(
    binding: PluginNotificationSenderBinding,
    request: PluginNotificationSendRequest,
    signal: AbortSignal,
    actionContext?: ActionExecutorContext,
    requesterAccount?: PluginInvocationServicesSeed['requesterAccount'],
): Promise<unknown | typeof NOTIFICATION_SENDER_RETIRED> {
    if (signal.aborted) return NOTIFICATION_SENDER_RETIRED;
    return await new Promise((resolve, reject) => {
        let settled = false;
        const finish = (complete: (value: unknown) => void, value: unknown) => {
            if (settled) return;
            settled = true;
            signal.removeEventListener('abort', retire);
            complete(value);
        };
        const retire = () => finish(resolve, NOTIFICATION_SENDER_RETIRED);
        signal.addEventListener('abort', retire, { once: true });
        if (signal.aborted) {
            retire();
            return;
        }
        let pending: unknown;
        try {
            pending = actionContext || requesterAccount ? binding.send(request, signal, actionContext, requesterAccount) : binding.send(request, signal);
        } catch (error) {
            finish(reject, error);
            return;
        }
        Promise.resolve(pending).then(
            (value) => finish(resolve, value),
            (error: unknown) => finish(reject, error),
        );
    });
}

export type StablePluginNotificationsOwner = Readonly<{
    availableHostChannels(): Promise<readonly Readonly<{
        value: string;
        label: string;
        kind: ResolvedNotificationChannelContribution['definition']['kind'];
        destinationSetup?: QualifiedRef;
    }>[]>;
    sendHostNotification(request: Readonly<{
        channelId: string;
        title: string;
        body?: string;
        html?: string;
        attachments?: readonly NotificationAttachment[];
        data?: unknown;
        destination?: unknown;
        /** The host-admitted caller for nested sender effects. Never included in the SDK request. */
        actionContext?: ActionExecutorContext;
        /** Whose notification this is: their channel settings and secrets are used. Left out for the installed Account. */
        requesterAccount?: PluginInvocationServicesSeed['requesterAccount'];
        /** Host Account custody is rechecked after plugin activation, before delivery. */
        beforeSend?: () => void | Promise<void>;
    }>): Promise<boolean>;
    bind(
        seed: PluginInvocationServicesSeed,
        options?: Readonly<{
            categories?: readonly NotificationCategoryDeclaration[];
        }>,
    ): PluginNotificationsService;
}>;

export type NotificationCategoryDeclaration = Readonly<Pick<
    ResolvedNotificationCategoryContribution,
    'pluginId' | 'definition'
>>;

export function createStablePluginNotificationsOwner(host: StablePluginNotificationsHost): StablePluginNotificationsOwner {
    // Replay lives for this daemon process: notification operations are low-rate,
    // and memory resets on daemon restart. Measurable daemon RSS growth attributable
    // to this map would invalidate that assumption. Retain only identity (the key),
    // fingerprint and the replay result, including unknown outward outcomes.
    const operations = new Map<string, OperationRecord>();
    const hostPolicyFacts = resolveInvocationContributionPolicyFacts();
    let cachedChannelsRef: readonly ResolvedNotificationChannelContribution[] | null = null;
    let cachedChannelIndex: ReadonlyMap<string, ResolvedNotificationChannelContribution> = new Map();

    function readChannelByKey(): ReadonlyMap<string, ResolvedNotificationChannelContribution> {
        const current = host.channels;
        if (current === cachedChannelsRef) return cachedChannelIndex;
        const map = new Map<string, ResolvedNotificationChannelContribution>();
        for (const entry of current) {
            if (!entry.pluginId) continue;
            map.set(qualifiedKey({ pluginId: entry.pluginId, localId: entry.definition.id }), entry);
        }
        cachedChannelsRef = current;
        cachedChannelIndex = map;
        return map;
    }

    function hostChannelRef(channel: ResolvedNotificationChannelContribution) {
        if (!channel.pluginId
            || channel.definition.defaultEnabled === false
            || evaluateContributionAvailability({
                availability: channel.definition.availability,
                facts: hostPolicyFacts,
            }).outcome !== 'visible') return null;
        return Object.freeze({ pluginId: channel.pluginId, localId: channel.definition.id });
    }

    async function readHostChannel(channel: ResolvedNotificationChannelContribution) {
        const ref = hostChannelRef(channel);
        if (!ref) return null;
        try {
            await host.activateChannel(ref);
            const binding = host.readChannel(ref);
            return binding && await isSenderBindingCurrent(binding)
                ? Object.freeze({ ref, binding })
                : null;
        } catch {
            return null;
        }
    }

    return Object.freeze({
        async availableHostChannels() {
            const failedActivationPluginIds = host.readFailedActivationPluginIds?.();
            const candidates: Array<Readonly<{
                channel: ResolvedNotificationChannelContribution;
                ref: QualifiedRef;
                binding: PluginNotificationSenderBinding | null;
            }>> = [];
            for (const channel of host.channels) {
                const ref = hostChannelRef(channel);
                if (!ref || failedActivationPluginIds?.has(ref.pluginId)) continue;
                candidates.push({ channel, ref, binding: host.readChannel(ref) });
            }
            const currentFlags = await Promise.all(
                candidates.map((entry) => (entry.binding ? isSenderBindingCurrent(entry.binding) : true)),
            );
            const items: Readonly<{
                value: string;
                label: string;
                kind: ResolvedNotificationChannelContribution['definition']['kind'];
                destinationSetup?: QualifiedRef;
            }>[] = [];
            const pluginIds = new Map<string, string>();
            for (let index = 0; index < candidates.length; index += 1) {
                if (!currentFlags[index]) continue;
                const { channel, ref } = candidates[index]!;
                const destinationSetup = PluginContributionIdentityV1Schema.safeParse(channel.definition.metadata?.destinationSetup);
                const key = qualifiedKey(ref);
                pluginIds.set(key, ref.pluginId);
                items.push(Object.freeze({
                    value: key,
                    label: localizedFallback(channel.definition.title),
                    kind: channel.definition.kind,
                    ...(destinationSetup.success ? { destinationSetup: destinationSetup.data } : {}),
                }));
            }
            // A destination reads by its declared title. Only titles two channels share are told apart by their plugin.
            const titleCounts = new Map<string, number>();
            for (const item of items) titleCounts.set(item.label, (titleCounts.get(item.label) ?? 0) + 1);
            return Object.freeze(items.map((item) => (titleCounts.get(item.label) ?? 0) > 1
                ? Object.freeze({ ...item, label: `${item.label} (${pluginIds.get(item.value)})` }) : item)
                .sort((left, right) => left.value.localeCompare(right.value)));
        },
        async sendHostNotification(request) {
            const channel = readChannelByKey().get(request.channelId);
            if (!channel) return false;
            const available = await readHostChannel(channel);
            if (!available) return false;
            const data = request.data === undefined ? undefined : clonePluginPlainData(request.data, {
                path: 'notification data',
                invalid: (message) => notificationError('plugin_notification_invalid_request', message),
            }) as JsonValue;
            const destination = request.destination === undefined ? undefined : clonePluginPlainData(request.destination, {
                path: 'notification destination',
                invalid: (message) => notificationError('plugin_notification_invalid_request', message),
            }) as JsonValue;
            const attachments = readNotificationAttachments(request.attachments);
            const clientRequestId = randomUUID();
            const deliveryId = `notification_${clientRequestId}`;
            const signal = available.binding.retirementSignal ?? new AbortController().signal;
            if (request.beforeSend) await request.beforeSend();
            if (signal.aborted) return false;
            // From here the channel may have sent it: without its own answer, nobody knows whether it arrived.
            const outcomeUnknown = () => notificationError('plugin_notification_outcome_unknown', 'The channel did not confirm the notification');
            try {
                const result = await waitForNotificationSender(available.binding, Object.freeze({
                    clientRequestId, deliveryId, channelId: request.channelId, title: request.title,
                    ...(request.body === undefined ? {} : { body: request.body }),
                    ...(request.html === undefined ? {} : { html: request.html }),
                    ...(attachments === undefined ? {} : { attachments }),
                    ...(data === undefined ? {} : { data }),
                    ...(destination === undefined ? {} : { destination }),
                }), signal, request.actionContext, request.requesterAccount);
                if (result === NOTIFICATION_SENDER_RETIRED || signal.aborted
                    || !await isSenderBindingCurrent(available.binding)) throw outcomeUnknown();
                const delivery = readSenderResult(result, deliveryId, request.channelId);
                if (delivery.status !== 'accepted') {
                    throw new PluginError({ code: delivery.code,
                        ...(delivery.status === 'failed' ? { retryable: delivery.retryable } : {}) });
                }
                return true;
            } catch (error) {
                if (isPluginError(error)) throw error;
                throw outcomeUnknown();
            }
        },
        bind(seed, options) {
            const categories = (options?.categories ?? host.categories)
                .filter((entry) => entry.pluginId === seed.plugin.id)
                .sort((left, right) => left.definition.id.localeCompare(right.definition.id));
            const policyFacts = resolveInvocationContributionPolicyFacts({
                ...(seed.session ? { sessionId: seed.session.id } : {}),
            });
            const readAvailability = (
                contribution: NotificationCategoryDeclaration | ResolvedNotificationChannelContribution,
            ) => evaluateContributionAvailability({
                availability: contribution.definition.availability,
                facts: policyFacts,
            });
            const categoryById = new Map(categories.map((entry) => [entry.definition.id, entry] as const));
            const channelByKey = readChannelByKey();
            const referencedChannels = new Map<string, ResolvedNotificationChannelContribution>();
            for (const [key, channel] of channelByKey) {
                if (channel.pluginId === seed.plugin.id) referencedChannels.set(key, channel);
            }
            for (const category of categories) {
                for (const reference of category.definition.defaultChannels ?? []) {
                    const key = qualifiedKey(resolveRef(seed.plugin.id, reference));
                    const channel = channelByKey.get(key);
                    if (channel) referencedChannels.set(key, channel);
                }
            }
            const sortedChannels = [...referencedChannels.entries()].sort(([left], [right]) => left.localeCompare(right));
            const categoryEventIdsByCategoryId = new Map<string, readonly string[]>();
            const getCategoryEventIds = (category: NotificationCategoryDeclaration): readonly string[] => {
                let cached = categoryEventIdsByCategoryId.get(category.definition.id);
                if (!cached) {
                    cached = Object.freeze(category.definition.eventIds.map((reference) => (
                        qualifiedKey(resolveRef(seed.plugin.id, reference))
                    )));
                    categoryEventIdsByCategoryId.set(category.definition.id, cached);
                }
                return cached;
            };

            const ensureCategory = (categoryId: string) => {
                const category = categoryById.get(categoryId);
                if (!category) {
                    throw notificationError('plugin_notification_category_undeclared', `Notification category '${categoryId}' is not declared by this plugin`);
                }
                const availability = readAvailability(category);
                if (availability.outcome !== 'visible') {
                    throw notificationError(
                        availability.code,
                        `Notification category '${categoryId}' is unavailable under the current contribution policy`,
                    );
                }
                return category;
            };

            const resolveSelectedChannels = (
                category: NotificationCategoryDeclaration,
                requestedIds: readonly string[] | undefined,
            ): readonly Readonly<{ key: string; ref: QualifiedRef; channel: ResolvedNotificationChannelContribution }>[] => {
                const allowed = new Map<string, Readonly<{ key: string; ref: QualifiedRef; channel: ResolvedNotificationChannelContribution }>>();
                for (const [key, channel] of referencedChannels) {
                    if (!channel.pluginId) continue;
                    allowed.set(key, Object.freeze({
                        key,
                        ref: Object.freeze({ pluginId: channel.pluginId, localId: channel.definition.id }),
                        channel,
                    }));
                }
                const defaults = new Map<string, Readonly<{ key: string; ref: QualifiedRef; channel: ResolvedNotificationChannelContribution }>>();
                for (const reference of category.definition.defaultChannels ?? []) {
                    const ref = resolveRef(seed.plugin.id, reference);
                    const key = qualifiedKey(ref);
                    const channel = channelByKey.get(key);
                    if (channel) {
                        const entry = Object.freeze({ key, ref, channel });
                        allowed.set(key, entry);
                        defaults.set(key, entry);
                    }
                }
                if (!requestedIds) return Object.freeze([...defaults.values()]);
                const selected = requestedIds.map((id) => {
                    const exactChannel = allowed.get(id);
                    let key = id;
                    if (!exactChannel) {
                        try {
                            key = qualifiedKey({ pluginId: seed.plugin.id, localId: id });
                        } catch {
                            throw notificationError('plugin_notification_invalid_request', `Notification channel id '${id}' is invalid`);
                        }
                    }
                    const channel = exactChannel ?? allowed.get(key);
                    if (!channel) {
                        throw notificationError('plugin_notification_channel_undeclared', `Notification channel '${id}' is not declared for category '${category.definition.id}'`);
                    }
                    return channel;
                });
                if (new Set(selected.map((entry) => entry.key)).size !== selected.length) {
                    throw notificationError('plugin_notification_invalid_request', 'Notification channel ids must be unique');
                }
                return Object.freeze(selected);
            };
            const readChannelPreference = (
                category: NotificationCategoryDeclaration,
                selectedChannel: Readonly<{
                    key: string;
                    channel: ResolvedNotificationChannelContribution;
                }>,
                choicesUnreadable = false,
            ): Readonly<{ enabled: boolean; revision: string }> => {
                const availability = readAvailability(selectedChannel.channel);
                if (availability.outcome !== 'visible') {
                    return Object.freeze({
                        enabled: false,
                        revision: `availability:${availability.outcome}:${availability.code}`,
                    });
                }
                if (selectedChannel.channel.definition.defaultEnabled === false) {
                    return Object.freeze({ enabled: false, revision: 'manifest-disabled' });
                }
                if (choicesUnreadable) return Object.freeze({ enabled: false, revision: 'unavailable' });
                if (!host.preferencePolicy) {
                    return Object.freeze({ enabled: true, revision: 'manifest-enabled' });
                }
                return host.preferencePolicy.read(Object.freeze({
                    pluginId: seed.plugin.id,
                    categoryId: category.definition.id,
                    eventIds: getCategoryEventIds(category),
                    channelId: selectedChannel.key,
                    channelKind: selectedChannel.channel.definition.kind,
                    ...(seed.requesterAccount ? { requesterAccount: seed.requesterAccount } : {}),
                    ...(seed.admittedRequesterAccountId ? { admittedRequesterAccountId: seed.admittedRequesterAccountId } : {}),
                }));
            };
            const buildPreferences = (
                category: NotificationCategoryDeclaration,
                choicesUnreadable = false,
            ): PluginNotificationPreferences => {
                const selected = resolveSelectedChannels(category, undefined);
                const decisions = selected.map((entry) => Object.freeze({
                    channelId: entry.key,
                    ...readChannelPreference(category, entry, choicesUnreadable),
                }));
                const channelIds = Object.freeze(decisions
                    .filter((decision) => decision.enabled)
                    .map((decision) => decision.channelId));
                return Object.freeze({
                    categoryId: category.definition.id,
                    enabled: channelIds.length > 0,
                    channelIds,
                    revision: fingerprint(Object.freeze({
                        categoryId: category.definition.id,
                        decisions: Object.freeze(decisions),
                    })),
                });
            };

            const send: PluginNotificationsService['send'] = async (rawRequest, options) => {
                ensureCurrent(seed);
                const request = readRequest(rawRequest);
                const category = ensureCategory(request.categoryId);
                if (request.buttonInputs && Object.keys(request.buttonInputs).some(id =>
                    !category.definition.buttons?.some(button => button.id === id && button.effect.kind === 'action'))) {
                    throw notificationError('plugin_notification_invalid_request', 'Notification input must name a declared Action button');
                }
                const selected = resolveSelectedChannels(category, request.channelIds);
                const normalizedRequest: JsonValue = Object.freeze({
                    clientRequestId: request.clientRequestId,
                    categoryId: request.categoryId,
                    title: request.title,
                    ...(request.body === undefined ? {} : { body: request.body }),
                    ...(request.html === undefined ? {} : { html: request.html }),
                    ...(request.attachments === undefined ? {} : { attachments: request.attachments.map(attachment => ({
                        ...(attachment.cid === undefined ? {} : { cid: attachment.cid }),
                        filename: attachment.filename, mime: attachment.mime, bytesBase64: Buffer.from(attachment.bytes).toString('base64'),
                    })) }),
                    nativeDefault: request.channelIds === undefined,
                    channelIds: Object.freeze(selected.map((entry) => entry.key)),
                    ...(request.data === undefined ? {} : { data: request.data }),
                    ...(request.buttonInputs === undefined ? {} : { buttonInputs: request.buttonInputs }),
                    ...(request.type === undefined ? {} : { type: request.type }),
                    ...(request.itemId === undefined ? {} : { itemId: request.itemId, type: request.type!, resolved: request.resolved! }),
                    ...(request.page === undefined ? {} : { page: request.page }),
                    ...(request.healthPhase === undefined ? {} : { healthPhase: request.healthPhase }),
                    ...(request.investigation === undefined ? {} : { investigation: request.investigation }),
                    ...(request.reviewAttention === undefined ? {} : { reviewAttention: request.reviewAttention }),
                    ...(request.noticeActivity === undefined ? {} : { noticeActivity: request.noticeActivity }),
                });
                const requestFingerprint = fingerprint(normalizedRequest);
                const key = `${host.readOtherRequesterId?.(seed) ?? ''}\u0000${operationKey(seed, request.categoryId, request.clientRequestId)}`;
                const existing = operations.get(key);
                if (existing) {
                    if (existing.fingerprint !== requestFingerprint) {
                        throw notificationError('plugin_notification_request_conflict', 'Notification request id was already bound to different content');
                    }
                    const result = await waitForOperationResult(existing.result, options?.signal);
                    return Object.freeze({ deliveries: result.deliveries, replayed: true,
                        ...(result.notice ? { notice: Object.freeze({ ...result.notice, changed: false, opened: false }) } : {}) });
                }
                if (options?.signal?.aborted) throw notificationWaitAborted(false);

                const operationSignal = options?.signal
                    ? AbortSignal.any([seed.signal, options.signal])
                    : seed.signal;
                const result = (async (): Promise<PluginNotificationBatchResult> => {
                    const deliveries: PluginNotificationDeliveryResult[] = [];
                    let notice: PluginNativeNotificationRequest['notice'];
                    let acknowledgement: PluginNotificationBatchResult['notice'];
                    let noticePushWorthy: boolean | undefined;
                    const eventReference = category.definition.eventIds?.[0] ?? category.definition.id;
                    const event = typeof eventReference === 'string' ? eventReference : qualifiedKey(eventReference);
                    const attentionPolicy = await host.readAttentionPolicy?.(seed, operationSignal);
                    const decisionNow = new Date();
                    const attentionDecision = (channel: string) => resolveAttentionDeliveryPolicyDecision({
                        policy: attentionPolicy, event, channel, now: decisionNow,
                        ...(request.type === undefined ? {} : { inboxItemType: request.type }),
                    });
                    if (request.itemId !== undefined) {
                        const artifacts = await host.resolveNoticeArtifacts?.(seed);
                        ensureCurrent(seed, operationSignal);
                        if (!artifacts) throw notificationError('plugin_notification_inbox_unavailable', 'Private Account notice custody is unavailable');
                        // Notice custody is independent of attention-channel eligibility.
                        const persisted = await artifacts.store.writeNotice({ accountId: artifacts.accountId,
                            source: { kind: 'plugin', pluginId: seed.plugin.id, itemId: request.itemId },
                            type: request.type ?? 'update', title: request.title, resolved: request.resolved === true,
                            ...(request.body === undefined ? {} : { body: request.body }),
                            ...(request.page === undefined ? {} : { page: request.page }),
                            ...(request.healthPhase === undefined ? {} : { healthPhase: request.healthPhase }),
                            ...(request.investigation === undefined ? {} : { investigation: request.investigation }),
                            ...(request.reviewAttention === undefined ? {} : { reviewAttention: request.reviewAttention }),
                            ...(request.noticeActivity === undefined ? {} : { noticeActivity: request.noticeActivity }),
                            signal: operationSignal, beforeWrite: () => ensureCurrent(seed, operationSignal) });
                        ensureCurrent(seed, operationSignal);
                        noticePushWorthy = persisted.pushWorthy;
                        if (persisted.revision) acknowledgement = Object.freeze({ artifactId: persisted.artifactId,
                            changed: persisted.changed, opened: persisted.opened === true });
                        notice = { artifactId: persisted.artifactId, itemId: request.itemId, ...(request.page ? { page: request.page } : {}) };
                    }
                    if (request.itemId !== undefined && noticePushWorthy !== true) {
                        return Object.freeze({ deliveries: Object.freeze(deliveries), replayed: false,
                            ...(acknowledgement ? { notice: acknowledgement } : {}) });
                    }
                    const qualifiedCategoryId = selected.length > 0
                        ? qualifiedKey({ pluginId: seed.plugin.id, localId: request.categoryId })
                        : '';
                    // Explicit channel selection stays explicit. Default sends join
                    // the host's configured native channel; plugin channels remain
                    // contributed transports, not another native push owner.
                    const nativePromise: Promise<PluginNotificationDeliveryResult | null> = (
                        request.channelIds === undefined && host.sendNative && attentionDecision('expo_push').delivery !== 'suppress'
                    )
                        ? (async (): Promise<PluginNotificationDeliveryResult | null> => {
                            const deliveryId = `notification_${fingerprint(`${key}\u0000expo_push`)}`;
                            ensureCurrent(seed, operationSignal);
                            try {
                                const native = await host.sendNative!(seed, {
                                    title: request.title, eventId: event,
                                    ...(category.definition.buttons?.length ? { pluginNotification: {
                                        pluginId: seed.plugin.id, categoryId: category.definition.id,
                                        occurrenceId: seed.occurrenceId, clientRequestId: request.clientRequestId,
                                        ...(request.buttonInputs ? { buttonInputs: request.buttonInputs } : {}),
                                    } } : {}),
                                    ...(request.body === undefined ? {} : { body: request.body }),
                                    ...(request.type === undefined ? {} : { type: request.type }),
                                    ...(request.data === undefined ? {} : { data: request.data }),
                                    ...(notice ? { notice } : {}),
                                }, operationSignal);
                                const failureCode = native.unavailableCode ?? (native.attemptedChannels > 0 && native.deliveredChannels === 0
                                    ? 'plugin_notification_native_unavailable' : undefined);
                                if (failureCode || native.deliveredChannels > 0) {
                                    return Object.freeze({ deliveryId, channelId: 'expo_push',
                                        ...(operationSignal.aborted || !seed.isOccurrenceCurrent()
                                            ? { status: 'outcomeUnknown' as const, code: 'plugin_notification_outcome_unknown' }
                                            : failureCode ? { status: 'failed' as const, code: failureCode, retryable: true }
                                                : { status: 'accepted' as const, evidence: 'provider' as const }) });
                                }
                                return null;
                            } catch {
                                return Object.freeze({ deliveryId, channelId: 'expo_push', status: 'outcomeUnknown',
                                    code: 'plugin_notification_outcome_unknown' });
                            }
                        })()
                        : Promise.resolve(null);

                    const deliverChannel = async (selectedChannel: typeof selected[number]): Promise<PluginNotificationDeliveryResult> => {
                        const deliveryId = `notification_${fingerprint(`${key}\u0000${selectedChannel.key}`)}`;
                        const availability = readAvailability(selectedChannel.channel);
                        if (availability.outcome !== 'visible') {
                            return Object.freeze(availability.outcome === 'unavailable'
                                ? {
                                    deliveryId,
                                    channelId: selectedChannel.key,
                                    status: 'failed' as const,
                                    code: availability.code,
                                    retryable: false,
                                }
                                : {
                                    deliveryId,
                                    channelId: selectedChannel.key,
                                    status: 'suppressed' as const,
                                    code: availability.code,
                                });
                        }
                        if (!readChannelPreference(category, selectedChannel).enabled) {
                            return Object.freeze({
                                deliveryId, channelId: selectedChannel.key, status: 'suppressed', code: 'plugin_notification_channel_disabled',
                            });
                        }
                        if (attentionDecision(selectedChannel.channel.definition.kind).delivery === 'suppress') {
                            return Object.freeze({ deliveryId, channelId: selectedChannel.key,
                                status: 'suppressed', code: 'plugin_notification_attention_suppressed' });
                        }
                        if (seed.signal.aborted || !seed.isOccurrenceCurrent()) {
                            return Object.freeze({
                                deliveryId, channelId: selectedChannel.key, status: 'failed', code: 'plugin_notification_generation_retired', retryable: false,
                            });
                        }
                        try {
                            await host.activateChannel(selectedChannel.ref);
                        } catch {
                            return Object.freeze({
                                deliveryId, channelId: selectedChannel.key, status: 'failed', code: 'plugin_notification_channel_unavailable', retryable: true,
                            });
                        }
                        if (seed.signal.aborted || !seed.isOccurrenceCurrent()) {
                            return Object.freeze({
                                deliveryId, channelId: selectedChannel.key, status: 'failed', code: 'plugin_notification_generation_retired', retryable: false,
                            });
                        }
                        const binding = host.readChannel(selectedChannel.ref, seed);
                        if (!binding
                            || !await isSenderBindingCurrent(binding)) {
                            return Object.freeze({
                                deliveryId, channelId: selectedChannel.key, status: 'failed', code: 'plugin_notification_channel_unavailable', retryable: true,
                            });
                        }
                        const senderRequest: PluginNotificationSendRequest = Object.freeze({
                            clientRequestId: request.clientRequestId,
                            deliveryId,
                            categoryId: qualifiedCategoryId,
                            channelId: selectedChannel.key,
                            title: request.title,
                            ...(request.body === undefined ? {} : { body: request.body }),
                            ...(request.html === undefined ? {} : { html: request.html }),
                            ...(request.attachments === undefined ? {} : { attachments: request.attachments }),
                            ...(request.data === undefined ? {} : { data: request.data }),
                        });
                        try {
                            const senderResult = await waitForNotificationSender(binding, senderRequest, operationSignal);
                            if (senderResult === NOTIFICATION_SENDER_RETIRED
                                || operationSignal.aborted
                                || !seed.isOccurrenceCurrent()
                                || !await isSenderBindingCurrent(binding)) {
                                return Object.freeze({
                                    deliveryId, channelId: selectedChannel.key, status: 'outcomeUnknown', code: 'plugin_notification_outcome_unknown',
                                });
                            }
                            return readSenderResult(senderResult, deliveryId, selectedChannel.key);
                        } catch {
                            return Object.freeze({
                                deliveryId, channelId: selectedChannel.key, status: 'outcomeUnknown', code: 'plugin_notification_outcome_unknown',
                            });
                        }
                    };

                    const [nativeDelivery, channelDeliveries] = await Promise.all([
                        nativePromise,
                        Promise.all(selected.map(deliverChannel)),
                    ]);
                    if (nativeDelivery) deliveries.push(nativeDelivery);
                    for (const item of channelDeliveries) deliveries.push(item);
                    return Object.freeze({ deliveries: Object.freeze(deliveries), replayed: false,
                        ...(acknowledgement ? { notice: acknowledgement } : {}) });
                })();
                operations.set(key, Object.freeze({ fingerprint: requestFingerprint, result }));
                // An Inbox-only upsert can be retried after storage recovers. Keep
                // the operation pinned for deliveries with external side effects.
                if (request.itemId !== undefined && request.channelIds?.length === 0) {
                    void result.catch(() => { operations.delete(key); });
                }
                return await waitForOperationResult(result, options?.signal);
            };

            const listChannels: PluginNotificationsService['listChannels'] = async (options) => {
                ensureCurrent(seed, options?.signal);
                const { offset, limit } = readPageOptions(options, sortedChannels.length);
                const selected = sortedChannels.slice(offset, offset + limit);
                const items = await Promise.all(selected.map(async ([id, channel]) => {
                    const summary = {
                        id,
                        title: localizedFallback(channel.definition.title),
                    };
                    const availability = readAvailability(channel);
                    if (availability.outcome !== 'visible') {
                        return Object.freeze({
                            ...summary,
                            state: 'unavailable' as const,
                            code: availability.code,
                        });
                    }
                    if (channel.definition.defaultEnabled === false || !channel.pluginId) {
                        return Object.freeze({
                            ...summary,
                            state: 'unavailable' as const,
                            code: 'plugin_notification_channel_disabled',
                        });
                    }
                    const ref = Object.freeze({ pluginId: channel.pluginId, localId: channel.definition.id });
                    try {
                        await host.activateChannel(ref);
                        ensureCurrent(seed, options?.signal);
                        const binding = host.readChannel(ref, seed);
                        return Object.freeze(binding
                            && await isSenderBindingCurrent(binding)
                            ? { ...summary, state: 'available' as const }
                            : { ...summary, state: 'unavailable' as const, code: 'plugin_notification_channel_unavailable' });
                    } catch {
                        ensureCurrent(seed, options?.signal);
                        return Object.freeze({
                            ...summary,
                            state: 'unavailable' as const,
                            code: 'plugin_notification_channel_unavailable',
                        });
                    }
                }));
                ensureCurrent(seed, options?.signal);
                const nextOffset = offset + items.length;
                return Object.freeze({
                    items: Object.freeze(items),
                    ...(nextOffset < sortedChannels.length ? { nextCursor: `notification:${nextOffset}` } : {}),
                });
            };
            const listCategories: PluginNotificationsService['listCategories'] = async (options) => {
                ensureCurrent(seed, options?.signal);
                return page(categories
                    .filter((entry) => readAvailability(entry).outcome === 'visible')
                    .map((entry) => Object.freeze({
                        id: entry.definition.id,
                        title: localizedFallback(entry.definition.title),
                        ...(entry.definition.description === undefined ? {} : { description: localizedFallback(entry.definition.description) }),
                        defaultChannelIds: Object.freeze([...new Set(
                            (entry.definition.defaultChannels ?? []).map((reference) => (
                                qualifiedKey(resolveRef(seed.plugin.id, reference))
                            )),
                        )]),
                    })), options);
            };
            const preferences: PluginNotificationsService['preferences'] = async (categoryId, options) => {
                ensureCurrent(seed, options?.signal);
                const category = ensureCategory(categoryId);
                let choicesUnreadable = false;
                if (host.readOtherRequesterId?.(seed)) {
                    // Loads the choices of the person who asked. Unreadable here means nothing is sent to them.
                    try { await host.readAttentionPolicy?.(seed, options?.signal ?? seed.signal); } catch { choicesUnreadable = true; }
                    ensureCurrent(seed, options?.signal);
                }
                return buildPreferences(category, choicesUnreadable);
            };
            const watchPreferences: PluginNotificationsService['watchPreferences'] = (categoryId, listener): Disposable => {
                ensureCurrent(seed);
                const category = ensureCategory(categoryId);
                if (typeof listener !== 'function') {
                    throw notificationError('plugin_notification_invalid_listener', 'Notification preference listener is invalid');
                }
                if (!host.preferencePolicy && !host.watchPreferences) {
                    throw notificationError(
                        'plugin_notification_preferences_watch_unavailable',
                        'Notification preference watch is unavailable',
                    );
                }
                let disposed = false;
                let hostWatch: Disposable | null = null;
                const dispose = () => {
                    if (disposed) return;
                    disposed = true;
                    seed.signal.removeEventListener('abort', dispose);
                    hostWatch?.dispose();
                };
                try {
                    const publish = (preferences: PluginNotificationPreferences) => {
                        if (!disposed && !seed.signal.aborted && seed.isOccurrenceCurrent()) listener(preferences);
                    };
                    const candidate = host.preferencePolicy
                        ? host.preferencePolicy.watch(Object.freeze({
                            pluginId: seed.plugin.id,
                            occurrenceId: seed.occurrenceId,
                            categoryId,
                            ...(seed.requesterAccount ? { requesterAccount: seed.requesterAccount } : {}),
                            ...(seed.admittedRequesterAccountId ? { admittedRequesterAccountId: seed.admittedRequesterAccountId } : {}),
                            listener: () => publish(buildPreferences(category)),
                        }))
                        : host.watchPreferences!(Object.freeze({
                            pluginId: seed.plugin.id,
                            contributionId: seed.contribution.qualifiedId,
                            occurrenceId: seed.occurrenceId,
                            categoryId,
                            listener: publish,
                        }));
                    if (!candidate || typeof candidate.dispose !== 'function') {
                        throw new TypeError('Notification preference watch returned an invalid disposable');
                    }
                    hostWatch = candidate;
                } catch {
                    throw notificationError(
                        'plugin_notification_preferences_watch_unavailable',
                        'Notification preference watch is unavailable',
                    );
                }
                seed.signal.addEventListener('abort', dispose, { once: true });
                if (seed.signal.aborted || !seed.isOccurrenceCurrent()) dispose();
                return Object.freeze({ dispose });
            };

            return Object.freeze({
                send,
                listChannels,
                listCategories,
                preferences,
                watchPreferences,
            });
        },
    });
}

export function createStablePluginNotificationsService(
    seed: PluginInvocationServicesSeed,
    host: StablePluginNotificationsHost,
): PluginNotificationsService {
    return createStablePluginNotificationsOwner(host).bind(seed);
}
