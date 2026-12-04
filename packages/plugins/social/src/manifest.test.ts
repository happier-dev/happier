import { describe, expect, it } from 'vitest';
import { defineAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/plugin-sdk/connected-accounts';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { pluginActionRequiresPresentUserIntent } from '@happier-dev/protocol/plugins/actions/invocation';
import { isPluginCollectionSchemaWideningV1, normalizePluginAccountCollectionContractV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import * as social from './manifest.js';
import { closed, jsonValue, parts, scheduledPosts, text, timestamp } from './postRecords.js';

describe('Social contribution', () => {
    it('admits provider descriptors with scoped reads and separately classified publishing effects', () => {
        expect(social.manifest.contributes.pluginContributionPoints).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'providers', protocols: expect.arrayContaining([
                expect.objectContaining({ id: 'happier.social/providers' }),
            ]) }),
        ]));
        expect(social.manifest.contributes.workflows?.map(workflow => workflow.id)).toContain('social-timed-auto-plug');
    });

    it('widens the Gate 1 Collection in place so retained posts keep their payload and revision', () => {
        const previous = defineAccountCollection({
            id: 'scheduled-posts', schemaVersion: 1, rowIdField: 'id', identityFields: ['id'], serverReadable: ['id'], indexes: [],
            schema: defineProtocolObject({
                id: text, account: QualifiedConnectedAccountRefSchema, parts, scheduledAt: timestamp,
                automationId: defineProtocolUnion([text, defineProtocolLiteral(null)]), outcome: jsonValue,
            }, closed),
        });
        const pluginId = social.manifest.id;
        const retained = social.plugin.manifest.contributes.accountCollections!.find(item => item.id === previous.id)!;
        const source = normalizePluginAccountCollectionContractV1({ pluginId, contribution: { ...retained, schema: previous.schema.jsonSchema } });
        const target = normalizePluginAccountCollectionContractV1({ pluginId, contribution: retained });
        expect(scheduledPosts.schemaVersion).toBe(previous.schemaVersion);
        expect(isPluginCollectionSchemaWideningV1({ source, target })).toBe(true);
    });

    it('registers a single credential operand and one scheduled workflow step', () => {
        expect(social).toHaveProperty('manifest');
        const { contributes } = social.manifest;
        const actions = new Map(contributes.actions.map(action => [action.id, action]));
        expect([...actions.keys()]).toEqual(expect.arrayContaining([
            'account-info', 'post-content-hash', 'post-publish', 'post-replies-list', 'post-reply', 'post-schedule',
            'post-scheduled-publish', 'scheduled-cancel', 'scheduled-list', 'scheduled-reconcile', 'scheduled-update',
        ]));
        expect(actions.get('post-publish')).toMatchObject({
            connectedAccountPurposeBindings: [{ path: 'account', purpose: 'social' }],
            confirmation: { inputFields: expect.arrayContaining([expect.objectContaining({ path: 'parts', preview: { kind: 'postThread' } })]) },
        });
        expect(actions.get('post-scheduled-publish')).toMatchObject({
            connectedAccountPurposeBindings: [{ path: 'account', purpose: 'social' }],
        });
        expect(actions.get('post-schedule')?.confirmation?.inputFields).toContainEqual({ path: 'project', title: 'Project' });
        const scheduled = actions.get('post-scheduled-publish');
        expect(scheduled && pluginActionRequiresPresentUserIntent(scheduled, 'agent', { scheduledPostId: 'approved' }, 'account_automation')).toBe(false);
        const publish = actions.get('post-publish');
        expect(publish && pluginActionRequiresPresentUserIntent(publish, 'agent', {}, 'account_automation')).toBe(true);
        const reply = actions.get('post-reply');
        expect(reply && pluginActionRequiresPresentUserIntent(reply, 'agent', {}, 'account_automation')).toBe(true);
        expect(contributes.workflows).toEqual(expect.arrayContaining([expect.objectContaining({
            id: 'publish-scheduled', definition: expect.objectContaining({ blocks: [expect.objectContaining({
                kind: 'action', actionId: 'happier.social/actions/post-scheduled-publish',
            })] }),
        })]));
    });

    it('declares native Settings and Posts renderers for their host destinations', () => {
        expect(social.manifest.contributes.ui).toMatchObject({
            settingsPages: [expect.objectContaining({ id: 'social', renderer: 'social-settings' })],
            views: [expect.objectContaining({ id: 'posts', container: 'appPage', target: { kind: 'app' }, renderer: 'social-posts' })],
            renderers: [
                expect.objectContaining({ id: 'social-settings', kind: 'reactNative', artifact: 'social-settings-native' }),
                expect.objectContaining({ id: 'social-posts', kind: 'reactNative', artifact: 'social-posts-native' }),
            ],
        });
    });
});
