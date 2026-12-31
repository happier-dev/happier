import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildActivityNotificationContent } from '../../../../cli/src/notifications/activity/buildActivityNotificationContent';

import { isUnsafeNotificationServerUrl, parseNotificationTap } from './notificationRouting';
import { buildGuardStopWarningPushDataV1, machineVitalsNotificationIdV1, MachineVitalsNotificationV1Schema, MachineVitalsPushRoutingDataV1Schema } from '@happier-dev/protocol/activity/webhookPayload';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { PUSH_NOTIFICATION_ACTION_IDS } from '@happier-dev/protocol/push/pushNotificationActions';
import {
    ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1,
    sealEncryptedPushContentV1,
    splitPushDataForEncryptionV1,
} from '@happier-dev/protocol/push/encryptedPushContentV1';

const serverProfiles = await import('@/sync/domains/server/serverProfiles');

const DEFAULT_ACTION_IDENTIFIER = 'expo.modules.notifications.actions.DEFAULT';

function tapResponse(data: unknown) {
    return {
        actionIdentifier: DEFAULT_ACTION_IDENTIFIER,
        notification: { request: { identifier: 'notif-1', content: { data } } },
    };
}

function remoteAlert(overrides: Record<string, unknown> = {}) {
    return {
        type: 'activity_alert',
        v: 1,
        serverId: 'srv_acme',
        sessionId: 'session-1',
        accountId: 'account-1',
        event: { type: 'ready', messageSeq: 3 },
        previewBehavior: 'status_only',
        ...overrides,
    };
}

async function clearProfiles(): Promise<void> {
    for (const profile of serverProfiles.listServerProfiles()) {
        await serverProfiles.removeServerProfile(profile.id);
    }
}

