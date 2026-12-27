import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import type { PreNormalizedActionSpec } from '../actionSpecs.js';
import { reviewLine } from './usageReviewLine.js';
import { USAGE_SOURCE_DISMISS_ACTION_ID, USAGE_SOURCE_HISTORY_DELETE_ACTION_ID, USAGE_SOURCE_STOP_ACTION_ID, USAGE_SOURCE_ROOT_SET_ACTION_ID, USAGE_SOURCE_CONSENT_SET_ACTION_ID, USAGE_SOURCE_GET_ACTION_ID, USAGE_SOURCE_DISCOVER_ACTION_ID } from '../../usage/usageSourcesActionIdsV1.js';
import { USAGE_SOURCE_ACTION_INPUT_SCHEMAS as inputs, USAGE_SOURCE_ACTION_OUTPUT_SCHEMAS as outputs,
  USAGE_SOURCE_CONSENT_DISCLOSURE, usageSourceInventoryReadsDismissals, type UsageSourceActionId } from '../../usage/usageSources.js';

type SourceSpec<K extends UsageSourceActionId> = PreNormalizedActionSpec & Readonly<{
  id: K; inputSchema: (typeof inputs)[K]; outputSchema: (typeof outputs)[K];
}>;
type SourceReview = NonNullable<PreNormalizedActionSpec['approvalPresentation']>;
type ReviewFields = NonNullable<SourceReview['inputHints']>['fields'];
/** Every review names its source and Machine first, and never carries the folder: the App reads the name when the page opens. */
function sourceReview(fields: ReviewFields, review: Pick<SourceReview, 'inputSchema' | 'projectInput'>): SourceReview {
  return {
    ...review, technicalInputPaths: ['serverId'], retainInputOnSettlement: true,
    referenceForField: (path, value, input) => path === 'sourceId' && typeof value === 'string'
      ? { kind: 'usageSource', id: value, machineId: (input as { machineId: string }).machineId } : undefined,
    inputHints: { fields: [
      { path: 'sourceId', title: 'Source', widget: 'text' },
      { path: 'machineId', title: 'Machine', widget: 'text' },
      ...fields,
      { path: 'serverId', title: 'Server', widget: 'text' },
    ] },
  };
}
const deletion = inputs[USAGE_SOURCE_HISTORY_DELETE_ACTION_ID];
/** What the admitted deletion removes. The collector withdraws consent for every deletion, a dated one included. */
const deletionReviewSchema = lazyZodSchema(() => z.strictObject({
  serverId: deletion.shape.serverId, machineId: deletion.shape.machineId, sourceId: deletion.shape.sourceId,
  scope: z.enum(['all', 'dates']), fromAtMs: z.optional(z.number()), untilAtMs: z.optional(z.number()), collection: z.literal('stops'),
  // Requests settled before these lines existed keep the facts they stored.
  keeps: z.optional(z.literal('happier_sessions')),
}));
function projectDeletionReview(raw: unknown) {
  const { dateRange, ...source } = deletion.parse(raw);
  const dated = dateRange?.startMs !== undefined || dateRange?.endMs !== undefined;
  return { ...source, scope: dated ? 'dates' as const : 'all' as const, collection: 'stops' as const, keeps: 'happier_sessions' as const,
    ...(dateRange?.startMs === undefined ? {} : { fromAtMs: dateRange.startMs }),
    ...(dateRange?.endMs === undefined ? {} : { untilAtMs: dateRange.endMs }) };
}
const removedFiles = "Days whose files the Agent has already removed can't be read again.";
const deletionReview = sourceReview([
  reviewLine('scope', 'Deletes', ['all', `Everything collected from this source. ${removedFiles}`, 'approvals.usageReview.deletesAll'],
    ['dates', `This deletes usage in the selected range. At either end, it can also delete a full 15-minute total that includes usage outside the range. ${removedFiles}`, 'approvals.usageReview.deletesDates']),
  { path: 'fromAtMs', title: 'From', widget: 'number' },
  { path: 'untilAtMs', title: 'Until', widget: 'number' },
  reviewLine('keeps', 'Keeps', ['happier_sessions', "Usage from Happier sessions isn't affected.", 'usage.board.sources.deleteKeeps']),
  reviewLine('collection', 'Collection', ['stops', 'Stops until you allow it again', 'approvals.usageReview.collectionStops']),
], { inputSchema: deletionReviewSchema, projectInput: projectDeletionReview });

const target = inputs[USAGE_SOURCE_STOP_ACTION_ID];
const collectionReviewSchema = lazyZodSchema(() => z.strictObject({
  ...target.shape, reads: z.optional(z.literal('existing_and_new')), stores: z.optional(z.literal('numbers')),
  collection: z.optional(z.enum(['starts', 'stops_keeping_history'])),
}));
/** Allowing also reads the records already on the Machine; stopping keeps what was collected. Both stop requests read the same. */
const collectionReview = (allows: (raw: unknown) => boolean) => sourceReview([
  reviewLine('reads', 'Reads', ['existing_and_new', 'Usage records already there that Happier hasn’t read yet, and new ones as they appear',
    'approvals.usageReview.readsHistory']),
  reviewLine('stores', 'Stores', ['numbers', 'Happier keeps usage numbers, never prompts, replies or files', 'usage.board.sources.privacyShort']),
  reviewLine('collection', 'Collection', ['starts', 'Starts now and continues until you stop it', 'approvals.usageReview.collectionStarts'],
    ['stops_keeping_history', 'Stops. Usage already collected stays.', 'approvals.usageReview.collectionStopsKeeps']),
], { inputSchema: collectionReviewSchema, projectInput: raw => {
  const { serverId, machineId, sourceId } = raw as z.infer<typeof target>;
  return { serverId, machineId, sourceId, ...(allows(raw)
    ? { reads: 'existing_and_new', stores: 'numbers', collection: 'starts' } : { collection: 'stops_keeping_history' }) };
} });

