import { lazyActionSpecArray } from './lazyActionSpecValue.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import type { PreNormalizedActionSpec } from './actionSpecs.js';
import { actionInputServerId } from './specs/definition.js';
import { SessionOpenDestinationSchema } from './sessionOpenDestination.js';
import { PaneTabAddressSchema, WorkspaceOwnedTabAddressSchema } from './workspaceActionFamily.js';

const id = z.string().check(z.trim(), z.minLength(1));
const scope = { accountId: id, serverId: id };

/** Closed device-local presentation addresses; pane identity stays opaque to Actions. */
export const DesktopWindowTargetSchema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('home'), ...scope }),
  z.strictObject({ kind: z.literal('session'), ...scope, sessionId: id, destination: z.optional(SessionOpenDestinationSchema) }),
  z.extend(z.partial(WorkspaceOwnedTabAddressSchema, { layoutId: true }), { destination: z.optional(SessionOpenDestinationSchema) }),
  z.strictObject({ kind: z.literal('destination'), ...scope, layoutId: z.optional(id), href: id, backHref: z.optional(id) }),
  z.extend(PaneTabAddressSchema, { resourceId: z.optional(id) }),
]));
export const DesktopWindowsOpenInputSchema = lazyZodSchema(() => z.strictObject({
  target: DesktopWindowTargetSchema,
  windowId: z.optional(id),
  chrome: z.optional(z.literal('full')),
}).check(z.refine(input => input.chrome === 'full'
  ? input.target.kind !== 'workspaceTab' && input.target.kind !== 'paneTab'
  : input.target.kind !== 'home', { message: 'Full windows accept Home, Session or destination targets; Home requires full chrome' })));
export const DesktopWindowsOpenResultSchema = lazyZodSchema(() => z.union([
  z.strictObject({ status: z.enum(['opened', 'focused']), windowId: id,
    rect: z.optional(z.strictObject({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })),
  }),
  z.strictObject({ status: z.literal('cancelled') }),
]));
export type DesktopWindowTarget = z.infer<typeof DesktopWindowTargetSchema>;
export type DesktopWindowsOpenInput = z.infer<typeof DesktopWindowsOpenInputSchema>;
export type DesktopWindowsOpenResult = z.infer<typeof DesktopWindowsOpenResultSchema>;

function createDesktopWindowsActionSpecs() {
  return [{
  id: 'desktop.windows.open', approval: { result: 'optional', flow: 'deferred' },
  title: 'Open in a desktop window',
  description: 'Move a qualified workspace or pane tab, or open a destination in the answering desktop. Full chrome opens an independent workspace; an explicit window id retargets it.',
  safety: 'safe', sideEffectClass: 'external', requiredAuthority: 'account_automation', executionPlacement: 'client',
  invocationServerIdForInput: actionInputServerId(DesktopWindowsOpenInputSchema, (input) => input.target.serverId),
  placements: [], bindings: { mcpToolName: 'desktop_windows_open', voiceClientToolName: 'openDesktopWindow' },
  surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
  cli: { acceptsServerId: true, commands: [{ path: ['desktop', 'windows', 'open'], visibility: 'canonical' }] },
  toolExposure: { agent: 'discoverable_only', mcp: 'discoverable_only' },
  inputSchema: DesktopWindowsOpenInputSchema, outputSchema: DesktopWindowsOpenResultSchema,
  inputHints: { description: 'Open the selected destination in a desktop window.', fields: [
    { path: 'target', title: 'Destination', widget: 'json', required: true },
    { path: 'windowId', title: 'Existing window', widget: 'text' },
    { path: 'chrome', title: 'Window', widget: 'select', options: [{ value: 'full', label: 'Full window' }] },
  ] },
}] as const satisfies readonly PreNormalizedActionSpec[];
}

export const DESKTOP_WINDOWS_ACTION_SPECS: ReturnType<typeof createDesktopWindowsActionSpecs> = lazyActionSpecArray(createDesktopWindowsActionSpecs);