describe('activity remote alert taps', () => {
    beforeEach(clearProfiles);
    afterEach(clearProfiles);

    it('opens the notified View for the saved Home and Account on a phone tap', async () => {
        const home = await serverProfiles.upsertServerProfile({ serverUrl: 'https://view-home.example.test', name: 'Views' });
        const active = await serverProfiles.upsertServerProfile({ serverUrl: 'https://active-home.example.test', name: 'Active' });
        await serverProfiles.setServerProfileIdentityForUrl(home.serverUrl, 'srv_views');
        await serverProfiles.setActiveServerId(active.id, { scope: 'device' });
        const data = { topic: 'notify_me', homeServerIdentityId: 'srv_views', serverUrl: home.serverUrl, accountId: 'view-owner',
            dataView: { artifactId: 'saved-chart', revision: 3 } };
        expect(parseNotificationTap({ response: tapResponse(data), defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER })?.command)
            .toMatchObject({ kind: 'openNotice', serverId: home.id, serverUrl: home.serverUrl, accountId: 'view-owner',
                route: `/plugins/happier.analytics-views/saved-view-detail/saved-chart?serverId=${encodeURIComponent(home.id)}` });
    });

    it('opens the number check when a phone alert has no crossing', async () => {
        const home = await serverProfiles.upsertServerProfile({ serverUrl: 'https://check-home.example.test', name: 'Check Home' });
        const { data } = buildActivityNotificationContent({
            topic: 'notify_me', message: 'A new reading', open: { kind: 'data_view', artifactId: 'chart', revision: 1 },
            numberCheck: { automationId: 'automation-one', triggerId: AutomationTriggerIdSchema.parse('trigger-one') },
        }, { readyIncludeMessageText: false });
        expect(parseNotificationTap({
            response: tapResponse({ ...data, serverId: home.id, accountId: 'owner' }),
            defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER,
        })?.command).toMatchObject({
            kind: 'openNotice', serverId: home.id, accountId: 'owner',
            route: `/monitoring/check?automation=automation-one&trigger=trigger-one&serverId=${encodeURIComponent(home.id)}`,
        });
    });

    it('retains an external plugin button binding without creating a permission response', async () => {
        const home = await serverProfiles.upsertServerProfile({ serverUrl: 'https://plugin.example.test', name: 'Plugin Home' });
        const pluginNotification = { pluginId: 'acme.tasks', categoryId: 'review', occurrenceId: 'current', clientRequestId: 'send-one' };
        const response = { ...tapResponse({ v: 1, topic: 'plugin_session', serverId: home.id, serverUrl: home.serverUrl,
            accountId: 'owner', sessionId: 'session-one', pluginNotification }),
            actionIdentifier: 'happier.pluginNotification.v1/acme.tasks/review/Show%20%2F%20review' };
        expect(parseNotificationTap({ response, defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER })?.command)
            .toMatchObject({ kind: 'openNotice', accountId: 'owner',
                pluginNotificationPress: { notification: pluginNotification, buttonId: 'Show / review' } });
        expect(parseNotificationTap({ response: { ...response, actionIdentifier: 'happier.pluginNotification.v1/foreign/review/Show' },
            defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER })?.command.kind).toBe('ignore');
        const encoded = { ...pluginNotification, pluginId: 'acme.task-tools', categoryId: 'ready-to-review' };
        expect(parseNotificationTap({ defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER, response: {
            ...tapResponse({ v: 1, topic: 'plugin_session', serverId: home.id, serverUrl: home.serverUrl,
                accountId: 'owner', sessionId: 'session-one', pluginNotification: encoded }),
            actionIdentifier: 'happier.pluginNotification.v1/acme.task%2Dtools/ready%2Dto%2Dreview/Show%20%2F%20review',
        } })?.command).toMatchObject({ kind: 'openNotice', pluginNotificationPress: { notification: encoded, buttonId: 'Show / review' } });
    });

    it('opens a sign-out push on the corresponding Inbox notice and its exact saved Home', async () => {
        const home = await serverProfiles.upsertServerProfile({ serverUrl: 'https://account.example.test', name: 'Account Home' });
        const data = { v: 1, topic: 'account_notice', serverId: home.id, serverUrl: home.serverUrl, accountId: 'owner',
            artifactId: 'device-notice', source: { kind: 'host', topic: 'account_sign_in' } };
        const defaultTap = parseNotificationTap({ response: tapResponse(data), defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER });
        expect(defaultTap?.command).toMatchObject({ kind: 'openNotice', serverId: home.id, accountId: 'owner' });
        const actionIdentifier = PUSH_NOTIFICATION_ACTION_IDS.accountSignInSignOutV1;
        const parseSignOut = (payload: unknown) => parseNotificationTap({
            response: { ...tapResponse(payload), actionIdentifier }, defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER,
        })?.command;
        expect(parseSignOut(data)).toEqual(defaultTap?.command);
        expect(parseSignOut({ ...data, source: { kind: 'host', topic: 'usage' } })).toMatchObject({ kind: 'ignore' });
    });

    it('opens an external plugin notice on its exact saved Home without becoming a permission response', async () => {
        const home = await serverProfiles.upsertServerProfile({ serverUrl: 'https://plugin.example.test', name: 'Plugin Home' });
        const data = { v: 1, topic: 'account_notice', serverId: home.id, serverUrl: home.serverUrl, accountId: 'owner',
            artifactId: 'notice-one', source: { kind: 'plugin', pluginId: 'acme.tasks', itemId: 'deployment/one' },
            page: { pageId: 'deployment-review', subPath: 'repo/one' } };
        const parsed = parseNotificationTap({ response: tapResponse(data), defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER });
        expect(parsed?.command).toMatchObject({ kind: 'openNotice', serverId: home.id, serverUrl: home.serverUrl,
            accountId: 'owner', route: '/plugins/acme.tasks/deployment-review/repo/one' });
        for (const actionIdentifier of [PUSH_NOTIFICATION_ACTION_IDS.permissionAllowV1, PUSH_NOTIFICATION_ACTION_IDS.permissionDenyV1]) {
            expect(parseNotificationTap({ response: { ...tapResponse(data), actionIdentifier },
                defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER })?.command).toMatchObject({ kind: 'ignore' });
        }
        for (const extra of [{ sessionId: 'forged', requestId: 'forged' }, { page: { ...data.page, subPath: '../elsewhere' } }]) {
            expect(parseNotificationTap({ response: tapResponse({ ...data, ...extra }),
                defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER })?.command).toMatchObject({ kind: 'ignore' });
        }
        expect(parseNotificationTap({ response: tapResponse({ ...data, serverId: 'unknown', serverUrl: 'https://unknown.example.test' }),
            defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER })?.command).toMatchObject({ kind: 'ignore', reason: 'unknown_server' });
        const session = { v: 1, topic: 'plugin_session', accountId: 'owner', sessionId: 'session-bound', serverId: home.id, serverUrl: home.serverUrl };
        expect(parseNotificationTap({ response: tapResponse(session), defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER })?.command)
            .toMatchObject({ kind: 'openNotice', accountId: 'owner', serverId: home.id,
                route: `/session/session-bound?serverId=${encodeURIComponent(home.id)}` });
    });

    it('preserves request turn custody in an Android native action payload', () => {
        const parsed = parseNotificationTap({
            response: {
                actionIdentifier: PUSH_NOTIFICATION_ACTION_IDS.permissionAllowV1,
                notification: { request: { identifier: 'native-permission', content: {
                    dataString: JSON.stringify({ sessionId: 'session-1', requestId: 'request-1',
                        turnId: 'turn-a', serverUrl: 'https://saved.example.test' }),
                } } },
            },
            defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER,
        });
        expect(parsed?.command).toMatchObject({
            kind: 'executeAction', actionId: 'session.permission.respond',
            payload: { sessionId: 'session-1', requestId: 'request-1', turnId: 'turn-a', decision: 'allow' },
        });
    });

    it('admits exact Guard warning Actions on their saved Home, including standalone terminals', async () => {
        const home = await serverProfiles.upsertServerProfile({ serverUrl: 'https://guard.example.test', name: 'Guard' });
        const other = await serverProfiles.upsertServerProfile({ serverUrl: 'https://other.example.test', name: 'Other' });
        await serverProfiles.setActiveServerId(other.id, { scope: 'device' });
        for (const warning of [
            { topic: 'guard_stop_warning', machineId: 'machine', sessionId: 'session', rule: 'idle_sessions', stopAt: 300_000 },
            { topic: 'guard_stop_warning', machineId: 'machine', terminalId: 'terminal', terminalKey: 'key', rule: 'idle_terminals', stopAt: 300_000 },
        ] as const) {
            const data = { ...buildGuardStopWarningPushDataV1(warning), serverUrl: home.serverUrl };
            for (const [identifier, action] of [[PUSH_NOTIFICATION_ACTION_IDS.guardKeepRunningV1, 'keepRunning'],
                [PUSH_NOTIFICATION_ACTION_IDS.guardStopNowV1, 'stopNow']] as const) {
                const parsed = parseNotificationTap({ response: { ...tapResponse(data), actionIdentifier: identifier },
                    defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER });
                expect(parsed?.command).toMatchObject({ kind: 'executeAction', actionId: data.actions[action].actionId,
                    payload: { ...data.actions[action].input, serverId: home.id }, target: { serverId: home.id } });
            }
            expect(parseNotificationTap({ response: { ...tapResponse({ ...data, serverUrl: 'https://unknown.example.test' }),
                actionIdentifier: PUSH_NOTIFICATION_ACTION_IDS.guardStopNowV1 }, defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER })?.command)
                .toMatchObject({ kind: 'ignore', reason: 'unknown_server' });
            expect(parseNotificationTap({ response: { ...tapResponse({ ...data, notificationId: 'wrong' }),
                actionIdentifier: PUSH_NOTIFICATION_ACTION_IDS.guardStopNowV1 }, defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER })?.command)
                .toMatchObject({ kind: 'ignore', reason: 'malformed' });
        }
    });

    it('routes every protected Account notice, plugin Session and Guard push from its readable fields alone', async () => {
        const home = await serverProfiles.upsertServerProfile({ serverUrl: 'https://protected.example.test', name: 'Protected' });
        const randomBytes = (length: number) => globalThis.crypto.getRandomValues(new Uint8Array(length));
        // What a phone receives when its extension cannot open the content (status-only preview, locked device):
        // the sender's readable fields plus the recipient binding and the sealed field.
        const protect = async (data: Record<string, unknown>) => {
            const { clear, sealed } = splitPushDataForEncryptionV1({ ...data, homeServerIdentityId: 'home-identity', registrationId: 'registration-1' });
            const encrypted = await sealEncryptedPushContentV1({ content: { title: 'Private', body: 'Private', data: sealed },
                routing: clear, key: { kind: 'account_notice', contentRoot: randomBytes(32) }, randomBytes });
            return { ...clear, [ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1]: encrypted };
        };
        const pluginNotification = { pluginId: 'acme.tasks', categoryId: 'review', occurrenceId: 'current', clientRequestId: 'send-one' };
        const pluginButton = 'happier.pluginNotification.v1/acme.tasks/review/Show';
        const taps: Array<readonly [Record<string, unknown>, string]> = [
            [{ v: 1, topic: 'account_notice', serverId: home.id, serverUrl: home.serverUrl, accountId: 'owner',
                artifactId: 'device-notice', source: { kind: 'host', topic: 'account_sign_in' } }, PUSH_NOTIFICATION_ACTION_IDS.accountSignInSignOutV1],
            [{ v: 1, topic: 'account_notice', serverId: home.id, serverUrl: home.serverUrl, accountId: 'owner', artifactId: 'notice-one',
                source: { kind: 'plugin', pluginId: 'acme.tasks', itemId: 'deployment/one' },
                page: { pageId: 'deployment-review', subPath: 'repo/one' }, pluginNotification }, pluginButton],
            [{ v: 1, topic: 'plugin_session', serverId: home.id, serverUrl: home.serverUrl, accountId: 'owner',
                sessionId: 'session-one', pluginNotification }, pluginButton],
            ...[{ topic: 'guard_stop_warning', machineId: 'machine', sessionId: 'session', rule: 'idle_sessions', stopAt: 300_000 } as const,
                { topic: 'guard_stop_warning', machineId: 'machine', terminalId: 'terminal', terminalKey: 'key', rule: 'idle_terminals', stopAt: 300_000 } as const]
                .map(warning => [{ ...buildGuardStopWarningPushDataV1(warning), serverUrl: home.serverUrl }, PUSH_NOTIFICATION_ACTION_IDS.guardStopNowV1] as const),
        ];
        for (const [data, actionIdentifier] of taps) {
            const protectedData = await protect(data);
            for (const identifier of [DEFAULT_ACTION_IDENTIFIER, actionIdentifier]) {
                const parse = (payload: unknown) => parseNotificationTap({ response: { ...tapResponse(payload), actionIdentifier: identifier },
                    defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER })?.command;
                const expected = parse(data);
                expect(expected?.kind).not.toBe('ignore');
                expect(parse(protectedData)).toEqual(expected);
            }
        }
    });

    it('opens the alert Session on its own Home even while another Home is active', async () => {
        const acme = await serverProfiles.upsertServerProfile({ serverUrl: 'https://acme.example.test', name: 'Acme' });
        const personal = await serverProfiles.upsertServerProfile({ serverUrl: 'https://personal.example.test', name: 'Personal' });
        await serverProfiles.setServerProfileIdentityForUrl(acme.serverUrl, 'srv_acme');
        await serverProfiles.setServerProfileIdentityForUrl(personal.serverUrl, 'srv_personal');
        await serverProfiles.setActiveServerId(personal.id, { scope: 'device' });

        const parsed = parseNotificationTap({
            response: tapResponse(remoteAlert()),
            defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER,
        });
        expect(parsed?.command).toMatchObject({
            kind: 'openSession',
            sessionId: 'session-1',
            serverId: acme.id,
            serverUrl: 'https://acme.example.test',
        });
        expect(parsed?.dedupeKey).toBe(`notif-1:${DEFAULT_ACTION_IDENTIFIER}`);
    });

    it('opens a Home question at its occurrence while an older alert opens the Session', async () => {
        const home = await serverProfiles.upsertServerProfile({ serverUrl: 'https://acme.example.test', name: 'Acme' });
        await serverProfiles.setServerProfileIdentityForUrl(home.serverUrl, 'srv_acme');
        const event = { type: 'user_action_request', requestId: 'question', turnId: 'turn' };
        const parse = (data: unknown) => parseNotificationTap({
            response: tapResponse(data), defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER,
        });
        const data = remoteAlert({ v: 2, event: { ...event, requestCreatedAt: 123 } });
        expect(parse(data)).toMatchObject({ accountId: 'account-1', command: {
            kind: 'openSession', sessionId: 'session-1', serverId: home.id,
            questionTarget: { sessionId: 'session-1', requestId: 'question', turnId: 'turn', requestCreatedAt: 123 },
        } });
        const legacy = parse({ ...data, event })?.command;
        expect(legacy).toMatchObject({ kind: 'openSession', sessionId: 'session-1', serverId: home.id });
        expect(legacy).not.toHaveProperty('questionTarget');
        expect(parse({ ...data, serverId: 'unknown' })?.command).toEqual({ kind: 'ignore', reason: 'unknown_server' });
    });

    it.each([
        ['user_action_request', 'AskUserQuestion', { questions: [{ question: 'Continue?' }] }],
        ['permission_request', 'Bash', { command: 'npm publish' }],
    ] as const)('opens the exact machine %s from its clear routing data when preview text is unavailable', async (topic, toolName, toolInput) => {
        const home = await serverProfiles.upsertServerProfile({ serverUrl: 'https://acme.example.test', name: 'Acme' });
        const delivered = buildActivityNotificationContent({
            topic, sessionId: 'session-1', requestId: 'question', turnId: 'turn', toolName, toolInput,
            liveActivityRequest: { sinceMs: 123, turnStartedAtMs: 100 },
        }, { readyIncludeMessageText: false }).data;
        const { clear } = splitPushDataForEncryptionV1({ ...delivered, serverUrl: home.serverUrl, accountId: 'account-1' });
        expect(parseNotificationTap({
            response: tapResponse(clear), defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER,
        })).toMatchObject({ accountId: 'account-1', command: {
            kind: 'openSession', sessionId: 'session-1', serverUrl: home.serverUrl,
            questionTarget: { sessionId: 'session-1', requestId: 'question', turnId: 'turn', requestCreatedAt: 123 },
        } });
    });

    it('opens a current Discussion alert at the exact Discussion on its own Home', async () => {
        const acme = await serverProfiles.upsertServerProfile({ serverUrl: 'https://acme.example.test', name: 'Acme' });
        await serverProfiles.setServerProfileIdentityForUrl(acme.serverUrl, 'srv_acme');
        const parsed = parseNotificationTap({
            response: tapResponse(remoteAlert({
                v: 2,
                event: {
                    type: 'discussion_mention', sequenceDomain: 'discussion',
                    discussionId: 'discussion/a', messageSeq: 1,
                },
            })),
            defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER,
        });
        expect(parsed?.command).toMatchObject({
            kind: 'openSession',
            sessionId: 'session-1',
            serverId: acme.id,
            route: `/session/session-1/discussions/discussion%2Fa?serverId=${encodeURIComponent(acme.id)}&sourceSurface=collaboration`,
        });
    });

    it('ignores an alert whose Home this device cannot name rather than routing it anywhere', async () => {
        const personal = await serverProfiles.upsertServerProfile({ serverUrl: 'https://personal.example.test', name: 'Personal' });
        await serverProfiles.setServerProfileIdentityForUrl(personal.serverUrl, 'srv_personal');
        await serverProfiles.setActiveServerId(personal.id, { scope: 'device' });

        expect(parseNotificationTap({
            response: tapResponse(remoteAlert()),
            defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER,
        })?.command).toEqual({ kind: 'ignore', reason: 'unknown_server' });
    });

    it('leaves the existing rich owner push payload on its released path', async () => {
        const acme = await serverProfiles.upsertServerProfile({ serverUrl: 'https://acme.example.test', name: 'Acme' });
        await serverProfiles.setActiveServerId(acme.id, { scope: 'device' });
        expect(parseNotificationTap({
            response: tapResponse({ sessionId: 'session-9', serverId: acme.id, serverUrl: acme.serverUrl }),
            defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER,
        })?.command).toMatchObject({ kind: 'openSession', sessionId: 'session-9', serverId: acme.id });
    });

    it('routes a private machine offline alert to its saved Home overview and never the active Home', async () => {
        const acme = await serverProfiles.upsertServerProfile({ serverUrl: 'https://acme.example.test', name: 'Acme' });
        const personal = await serverProfiles.upsertServerProfile({ serverUrl: 'https://personal.example.test', name: 'Personal' });
        await serverProfiles.setServerProfileIdentityForUrl(acme.serverUrl, 'srv_acme');
        await serverProfiles.setServerProfileIdentityForUrl(personal.serverUrl, 'srv_personal');
        await serverProfiles.setActiveServerId(personal.id, { scope: 'device' });
        const data = { type: 'machine_alert', v: 1, serverId: 'srv_acme', accountId: 'account-1', machineId: 'machine/a', phase: 'offline', previewBehavior: 'status_only' };
        expect(parseNotificationTap({ response: tapResponse(data), defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER })?.command)
            .toMatchObject({ kind: 'openMachine', machineId: 'machine/a', serverId: acme.id, serverUrl: acme.serverUrl,
                route: `/machines/machine%2Fa?serverId=${encodeURIComponent(acme.id)}&tab=overview` });
        expect(parseNotificationTap({ response: tapResponse({ ...data, serverId: 'unknown' }), defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER })?.command)
            .toEqual({ kind: 'ignore', reason: 'unknown_server' });
    });
});

