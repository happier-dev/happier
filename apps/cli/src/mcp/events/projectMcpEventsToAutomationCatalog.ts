import { computeCanonicalDomainSeparatedHexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import {
  AutomationEligibleEventsCatalogV1Schema,
  projectAutomationEligibleEventsCatalogV1,
  type AutomationEligibleEventCatalogEntryV1,
} from '@happier-dev/protocol/daemon/automationEligibleEvents';
import type { AutomationObservationTransportKindV1 } from '@happier-dev/protocol/automations/automationEventDeclarationV1';
import {
  McpEventDefinitionV1Schema,
  McpUntrustedExternalEventEnvelopeV1Schema,
  SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
  type McpEventDeliveryModeV1,
  type McpEventDefinitionV1,
  type McpEventsListResult,
} from '@happier-dev/protocol/mcp/protocol2026V1';
import {
  PluginJsonSchemaV2Schema,
  type PluginJsonSchemaV2,
} from '@happier-dev/protocol/plugins/contributions/publicTypes';
import type { PluginSourceCustodyV1 } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import type { PluginWebhookEndpointAuthoringSetupV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { embedProtocolJsonSchema } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { zodSchemaToJsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';

export const DEFAULT_MCP_EVENTS_PLUGIN_ID = SEP3415_MCP_EVENTS_PLUGIN_ID_V1;
export const DEFAULT_MCP_EVENTS_OCCURRENCE_ID = 'mcp-events-runtime-v1' as const;
export const DEFAULT_MCP_EVENTS_SETUP_ACTION_LOCAL_ID = 'mcp-event-setup' as const;
export const DEFAULT_MCP_EVENTS_HISTORY_GAP_RESET_ACTION_LOCAL_ID = 'mcp-event-history-gap-reset' as const;

const DEFAULT_MCP_EVENTS_SOURCE_CUSTODY: PluginSourceCustodyV1 = {
  kind: 'bundled_first_party',
  packagedRuntime: {
    kind: 'source_declaration',
    packageName: '@happier-dev/cli',
  },
};

function sanitizeLocalIdSegment(raw: string, fallback: string): string {
  const normalized = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
  return normalized.length > 0 ? normalized : fallback;
}

export function buildMcpEventContributionLocalId(serverId: string, eventName: string): string {
  const server = sanitizeLocalIdSegment(serverId, 'mcp-server').slice(0, 40);
  const event = sanitizeLocalIdSegment(eventName, 'event').slice(0, 40);
  const digest = computeCanonicalDomainSeparatedHexDigest('happier.mcp.event.contribution.v1', [serverId, eventName]);
  return `mcp/${server}/${event}-${digest.slice(0, 20)}`;
}

function mapDeliveryModesToObservationTransports(
  delivery: readonly McpEventDeliveryModeV1[] | undefined,
  hasWebhookContribution: boolean,
): AutomationObservationTransportKindV1[] {
  const rawModes: readonly McpEventDeliveryModeV1[] =
    delivery && delivery.length > 0 ? delivery : ['push', 'poll'];
  const result: AutomationObservationTransportKindV1[] = [];
  const pushUnique = (kind: AutomationObservationTransportKindV1) => {
    if (!result.includes(kind)) result.push(kind);
  };
  for (const mode of rawModes) {
    if (mode === 'push') pushUnique('socket');
    else if (mode === 'poll') pushUnique('checkpointedPull');
    else if (mode === 'webhook' && hasWebhookContribution) pushUnique('durablePush');
  }
  return result;
}

function parseOptionalJsonSchema(raw: Record<string, unknown> | undefined): PluginJsonSchemaV2 | undefined {
  if (!raw) return undefined;
  const parsed = PluginJsonSchemaV2Schema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/** Automation admits the wrapped observation, with the upstream schema under `data`. */
let baseUntrustedEventSchema: PluginJsonSchemaV2 | undefined;
function buildUntrustedEventSchema(data: PluginJsonSchemaV2 = {}): PluginJsonSchemaV2 {
  const base = baseUntrustedEventSchema ??= PluginJsonSchemaV2Schema.parse(zodSchemaToJsonSchemaObject(
    McpUntrustedExternalEventEnvelopeV1Schema, { target: 'draft-7' },
  ));
  return {
    ...base, additionalProperties: false,
    properties: { ...base.properties, data: embedProtocolJsonSchema(data, ['properties', 'data']) },
  };
}

function buildSourceConfigSchema(
  serverId: string,
  eventName: string,
  inputSchema: PluginJsonSchemaV2 | undefined,
): PluginJsonSchemaV2 {
  return {
    type: 'object',
    properties: {
      serverId: { type: 'string', const: serverId },
      eventName: { type: 'string', const: eventName },
      input: inputSchema ? embedProtocolJsonSchema(inputSchema, ['properties', 'input']) : { type: 'object' },
    },
    required: ['serverId', 'eventName'],
    additionalProperties: false,
  };
}

export type ProjectMcpEventsToAutomationCatalogParams = Readonly<{
  serverId: string;
  serverTitle?: string;
  events: readonly McpEventDefinitionV1[];
  pluginId?: string;
  occurrenceId?: string;
  sourceCustody?: PluginSourceCustodyV1;
  setupActionLocalId?: string;
  historyGapResetActionLocalId?: string;
  webhookContributionLocalId?: string;
  webhookEndpointSetup?: PluginWebhookEndpointAuthoringSetupV1;
  observationBinding?: AutomationEligibleEventCatalogEntryV1['observationBinding'];
}>;

/**
 * Projects SEP-3415 `events/list` descriptors into Happier's canonical
 * `AutomationEligibleEventsCatalogV1` (`pluginEvent` trigger source; UI label
 * "MCP event") with zero second scheduler.
 */
export function projectMcpEventsToAutomationCatalog(
  params: ProjectMcpEventsToAutomationCatalogParams,
): AutomationEligibleEventCatalogEntryV1[] {
  const pluginId = params.pluginId ?? DEFAULT_MCP_EVENTS_PLUGIN_ID;
  const occurrenceId = params.occurrenceId ?? DEFAULT_MCP_EVENTS_OCCURRENCE_ID;
  const sourceCustody = params.sourceCustody ?? DEFAULT_MCP_EVENTS_SOURCE_CUSTODY;
  const setupActionLocalId = params.setupActionLocalId ?? DEFAULT_MCP_EVENTS_SETUP_ACTION_LOCAL_ID;
  const historyGapResetActionLocalId =
    params.historyGapResetActionLocalId ?? DEFAULT_MCP_EVENTS_HISTORY_GAP_RESET_ACTION_LOCAL_ID;
  const webhookContributionRef = params.webhookContributionLocalId
    ? { pluginId, localId: params.webhookContributionLocalId }
    : undefined;
  const serverLabel = params.serverTitle?.trim() || params.serverId.trim();


  const entries: AutomationEligibleEventCatalogEntryV1[] = [];
  for (const rawEvent of params.events) {
    const event = McpEventDefinitionV1Schema.parse(rawEvent);
    const localId = buildMcpEventContributionLocalId(params.serverId, event.name);
    const transports = mapDeliveryModesToObservationTransports(
      event.delivery,
      webhookContributionRef !== undefined,
    );
    // The eligible catalog requires a transport we can actually configure.
    if (transports.length === 0) continue;
    const supportsDurablePush = transports.includes('durablePush');
    const supportsHistoryGapReset =
      transports.includes('checkpointedPull') || supportsDurablePush;
    const inputSchema = parseOptionalJsonSchema(event.inputSchema);
    const payloadSchema = buildUntrustedEventSchema(parseOptionalJsonSchema(event.payloadSchema));
    const sourceConfigSchema = buildSourceConfigSchema(params.serverId, event.name, inputSchema);
    const description = event.description?.trim() ? event.description.trim() : null;

    const setupActionRef = { pluginId, localId: setupActionLocalId };
    const historyGapResetActionRef = supportsHistoryGapReset
      ? { pluginId, localId: historyGapResetActionLocalId }
      : undefined;

    entries.push({
      event: {
        id: `${pluginId}/${localId}`,
        identity: { pluginId, localId },
        occurrenceId,
        sourceCustody,
        title: `MCP event · ${serverLabel}: ${event.name}`,
        description,
        payloadSchema,
        automation: {
          v: 1,
          eligible: true,
          source: {
            sourceContractVersion: 1,
            supportedObservationTransports: transports,
            ...(supportsDurablePush && webhookContributionRef ? { webhookContributionRef } : {}),
            sourceConfigSchema,
            setupActionRef,
            ...(historyGapResetActionRef ? { historyGapResetActionRef } : {}),
          },
        },
      },
      setupAction: {
        id: `${pluginId}/${setupActionLocalId}`,
        identity: setupActionRef,
        occurrenceId,
        title: `Configure MCP event (${event.name})`,
        description: `Configure SEP-3415 event subscription for ${serverLabel}: ${event.name}`,
        inputSchema: sourceConfigSchema,
        inputHints: null,
      },
      ...(historyGapResetActionRef
        ? {
            historyGapResetAction: {
              id: `${pluginId}/${historyGapResetActionLocalId}`,
              identity: historyGapResetActionRef,
              occurrenceId,
              title: `Reset MCP event checkpoint (${event.name})`,
              description: `Reset replay cursor after a history gap on ${serverLabel}: ${event.name}`,
              inputSchema: {
                type: 'object',
                properties: {
                  serverId: { type: 'string', const: params.serverId },
                  eventName: { type: 'string', const: event.name },
                },
                required: ['serverId', 'eventName'],
                additionalProperties: false,
              },
              inputHints: null,
            },
          }
        : {}),
      ...(supportsDurablePush && params.webhookEndpointSetup
        ? { webhookEndpointSetup: params.webhookEndpointSetup }
        : {}),
      ...(params.observationBinding ? { observationBinding: params.observationBinding } : {}),
    });
  }

  return AutomationEligibleEventsCatalogV1Schema.parse(
    projectAutomationEligibleEventsCatalogV1(entries),
  );
}

export type McpEventsListTransport = Readonly<{
  listEvents(params?: Readonly<{ cursor?: string }>, signal?: AbortSignal): Promise<McpEventsListResult>;
}>;

const MAX_EVENTS_LIST_PAGES = 100;

/**
 * Discovers all SEP-3415 events advertised by a connected MCP server via
 * `events/list` pagination and projects them into `AutomationEligibleEventsCatalogV1`.
 */
export async function discoverMcpAutomationEligibleEvents(
  params: Omit<ProjectMcpEventsToAutomationCatalogParams, 'events'> & Readonly<{
    transport: McpEventsListTransport;
    signal?: AbortSignal;
  }>,
): Promise<AutomationEligibleEventCatalogEntryV1[]> {
  return projectMcpEventsToAutomationCatalog({ ...params, events: await discoverMcpEventDefinitions(params) });
}

export async function discoverMcpEventDefinitions(params: Readonly<{ transport: McpEventsListTransport; signal?: AbortSignal }>): Promise<McpEventDefinitionV1[]> {
  const discovered: McpEventDefinitionV1[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;

  for (let page = 0; page < MAX_EVENTS_LIST_PAGES; page += 1) {
    params.signal?.throwIfAborted();
    const result = await params.transport.listEvents(
      cursor !== undefined ? { cursor } : undefined,
      params.signal,
    );
    discovered.push(...result.events);
    if (!result.nextCursor || seenCursors.has(result.nextCursor)) {
      break;
    }
    seenCursors.add(result.nextCursor);
    cursor = result.nextCursor;
  }

  return discovered;
}
