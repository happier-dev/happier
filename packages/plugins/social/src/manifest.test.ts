import { describe, expect, it } from 'vitest';
import { pluginActionRequiresPresentUserIntent } from '@happier-dev/protocol/plugins/actions/invocation';
import * as social from './manifest.js';

describe('Social contribution', () => {
    it('registers a single credential operand and one scheduled workflow step', () => {
        expect(social).toHaveProperty('manifest');
        const { contributes } = social.manifest;
        const actions = new Map(contributes.actions.map(action => [action.id, action]));
        expect([...actions.keys()].sort()).toEqual([
            'account-info', 'post-publish', 'post-replies-list', 'post-reply', 'post-schedule',
            'post-scheduled-publish', 'scheduled-cancel', 'scheduled-list',
        ].sort());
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
        expect(contributes.workflows).toEqual([expect.objectContaining({
            id: 'publish-scheduled', definition: expect.objectContaining({ blocks: [expect.objectContaining({
                kind: 'action', actionId: 'happier.social/actions/post-scheduled-publish',
            })] }),
        })]);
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