describe('a failing check of a Home', () => {
    it('opens the check on the Home and Account that run it, never on the focused Home', async () => {
        const shop = await serverProfiles.upsertServerProfile({ serverUrl: 'https://shop.example.test', name: 'Shop' });
        const other = await serverProfiles.upsertServerProfile({ serverUrl: 'https://other-home.example.test', name: 'Other' });
        await serverProfiles.setServerProfileIdentityForUrl(shop.serverUrl, 'srv_shop');
        await serverProfiles.setActiveServerId(other.id, { scope: 'device' });
        const data = { v: 1, topic: 'home_check', serverId: 'srv_shop', accountId: 'account-1', automationId: 'automation/a', triggerId: 'trigger-1' };
        const tap = (change: object) => parseNotificationTap({ response: tapResponse({ ...data, ...change }), defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER })?.command;
        expect(tap({})).toEqual({ kind: 'openNotice', serverId: shop.id, serverUrl: shop.serverUrl, accountId: 'account-1',
            route: '/projects/deployments/check?automation=automation%2Fa&trigger=trigger-1' });
        expect(tap({ serverId: 'srv_unknown' })).toEqual({ kind: 'ignore', reason: 'unknown_server' });
        expect(tap({ triggerId: undefined })).toEqual({ kind: 'ignore', reason: 'malformed' });
    });
});

