import { describe, expect, it } from 'vitest';
import { defineAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/plugin-sdk/connected-accounts';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { pluginActionRequiresPresentUserIntent } from '../../../../apps/cli/src/plugins/testkit/pluginHostContracts.testkit.js';
import { SOCIAL_ACTIONS } from './actionIds.js';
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

    it('migrates retained scheduled posts to the Cloud-capable row without changing their content', () => {
        const previous = defineAccountCollection({
            id: 'scheduled-posts', schemaVersion: 1, rowIdField: 'id', identityFields: ['id'], serverReadable: ['id'], indexes: [],
            schema: defineProtocolObject({
                id: text, account: QualifiedConnectedAccountRefSchema, parts, scheduledAt: timestamp,
                automationId: defineProtocolUnion([text, defineProtocolLiteral(null)]), outcome: jsonValue,
            }, closed),
        });
        expect(scheduledPosts.schemaVersion).toBe(3);
        expect(scheduledPosts.readableSchemaVersions).toContain(previous.schemaVersion);
        expect(scheduledPosts.migrations[0]).toMatchObject({ fromSchemaVersion: 1, toSchemaVersion: 2 });
        expect(scheduledPosts.migrations[1]).toMatchObject({ fromSchemaVersion: 2, toSchemaVersion: 3 });
        const oldRow = previous.schema.parse({ id: 'post-1', account: { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'alice' },
            parts: [{ text: 'Retained' }], scheduledAt: 2000, automationId: 'automation-1', outcome: null });
        expect(scheduledPosts.schema.parse(scheduledPosts.migrations[0]!.migrate(oldRow))).toEqual(oldRow);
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
        expect(actions.get('post-schedule')?.confirmation?.inputFields?.map(field => field.path))
            .toEqual(expect.arrayContaining(['scheduledAt', 'project.machineId', 'project.directory']));
        // Whoever else asks for a post that Home publishes gets the same sentence the Composer shows.
        expect(actions.get('post-schedule')?.confirmation?.variant).toMatchObject({ when: { op: 'truthy', path: 'siteId' },
            body: { fallback: expect.stringContaining('Your Home can read this post') } });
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

    it.each(['post-publish', 'post-schedule', 'post-reply', 'scheduled-update'])('takes the person\'s own press for %s and asks for everyone else', id => {
        const action = social.manifest.contributes.actions.find(entry => entry.id === id)!;
        expect(pluginActionRequiresPresentUserIntent(action, 'ui', {}, 'present_user')).toBe(false);
        expect(pluginActionRequiresPresentUserIntent(action, 'ui', {}, 'account_automation')).toBe(true);
        for (const surface of ['agent', 'mcp', 'cli'] as const) {
            expect(pluginActionRequiresPresentUserIntent(action, surface, {}, 'account_automation')).toBe(true);
        }
    });

    it('refuses draft overrides at the closed outward Action boundary', () => {
        const account = { service: { pluginId: social.manifest.id, localId: 'x' }, accountId: 'alice' };
        const parts = [{ text: 'Ready to send' }];
        const project = { machineId: 'machine-1', directory: '/repo' };
        const cases = [
            [SOCIAL_ACTIONS.publish, { account, parts }],
            [SOCIAL_ACTIONS.publish, { targets: [{ account, parts }] }],
            [SOCIAL_ACTIONS.schedule, { account, parts, scheduledAt: 2000, project }],
            [SOCIAL_ACTIONS.schedule, { targets: [{ account, parts }], scheduledAt: 2000, project }],
            [SOCIAL_ACTIONS.scheduledUpdate, { scheduledPostId: 'post-1', account, parts }],
            [SOCIAL_ACTIONS.scheduledUpdate, { scheduledPostId: 'post-1', scheduledAt: 2000 }],
            [SOCIAL_ACTIONS.evergreen, { scheduledPostId: 'post-1', parts }],
            [SOCIAL_ACTIONS.contentHash, { account, parts }],
        ] as const;
        const overrides = [{ overridesByNetwork: { x: parts } }, { overridesByAccount: { alice: parts } }];
        for (const [id, input] of cases) {
            const schema = social.actions[id].inputSchema;
            expect(schema.safeParse(input).success, id).toBe(true);
            for (const added of overrides) {
                expect(schema.safeParse({ ...input, ...added }).success, id).toBe(false);
                if ('targets' in input) {
                    expect(schema.safeParse({ ...input, targets: [{ ...input.targets[0], ...added }] }).success, id).toBe(false);
                }
            }
        }
        for (const added of overrides) {
            expect(social.actions[SOCIAL_ACTIONS.scheduledUpdate].inputSchema
                .safeParse({ scheduledPostId: 'post-1', ...added }).success).toBe(false);
        }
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
