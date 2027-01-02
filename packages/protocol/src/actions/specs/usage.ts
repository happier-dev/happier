import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { UsageQueryBatchInputSchema, UsageHistoryReadInputSchema, UsageHistoryReadStateSchema, USAGE_HISTORY_OPERATIONS, UsageSourceInventoryScopeSchema } from '../../inputs/usageQuery.js';
import { USAGE_HISTORY_ACTION_IDS, USAGE_PUBLIC_RECAP_ACTION_IDS, USAGE_PRIVATE_RECAP_ACTION_IDS, USAGE_PRICE_ACTION_IDS, USAGE_CALENDAR_EXPORT_ACTION_ID_V1, USAGE_QUERY_ACTION_ID_V1, USAGE_EXPORT_ACTION_ID_V1, USAGE_NATIVE_IMPORT_COVERAGE_ACTION_ID_V1 } from '../../usage/usageActionIdsV1.js';
import { UsageQueryBatchResultSchema } from '../../usage/projectUsageQueryDelivery.js';
import { UsageExportInputSchema, UsageFileResultSchema } from '../../usage/usageExport.js';
import { UsageRecapPrivateComposeInputSchema, UsageRecapPublicComposeInputSchema, UsageRecapComposeResultSchema, UsageRecapExportResultSchema, UsageRecapPrivateDeliveryInputSchema, UsageRecapPublicDeliveryInputSchema, UsageRecapDeliveryResultSchema, USAGE_RECAP_STYLES, USAGE_RECAP_FORMATS } from '../../usage/usageRecap.js';
import type { PreNormalizedActionSpec } from '../actionSpecs.js';
import { usageRecapReview } from './usageRecapReview.js';
import { UsageCalendarExportInputSchema } from '../../usage/usageCalendarExport.js';
import { UsageModelPriceReadInputSchema, UsageModelPriceReadResultSchema } from '../../usage/usageModelPriceDelivery.js';
import type { InputFieldHint } from '../../inputs/inputFields.js';
import type { z } from '../../zodRuntimePolicy.js';
import type { UsageActionId } from '../../usage/usageActionIdsV1.js';
import { UsageNativeImportCoverageResultSchema } from '../../usage/usageNativeImportCoverage.js';

export { USAGE_ACTION_IDS, type UsageActionId } from '../../usage/usageActionIdsV1.js';

const common = {
  safety: 'safe', sideEffectClass: 'read', requiredAuthority: 'account_automation', executionPlacement: 'account',
  placements: [], surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
  cli: { commands: [], acceptsServerId: true },
} satisfies Pick<PreNormalizedActionSpec, 'safety' | 'sideEffectClass' | 'requiredAuthority' | 'executionPlacement' | 'placements' | 'surfaces' | 'cli'>;

const priceFields = [{ path: 'modelIds', title: 'Exact model ids', widget: 'text_list', listSeparator: 'newline' },
  { path: 'includeCatalog', title: 'Include the whole price list', widget: 'boolean' }] as const satisfies readonly InputFieldHint[];
const recapSourceSelectionField = { path: 'sourceSelection', title: 'Private usage sources', widget: 'select',
  options: [{ value: 'whole_usage', label: 'Whole usage' }, { value: 'happier_only', label: 'Happier only' }] } satisfies InputFieldHint;
const recapAppearanceFields = [
  { path: 'style', title: 'Style', widget: 'select', options: USAGE_RECAP_STYLES.map(value => ({ value, label: value })) },
  { path: 'format', title: 'Format', widget: 'select', options: USAGE_RECAP_FORMATS.map(value => ({ value, label: value })) },
  { path: 'selectedFields', title: 'Selected fields', widget: 'text_list', listSeparator: 'newline' },
] satisfies InputFieldHint[];
const privateRecapFields = [{ path: 'query', title: 'Private Usage query', widget: 'json', required: true,
  inputType: { hostType: 'usageQuery' } }, recapSourceSelectionField, ...recapAppearanceFields] satisfies InputFieldHint[];