describe('a connected account that needs a new sign-in', () => {
    const data = { topic: 'connected_service_credential_health', serviceId: 'happier.scm.forge.github/github-account', profileId: 'work',
        status: 'reconnect_required', serverUrl: 'https://shop.example.test', accountId: 'account-1' };
    const tap = (payload: object) => parseNotificationTap({ response: tapResponse(payload), defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER })?.command;

    it('opens that account on its own Home when no Session uses it, also from encrypted content', async () => {
        const shop = await serverProfiles.upsertServerProfile({ serverUrl: data.serverUrl, name: 'Shop' });
        const other = await serverProfiles.upsertServerProfile({ serverUrl: 'https://other-home.example.test', name: 'Other' });
        await serverProfiles.setActiveServerId(other.id, { scope: 'device' });
        const page = { kind: 'openNotice', serverId: shop.id, serverUrl: shop.serverUrl, accountId: 'account-1',
            route: '/(app)/settings/connected-services/account?pluginId=happier.scm.forge.github&localId=github-account&accountId=work' };
        expect(tap(data)).toEqual(page);
        const { clear, sealed } = splitPushDataForEncryptionV1({ ...data, profileLabel: 'Work', providerErrorCode: 'invalid_grant' });
        expect(tap(clear)).toEqual(page);
        expect(Object.keys(sealed)).toEqual(expect.arrayContaining(['profileLabel', 'providerErrorCode']));
        expect(tap({ ...data, serverUrl: 'https://unknown.example.test' })).toEqual({ kind: 'ignore', reason: 'unknown_server' });
    });

    it('opens the Session that uses it, also from an older sender that encrypted the account', async () => {
        await serverProfiles.upsertServerProfile({ serverUrl: data.serverUrl, name: 'Shop' });
        expect(tap({ ...data, sessionId: 'session-1' })).toMatchObject({ kind: 'openSession', sessionId: 'session-1' });
        expect(tap({ topic: data.topic, sessionId: 'session-1', serverUrl: data.serverUrl, accountId: 'account-1' }))
            .toMatchObject({ kind: 'openSession', sessionId: 'session-1' });
    });
});

