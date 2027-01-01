import { definePlugin } from '@happier-dev/plugin-sdk';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';

/**
 * An Account-placed Action that starts a Workflow, as Design's Panel Approaches does:
 * the handler runs in the CLI's Account runtime and asks the host for `workflow.run.start`.
 */
const plugin = definePlugin({
    id: 'acme.account-workflow-start', version: '1.0.0',
    actions: {
        start: { title: 'Start a review Workflow', surfaces: ['plugin', 'cli'], dangerLevel: 'writesRemote',
            confirmation: { title: 'Start this review Workflow?', inputFields: [{ path: 'runId', title: 'Run' }] },
            inputSchema: defineProtocolObject({ runId: defineProtocolString() }, { policy: 'closed' }),
            execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
            run: async ({ runId }, context) => {
                const started = await context.services.actions.execute(WORKFLOW_RUN_START_ACTION_ID_V1, {
                    runId, source: { kind: 'inline', definition: { version: 1, defaults: {},
                        blocks: [{ kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] } }] } },
                }, { signal: context.signal });
                return 'admission' in started ? { admission: started.admission } : null;
            } },
        'start-for-session': { title: 'Start a review Workflow from this Session', surfaces: ['plugin', 'cli'], dangerLevel: 'writesRemote',
            confirmation: { title: 'Start this Session’s review Workflow?', inputFields: [{ path: 'runId', title: 'Run' }] },
            inputSchema: defineProtocolObject({ runId: defineProtocolString(), sessionId: defineProtocolString() }, { policy: 'closed' }),
            sessionTarget: { field: 'sessionId', cardinality: 'one' },
            execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
            run: async ({ runId }, context) => {
                const sessionAddress = context.sessionTargetsV1?.targets[0];
                if (!sessionAddress) throw new Error('Expected the admitted Session');
                const started = await context.services.actions.execute(WORKFLOW_RUN_START_ACTION_ID_V1, {
                    runId, source: { kind: 'inline', definition: { version: 1, defaults: {},
                        blocks: [{ kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] } }] } },
                    executionTarget: { kind: 'session' },
                }, { signal: context.signal, sessionAddress });
                return 'admission' in started ? { admission: started.admission } : null;
            } },
    },
});

export const manifest = plugin.manifest;
export const activateAccount = plugin.activateAccount;
