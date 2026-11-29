import type { PluginActionInputById, PluginActionResultById } from '@happier-dev/plugin-sdk/actions';

type WorkflowAddTarget = NonNullable<PluginActionInputById['workflow.trigger.add']['target']>;
type WorkflowUpdateTarget = NonNullable<PluginActionInputById['workflow.trigger.update']['patch']['target']>;
type SessionBirthTarget = NonNullable<PluginActionInputById['session.spawn_new']['initialTriggers']>[number]['target'];

const inline = {
  kind: 'inline',
  definition: {
    version: 1, inputs: [], defaults: {},
    blocks: [{
      kind: 'wait',
      id: 'review',
      document: {
        text: 'Review the result',
        references: [],
        attachments: [{
          v: 1,
          instanceId: 'review-attachment',
          attachment: { pluginId: 'test-plugin', localId: 'review' },
          key: 'review',
          value: null,
          presentation: { label: 'Discard draft', typeLabel: 'Review', icon: 'delete' },
        }],
      },
    }],
  },
} satisfies WorkflowAddTarget;

const workflowAdd: WorkflowAddTarget = inline;
const workflowUpdate: WorkflowUpdateTarget = inline;
const sessionBirth: SessionBirthTarget = inline;
void [workflowAdd, workflowUpdate, sessionBirth];

declare const run: PluginActionResultById['workflow.run.get'];
// Recovery needs the accepted authored source, not its materialized execution definition.
const authoredBlocks = run.authoredDefinition.blocks;
const forgetInput = {} satisfies PluginActionInputById['account.encryption.historicalKey.forget'];
const forgetResult = { status: 'nothing_retained' } satisfies PluginActionResultById['account.encryption.historicalKey.forget'];
void [authoredBlocks, forgetInput, forgetResult];

const invalid = { ...inline, definition: { ...inline.definition, blocks: [{ kind: 'invalid-block', id: 'bad' }] } } as const;
// @ts-expect-error inline Workflow trigger add rejects an unknown block kind
const invalidWorkflowAdd: WorkflowAddTarget = invalid;
// @ts-expect-error inline Workflow trigger update rejects an unknown block kind
const invalidWorkflowUpdate: WorkflowUpdateTarget = invalid;
// @ts-expect-error inline Session birth trigger rejects an unknown block kind
const invalidSessionBirth: SessionBirthTarget = invalid;
void [invalidWorkflowAdd, invalidWorkflowUpdate, invalidSessionBirth];
