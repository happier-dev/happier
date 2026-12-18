import { describe, expect, it } from 'vitest';
import { PUSH_NOTIFICATION_ACTION_IDS } from '@happier-dev/protocol';

import { parseNotificationTap } from './notificationRouting';

function response(actionIdentifier: string, data: Record<string, unknown>) {
    return {
        actionIdentifier,
        notification: {
            request: {
                identifier: 'n1',
                content: { data },
            },
        },
    };
}

describe('ready quick-prompt and diff notification actions', () => {
    it('reads the prompt selected by the action and opens its session', () => {
        const parsed = parseNotificationTap({
            response: response(PUSH_NOTIFICATION_ACTION_IDS.readyQuickPrompt2V1, {
                sessionId: 's1',
                serverUrl: 'https://relay.example.test',
                readyQuickPromptsV1: [
                    { label: 'Run tests', prompt: 'Run the tests' },
                    { label: 'Commit', prompt: 'Commit the finished work' },
                ],
            }),
            defaultActionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
        });

        expect(parsed).toMatchObject({
            isOpenAction: true,
            route: '/session/s1',
            quickPromptAction: { sessionId: 's1', prompt: 'Commit the finished work' },
        });
    });

    it('falls back to opening the session when the prompt payload is incomplete', () => {
        const parsed = parseNotificationTap({
            response: response(PUSH_NOTIFICATION_ACTION_IDS.readyQuickPrompt1V1, {
                sessionId: 's1',
                readyQuickPromptsV1: [],
            }),
            defaultActionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
        });

        expect(parsed?.quickPromptAction).toBeUndefined();
        expect(parsed?.isOpenAction).toBe(true);
        expect(parsed?.route).toBe('/session/s1');
    });

    it('opens the local session diff view without carrying any code in the payload', () => {
        const parsed = parseNotificationTap({
            response: response(PUSH_NOTIFICATION_ACTION_IDS.permissionViewDiffV1, {
                sessionId: 's 1',
                serverUrl: 'https://relay.example.test',
            }),
            defaultActionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
        });

        expect(parsed).toMatchObject({
            isOpenAction: true,
            route: '/session/s%201/git',
            routeSessionId: null,
            viewDiffAction: true,
        });
    });

    it('ignores unknown action identifiers instead of treating them as opens', () => {
        expect(parseNotificationTap({
            response: response('HAPPIER_UNKNOWN_ACTION', { sessionId: 's1' }),
            defaultActionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
        })).toBeNull();
    });
});
