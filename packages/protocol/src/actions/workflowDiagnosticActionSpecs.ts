import { readRecord } from '../inputs/inputRecords.js';
import { redactObservationInputPaths } from './specs/observationRedaction.js';
import { lazyActionSpecArray } from './lazyActionSpecValue.js';
import type { ActionSpecProjectionMetadata, PreNormalizedActionSpec } from './actionSpecs.js';
import { AutomationEventTestInputV1Schema, AutomationEventTestResultV1Schema } from '../automations/automationEventTestV1.js';
import { WorkflowStartersListInputV1Schema, WorkflowStartersListResultV1Schema,
  WorkflowStartersResolveInputV1Schema, WorkflowStartersResolveResultV1Schema } from '../workflows/builtins/starterActionsV1.js';
import { WorkflowAnomalyBacktestInputV1Schema, WorkflowAnomalyBacktestResultV1Schema } from '../workflows/workflowAnomalyBacktestV1.js';
import { WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1 } from './actionIds.js';

const readingOperands = 'source.inputs';

const readMetadata = {
  safety: 'safe', sideEffectClass: 'read', requiredAuthority: 'account_automation', executionPlacement: 'account', placements: [],
  surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
  toolExposure: { mcp: 'discoverable_only' },
} as const;

type WorkflowDiagnosticActionSchemas = {
  [WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1]: { inputSchema: typeof WorkflowAnomalyBacktestInputV1Schema; outputSchema: typeof WorkflowAnomalyBacktestResultV1Schema };
  'workflow.trigger.test': { inputSchema: typeof AutomationEventTestInputV1Schema; outputSchema: typeof AutomationEventTestResultV1Schema };
  'workflow.starters.list': { inputSchema: typeof WorkflowStartersListInputV1Schema; outputSchema: typeof WorkflowStartersListResultV1Schema };
  'workflow.starters.resolve': { inputSchema: typeof WorkflowStartersResolveInputV1Schema; outputSchema: typeof WorkflowStartersResolveResultV1Schema };
};
type WorkflowDiagnosticActionSpec = {
  [Id in keyof WorkflowDiagnosticActionSchemas]: ActionSpecProjectionMetadata & typeof readMetadata & Readonly<WorkflowDiagnosticActionSchemas[Id]> & Readonly<{
    id: Id;
    approval: { result: 'required' };
  }>;
}[keyof WorkflowDiagnosticActionSchemas];
export const WORKFLOW_DIAGNOSTIC_ACTION_SPECS: readonly WorkflowDiagnosticActionSpec[] = lazyActionSpecArray(() => [{
  ...readMetadata, id: WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1, returnsContent: 'none', approval: { result: 'required' },
  title: 'Backtest metric anomaly', description: 'Evaluate thirty days of complete Data View periods against a threshold, a prior-period percentage change, or the recent normal range.',
  bindings: { mcpToolName: 'workflow_anomaly_backtest', voiceClientToolName: 'workflow_anomaly_backtest' },
  inputSchema: WorkflowAnomalyBacktestInputV1Schema, outputSchema: WorkflowAnomalyBacktestResultV1Schema,
  // The host discovers the selected plugin's input declaration at execution.
  // Local drafts and observations cannot infer which of its operands are private.
  secretInputPaths: [`${readingOperands}.**`],
  projectObservationInput: redactObservationInputPaths(readingOperands),
  approvalInputCustodyForInput: input => Object.hasOwn(readRecord(input), 'source') ? 'live_only' : undefined,
  inputHints: { description: 'Test a threshold, percentage-change, or anomaly rule against 30 days of complete Data View periods.', fields: [{ path: 'viewRef', title: 'Pinned Data View', widget: 'json', required: true },
    { path: 'machineId', title: 'Machine id', widget: 'text', description: 'Select the executing Machine when running from a standalone client.' },
    { path: 'previewTo', title: 'Preview end (UTC milliseconds)', widget: 'number', required: true },
    { path: 'granularity', title: 'Period granularity', widget: 'text', required: true },
    { path: 'seasonality', title: 'Seasonality', widget: 'text', required: true, description: 'Use none for threshold rules.' },
    { path: 'kind', title: 'Condition kind', widget: 'text', description: 'Use threshold for a fixed value, percent_change for prior-period percentage change, or omit for the recent normal range.' },
    { path: 'direction', title: 'Direction', widget: 'text', description: 'For threshold, use above or below. For percent_change, use increase, decrease, or absolute.' },
    { path: 'threshold', title: 'Fixed threshold', widget: 'number', description: 'Required for threshold.' },
    { path: 'percentThreshold', title: 'Percentage threshold', widget: 'number', description: 'Required for percent_change.' },
    { path: 'robustScoreThreshold', title: 'Robust score threshold', widget: 'number', description: 'Required for the recent normal range.' },
    { path: 'minAbsoluteChange', title: 'Minimum absolute change', widget: 'number', description: 'Required for percentage change and the recent normal range.' },
    { path: 'minPercentChange', title: 'Minimum percent change', widget: 'number', description: 'Required for percentage change and the recent normal range.' }] },
  cli: { commands: [{ path: ['workflow', 'anomaly', 'backtest'], visibility: 'canonical' }] },
}, {
  ...readMetadata, id: 'workflow.trigger.test', approval: {result: 'required'}, title: 'Test workflow trigger',
  description: 'Compare supplied Event facts with a trigger using the canonical source, age and filter evaluators. This diagnostic does not admit an Event or attest retained occurrence custody.',
  bindings: { mcpToolName: 'workflow_trigger_test', voiceClientToolName: 'workflow_trigger_test' },
  inputSchema: AutomationEventTestInputV1Schema, outputSchema: AutomationEventTestResultV1Schema,
  inputHints: { description: 'Check whether supplied event information would match a Workflow trigger.', fields: [{ path: 'trigger', title: 'Trigger diagnostic fields', widget: 'json', required: true },
    { path: 'observation', title: 'Supplied Event facts', widget: 'json', required: true }] },
  cli: { commands: [{ path: ['workflow', 'trigger', 'test'], visibility: 'canonical' }] },
}, {
  ...readMetadata, id: 'workflow.starters.list', returnsContent: 'none', approval: {result: 'required'}, title: 'List starter workflow templates',
  description: 'List named starter workflow templates in examples. By default returns compact template summaries without full definitions (definitionsIncluded: false); use workflow.starters.resolve with a returned key to prepare a full template for a selected Session, or pass includeDefinitions: true. Supports optional query, limit and cursor paging. Listing creates no saved definition, trigger or Run.',
  bindings: { mcpToolName: 'workflow_starters_list', voiceClientToolName: 'workflow_starters_list' },
  inputSchema: WorkflowStartersListInputV1Schema, outputSchema: WorkflowStartersListResultV1Schema,
  inputHints: {
    description: 'Execute this Action with {} to read compact starter template summaries. Use workflow.starters.resolve with a returned key for the full definition, or pass query, limit, cursor, or includeDefinitions. Workflow block kinds and runWhen values describe execution syntax, not starter templates or eligible trigger events.',
    fields: [
      { path: 'query', title: 'Filter query', widget: 'text', description: 'Optional case-insensitive substring filter over starter key, titleKey, and descriptionKey.' },
      { path: 'limit', title: 'Page size', widget: 'number', description: 'Maximum starter templates to return per page (1-100; defaults to 50).' },
      { path: 'cursor', title: 'Page cursor', widget: 'number', description: 'Zero-based offset cursor from a previous nextCursor response.' },
      { path: 'includeDefinitions', title: 'Include full definitions', widget: 'boolean', description: 'Set true to include full workflow definitions in each listed item; defaults to false to keep responses compact.' },
    ],
  },
  cli: { commands: [{ path: ['workflow', 'starters', 'list'], visibility: 'canonical' }] },
}, {
  ...readMetadata, id: 'workflow.starters.resolve', returnsContent: 'none', approval: {result: 'required'}, title: 'Resolve workflow starter',
  description: 'Materialize an unsaved starter with the explicitly selected Session and optional timezone. Session-bound seeds require a selection; this does not save or execute them.',
  bindings: { mcpToolName: 'workflow_starters_resolve', voiceClientToolName: 'workflow_starters_resolve' },
  inputSchema: WorkflowStartersResolveInputV1Schema, outputSchema: WorkflowStartersResolveResultV1Schema,
  inputHints: { description: 'Preview an unsaved Workflow starter with the chosen Session and time zone.', fields: [{ path: 'key', title: 'Starter key', widget: 'text', required: true },
    { path: 'session', title: 'Selected Session and Machine', widget: 'json',
      description: 'For a Session-bound starter supply {sessionId, machineId} for the selected Session. Session lifecycle starters also require serverId, the portable Home id of that Session. Use the actual Happier Machine id for machineId (for example, from machines.list). Omit session for templates that do not require a Session.' },
    { path: 'timezone', title: 'Timezone', widget: 'text' }] },
  cli: { commands: [{ path: ['workflow', 'starters', 'resolve'], visibility: 'canonical' }] },
}] as const satisfies readonly PreNormalizedActionSpec[]);
