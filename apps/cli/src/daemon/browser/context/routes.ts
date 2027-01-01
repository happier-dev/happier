import { browserViewContextId } from '@happier-dev/protocol/browser/view/key';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveBrowserContextPrivacyDenial } from '@happier-dev/protocol/browser/context/privacy';
import type { BrowserContextAttachmentV1, BrowserContextItemV1, BrowserContextSnapshotV1 } from '@happier-dev/protocol/browser/context/v1';
import type { RuntimeActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import type { BrowserExistingProfile } from '../control/types';
import { RpcError } from '@happier-dev/protocol/rpc/errors';

import {
  createBrowserContextCaptureService,
  type BrowserContextCaptureGateResolver,
  type BrowserContextCaptureScope,
  type BrowserContextInputControlResolver,
  type BrowserContextSource,
  type BrowserContextCaptureResult,
} from './capture';
import {
  createBrowserContextAttachService,
  type BrowserContextAttachDestination,
} from './attach';
import { createBrowserContextItemStore } from './store';
import type { SidecarSummaryContextKind } from '../sidecar/context/capture';

export type BrowserContextRouteFailure = Readonly<{
  ok: false;
  errorCode: 'invalid_parameters' | 'runtime_action_disabled';
  error: string;
}>;

export type BrowserContextRouteResult =
  | BrowserContextItemV1
  | readonly BrowserContextItemV1[]
  | BrowserContextAttachmentV1
  | BrowserContextRouteFailure;

export type BrowserContextSnapshotRouteResult =
  | BrowserContextSnapshotV1
  | BrowserContextRouteFailure;

export type BrowserContextAccessTarget = Readonly<{
  browserSessionId: string;
  existingProfile?: BrowserExistingProfile;
}>;

export type BrowserContextRoutes = Readonly<{
  dispatch(actionId: RuntimeActionIdV1, input: unknown, scope?: BrowserContextCaptureScope): Promise<BrowserContextRouteResult>;
  /** Resolve the real saved item, including one a capture would replace. */
  resolveAccessTargets?(actionId: RuntimeActionIdV1, input: unknown): readonly BrowserContextAccessTarget[];
  /**
   * BA-2 combined rich agent snapshot — a single op returning the accessibility tree, interactive
   * elements (synthesized selectors + rects), visible text, a console summary, and a screenshot
   * reference together. Surfaced as a first-class route method (not a runtime-action `dispatch`
   * branch) so the headless agent automation path can request the whole context in one call without
   * adding a new action id to the contended SSOT arrays. Owner-bound + gate-checked like the other
   * pixel-bearing captures; the LANE-B egress chokepoint redacts before the payload leaves the device.
   *
   * Optional on the interface (additive): the canonical `createBrowserContextRoutes` always provides
   * it; lightweight consumers that only need the `dispatch` front door (and existing test fakes) need
   * not implement it.
   */
  captureSnapshot?(input: unknown, scope?: BrowserContextCaptureScope): Promise<BrowserContextSnapshotRouteResult>;
}>;

type ContextCaptureOperation = 'page' | 'screenshot' | 'selectedElement';

const SUMMARY_OPERATIONS: Readonly<Partial<Record<RuntimeActionIdV1, SidecarSummaryContextKind>>> = {
  'browser.context.captureNetworkSummary': 'browserNetworkSummary',
  'browser.context.captureConsoleSummary': 'browserConsoleSummary',
};

const CAPTURE_OPERATIONS: Readonly<Partial<Record<RuntimeActionIdV1, ContextCaptureOperation>>> = {
  'browser.context.capturePage': 'page',
  'browser.context.captureScreenshot': 'screenshot',
  'browser.context.captureSelectedElement': 'selectedElement',
};

// Attach destinations share the daemon's item store, egress owner and media release path.
const ATTACH_DESTINATIONS: Readonly<Partial<Record<RuntimeActionIdV1, BrowserContextAttachDestination>>> = {
  'browser.context.attachToComposer': 'composer',
  'browser.context.attachToAgentTurn': 'agentTurn',
};

const invalidParameters: BrowserContextRouteFailure = {
  ok: false,
  errorCode: 'invalid_parameters',
  error: 'invalid_parameters',
};

function disabled(reason: string): BrowserContextRouteFailure {
  return {
    ok: false,
    errorCode: 'runtime_action_disabled',
    error: `runtime_action_disabled:browser:${reason}`,
  };
}

type ParsedContextInput = Readonly<{
  browserSessionId: string;
  viewId: string;
  navigationGeneration?: number;
  contextId: string;
  annotationId?: string;
  includeDesignStyles?: boolean;
  wholePage?: boolean;
}>;

function parseContextInput(actionId: RuntimeActionIdV1, input: unknown): ParsedContextInput | null {
  const parsed = getActionSpec(actionId).inputSchema.safeParse(input ?? {});
  if (!parsed.success) return null;
  const data = parsed.data as Record<string, unknown>;
  const browserSessionId = typeof data.browserSessionId === 'string' ? data.browserSessionId : '';
  const viewId = typeof data.viewId === 'string' ? data.viewId : '';
  if (!browserSessionId || !viewId) return null;
  const navigationGeneration =
    typeof data.navigationGeneration === 'number' && Number.isInteger(data.navigationGeneration)
      ? data.navigationGeneration
      : undefined;
  const contextId = typeof data.contextId === 'string' && data.contextId.length > 0
    ? data.contextId
    : [browserSessionId, viewId, String(navigationGeneration ?? 0)].join('\0');
  const annotationId = typeof data.annotationId === 'string' && data.annotationId.length > 0
    ? data.annotationId
    : undefined;
  return {
    browserSessionId,
    viewId,
    navigationGeneration,
    contextId,
    ...(annotationId ? { annotationId } : {}),
    ...(typeof data.includeDesignStyles === 'boolean' ? { includeDesignStyles: data.includeDesignStyles } : {}),
    ...(typeof data.wholePage === 'boolean' ? { wholePage: data.wholePage } : {}),
  };
}

// BA-2: the combined snapshot is not a runtime-action `dispatch` leaf (no action id), so it has no
// per-action input schema. Validate the view-reference shape directly. `contextId` defaults to a
// deterministic per-view id when not supplied so a snapshot is always addressable.
function parseSnapshotInput(input: unknown): Readonly<{
  browserSessionId: string;
  viewId: string;
  navigationGeneration: number;
  contextId: string;
  includeScreenshot?: boolean;
}> | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const data = input as Record<string, unknown>;
  const browserSessionId = typeof data.browserSessionId === 'string' ? data.browserSessionId : '';
  const viewId = typeof data.viewId === 'string' ? data.viewId : '';
  if (!browserSessionId || !viewId) return null;
  const navigationGeneration =
    typeof data.navigationGeneration === 'number' && Number.isInteger(data.navigationGeneration)
      ? data.navigationGeneration
      : 0;
  const contextId = typeof data.contextId === 'string' && data.contextId.length > 0
    ? data.contextId
    : browserViewContextId({ browserSessionId, viewId, navigationGeneration });
  return {
    browserSessionId,
    viewId,
    navigationGeneration,
    contextId,
    ...(typeof data.includeScreenshot === 'boolean' ? { includeScreenshot: data.includeScreenshot } : {}),
  };
}