const dismissal = inputs[USAGE_SOURCE_DISMISS_ACTION_ID];
const dismissalReview = sourceReview([
  reviewLine('list', 'Sources list', ['hides', 'Hides this source. Nothing is collected or deleted.', 'approvals.usageReview.listHides'],
    ['restores', 'Shows this source again. Nothing is collected until you allow it.', 'approvals.usageReview.listRestores']),
], { inputSchema: lazyZodSchema(() => z.strictObject({ ...target.shape, list: z.enum(['hides', 'restores']) })), projectInput: raw => {
  const { dismissed = true, ...source } = dismissal.parse(raw);
  return { ...source, list: dismissed ? 'hides' : 'restores' };
} });

const rootChange = inputs[USAGE_SOURCE_ROOT_SET_ACTION_ID];
/** The folder itself stays with the live request; its review can only say whether one was named. */
const folderObservationSchema = lazyZodSchema(() => z.strictObject({ ...target.shape, folder: z.optional(z.enum(['named', 'default'])) }));
function projectFolderChange(raw: unknown) {
  const change = rootChange.safeParse(raw);
  if (!change.success) return folderObservationSchema.safeParse(raw).data ?? {};
  const { root, ...source } = change.data;
  return { ...source, folder: root === null ? 'default' as const : 'named' as const };
}
const folderReview = sourceReview([
  reviewLine('folder', 'Folder', ['named', 'A folder named in the request. Its path isn’t kept here, so check it with whoever asked.', 'approvals.usageReview.folderNamed'],
    ['default', 'Default folder', 'usage.board.sources.defaultFolder']),
], { inputSchema: folderObservationSchema, projectInput: projectFolderChange });
const reviews: Partial<Record<UsageSourceActionId, SourceReview>> = {
  [USAGE_SOURCE_HISTORY_DELETE_ACTION_ID]: deletionReview,
  [USAGE_SOURCE_CONSENT_SET_ACTION_ID]: collectionReview(raw => inputs[USAGE_SOURCE_CONSENT_SET_ACTION_ID].parse(raw).enabled),
  [USAGE_SOURCE_STOP_ACTION_ID]: collectionReview(() => false),
  [USAGE_SOURCE_DISMISS_ACTION_ID]: dismissalReview,
  [USAGE_SOURCE_ROOT_SET_ACTION_ID]: folderReview,
};
function spec<K extends UsageSourceActionId>(id: K, title: string, summary: string, personDescription: string, read = false): SourceSpec<K> {
  const dismiss = id === USAGE_SOURCE_DISMISS_ACTION_ID;
  return {
    id, approval: { result: 'required' }, title, description: summary,
    ...(id === USAGE_SOURCE_HISTORY_DELETE_ACTION_ID ? { irreversible: true as const } : {}),
    ...(reviews[id] ? { approvalPresentation: reviews[id] } : {}),
    returnsContent: 'none',
    // Collection holds numbers only and can be allowed, stopped or moved again at any time. Deleting can't be undone.
    safety: id === USAGE_SOURCE_HISTORY_DELETE_ACTION_ID ? 'danger' : 'safe', sideEffectClass: read ? 'read' : 'write', changesAccount: !read,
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
      if (id === USAGE_SOURCE_ROOT_SET_ACTION_ID) return projectFolderChange(value);
      const parsed = inputs[id].safeParse(value);
      // Approval records can already contain this projection, without consent
      // operands. Public reads must preserve its safe target ids.
      const observed = parsed.success ? parsed : inputs[USAGE_SOURCE_GET_ACTION_ID].safeParse(value);
      if (!observed.success) return {};
      return { serverId: observed.data.serverId, machineId: observed.data.machineId,
        ...('sourceId' in observed.data ? { sourceId: observed.data.sourceId } : {}),
        ...('dismissed' in observed.data && observed.data.dismissed !== undefined ? { dismissed: observed.data.dismissed } : {}) };
    },
    // A source's folder stays out of kept results. A deletion returns only its count, which whoever approved it needs.
    projectObservationOutput: value => id === USAGE_SOURCE_HISTORY_DELETE_ACTION_ID ? outputs[id].safeParse(value).data ?? {} : {},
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
    'Tell Happier which folder on the machine holds a source\'s usage records. If collection from the source is allowed, it continues from the new folder and stops for the old one.', 'Choose the folder where Happier looks for this Machine’s usage records. Collection continues if you allowed it.'),
  spec(USAGE_SOURCE_HISTORY_DELETE_ACTION_ID, 'Delete collected usage',
    'Permanently delete the usage Happier collected from a source.', 'Permanently delete the selected usage records from this source and stop collecting until you opt in again.'),
] as const;
}

export const USAGE_SOURCE_ACTION_SPECS: ReturnType<typeof createUsageSourceActionSpecs> = lazyActionSpecArray(createUsageSourceActionSpecs);
