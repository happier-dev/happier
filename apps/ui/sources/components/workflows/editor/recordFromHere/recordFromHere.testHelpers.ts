import type { WorkflowActionLeafV1, WorkflowBlock, WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

export const literal = (value: string | number | boolean) => ({ kind: 'literal', value } as const);
const opened = (field: string) => ({ kind: 'result' as const, producer: { blockId: 'open_app', scope: { kind: 'current' as const } }, path: ['open_page', 'events', 'last', field] });
export const open: WorkflowActionLeafV1 = { kind: 'action', id: 'open_page', name: 'Open the page', actionId: 'browser.view.open', input: {
  kind: literal('openView'), platform: literal('web'), engineOverride: literal('managed'), focus: literal(false), retireOnAbort: literal(true),
  target: { kind: 'object', fields: { kind: literal('externalUrl'), targetId: literal('app-under-test'), url: { kind: 'input', name: 'app_url' } } },
} };
export const press = (id: string, name: string): WorkflowBlock => ({ kind: 'action', id, name, actionId: 'browser.automation.tap', input: {
  v: literal(1), navigationGeneration: opened('navigationGeneration'), requestedBy: literal('system'), actionKind: literal('tap'),
  payload: { kind: 'object', fields: { locator: literal(`text=${name}`) } },
} });
export const DEFINITION: WorkflowDefinitionV1 = { version: 1, purpose: 'test', defaults: { browserProfileId: 'as-ledger-dev' },
  inputs: [{ name: 'app_url', valueType: 'string', required: true }],
  blocks: [{ kind: 'group', id: 'open_app', name: 'Open the app', purpose: 'setup', body: [open] }, press('first', 'Rename'), press('second', 'Save'), press('third', 'Close')] };