const publicRecapFields = [{ path: 'source', title: 'Public source', widget: 'json', required: true },
  ...recapAppearanceFields] satisfies InputFieldHint[];
const recapDeliveryField = { path: 'intent', title: 'Delivery', widget: 'select', required: true,
  options: ['copy', 'save', 'share'].map(value => ({ value, label: value })) } satisfies InputFieldHint;

type UsageActionSpec<Id extends UsageActionId | typeof USAGE_NATIVE_IMPORT_COVERAGE_ACTION_ID_V1, Input extends z.ZodMiniType, Output extends z.ZodMiniType> =
  Omit<PreNormalizedActionSpec, 'id' | 'inputSchema' | 'outputSchema' | 'surfaceBindings'> & Readonly<{
    id: Id; inputSchema: Input; outputSchema: Output;
  }>;

// Keep per-id schema correlations without expanding schema implementations into
// the factory's inferred declaration, matching the Execution Run spec boundary.
export type UsageActionSpecs = readonly [
  UsageActionSpec<typeof USAGE_HISTORY_ACTION_IDS.read, typeof UsageHistoryReadInputSchema, typeof UsageHistoryReadStateSchema>,
  UsageActionSpec<typeof USAGE_PUBLIC_RECAP_ACTION_IDS.deliver, typeof UsageRecapPublicDeliveryInputSchema, typeof UsageRecapDeliveryResultSchema>,
  UsageActionSpec<typeof USAGE_PRIVATE_RECAP_ACTION_IDS.deliver, typeof UsageRecapPrivateDeliveryInputSchema, typeof UsageRecapDeliveryResultSchema>,
  UsageActionSpec<typeof USAGE_PRICE_ACTION_IDS.get, typeof UsageModelPriceReadInputSchema, typeof UsageModelPriceReadResultSchema>,
  UsageActionSpec<typeof USAGE_PRICE_ACTION_IDS.refresh, typeof UsageModelPriceReadInputSchema, typeof UsageModelPriceReadResultSchema>,
  UsageActionSpec<typeof USAGE_NATIVE_IMPORT_COVERAGE_ACTION_ID_V1, typeof UsageSourceInventoryScopeSchema, typeof UsageNativeImportCoverageResultSchema>,
  UsageActionSpec<typeof USAGE_CALENDAR_EXPORT_ACTION_ID_V1, typeof UsageCalendarExportInputSchema, typeof UsageFileResultSchema>,
  UsageActionSpec<typeof USAGE_PUBLIC_RECAP_ACTION_IDS.export, typeof UsageRecapPublicComposeInputSchema, typeof UsageRecapExportResultSchema>,
  UsageActionSpec<typeof USAGE_PRIVATE_RECAP_ACTION_IDS.export, typeof UsageRecapPrivateComposeInputSchema, typeof UsageRecapExportResultSchema>,
  UsageActionSpec<typeof USAGE_PUBLIC_RECAP_ACTION_IDS.compose, typeof UsageRecapPublicComposeInputSchema, typeof UsageRecapComposeResultSchema>,
  UsageActionSpec<typeof USAGE_PRIVATE_RECAP_ACTION_IDS.compose, typeof UsageRecapPrivateComposeInputSchema, typeof UsageRecapComposeResultSchema>,
  UsageActionSpec<typeof USAGE_QUERY_ACTION_ID_V1, typeof UsageQueryBatchInputSchema, typeof UsageQueryBatchResultSchema>,
  UsageActionSpec<typeof USAGE_EXPORT_ACTION_ID_V1, typeof UsageExportInputSchema, typeof UsageFileResultSchema>,
];

