import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import type { BrowserBridgeActionIdV1 } from './actionIdsBrowser.js';

const Id = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
const TabId = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative()));

export const BrowserBridgeTabReferenceV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: Id,
  connectionId: Id,
  tabId: TabId,
}));
export type BrowserBridgeTabReferenceV1 = z.infer<typeof BrowserBridgeTabReferenceV1Schema>;

export const BrowserBridgeStatusInputV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: z.optional(Id),
  browserSessionId: z.optional(Id),
}));

/** Chrome's own tab group colours. */
export const BrowserBridgeTabGroupColorV1Schema = lazyZodSchema(() => z.enum([
  'grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange',
]));
export type BrowserBridgeTabGroupColorV1 = z.infer<typeof BrowserBridgeTabGroupColorV1Schema>;

/** One Chrome tab group as the extension last described it, beside Chrome's own events. */
export const BrowserBridgeTabGroupSummaryV1Schema = lazyZodSchema(() => z.strictObject({
  browserSessionId: Id,
  groupId: z.number().check(z.int()),
  title: z.string().check(z.trim(), z.minLength(1)),
  sessionId: z.optional(Id),
  /** Every tab in the group, the paused and skipped ones included. */
  tabCount: z.number().check(z.int(), z.nonnegative()),
  color: z.optional(BrowserBridgeTabGroupColorV1Schema),
  /** Tabs the person took back with Chrome's Cancel; they wait for Hand back. */
  pausedTabCount: z.optional(z.number().check(z.int(), z.positive())),
  /** Tabs Happier leaves alone: Chrome's own pages, or a page the Session's policy keeps out. */
  skippedTabs: z.optional(z.array(z.strictObject({
    tabId: TabId,
    title: z.string(),
    reason: z.enum(['browser_page', 'policy']),
  }))),
  /** The latest act on a page of the group. Typed text is never part of it. */
  lastStep: z.optional(z.strictObject({
    kind: z.enum(['click', 'type', 'scroll', 'open']),
    target: z.optional(z.string()),
    at: z.number(),
  })),
}));
export type BrowserBridgeTabGroupSummaryV1 = z.infer<typeof BrowserBridgeTabGroupSummaryV1Schema>;

export const BrowserBridgeStatusResultV1Schema = lazyZodSchema(() => z.strictObject({
  status: z.enum(['connected', 'disconnected', 'not_installed', 'policy_disabled']),
  browserName: z.optional(z.string().check(z.trim(), z.minLength(1))),
  // Effective for the admitted scope. The native connection retains its physical capability.
  supportsCdpAutomation: z.optional(z.boolean()),
  attachedTabCount: z.number().check(z.int(), z.nonnegative()),
  groups: z.optional(z.array(BrowserBridgeTabGroupSummaryV1Schema)),
}));
export type BrowserBridgeStatusResultV1 = z.infer<typeof BrowserBridgeStatusResultV1Schema>;

/** Park a Machine-scoped status read until the bridge reports different facts. */
export const BrowserBridgeStatusWatchRequestV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: Id,
  browserSessionId: BrowserBridgeStatusInputV1Schema.shape.browserSessionId,
  known: BrowserBridgeStatusResultV1Schema,
}));

export const BrowserBridgeInstallHostInputV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: z.optional(Id),
  browsers: z.optional(z.array(Id)),
  extensionIds: z.optional(z.array(Id)),
}));

export const BrowserBridgeInstallHostResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('installed'),
    writtenPaths: z.array(z.string().check(z.minLength(1))),
  }),
  z.strictObject({
    status: z.literal('unavailable'),
    code: z.enum(['platform_unsupported', 'permission_denied', 'install_failed']),
    message: z.optional(z.string().check(z.trim(), z.minLength(1))),
  }),
]));

/** Undoes the installation for every supported browser on the Machine; they share one launcher. */
export const BrowserBridgeRemoveHostInputV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: z.optional(Id),
}));

export const BrowserBridgeRemoveHostResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('removed'),
    /** Empty when nothing was installed. */
    removedPaths: z.array(z.string().check(z.minLength(1))),
  }),
  z.strictObject({
    status: z.literal('unavailable'),
    code: z.enum(['permission_denied', 'remove_failed']),
    message: z.optional(z.string().check(z.trim(), z.minLength(1))),
  }),
]));

export const BrowserBridgeAttachTabInputV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: z.optional(Id),
  browserSessionId: Id,
  viewId: z.optional(Id),
  tabId: TabId,
  connectionId: z.optional(Id),
  sessionLabel: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));

export const BrowserBridgeAttachTabResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('attached'),
    targetId: Id,
    sessionId: z.optional(Id),
    mine: z.literal(false),
  }),
  z.strictObject({
    status: z.literal('failed'),
    errorCode: z.enum(['permission_denied', 'adapter_unavailable', 'user_revoked', 'tab_not_found', 'url_scheme_blocked']),
    message: z.string().check(z.trim(), z.minLength(1)),
  }),
]));

export const BrowserBridgeDetachAllInputV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: z.optional(Id),
  browserSessionId: z.optional(Id),
}));

export const BrowserBridgeDetachAllResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('detached'),
    detachedCount: z.number().check(z.int(), z.nonnegative()),
  }),
  z.strictObject({
    status: z.literal('failed'),
    errorCode: z.enum(['permission_denied', 'adapter_unavailable']),
    message: z.string().check(z.trim(), z.minLength(1)),
  }),
]));

export const BrowserBridgeCaptureDestinationV1Schema = lazyZodSchema(() => z.enum([
  'active_session',
  'side_chat',
]));
export type BrowserBridgeCaptureDestinationV1 = z.infer<typeof BrowserBridgeCaptureDestinationV1Schema>;

export const BrowserBridgeCaptureToTargetInputV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: z.optional(Id),
  mode: z.enum(['tab', 'element', 'console']),
  destination: BrowserBridgeCaptureDestinationV1Schema,
  sessionId: z.optional(Id),
  url: z.optional(z.string().check(z.trim(), z.minLength(1))),
  title: z.optional(z.string()),
  payload: z.unknown(),
}));

export const BrowserBridgeCaptureToTargetResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('captured'),
    destination: BrowserBridgeCaptureDestinationV1Schema,
    sessionId: z.optional(Id),
    redacted: z.boolean(),
  }),
  z.strictObject({
    status: z.literal('failed'),
    errorCode: z.enum(['permission_denied', 'daemon_unavailable', 'target_unavailable', 'capture_target_unavailable']),
    message: z.string().check(z.trim(), z.minLength(1)),
  }),
]));

export type BrowserBridgeCustodyDecisionV1 =
  | Readonly<{ allowed: true }>
  | Readonly<{ allowed: false; errorCode: 'permission_denied'; message: string }>;

/**
 * Strict cross-person custody floor for `browser.bridge.attachTab`:
 * even when an `ApprovalProfileV1` sets `browser.bridge.attachTab` to `Allow`,
 * a non-custodian Account requester (`actorAccountId !== custodianAccountId`) is always refused.
 */
export function evaluateBrowserBridgeAttachTabCustody(input: Readonly<{
  actorAccountId?: string | null;
  custodianAccountId?: string | null;
}>): BrowserBridgeCustodyDecisionV1 {
  const custodian = input.custodianAccountId?.trim() ?? '';
  const actor = input.actorAccountId?.trim() ?? '';
  if (!custodian) {
    return {
      allowed: false,
      errorCode: 'permission_denied',
      message: 'Attaching a user browser tab requires a configured Machine custodianAccountId.',
    };
  }
  if (!actor || actor !== custodian) {
    return {
      allowed: false,
      errorCode: 'permission_denied',
      message: 'Attaching a user browser tab requires the Machine custodian account (actorAccountId must match custodianAccountId).',
    };
  }
  return { allowed: true };
}

export const BROWSER_BRIDGE_ACTION_INPUT_SCHEMAS = {
  'browser.bridge.status': BrowserBridgeStatusInputV1Schema,
  'browser.bridge.installHost': BrowserBridgeInstallHostInputV1Schema,
  'browser.bridge.removeHost': BrowserBridgeRemoveHostInputV1Schema,
  'browser.bridge.attachTab': BrowserBridgeAttachTabInputV1Schema,
  'browser.bridge.detachAll': BrowserBridgeDetachAllInputV1Schema,
  'browser.bridge.captureToTarget': BrowserBridgeCaptureToTargetInputV1Schema,
} as const satisfies Readonly<Record<BrowserBridgeActionIdV1, z.ZodMiniType>>;

export const BROWSER_BRIDGE_ACTION_OUTPUT_SCHEMAS = {
  'browser.bridge.status': BrowserBridgeStatusResultV1Schema,
  'browser.bridge.installHost': BrowserBridgeInstallHostResultV1Schema,
  'browser.bridge.removeHost': BrowserBridgeRemoveHostResultV1Schema,
  'browser.bridge.attachTab': BrowserBridgeAttachTabResultV1Schema,
  'browser.bridge.detachAll': BrowserBridgeDetachAllResultV1Schema,
  'browser.bridge.captureToTarget': BrowserBridgeCaptureToTargetResultV1Schema,
} as const satisfies Readonly<Record<BrowserBridgeActionIdV1, z.ZodMiniType>>;
