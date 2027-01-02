import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { ARTIFACT_GET_ACTION_ID_V1 } from '../../artifacts/artifactActionIdsV1.js';
import { ReportsBoardDigestEstimateResultV1Schema, ReportsBoardDigestInputV1Schema, ReportsBoardDigestResultV1Schema, REPORTS_BOARD_DIGEST_ACTION_ID_V1 } from '../../reports/reportDigestActionV1.js';
import type { PreNormalizedActionSpec } from './definition.js';

export const REPORTS_ACTION_SPECS_V1 = lazyActionSpecArray(() => Object.freeze([
  {
    id: REPORTS_BOARD_DIGEST_ACTION_ID_V1,
    title: 'Send board digest',
    description: 'Capture the Board’s current machine-readable declarative Widgets under the Workflow starter’s or direct caller’s Board access, then render one report Artifact and deliver it to that person’s selected notification channels.',
    sideEffectClass: 'write', changesAccount: true,
    safety: 'safe',
    requiredAuthority: 'account_automation',
    executionPlacement: 'machine',
    // A Data View on the Board reads its own Artifact. Home admits no other kind for it.
    executionChildEffects: [ARTIFACT_GET_ACTION_ID_V1],
    // The sheet's Send a test reaches the chosen Machine the way its schedule does.
    originalExecution: { daemonIngressSurfaces: ['cli', 'ui'] },
    requesterAccountContentDemandForInput: () => true,
    approval: { result: 'required' },
    placements: [],
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    bindings: { mcpToolName: 'reports_board_digest' },
    cli: { commands: [{ path: ['reports', 'board', 'digest'], visibility: 'canonical' }] },
    inputHints: { description: 'Create a report from the Board’s current Widgets and send it through the chosen notification channels.', title: 'Send board digest', fields: [
      { path: 'boardId', title: 'Board id', widget: 'text', required: true },
      { path: 'machineId', title: 'Machine id', widget: 'text', description: 'Select the executing Machine when running from a standalone client.' },
      { path: 'widgets', title: 'Widgets and excluded fields', widget: 'json',
        description: 'Select Board Widget instances by widgetId and provide optional excludeFields as lists of displayed field paths.' },
      { path: 'pricing', title: 'Cost estimate', widget: 'json',
        description: 'Use {"kind":"estimate"} to quote selected data sources without sending a digest.' },
      { path: 'channels', title: 'Send to', unsetLabel: 'Your delivery default', widget: 'multiselect', optionsSourceId: 'notifications.channels.available' },
      { path: 'channelDestinations', title: 'Channel destinations', widget: 'json',
        description: 'Saved Channels selections. When supplied, these replace the channel list.' },
      { path: 'message', title: 'Message', widget: 'textarea', description: 'Text sent with the digest. When empty, it says the Board’s digest is ready.' },
      { path: 'attachPdf', title: 'Attach a PDF', widget: 'boolean', description: 'Attaches the report as a PDF file. Destinations that take text only get the message.' },
      { path: 'discloseSnapshotToHomeForRender', title: 'Allow one-time Home rendering', widget: 'boolean',
        description: 'Home sees the frozen report snapshot plaintext in transit for this one render. It is not stored, and the persisted report Artifact stays encrypted.' },
    ] },
    inputSchema: ReportsBoardDigestInputV1Schema,
    outputSchema: lazyZodSchema(() => z.union([ReportsBoardDigestResultV1Schema, ReportsBoardDigestEstimateResultV1Schema])),
    sessionAllowedOutcome: false,
  } satisfies PreNormalizedActionSpec,
] as const));