function createUsageActionSpecs(): UsageActionSpecs {
  return [
  { ...common, id: USAGE_HISTORY_ACTION_IDS.read, sessionAllowedOutcome: false, approval: { result: 'none' }, title: 'Read Usage history',
    sideEffectClass: 'write', executionPlacement: 'client',
    description: 'Explicitly read missing Session facts for a selected Usage window, observe its progress, or cancel its admitted local read. Derived facts persist through the Session content owner.',
    bindings: { mcpToolName: 'usage_history_read' }, inputSchema: UsageHistoryReadInputSchema, outputSchema: UsageHistoryReadStateSchema,
    inputHints: { description: 'Collect missing usage details from Sessions for a selected period, check progress or stop the read.', fields: [{ path: 'query', title: 'Usage query', widget: 'json', required: true, inputType: { hostType: 'usageQuery' } },
      { path: 'operation', title: 'Operation', widget: 'select', options: USAGE_HISTORY_OPERATIONS.map(value => ({ value, label: value })) }] } },
  { ...common, id: USAGE_PUBLIC_RECAP_ACTION_IDS.deliver, approval: {result: 'none'}, title: 'Copy, save or share a usage recap',
    approvalPolicy: { uiConfirmation: 'direct' }, approvalPresentation: usageRecapReview,
    safety: 'danger', sideEffectClass: 'external', executionPlacement: 'client',
    description: 'Compose and render selected admitted facts, then perform the explicit device delivery intent. Cancellation and unconfirmed system-sheet outcomes are reported without claiming delivery. Native Save opens the system sheet; it does not promise a photo-library write.',
    bindings: { mcpToolName: 'usage_recap_deliver' }, inputSchema: UsageRecapPublicDeliveryInputSchema, outputSchema: UsageRecapDeliveryResultSchema,
    inputHints: { description: 'Render a recap from your published Usage and copy, save or share it on this device.', fields: [...publicRecapFields, recapDeliveryField] } },
  { ...common, id: USAGE_PRIVATE_RECAP_ACTION_IDS.deliver, approval: { result: 'none' }, title: 'Copy, save or share a private usage recap',
    approvalPolicy: { uiConfirmation: 'direct' }, approvalPresentation: usageRecapReview, safety: 'danger', sideEffectClass: 'external', executionPlacement: 'client',
    description: 'Compose and render selected authorized private Usage facts, then perform the explicit device delivery intent. Cancellation and unconfirmed system-sheet outcomes do not claim delivery. Caller-provided bytes and paths are refused.',
    bindings: { mcpToolName: 'usage_recap_private_deliver' }, inputSchema: UsageRecapPrivateDeliveryInputSchema, outputSchema: UsageRecapDeliveryResultSchema,
    inputHints: { description: 'Render a recap from your selected private Usage and copy, save or share it on this device.', fields: [...privateRecapFields, recapDeliveryField] } },
  { ...common, id: USAGE_PRICE_ACTION_IDS.get, approval: {result: 'none'}, title: 'Read model prices',
    serverTransport: { method: 'GET', path: '/v1/account/usage/prices' },
    description: 'Read public standard API prices and provenance. Every caller receives modelCount and provenance by default. Supply modelIds to select the catalog entries needed to price those models, or includeCatalog: true for the full catalog. Unknown model ids remain absent. Account data is never sent to the price source.',
    bindings: { mcpToolName: 'usage_prices_get' }, inputSchema: UsageModelPriceReadInputSchema, outputSchema: UsageModelPriceReadResultSchema,
    inputHints: { description: 'See public model API prices and where the prices came from.', fields: priceFields } },
  { ...common, id: USAGE_PRICE_ACTION_IDS.refresh, approval: {result: 'none'}, title: 'Refresh model prices', sideEffectClass: 'write', changesAccount: false,
    serverTransport: { method: 'POST', path: '/v1/account/usage/prices/refresh' },
    description: 'Fetch and cache the fixed public LiteLLM catalog when server configuration permits it. Every caller receives modelCount and provenance by default. Supply modelIds to select the catalog entries needed to price those models, or includeCatalog: true for the full catalog. Unknown model ids remain absent. No Account or session data is sent; failure retains cached or bundled prices with visible provenance.',
    bindings: { mcpToolName: 'usage_prices_refresh' }, inputSchema: UsageModelPriceReadInputSchema, outputSchema: UsageModelPriceReadResultSchema,
    inputHints: { description: 'Fetch the latest public model price catalog without sending your Account or Session data.', fields: priceFields } },
  { ...common, id: USAGE_NATIVE_IMPORT_COVERAGE_ACTION_ID_V1, approval: { result: 'none' }, title: 'Read native usage import coverage',
    serverTransport: { method: 'POST', path: '/v2/usage/sources/import-coverage' },
    description: 'Read the Account’s accepted native usage record count, coverage dates and latest receipt by Machine and Agent. Works while the source Machine is offline. Supply agents, machines or accounting sources to narrow the read.',
    bindings: { mcpToolName: 'usage_sources_import_coverage' },
    inputSchema: UsageSourceInventoryScopeSchema, outputSchema: UsageNativeImportCoverageResultSchema,
    inputHints: { description: 'See how much usage was imported, when it was collected and which Machine and Agent it came from.', fields: [
      { path: 'agents', title: 'Agent ids', widget: 'text_list', listSeparator: 'newline' },
      { path: 'machines', title: 'Machine ids', widget: 'text_list', listSeparator: 'newline' },
      { path: 'sources', title: 'Accounting source ids', widget: 'text_list', listSeparator: 'newline' },
    ] } },
  { ...common, id: USAGE_CALENDAR_EXPORT_ACTION_ID_V1, returnsContent: 'none', approval: {result: 'none'}, title: 'Export usage calendar',
    requesterAccountContentDemandForInput: () => 'own-account',
    description: 'Return calendar file bytes for explicitly selected admitted quota resets and subscription renewals. This does not connect to or write a calendar service.',
    bindings: { mcpToolName: 'usage_calendar_export' }, inputSchema: UsageCalendarExportInputSchema, outputSchema: UsageFileResultSchema,
    inputHints: { description: 'Export selected quota resets and subscription renewals as a calendar file.', fields: [{ path: 'query', title: 'Usage query', widget: 'json', required: true, inputType: { hostType: 'usageQuery' } },
      { path: 'selectedEvents', title: 'Selected reset and renewal facts', widget: 'json', required: true }] } },
  { ...common, id: USAGE_PUBLIC_RECAP_ACTION_IDS.export, returnsContent: 'none', approval: {result: 'none'}, title: 'Export a usage recap', executionPlacement: 'client',
    description: 'Render the captured Account’s current admitted public profile and return PNG file bytes without reading private Usage. Headless callers receive compose data with explicit image unavailability. Save, Copy and Share require explicit delivery.',
    bindings: { mcpToolName: 'usage_recap_export' }, inputSchema: UsageRecapPublicComposeInputSchema, outputSchema: UsageRecapExportResultSchema,
    inputHints: { description: 'Create a PNG recap from the Usage shared on your public profile.', fields: publicRecapFields } },
  { ...common, id: USAGE_PRIVATE_RECAP_ACTION_IDS.export, returnsContent: 'none', approval: { result: 'none' }, titleKey: "actionPresentation.titles.usage_recap_export", title: 'Export a private usage recap', executionPlacement: 'client',
    description: 'Render an authorized selected-field private Usage query and return PNG file bytes. Headless callers receive compose data with explicit image unavailability. Save, Copy and Share require explicit delivery.',
    bindings: { mcpToolName: 'usage_recap_private_export' }, inputSchema: UsageRecapPrivateComposeInputSchema, outputSchema: UsageRecapExportResultSchema,
    inputHints: { description: 'Create a PNG recap of the private Usage fields you choose.', fields: privateRecapFields } },
  { ...common, id: USAGE_PUBLIC_RECAP_ACTION_IDS.compose, approval: {result: 'none'}, title: 'Compose a usage recap',
    description: 'Compose a selected-field preview from the captured Account’s current admitted public profile without reading private Usage. Private names and dollars are refused. This produces data without opening a share sheet or publishing.',
    bindings: { mcpToolName: 'usage_recap_compose' }, inputSchema: UsageRecapPublicComposeInputSchema, outputSchema: UsageRecapComposeResultSchema,
    inputHints: { description: 'Preview a recap from the Usage you already shared on your profile.', fields: publicRecapFields } },
  { ...common, id: USAGE_PRIVATE_RECAP_ACTION_IDS.compose, approval: { result: 'none' }, titleKey: "actionPresentation.titles.usage_recap_compose", title: 'Compose a private usage recap',
    description: 'Compose a selected-field preview from an authorized private Usage query. Names and dollars are excluded by default. Missing detail stays unavailable. This produces data without opening a share sheet or publishing.',
    bindings: { mcpToolName: 'usage_recap_private_compose' }, inputSchema: UsageRecapPrivateComposeInputSchema, outputSchema: UsageRecapComposeResultSchema,
    inputHints: { description: 'Preview selected private Usage details. Names and spending are left out by default.', fields: privateRecapFields } },
  { ...common, id: USAGE_QUERY_ACTION_ID_V1, returnsContent: 'none', approval: {result: 'none'}, title: 'Query usage', description: 'Read the current authorized personal usage snapshot for a batch of independently resolved queries. To match the App, use accounting.totals.tokens.measured.total when present. The reported accounting.totals.tokens.total can be lower because it excludes records with token parts but no reported total. Relative periods such as today start at midnight UTC unless timeZoneOffsetMinutes gives the person\'s offset, in minutes east of UTC (60 for UTC+1), as the App does. For a Session you can view but do not own, the figures show usage from your own account in that Session. Source harvesting and vendor refresh do not block this read. Broad Agent/MCP replies return accounting totals, breakdowns and Work summary counts. Select one Session with session to read Work links, allocations and transcript detail. Resolve each allocation contributionId in accounting.contributions. When rich Work exceeds the response envelope, links, branches and typed unread counts can remain with workSessionDetail named in incomplete.omittedSections. The response omits per-Session Work detail across the reply, largest first, before dropping any Work link list. Narrow period and filters and select include flags or workProjection: summary to request only needed facts. Omitted evidence names narrow_query recovery. Summary accounting remains admitted, not truncated.',
    bindings: { mcpToolName: 'usage_query' }, inputSchema: UsageQueryBatchInputSchema, outputSchema: UsageQueryBatchResultSchema,
    inputHints: { description: 'See personal usage totals and breakdowns for the selected time and filters.', fields: [{ path: 'queries', title: 'Usage queries', widget: 'json', required: true }] } },
  { ...common, id: USAGE_EXPORT_ACTION_ID_V1, returnsContent: 'none', approval: {result: 'none'}, title: 'Export usage', description: 'Serialize explicitly selected authorized usage facts as JSON, CSV or text file bytes. Local Save, Copy and Share remain explicit client operations.',
    bindings: { mcpToolName: 'usage_export' }, inputSchema: UsageExportInputSchema, outputSchema: UsageFileResultSchema,
    inputHints: { description: 'Export selected usage data as JSON, CSV or text.', fields: [{ path: 'query', title: 'Usage query', widget: 'json', required: true, inputType: { hostType: 'usageQuery' } },
      { path: 'format', title: 'Format', widget: 'select', required: true, options: [{ value: 'json', label: 'JSON' }, { value: 'csv', label: 'CSV' }, { value: 'text', label: 'Text' }] },
      { path: 'fields', title: 'Selected facts', widget: 'text_list', listSeparator: 'newline', required: true }] } },
] as const satisfies readonly PreNormalizedActionSpec[];
}

export const USAGE_ACTION_SPECS: UsageActionSpecs = lazyActionSpecArray(createUsageActionSpecs);