function mapCaptureResult(
  result: BrowserContextCaptureResult,
  options?: Readonly<{
    record?: (item: BrowserContextItemV1, profileId?: string) => boolean;
    requireCapture?: boolean;
  }>,
): BrowserContextRouteResult {
  if (result.status === 'denied') return disabled('browser_context_denied');
  if (result.status === 'unavailable' && result.failure) {
    const failure = result.failure;
    const error = result.item.disabledReason ?? failure.errorCode;
    throw Object.assign(new RpcError(error, failure.errorCode, failure.failureCause), {
      ok: false, errorCode: failure.errorCode, error, details: { retryable: failure.retryable },
    });
  }
  if (result.status === 'unavailable' && options?.requireCapture) {
    const refusal = disabled(result.item.disabledReason ?? 'browser_context_capture_failed');
    if (result.item.lifecycleState === 'sensitiveFieldsPresent') {
      const privacy = resolveBrowserContextPrivacyDenial(result.item.lifecycleState)!;
      const cause = projectActionFailureCauseV1({ code: privacy.reasonCode }, 'browser.context.captureScreenshot', { allowUnknownErrorCode: true });
      throw Object.assign(new RpcError(refusal.error, refusal.errorCode, cause), refusal);
    }
    return refusal;
  }
  if (options?.record?.(result.item, result.status === 'captured' ? result.profileId : undefined) === false) {
    return disabled('browser_context_capture_failed');
  }
  return result.item;
}

