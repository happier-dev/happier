import { describe, expect, it } from 'vitest';
import { NotificationChannelCatalogRecordV1Schema, type NotificationChannelRecordV1 } from '../../account/settings/notificationChannelRecordV1.js';
import { NotificationConfigurationActionOutputSchemas } from '../notificationConfigurationActionFamily.js';
import { ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS } from '../notificationConfigurationActionIds.js';
import { prepareAccountNotificationChannelAction } from './prepareAccountNotificationChannelAction.js';

function addWebhook(channels: readonly NotificationChannelRecordV1[], newId = () => 'new-id') {
    const edit = prepareAccountNotificationChannelAction(ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.addWebhook, { url: 'https://hooks.example.test/notify' }, channels, newId);
    if (edit.kind !== 'write') throw new Error('Expected a webhook catalog edit');
    return edit.record.channels;
}

describe('notification channel catalog authoring', () => {
    it('lists the saved webhook delivery switches after each update', () => {
        const { updateWebhook, listWebhooks } = ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS;
        const newId = () => 'new-id';
        let channels = addWebhook([], newId);
        for (const enabled of [false, true]) {
            const topics = {
                connectedServiceAccountSwitch: enabled,
                connectedServiceQuotaBlocked: !enabled,
                connectedServiceQuotaRecovered: enabled,
            };
            const updated = prepareAccountNotificationChannelAction(updateWebhook, {
                channelId: 'webhook-new-id', patch: { topics },
            }, channels, newId);
            if (updated.kind !== 'write') throw new Error('Expected a webhook catalog edit');
            channels = updated.record.channels;
            const listed = prepareAccountNotificationChannelAction(listWebhooks, {}, channels, newId);
            if (listed.kind !== 'list') throw new Error('Expected a webhook list');
            const { items } = NotificationConfigurationActionOutputSchemas[listWebhooks].parse({ items: listed.items });
            expect(items).toMatchObject([{ channelId: 'webhook-new-id', topics }]);
        }
    });

    it('creates a webhook with canonical record defaults and no built-in reseed or inline material', () => {
        const next = addWebhook([]);
        expect(next).toEqual(NotificationChannelCatalogRecordV1Schema.parse({ v: 1, channels: [{
            v: 1, id: 'webhook-new-id', kind: 'webhook', enabled: true,
            url: 'https://hooks.example.test/notify', signingSecretRef: null,
            topics: { ready: true, permissionRequest: true, userActionRequest: true },
            readyIncludeMessageText: false, requestIncludeMessageText: true,
        }] }).channels);
        expect(next[0]).not.toHaveProperty('signingSecret');
    });

    it('keeps existing endpoints unchanged and gives a repeated URL its own id', () => {
        const first = addWebhook([]);
        const next = addWebhook(first, () => 'other-id');
        expect(next[0]).toEqual(first[0]);
        expect(next[1]?.id).toBe('webhook-other-id');
    });
});