describe('notification server URL safety', () => {
    it('rejects every loopback form that another device cannot reach', () => {
        expect(isUnsafeNotificationServerUrl('http://127.0.0.2:3005')).toBe(true);
        expect(isUnsafeNotificationServerUrl('http://relay.localhost:3005')).toBe(true);
        expect(isUnsafeNotificationServerUrl('https://machine.tailnet.ts.net')).toBe(false);
    });
});

describe('Workflow review notification taps', () => {
    beforeEach(clearProfiles);
    afterEach(clearProfiles);

    it('reopens the delivered attempt on its saved Home and Account from another active Home', async () => {
        const home = await serverProfiles.upsertServerProfile({ serverUrl: 'https://work.example.test', name: 'Work' });
        const other = await serverProfiles.upsertServerProfile({ serverUrl: 'https://other.example.test', name: 'Other' });
        const homeServerIdentityId = 'srv_workflow_home';
        await serverProfiles.setServerProfileIdentityForUrl(home.serverUrl, homeServerIdentityId, home.id);
        await serverProfiles.setActiveServerId(other.id);
        const accountId = 'person-on-work';
        const base = { topic: 'workflow_run_update', updateKind: 'review_required', runId: 'december' } as const;
        const review = { invocationId: 'december-review-retry', attempt: '1' };
        const delivered = buildActivityNotificationContent({ ...base, review }, { readyIncludeMessageText: false }).data;
        const { clear } = splitPushDataForEncryptionV1({ ...delivered, homeServerIdentityId, accountId });
        const parse = (data: object) => parseNotificationTap({ response: tapResponse(data), defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER });

        expect(parse(clear)).toMatchObject({ accountId, command: {
            kind: 'openWorkflowRun', runId: base.runId, serverId: home.id, serverUrl: home.serverUrl,
            route: `/workflows/runs/december?invocationId=december-review-retry&invocationAttempt=1&serverId=${encodeURIComponent(home.id)}`,
        } });
        expect(parse({ ...base, serverUrl: home.serverUrl, accountId })?.command).toMatchObject({
            kind: 'openWorkflowRun', route: '/workflows/runs/december?review=overview',
        });
        expect(parse({ ...clear, homeServerIdentityId: 'srv_missing' })?.command).toEqual({ kind: 'ignore', reason: 'unknown_server' });
    });
});

