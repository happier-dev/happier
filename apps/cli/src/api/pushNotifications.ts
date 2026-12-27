import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { resolveServerHttpBaseUrl } from './client/serverHttpBaseUrl';
import axios from '@/api/client/credentialAxios';
import { boundExpoPushMessage } from './boundExpoPushMessage'
import { logger } from '@/ui/logger'
import type { AttentionPreviewBehavior } from '@happier-dev/protocol'
import { protectLiveActivityRequest, protectPushContent, type PushContentKeys } from './pushContentProtection'
import type { Expo, ExpoPushErrorTicket, ExpoPushMessage, ExpoPushReceipt, ExpoPushTicket } from 'expo-server-sdk'
import { withServerUrlInPushData } from './pushNotificationData'
import { serializeAxiosErrorForLog } from './client/serializeAxiosErrorForLog'
import { summarizeExpoPushTicketErrorsForLog } from './pushTicketLogSummary'
import {
    isPushDebugEnabled,
    readPushFetchTokensFailureCooldownMs,
    readPushFetchTokensTimeoutMs,
} from './pushNotificationsConfig'
import { collectExpoPushTokensMarkedUnregistered, getExpoErrorCode } from '@happier-dev/protocol/push/expoPushDelivery';
import { PUSH_NOTIFICATION_ANDROID_CHANNEL_IDS, PUSH_NOTIFICATION_CATEGORY_IDS, resolvePushNotificationAndroidChannelId, buildPluginNotificationCategoryId } from '@happier-dev/protocol/push/pushNotificationActions';
import { AccountNoticePushDataV1Schema, PluginSessionPushDataV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import type { LiveActivityRemoteUpdateRequestV1 } from '@happier-dev/protocol';
import { configuration } from '@/configuration'
import { fetchSessionById, type RawSessionRecord } from '@/session/transport/http/sessionsHttp'
import { readAccountSessionDeliveryMutedScopes } from './sessionDeliveryMuteTransport';
import { hasAccountDeliveryPresenceBinding, readAccountDeliveryPresence } from '@/notifications/activity/accountDeliveryPresence';
import { readHeldAccountDeliveryMutes, readHeldSessionNotificationContext } from '@/notifications/activity/heldSessionNotificationFacts';
import { fetchServerFeaturesSnapshot, readServerIdentityIdFromFeaturesSnapshot } from '@/features/serverFeaturesClient';
import {
    DEFAULT_LIVE_ACTIVITY_REMOTE_UPDATE_CAPABILITY_DIAGNOSTICS,
    resolveLiveActivityRemoteUpdateMode,
} from '@happier-dev/protocol/activity/live/remoteUpdateCapabilities';
import { LiveActivityRemoteUpdateResponseV1Schema } from '@happier-dev/protocol/activity/live/remoteUpdates';
import type { LiveActivityRemoteUpdateOptions, LiveActivityRemoteUpdateSettlement } from '@/notifications/activity/liveActivity/sendLiveActivityRemoteUpdate';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { readSessionHostHomeFeatures } from '@/features/sessionHostHomeFeatures';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { NotificationQuestionAnswerV1Schema } from '@happier-dev/protocol/push/notificationQuestionActions';

export interface PushToken {
    id: string
    token: string
    clientServerUrl?: string | null
    createdAt: number
    updatedAt: number
}

export type PushNotificationDeliveryOptions = Readonly<{
    sound?: ExpoPushMessage['sound']
    priority?: ExpoPushMessage['priority']
    androidSoundId?: string | null
    suppressIfComputerFocused?: boolean
    /** Lets fan-out continue while the caller retains responsibility for the final outcome. */
    onPushSettlementPending?: (settlement: Promise<boolean>) => void
    /** Activity facts the content protection needs; see `protectPushContent`. */
    protection?: Readonly<{
        topic?: string
        previewBehavior?: AttentionPreviewBehavior
        encryptedContentOnly: boolean
    }>
}>

type PushSubmission = Readonly<{
    messages: ExpoPushMessage[]
    tickets: ExpoPushTicket[]
    receiptIds: string[]
    startedAtMs: number
}>

const EXPO_SEND_RETRY_WINDOW_MS = 300_000
// The connected Account observer replaces this identity on invalidation or reconnect.
const pushRegistrationsByPresence = new WeakMap<NonNullable<ReturnType<typeof readAccountDeliveryPresence>>, {
    registrations?: PushToken[]
}>()

type PushSendResult = Readonly<{
    acceptedCount: number
    failedCount: number
    invalidTokens: ReadonlyArray<string>
    invalidCredentials: boolean
}>

function isExpoMessageTooBig(result: unknown): boolean {
    return getExpoErrorCode(result) === 'MessageTooBig'
}

function normalizeClientServerUrl(raw: unknown): string | null {
    const value = typeof raw === 'string' ? raw.trim() : ''
    if (!value) return null
    try {
        const parsed = new URL(value)
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
        parsed.search = ''
        parsed.hash = ''
        return parsed.toString().replace(/\/+$/, '')
    } catch {
        return null
    }
}

type PushRequestKind = 'permission' | 'user_action'

function resolvePushRequestKindFromPushData(data: Record<string, unknown> | undefined): PushRequestKind | null {
    const kind = typeof data?.kind === 'string' ? data.kind.trim() : ''
    if (kind === 'permission' || kind === 'user_action') return kind

    const type = typeof data?.type === 'string' ? data.type.trim() : ''
    if (type === 'permission_request') return 'permission'
    if (type === 'user_action_request') return 'user_action'
    return null
}

function resolveCategoryIdFromPushData(data: Record<string, unknown> | undefined): string | undefined {
    if (data?.topic === 'account_notice' || data?.topic === 'plugin_session') {
        const parsed = data.topic === 'account_notice' ? AccountNoticePushDataV1Schema.safeParse(data) : PluginSessionPushDataV1Schema.safeParse(data);
        const category = parsed.success ? parsed.data.pluginNotification : undefined;
        return category ? buildPluginNotificationCategoryId(category.pluginId, category.categoryId) : undefined;
    }
    if (data?.topic === 'guard_stop_warning') return PUSH_NOTIFICATION_CATEGORY_IDS.guardStopWarningV1
    const kind = resolvePushRequestKindFromPushData(data)
    if (kind === 'permission') return PUSH_NOTIFICATION_CATEGORY_IDS.permissionRequestV1
    if (kind === 'user_action') {
        const question = NotificationQuestionAnswerV1Schema.safeParse(data?.questionAnswerV1);
        if (question.success) {
            if (question.data.kind === 'text') return PUSH_NOTIFICATION_CATEGORY_IDS.questionTextV1;
            return [PUSH_NOTIFICATION_CATEGORY_IDS.questionChoices1V1, PUSH_NOTIFICATION_CATEGORY_IDS.questionChoices2V1,
                PUSH_NOTIFICATION_CATEGORY_IDS.questionChoices3V1][question.data.values.length - 1];
        }
        return PUSH_NOTIFICATION_CATEGORY_IDS.userActionRequestV1;
    }
    return undefined
}

function resolveAndroidChannelIdFromPushData(
    data: Record<string, unknown> | undefined,
    options?: PushNotificationDeliveryOptions,
): string | undefined {
    const kind = resolvePushRequestKindFromPushData(data)
    if (kind === 'permission') {
        return resolvePushNotificationAndroidChannelId({
            kind: 'permission',
            soundId: options && Object.prototype.hasOwnProperty.call(options, 'androidSoundId')
                ? options.androidSoundId
                : undefined,
        })
    }
    if (kind === 'user_action') {
        return resolvePushNotificationAndroidChannelId({
            kind: 'user_action',
            soundId: options && Object.prototype.hasOwnProperty.call(options, 'androidSoundId')
                ? options.androidSoundId
                : undefined,
        })
    }
    if (options && Object.prototype.hasOwnProperty.call(options, 'androidSoundId')) {
        return resolvePushNotificationAndroidChannelId({
            kind: 'ready',
            soundId: options.androidSoundId,
        })
    }
    return undefined
}

function sanitizeNotificationSubtitle(raw: string): string {
    const value = String(raw ?? '').trim()
    if (!value) return ''
    // Avoid newlines/control chars in lock screen notifications.
    const collapsed = value
        .replace(/[\u0000-\u001F\u007F]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    if (!collapsed) return ''
    return collapsed
}

/** Category and subtitle the client derives from a message's data. */
export function resolvePushPresentationFacts(data: Readonly<Record<string, unknown>>): { categoryId?: string; subtitle?: string } {
    const categoryId = resolveCategoryIdFromPushData(data)
    const subtitle = resolveIosSubtitleFromPushData(data)
    return { ...(categoryId ? { categoryId } : {}), ...(subtitle ? { subtitle } : {}) }
}

function resolveIosSubtitleFromPushData(data: Record<string, unknown> | undefined): string | undefined {
    const categoryId = resolveCategoryIdFromPushData(data)
    if (!categoryId) return undefined
    const tool = typeof data?.tool === 'string' ? sanitizeNotificationSubtitle(data.tool) : ''
    return tool ? tool : undefined
}

// The Expo SDK (with node-fetch, whatwg-url and tr46) is only needed to send. Every daemon and
// Session host constructs a push client, so the SDK loads with the first send, once per process.
let expoSdk: Promise<typeof import('expo-server-sdk')> | undefined
function loadExpoSdk(): Promise<typeof import('expo-server-sdk')> {
    expoSdk ??= import('expo-server-sdk').catch((error: unknown) => { expoSdk = undefined; throw error })
    return expoSdk
}

export class PushNotificationClient {
    private readonly environment = sessionProcessEnvironment()
    private readonly token: string
    private readonly contentKeys: PushContentKeys
    private readonly baseUrl: string
    private readonly notificationServerUrl: string
    readonly serverId: string
    private expo: Expo | undefined
    private pushTokenFetchFailureCooldownUntilMs = 0
    private didLogPushTokenFetchCooldown = false

    constructor(
        token: string,
        contentKeys: PushContentKeys,
        baseUrl?: string,
        serverId: string = configuration.activeServerId,
        notificationServerUrl: string = baseUrl ?? configuration.serverUrl,
        private readonly readHomeFeatures?: () => CliServerFeaturesSnapshot | undefined,
    ) {
        this.token = token
        this.contentKeys = contentKeys
        this.baseUrl = baseUrl ?? resolveServerHttpBaseUrl()
        // Explicit finite targets keep their link fallback. Default Home HTTP
        // may use a process-local carrier that cannot be shared with a device.
        this.notificationServerUrl = notificationServerUrl
        this.serverId = serverId
    }

    async fetchSessionNotificationContext(sessionId: string): Promise<RawSessionRecord | null> {
        // A live Session client holder drops this on every push that can change it.
        return readHeldSessionNotificationContext(this.token, sessionId, () =>
            fetchSessionById({ reason: 'session-notification', token: this.token, serverUrl: this.baseUrl, sessionId, accessProjectionVersion: 1 }))
    }

    readAccountSessionDeliveryMutedScopes(): ReturnType<typeof readAccountSessionDeliveryMutedScopes> {
        const scope = { token: this.token, serverHttpBaseUrl: this.baseUrl };
        const read = () => readAccountSessionDeliveryMutedScopes({ ...scope, accountId: readAccountIdFromToken(this.token) ?? '' });
        // A daemon-bound read already has a push owner. Its withdrawal must reach Home immediately.
        return hasAccountDeliveryPresenceBinding(scope) ? read() : readHeldAccountDeliveryMutes(this.token, read);
    }

    /**
     * Fetch all push tokens for the authenticated user
     */
    async fetchPushTokens(options?: Pick<PushNotificationDeliveryOptions, 'suppressIfComputerFocused'>): Promise<PushToken[]> {
        if (readAccountDeliveryPresence({ token: this.token, serverHttpBaseUrl: this.baseUrl })?.pushTokens === false) return []
        const debugPush = isPushDebugEnabled(this.environment)
        const nowMs = Date.now()
        if (this.pushTokenFetchFailureCooldownUntilMs > nowMs) {
            if (!this.didLogPushTokenFetchCooldown) {
                logger.debug('[PUSH] Skipping push token fetch during failure cooldown', {
                    remainingMs: this.pushTokenFetchFailureCooldownUntilMs - nowMs,
                })
                this.didLogPushTokenFetchCooldown = true
            }
            throw new Error('Push token registration lookup unavailable during failure cooldown')
        }
        try {
            const response = await axios.get<{ tokens: PushToken[] }>(
                `${this.baseUrl}/v1/push-tokens${options?.suppressIfComputerFocused === true ? '?suppressIfComputerFocused=1' : ''}`,
                {
                    headers: {
                        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
                        'Authorization': `Bearer ${this.token}`,
                        'Content-Type': 'application/json'
                    },
                    timeout: readPushFetchTokensTimeoutMs(this.environment),
                }
            )

            this.pushTokenFetchFailureCooldownUntilMs = 0
            this.didLogPushTokenFetchCooldown = false

            if (debugPush) logger.debug(`Fetched ${response.data.tokens.length} push tokens`)
            
            return response.data.tokens
        } catch (error) {
            const cooldownMs = readPushFetchTokensFailureCooldownMs(this.environment)
            this.pushTokenFetchFailureCooldownUntilMs = cooldownMs > 0 ? Date.now() + cooldownMs : 0
            this.didLogPushTokenFetchCooldown = false
            logger.debug('[PUSH] [ERROR] Failed to fetch push tokens:', serializeAxiosErrorForLog(error))
            const errorMessage =
                error instanceof Error
                    ? error.message
                    : typeof (error as { message?: unknown } | null | undefined)?.message === 'string'
                        ? String((error as { message: string }).message)
                        : 'Unknown error'
            throw new Error(`Failed to fetch push tokens: ${errorMessage}`)
        }
    }

    private async readDeliveryRegistrations(options?: PushNotificationDeliveryOptions): Promise<PushToken[]> {
        const presence = readAccountDeliveryPresence({ token: this.token, serverHttpBaseUrl: this.baseUrl })
        if (presence?.pushTokens !== true || options?.suppressIfComputerFocused) return this.fetchPushTokens(options)
        let held = pushRegistrationsByPresence.get(presence)
        if (!held) pushRegistrationsByPresence.set(presence, held = {})
        if (held.registrations) return held.registrations
        // If deletion occurs while this read is pending, it removes this slot.
        return held.registrations = await this.fetchPushTokens(options)
    }

    async deletePushToken(token: string): Promise<void> {
        await axios.delete(
            `${this.baseUrl}/v1/push-tokens/${encodeURIComponent(token)}`,
            {
                headers: {
                    ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
                    'Authorization': `Bearer ${this.token}`,
                },
                timeout: readPushFetchTokensTimeoutMs(),
            }
        )
        const presence = readAccountDeliveryPresence({ token: this.token, serverHttpBaseUrl: this.baseUrl })
        if (presence) pushRegistrationsByPresence.delete(presence)
    }

    async deletePushTokens(tokens: ReadonlyArray<string>): Promise<void> {
        const uniqueTokens = [...new Set(tokens.filter((token): token is string => typeof token === 'string' && token.trim().length > 0))]
        if (uniqueTokens.length === 0) return

        const debugPush = isPushDebugEnabled(this.environment)
        const results = await Promise.allSettled(uniqueTokens.map((token) => this.deletePushToken(token)))
        const failedCount = results.filter(result => result.status === 'rejected').length
        if (failedCount > 0) logger.infoFile('[PUSH] Failed to delete invalid push tokens', { failedCount })
        if (debugPush) logger.debug(`[PUSH] Deleted ${results.filter((result) => result.status === 'fulfilled').length} invalid push token(s)`)
    }

    async sendPushNotifications(messages: ExpoPushMessage[]): Promise<PushSendResult> {
        return (await this.submitPushNotifications(messages)).settlement
    }

    private async submitPushNotifications(messages: ExpoPushMessage[]): Promise<{
        settlement: Promise<PushSendResult>
        settlesAfterSubmission: boolean
    }> {
        const debugPush = isPushDebugEnabled(this.environment)
        if (debugPush) logger.debug(`Sending ${messages.length} push notifications`)
        const targetCount = messages.reduce((count, message) => count + (Array.isArray(message.to) ? message.to.length : 1), 0)

        const { Expo } = await loadExpoSdk()
        const expo = this.expo ??= new Expo()
        // Filter out invalid push tokens
        const validMessages = messages.filter(message => {
            if (Array.isArray(message.to)) {
                return message.to.every(token => Expo.isExpoPushToken(token))
            }
            return Expo.isExpoPushToken(message.to)
        })

        if (validMessages.length === 0) {
            if (debugPush) logger.debug('No valid Expo push tokens found')
            if (targetCount > 0) logger.infoFile('[PUSH] Push service did not confirm acceptance for every recipient', { acceptedCount: 0, failedCount: targetCount })
            return { settlement: Promise.resolve({ acceptedCount: 0, failedCount: targetCount, invalidTokens: [], invalidCredentials: false }),
                settlesAfterSubmission: false }
        }

        // Create chunks to respect Expo's rate limits
        const boundedMessages: ExpoPushMessage[] = []
        let payloadError: unknown
        for (const message of validMessages) {
            try {
                boundedMessages.push(boundExpoPushMessage(message))
            } catch (error) {
                logger.infoFile('[PUSH] Notification exceeds outbound payload budget; routing data was preserved')
                payloadError = error
            }
        }
        if (boundedMessages.length === 0) throw payloadError
        const chunks = expo.chunkPushNotifications(boundedMessages)

        const submissions: PushSubmission[] = []
        for (const chunk of chunks) {
            try {
                submissions.push(await this.submitChunk(expo, chunk, Date.now()))
            } catch {
                // An ambiguous submission can have reached Expo. Replaying here
                // could duplicate delivery and block the remaining channels.
                logger.infoFile('[PUSH] Expo push submission failed; service acceptance was not confirmed')
            }
        }

        return {
            settlesAfterSubmission: submissions.some(submission => submission.receiptIds.length > 0 || this.retryablePushMessages(submission).length > 0),
            settlement: this.settlePushNotifications(expo, submissions, targetCount),
        }
    }

    private async submitChunk(expo: Expo, messages: ExpoPushMessage[], startedAtMs: number): Promise<PushSubmission> {
        const tickets = await expo.sendPushNotificationsAsync(messages)
        const receiptIds = tickets.flatMap(ticket => ticket.status === 'ok' && ticket.id ? [ticket.id] : [])
        return { messages, tickets, receiptIds, startedAtMs }
    }

    private retryablePushMessages({ tickets, messages }: PushSubmission): ExpoPushMessage[] {
        if (tickets.some(ticket => ticket.status === 'ok')) return []
        let offset = 0
        return messages.flatMap(message => {
            const targets = Array.isArray(message.to) ? message.to : [message.to]
            const retryable = targets.filter((_, index) => getExpoErrorCode(tickets[offset + index]) === 'MessageRateExceeded')
            offset += targets.length
            return retryable.length === 0 ? [] : [{ ...message, to: Array.isArray(message.to) ? retryable : retryable[0]! }]
        })
    }

    private async retryRejectedChunk(expo: Expo, submission: PushSubmission): Promise<PushSubmission[]> {
        const history = [submission]
        let current = submission
        let attempt = 0
        while (true) {
            const retryable = this.retryablePushMessages(current)
            const remainingMs = EXPO_SEND_RETRY_WINDOW_MS - (Date.now() - submission.startedAtMs)
            if (retryable.length === 0 || remainingMs <= 0) return history
            const delayMs = Math.min(1_000 * 2 ** ++attempt, 30_000)
            if (delayMs >= remainingMs) {
                logger.infoFile('[PUSH] Expo push retry window exhausted', { attempt: attempt - 1 })
                return history
            }
            logger.infoFile('[PUSH] Retrying Expo rate-limited push recipients', { attempt, recipientGroups: retryable.length })
            await new Promise<void>(resolve => setTimeout(resolve, delayMs))
            if (Date.now() - submission.startedAtMs >= EXPO_SEND_RETRY_WINDOW_MS) {
                logger.infoFile('[PUSH] Expo push retry window exhausted', { attempt: attempt - 1 })
                return history
            }
            try {
                current = await this.submitChunk(expo, retryable, submission.startedAtMs)
                history.push(current)
            } catch {
                logger.infoFile('[PUSH] Expo push retry failed; service acceptance was not confirmed')
                return history
            }
        }
    }

    private async settlePushNotifications(
        expo: Expo,
        submissions: readonly PushSubmission[],
        targetCount: number,
    ): Promise<PushSendResult> {
        const settle = async ({ messages, tickets, receiptIds }: PushSubmission) => {
            let receipts: Record<string, ExpoPushReceipt> | undefined
            if (receiptIds.length > 0) {
                try {
                    receipts = await expo.getPushNotificationReceiptsAsync(receiptIds)
                } catch {
                    logger.infoFile('[PUSH] Expo push receipt lookup failed', { receiptCount: receiptIds.length })
                }
            }

            const results = tickets.map(ticket => ticket.status === 'ok' ? receipts?.[ticket.id] ?? ticket : ticket)
            const oversizedCount = results.filter(isExpoMessageTooBig).length
            if (oversizedCount > 0) logger.infoFile('[PUSH] Expo rejected oversized notification payload', { count: oversizedCount })
            const invalidCredentialCount = results.filter(result => getExpoErrorCode(result) === 'InvalidCredentials').length
            if (invalidCredentialCount > 0) logger.infoFile('[PUSH] Expo rejected push notification credentials', {
                error: 'InvalidCredentials',
                count: invalidCredentialCount,
            })
            const errors = tickets.filter((ticket): ticket is ExpoPushErrorTicket => ticket.status === 'error')
            if (errors.length > 0) {
                logger.debug('[PUSH] Some notifications failed:', summarizeExpoPushTicketErrorsForLog(errors))
            }
            return {
                acceptedCount: results.filter(result => result.status === 'ok').length,
                invalidTokens: collectExpoPushTokensMarkedUnregistered({ messages, tickets, receipts }),
                invalidCredentials: invalidCredentialCount > 0,
            }
        }
        const outcomes = (await Promise.all(submissions.map(async submission => {
            const attempts = await this.retryRejectedChunk(expo, submission)
            return Promise.all(attempts.map(settle))
        }))).flat()

        const acceptedCount = outcomes.reduce((count, outcome) => count + outcome.acceptedCount, 0)
        const failedCount = targetCount - acceptedCount
        if (failedCount > 0) logger.infoFile('[PUSH] Push service did not confirm acceptance for every recipient', { acceptedCount, failedCount })
        return {
            acceptedCount,
            failedCount,
            invalidTokens: [...new Set(outcomes.flatMap(outcome => [...outcome.invalidTokens]))],
            invalidCredentials: outcomes.some(outcome => outcome.invalidCredentials),
        }
    }

    /**
     * Send a push notification to all registered devices for the user
     * @param title - Notification title
     * @param body - Notification body
     * @param data - Additional data to send with the notification
     */
    async sendToAllDevicesAsync(
        title: string,
        body: string,
        data?: Record<string, unknown>,
        options?: PushNotificationDeliveryOptions,
    ): Promise<boolean> {
        const debugPush = isPushDebugEnabled(this.environment)
        if (debugPush) {
            logger.debug('[PUSH] sendToAllDevicesAsync called', {
                titleLength: title.length,
                bodyLength: body.length,
                hasData: typeof data !== 'undefined',
            })
        }

        try {
            // Fetch all push tokens
            if (debugPush) logger.debug('[PUSH] Fetching push tokens...')
            const tokens = await this.readDeliveryRegistrations(options)
            if (debugPush) logger.debug(`[PUSH] Fetched ${tokens.length} push tokens`)

            if (tokens.length === 0) {
                if (debugPush) logger.debug('No push tokens found for user')
                return false
            }

            const accountId = readAccountIdFromToken(this.token)
            const { accountId: _untrustedAccountId, ...callerData } = data ?? {}
            const { homeServerIdentityId: _untrustedHome, registrationId: _untrustedRegistration,
                ...protectedCallerData } = callerData
            const snapshot = accountId
                ? await fetchServerFeaturesSnapshot({ serverUrl: this.baseUrl, token: this.token })
                : null
            const homeServerIdentityId = snapshot?.status === 'ready' && snapshot.provenance === 'authenticated'
                ? readServerIdentityIdFromFeaturesSnapshot(snapshot)
                : null
            const originalPresentation = resolvePushPresentationFacts(data ?? {})

            const messages: ExpoPushMessage[] = await Promise.all(tokens.map(async (token, index) => {
                if (debugPush) logger.debug(`[PUSH] Creating message ${index + 1} for token`)
                const baseUrl = normalizeClientServerUrl(token.clientServerUrl) ?? this.notificationServerUrl
                const fields = protectedCallerData
                const scopedData = accountId ? { ...fields, accountId } : fields
                const pushData = withServerUrlInPushData({
                    baseUrl,
                    data: homeServerIdentityId && token.id
                        ? { ...scopedData, homeServerIdentityId, registrationId: token.id }
                        : scopedData,
                })
                const shown = await protectPushContent({
                    title, body, data: pushData,
                    topic: options?.protection?.topic,
                    previewBehavior: options?.protection?.previewBehavior,
                    encryptedContentOnly: options?.protection?.encryptedContentOnly === true,
                    keys: this.contentKeys,
                    originalPresentation,
                    presentationFacts: resolvePushPresentationFacts,
                })
                const presentationData = shown.presentation ? shown.data : data;
                const categoryId = shown.presentation?.categoryId ?? resolveCategoryIdFromPushData(presentationData);
                const channelId = resolveAndroidChannelIdFromPushData(presentationData, options);
                const subtitle = shown.presentation?.subtitle === null ? undefined : resolveIosSubtitleFromPushData(presentationData);
                const message: ExpoPushMessage = {
                    to: token.token,
                    title: shown.title,
                    body: shown.body,
                    data: shown.data,
                    priority: options?.priority ?? 'high',
                    categoryId,
                    channelId,
                    subtitle,
                    ...(shown.presentation?.mutableContent ? { mutableContent: true } : {}),
                }
                const sound = options && Object.prototype.hasOwnProperty.call(options, 'sound')
                    ? options.sound
                    : 'default'
                if (sound !== null) {
                    message.sound = sound
                }
                return message
            }))

            // Send notifications
            if (debugPush) logger.debug(`[PUSH] Sending ${messages.length} push notifications...`)
            const { settlement, settlesAfterSubmission } = await this.submitPushNotifications(messages)
            const delivery = settlement.then(async sendResult => {
                await this.deletePushTokens(sendResult.invalidTokens)
                if (sendResult.invalidCredentials && sendResult.acceptedCount === 0) {
                    throw new Error('Expo push failed: InvalidCredentials. Check the app\'s FCM V1 or APNs credentials in Expo.')
                }
                return sendResult.acceptedCount > 0
            })
            if (settlesAfterSubmission && options?.onPushSettlementPending) {
                options.onPushSettlementPending(delivery)
                // The caller records the channel outcome from the receipt settlement.
                return true
            }
            return await delivery
        } catch (error) {
            logger.debug('[PUSH] Error sending to all devices:', serializeAxiosErrorForLog(error))
            throw error
        }
    }

    sendToAllDevices(
        title: string,
        body: string,
        data?: Record<string, any>,
        options?: PushNotificationDeliveryOptions,
    ): void {
        void this.sendToAllDevicesAsync(title, body, data, options).catch(() => {});
    }

    async sendLiveActivityRemoteUpdateAsync(
        request: LiveActivityRemoteUpdateRequestV1,
        options?: LiveActivityRemoteUpdateOptions,
    ): Promise<LiveActivityRemoteUpdateSettlement> {
        const observation = readSessionHostHomeFeatures(this.baseUrl) ?? this.readHomeFeatures?.();
        const { mode } = resolveLiveActivityRemoteUpdateMode({
            preferredMode: request.transportMode,
            diagnostics: observation?.status === 'ready'
                ? observation.features.capabilities.liveActivities.remoteUpdates
                : DEFAULT_LIVE_ACTIVITY_REMOTE_UPDATE_CAPABILITY_DIAGNOSTICS,
            allowFallback: options?.allowBackgroundWakeFallback === true,
            encryptedContentOnly: options?.encryptedContentOnly,
        });
        if (mode === 'local_only' || mode === 'disabled') return { errorCode: 'not_accepted', retryable: false };

        try {
            const shown = await protectLiveActivityRequest({
                request: { ...request, transportMode: mode },
                encryptedContentOnly: options?.encryptedContentOnly === true,
                keys: this.contentKeys,
            });
            const response = await axios.post<unknown>(
                `${this.baseUrl}/v1/live-activity-remote-updates`,
                shown,
                {
                    headers: {
                        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
                        'Authorization': `Bearer ${this.token}`,
                        'Content-Type': 'application/json',
                    },
                    timeout: readPushFetchTokensTimeoutMs(),
                },
            )
            if (response.status < 200 || response.status >= 300) {
                throw new Error(`Server returned status ${response.status}`)
            }
            const { deliveries } = LiveActivityRemoteUpdateResponseV1Schema.parse(response.data);
            if (deliveries.some(({ status }) => status === 'sent' || status === 'sent_best_effort' || status === 'coalesced')) return true;

            const canRetry = (result: typeof deliveries[number]) => result.classification?.action === 'transient_retry'
                || result.status === 'throttled' || result.reason === 'expo_background_wake_transport_error';
            const failure = deliveries.find(canRetry) ?? deliveries[0];
            return failure
                ? { errorCode: failure.code ?? failure.classification?.reason ?? failure.reason ?? 'not_accepted', retryable: canRetry(failure) }
                : { errorCode: 'not_accepted', retryable: false };
        } catch (error) {
            logger.debug('[PUSH] Failed to send Live Activity remote update:', serializeAxiosErrorForLog(error))
            throw error
        }
    }
}