export function createBrowserContextRoutes(input: Readonly<{
  ownerAccountId: string;
  source: BrowserContextSource;
  now?: () => number;
  // Threaded from the single-owner daemon feature-gate. Read per publish so a server that
  // disables `browser.context` after construction fails capture closed.
  resolveGate?: BrowserContextCaptureGateResolver;
  resolveInputControl?: BrowserContextInputControlResolver;
  resolveSummaryNavigationGeneration?: (view: Readonly<{ browserSessionId: string; viewId: string }>) => number | undefined;
}>): BrowserContextRoutes {
  const service = createBrowserContextCaptureService({
    ownerAccountId: input.ownerAccountId,
    source: input.source,
    ...(input.now ? { now: input.now } : {}),
    ...(input.resolveGate ? { resolveGate: input.resolveGate } : {}),
    ...(input.resolveInputControl ? { resolveInputControl: input.resolveInputControl } : {}),
  });

  // The local store retains one item for attachment and releases shared media on clear.
  const store = createBrowserContextItemStore();
  const attachService = createBrowserContextAttachService({ store });

  return {
    resolveAccessTargets(actionId, rawInput) {
      const parsed = parseContextInput(actionId, rawInput);
      if (!parsed) return [];
      const captures = Boolean(SUMMARY_OPERATIONS[actionId] || CAPTURE_OPERATIONS[actionId]);
      const item = !captures && parsed.annotationId ? store.annotation(parsed.annotationId) : store.item(parsed.contextId);
      const source = item ? store.source(item.contextId) : undefined;
      const targets: BrowserContextAccessTarget[] = captures || !source ? [{ browserSessionId: parsed.browserSessionId }] : [];
      if (item && source) targets.push({ browserSessionId: source.browserSessionId,
        existingProfile: { adapterKind: item.sourceAdapterKind, ...(source.profileId ? { profileId: source.profileId } : {}) } });
      return targets;
    },
    async dispatch(actionId, rawInput, scope) {
      const parsed = parseContextInput(actionId, rawInput);
      if (!parsed) return invalidParameters;
      const previousItem = store.item(parsed.contextId);
      const record = (item: BrowserContextItemV1, profileId?: string) => store.record(item, {
        browserSessionId: parsed.browserSessionId, viewId: parsed.viewId,
        ...(profileId ? { profileId } : {}),
      }, { item: previousItem });

      const attachDestination = ATTACH_DESTINATIONS[actionId];
      if (attachDestination) {
        const item = parsed.annotationId ? store.annotation(parsed.annotationId) : store.item(parsed.contextId);
        const items = item ? [item] : [];
        if (items.some(item => {
          const source = store.source(item.contextId);
          return source && input.resolveInputControl?.(source)?.isObservationHeld();
        })) return disabled('browser_context_confidential_input');
        const result = attachService.attach({
          ...(parsed.annotationId ? { annotationId: parsed.annotationId } : {}),
          contextId: parsed.contextId,
          destination: attachDestination,
        });
        if (!result.ok) {
          return result.errorCode === 'invalid_parameters' ? invalidParameters : disabled(
            result.error.replace(/^runtime_action_disabled:browser:/, ''),
          );
        }
        return result.attachment;
      }

      if (actionId === 'browser.context.clear') {
        const cleared = attachService.clear({
          ...(parsed.annotationId ? { annotationId: parsed.annotationId } : {}),
          ...(parsed.contextId ? { contextId: parsed.contextId } : {}),
        });
        return cleared.clearedItems;
      }

      // The requester account is bound to the route owner; caller-provided identity
      // is never echoed (Category-2 invariant: caller-provided trust is not trusted).
      const request = {
        requesterAccountId: input.ownerAccountId,
        browserSessionId: parsed.browserSessionId,
        viewId: parsed.viewId,
        contextId: parsed.contextId,
      } as const;

      const summaryKind = SUMMARY_OPERATIONS[actionId];
      if (summaryKind) {
        const navigationGeneration = parsed.navigationGeneration ?? input.resolveSummaryNavigationGeneration?.(request);
        if (navigationGeneration === undefined) return disabled('browser_context_denied');
        return mapCaptureResult(await service.captureSummary({ ...request, navigationGeneration, kind: summaryKind }), { record });
      }

      const captureRequest = { ...request, navigationGeneration: parsed.navigationGeneration ?? 0 };
      const operation = CAPTURE_OPERATIONS[actionId];
      switch (operation) {
        case 'page':
          return mapCaptureResult(await service.capturePage(captureRequest), { record });
        case 'screenshot':
          return mapCaptureResult(await service.captureScreenshot({
            ...captureRequest,
            ...(scope?.signal ? { signal: scope.signal } : {}),
            ...(scope?.deadlineMs !== undefined ? { deadlineMs: scope.deadlineMs } : {}),
            ...(parsed.includeDesignStyles === undefined ? {} : { includeDesignStyles: parsed.includeDesignStyles }),
            ...(parsed.wholePage === undefined ? {} : { wholePage: parsed.wholePage }),
          }), { record, requireCapture: true });
        case 'selectedElement':
          return mapCaptureResult(await service.captureSelectedElement(captureRequest), { record });
        default:
          return disabled('browser_context_action_unbacked');
      }
    },

    async captureSnapshot(rawInput, scope) {
      const parsed = parseSnapshotInput(rawInput);
      if (!parsed) return invalidParameters;

      const result = await service.captureSnapshot({
        // The requester account is bound to the route owner; caller-provided identity is never echoed.
        requesterAccountId: input.ownerAccountId,
        browserSessionId: parsed.browserSessionId,
        viewId: parsed.viewId,
        navigationGeneration: parsed.navigationGeneration,
        contextId: parsed.contextId,
        ...(parsed.includeScreenshot === undefined ? {} : { includeScreenshot: parsed.includeScreenshot }),
        ...(scope?.signal ? { signal: scope.signal } : {}),
        ...(scope?.deadlineMs !== undefined ? { deadlineMs: scope.deadlineMs } : {}),
      });
      if (result.status === 'denied') return disabled('browser_context_denied');
      if (result.status === 'unavailable') return disabled(result.disabledReason);
      return result.snapshot;
    },
  };
}