describe('machine vitals notification taps', () => {
    const homeUrl = 'https://home-a.test';
    const portableHomeId = 'srv_home_alpha';
    let homeId: string;
    beforeEach(async () => {
        await clearProfiles();
        const home = await serverProfiles.upsertServerProfile({ serverUrl: homeUrl, name: 'Home A' });
        homeId = home.id;
        await serverProfiles.setServerProfileIdentityForUrl(homeUrl, portableHomeId, homeId);
        const other = await serverProfiles.upsertServerProfile({ serverUrl: 'https://home-b.test', name: 'Home B' });
        await serverProfiles.setActiveServerId(other.id);
    });
    afterEach(clearProfiles);

    it.each([false, true])('opens the affected machine with transport metadata (protected=%s)', protectedContent => {
        const notice = MachineVitalsNotificationV1Schema.parse({
            topic: 'resource_limit', kind: 'disk_nearly_full', phase: 'started', machineId: 'machine/a',
            since: 1, at: 60_001, volumeId: 'volume/b', volumeLabel: 'Work volume', guardEnabled: false,
            evidence: { freeBytes: 1, totalBytes: 100, threshold: { freeFraction: 0.1 } },
        });
        const producer = MachineVitalsPushRoutingDataV1Schema.parse({
            topic: notice.topic, kind: notice.kind, phase: notice.phase, machineId: notice.machineId,
            notificationId: machineVitalsNotificationIdV1(notice), nextSteps: ['free_up_space'],
        });
        const delivered = { ...producer, homeServerIdentityId: portableHomeId, accountId: 'account-a', registrationId: 'registration-a' };
        const { clear } = splitPushDataForEncryptionV1(delivered);
        const data = protectedContent ? clear : delivered;
        const tap = parseNotificationTap({ response: tapResponse(data), defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER });
        expect(tap).toMatchObject({ accountId: 'account-a', command: { kind: 'openMachine', machineId: 'machine/a',
            serverId: homeId, tab: { id: 'storage' } } });
        expect(tap?.command.kind === 'openMachine' && tap.command.tab).toEqual(protectedContent
            ? { id: 'storage' }
            : { id: 'storage', prepare: 'lowDisk', volumeId: 'volume/b' });
        expect(clear).not.toHaveProperty('notificationId');
        expect(clear).not.toHaveProperty('phase');
        const wrongHome = parseNotificationTap({ response: tapResponse({ ...data, serverUrl: homeUrl,
            homeServerIdentityId: 'srv_unknown_home' }), defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER });
        expect(wrongHome?.command).toEqual({ kind: 'ignore', reason: 'unknown_server' });
    });

    it.each(['started', 'recovered', undefined] as const)('opens the selected volume for a status-only disk alert (%s)', phase => {
        const command = parseNotificationTap({
            response: tapResponse({
                topic: 'resource_limit', machineId: 'machine/a', kind: 'disk_nearly_full', phase,
                notificationId: 'machine-vitals:["machine/a","disk_nearly_full","volume/b"]',
                nextSteps: ['free_up_space'], serverId: homeId, serverUrl: homeUrl,
            }),
            defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER,
        })?.command;
        expect(command).toMatchObject({
            kind: 'openMachine', machineId: 'machine/a', serverId: homeId,
            tab: { id: 'storage', volumeId: 'volume/b' },
        });
        expect(command?.kind === 'openMachine' && command.tab).toEqual({ id: 'storage',
            ...(phase === 'started' ? { prepare: 'lowDisk' } : {}), volumeId: 'volume/b' });
    });

    it.each([{ kind: 'memory_pressure', tab: 'processes', sort: 'memory' }, { kind: 'cpu_busy', tab: 'processes', sort: 'cpu' },
        { kind: 'disk_nearly_full', tab: 'storage', sort: undefined }] as const)('opens $kind on its exact Home without a Session', ({ kind, tab, sort }) => {
        const command = parseNotificationTap({ response: tapResponse({ topic: 'resource_limit', machineId: 'machine/a', kind, phase: 'started',
            notificationId: 'notice', nextSteps: kind === 'disk_nearly_full' ? ['free_up_space'] : ['review_processes'],
            serverId: homeId, serverUrl: homeUrl }), defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER })?.command;
        expect(command).toMatchObject({ kind: 'openMachine', machineId: 'machine/a', serverId: homeId, serverUrl: homeUrl });
        expect(command && 'route' in command ? command.route : null).toBe(`/machines/machine%2Fa?serverId=${encodeURIComponent(homeId)}&tab=${tab}${sort ? `&sort=${sort}` : ''}`);
    });
    it('refuses malformed resource routing rather than interpreting it as an unrelated Session tap', () => {
        expect(parseNotificationTap({ response: tapResponse({ topic: 'resource_limit', kind: 'cpu_busy', sessionId: 'session' }),
            defaultActionIdentifier: DEFAULT_ACTION_IDENTIFIER })?.command).toMatchObject({ kind: 'ignore' });
    });
});
