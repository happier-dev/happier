import { describe, expect, it } from 'vitest';
import { NotificationChannelCatalogRecordV1Schema, type NotificationChannelRecordV1 } from '../../account/settings/notificationChannelRecordV1.js';
import { ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS } from '../notificationConfigurationActionIds.js';
import { prepareAccountNotificationChannelAction } from './prepareAccountNotificationChannelAction.js';

function addWebhook(channels: readonly NotificationChannelRecordV1[]) {
    const edit = prepareAccountNotificationChannelAction(ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.addWebhook, { url: 'https://hooks.example.test/notify' }, channels);
    if (edit.kind !== 'write') throw new Error('Expected a webhook catalog edit');
    return edit.record.channels;
}

describe('notification channel catalog authoring', () => {
    it('creates a webhook with canonical record defaults and no built-in reseed or inline material', () => {
        const next = addWebhook([]);
        expect(next).toEqual(NotificationChannelCatalogRecordV1Schema.parse({ v: 1, channels: [{
            v: 1, id: 'webhook-hooks-example-test-notify', kind: 'webhook', enabled: true,
            url: 'https://hooks.example.test/notify', signingSecretRef: null,
            topics: { ready: true, permissionRequest: true, userActionRequest: true },
            readyIncludeMessageText: false, requestIncludeMessageText: true,
        }] }).channels);
        expect(next[0]).not.toHaveProperty('signingSecret');
    });

    it('keeps existing endpoints unchanged and gives a repeated URL a distinct incumbent identity', () => {
        const first = addWebhook([]);
        const next = addWebhook(first);
        expect(next[0]).toEqual(first[0]);
        expect(next[1]?.id).toBe('webhook-hooks-example-test-notify-2');
    });
});
