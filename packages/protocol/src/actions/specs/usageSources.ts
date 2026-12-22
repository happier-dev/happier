import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import type { PreNormalizedActionSpec } from '../actionSpecs.js';
import { USAGE_SOURCE_DISMISS_ACTION_ID, USAGE_SOURCE_HISTORY_DELETE_ACTION_ID, USAGE_SOURCE_STOP_ACTION_ID, USAGE_SOURCE_ROOT_SET_ACTION_ID, USAGE_SOURCE_CONSENT_SET_ACTION_ID, USAGE_SOURCE_GET_ACTION_ID, USAGE_SOURCE_DISCOVER_ACTION_ID } from '../../usage/usageSourcesActionIdsV1.js';
import { USAGE_SOURCE_ACTION_INPUT_SCHEMAS as inputs, USAGE_SOURCE_ACTION_OUTPUT_SCHEMAS as outputs,
  USAGE_SOURCE_CONSENT_DISCLOSURE, usageSourceInventoryReadsDismissals, type UsageSourceActionId } from '../../usage/usageSources.js';

type SourceSpec<K extends UsageSourceActionId> = PreNormalizedActionSpec & Readonly<{
  id: K; inputSchema: (typeof inputs)[K]; outputSchema: (typeof outputs)[K];
}>;
const deletion = inputs[USAGE_SOURCE_HISTORY_DELETE_ACTION_ID];
/** What the admitted deletion removes. The collector withdraws consent for every deletion, a dated one included. */
const deletionReviewSchema = lazyZodSchema(() => z.strictObject({
  serverId: deletion.shape.serverId, machineId: deletion.shape.machineId, sourceId: deletion.shape.sourceId,
  scope: z.enum(['all', 'dates']), fromAtMs: z.optional(z.number()), untilAtMs: z.optional(z.number()), collection: z.literal('stops'),
}));
function projectDeletionReview(raw: unknown) {
  const { dateRange, ...source } = deletion.parse(raw);
  const dated = dateRange?.startMs !== undefined || dateRange?.endMs !== undefined;
  return { ...source, scope: dated ? 'dates' as const : 'all' as const, collection: 'stops' as const,
    ...(dateRange?.startMs === undefined ? {} : { fromAtMs: dateRange.startMs }),
    ...(dateRange?.endMs === undefined ? {} : { untilAtMs: dateRange.endMs }) };
}
const deletionReview = {
  technicalInputPaths: ['serverId'], inputSchema: deletionReviewSchema, projectInput: projectDeletionReview, retainInputOnSettlement: true,
  referenceForField: (path, value, input) => path === 'sourceId' && typeof value === 'string'
    ? { kind: 'usageSource', id: value, machineId: (input as z.infer<typeof deletionReviewSchema>).machineId } : undefined,
  inputHints: { fields: [
    { path: 'sourceId', title: 'Source', widget: 'text' },
    { path: 'machineId', title: 'Machine', widget: 'text' },
    { path: 'scope', title: 'Deletes', widget: 'select', options: [
      { value: 'all', label: 'Everything collected from this source', labelKey: 'approvals.usageReview.deletesAll' }, { value: 'dates', label: 'Only usage from these dates', labelKey: 'approvals.usageReview.deletesDates' }] },
    { path: 'fromAtMs', title: 'From', widget: 'number' },
    { path: 'untilAtMs', title: 'Until', widget: 'number' },
    { path: 'collection', title: 'Collection', widget: 'select', options: [
      { value: 'stops', label: 'Stops until you allow it again', labelKey: 'approvals.usageReview.collectionStops' }] },
    { path: 'serverId', title: 'Server', widget: 'text' },
  ] },
} satisfies NonNullable<PreNormalizedActionSpec['approvalPresentation']>;
function spec<K extends UsageSourceActionId>(id: K, title: string, summary: string, personDescription: string, read = false): SourceSpec<K> {
  const dismiss = id === USAGE_SOURCE_DISMISS_ACTION_ID;
  return {
    id, approval: { result: 'required' }, title, description: summary,
    ...(id === USAGE_SOURCE_HISTORY_DELETE_ACTION_ID ? { irreversible: true as const, approvalPresentation: deletionReview } : {}),
    returnsContent: 'none',
    safety: read || dismiss ? 'safe' : 'danger', sideEffectClass: read ? 'read' : 'write',
    ...(id === USAGE_SOURCE_STOP_ACTION_ID || id === USAGE_SOURCE_ROOT_SET_ACTION_ID
      ? { approvalPolicy: { uiConfirmation: 'direct' as const } } : {}),
    ...(id === USAGE_SOURCE_CONSENT_SET_ACTION_ID ? { approvalPolicy: {
      uiConfirmation: 'direct' as const,
      // Enabling capture discloses new accounting; stopping it retains history.
      uiConfirmationForInput: (input: unknown) => {
        const consent = inputs[USAGE_SOURCE_CONSENT_SET_ACTION_ID].safeParse(input);
        return !consent.success || consent.data.enabled;
      },
    } } : {}),
    requiredAuthority: 'account_automation', executionPlacement: dismiss ? 'account' : 'machine', placements: [],
    ...(dismiss ? { originalExecution: { daemonIngressSurfaces: [] } } : {}),
    ...(dismiss || id === USAGE_SOURCE_DISCOVER_ACTION_ID || id === USAGE_SOURCE_GET_ACTION_ID ? {
      // Inventory and dismissal share the requester's Account KV disposition.
      // An exact source read is served entirely by the Machine collector.
      requesterAccountContentDemandForInput: id === USAGE_SOURCE_GET_ACTION_ID
        ? usageSourceInventoryReadsDismissals : () => true,
    } : {}),
    ...(id === USAGE_SOURCE_ROOT_SET_ACTION_ID ? { approvalInputCustody: 'live_only' as const } : {}),
    ...(!dismiss && id !== USAGE_SOURCE_HISTORY_DELETE_ACTION_ID ? { approvalResultCustody: 'live_only' as const } : {}),
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: !dismiss },
    bindings: { ...(!dismiss ? { rpcMethod: id } : {}), mcpToolName: id.replaceAll('.', '_') },
    inputSchema: inputs[id], outputSchema: outputs[id],
    projectObservationInput: value => {
      const parsed = inputs[id].safeParse(value);
      // Live-only approval records already contain this projection, without
      // root/consent operands. Public reads must preserve its safe target ids.
      const observed = parsed.success ? parsed : inputs[USAGE_SOURCE_GET_ACTION_ID].safeParse(value);
      if (!observed.success) return {};
      return { serverId: observed.data.serverId, machineId: observed.data.machineId,
        ...('sourceId' in observed.data ? { sourceId: observed.data.sourceId } : {}),
        ...('dismissed' in observed.data && observed.data.dismissed !== undefined ? { dismissed: observed.data.dismissed } : {}) };
    },
    projectObservationOutput: () => ({}),
    inputHints: { description: personDescription, fields: [] }, cli: { acceptsServerId: true, commands: [] },
  };
}
function createUsageSourceActionSpecs() {
  return [
  spec(USAGE_SOURCE_DISCOVER_ACTION_ID, 'Find usage records on a machine',
    'Look for usage records that agents keep on a machine, such as token counts. Nothing is collected yet. Agent and MCP results summarize source statuses and list dismissedSourceIds separately; use usage.sources.get with sourceId for exact detail.', 'Find local usage records on a Machine before deciding whether to collect them.', true),
  spec(USAGE_SOURCE_GET_ACTION_ID, 'Read usage source',
    'See whether Happier collects usage from one source and how far it has got. Agent and MCP reads without sourceId summarize the inventory and list dismissedSourceIds separately; select one returned sourceId for exact detail.', 'See whether Happier collects usage from a source and what has been imported.', true),
  spec(USAGE_SOURCE_DISMISS_ACTION_ID, 'Dismiss or restore a found usage source',
    'Hide a found source without collecting from it. Pass dismissed: false to restore a source from the dismissed inventory.', 'Hide a found usage source from the list or restore it so you can review it later.'),
  spec(USAGE_SOURCE_CONSENT_SET_ACTION_ID, 'Allow or stop usage collection', USAGE_SOURCE_CONSENT_DISCLOSURE, 'Allow or stop collection of usage numbers, models, Agents and times. Prompts and files stay private. Stopping keeps past records.'),
  spec(USAGE_SOURCE_STOP_ACTION_ID, 'Stop collecting usage',
    'Stop collecting usage from a source. What was already collected stays.', 'Stop future usage collection from this source and keep the usage already collected.'),
  spec(USAGE_SOURCE_ROOT_SET_ACTION_ID, 'Set usage source folder',
    'Tell Happier which folder on the machine holds a source\'s usage records.', 'Choose the folder where Happier looks for this Machine’s usage records.'),
  spec(USAGE_SOURCE_HISTORY_DELETE_ACTION_ID, 'Delete collected usage',
    'Permanently delete the usage Happier collected from a source.', 'Permanently delete the selected usage records from this source and stop collecting until you opt in again.'),
] as const;
}

export const USAGE_SOURCE_ACTION_SPECS: ReturnType<typeof createUsageSourceActionSpecs> = lazyActionSpecArray(createUsageSourceActionSpecs);
