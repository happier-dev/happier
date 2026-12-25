import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { defineComposerAttachment, definePlugin } from '@happier-dev/plugin-sdk';
import type { ComposerAttachmentPrepareOutcomeV1 } from '@happier-dev/plugin-sdk';
import type { PluginActionExecutionV2 } from '@happier-dev/protocol';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';

const value = defineProtocolObject({ issue: defineProtocolString() }, { policy: 'closed' });
const accountExecution: Extract<PluginActionExecutionV2, Readonly<{ target: 'account' }>> = {
    target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' },
};
const plugin = definePlugin({
    id: 'acme.account-composer',
    version: '1.0.0',
    entrypoints: { daemon: './daemon.mjs' },
    actions: {
        send: {
            title: 'Send issue to Session',
            surfaces: ['cli'],
            dangerLevel: 'safe',
            execution: accountExecution,
            inputSchema: defineProtocolObject({ sessionId: defineProtocolString(), mode: defineProtocolString() }, { policy: 'closed' }),
            run: async (input, context) => StrictJsonValueSchema.parse(await context.services.actions.execute('session.message.send', {
                sessionId: input.sessionId,
                message: 'Review this issue',
                idempotencyKey: input.mode,
                ...(input.mode === 'plain' ? {} : {
                    attachments: [{ attachmentLocalId: 'issue', value: {
                        key: input.mode,
                        value: { issue: input.mode },
                        presentation: { label: 'Issue 42' },
                    } }],
                }),
            })),
        },
    },
    composer: {
        attachments: {
            issue: defineComposerAttachment({
                title: 'Issue',
                icon: 'error',
                cardinality: 'one',
                value,
                preparedValue: value,
                runtime: {
                    async prepareForSend(request) {
                        return { attachments: request.attachments.map(({ instanceId, value }): ComposerAttachmentPrepareOutcomeV1<{ issue: string }> => value.issue === 'blocked'
                            ? { instanceId, status: 'unavailable', retryable: false }
                            : { instanceId, status: 'ready', value: { issue: 'prepared on daemon' } }) };
                    },
                },
            }),
        },
    },
});

export const manifest = plugin.manifest;
export const activate = plugin.activate;
export const activateAccount = plugin.activateAccount;
