import { logger } from '@/ui/logger';
import { isAuthenticationError } from '@/api/client/httpStatusError';
import type {
  BrowserCommandDispatchResultV1,
  BrowserCommandV1,
  BrowserDaemonViewV1,
  BrowserEventV1,
  BrowserPlatformV1,
  BrowserViewTargetV1,
} from '@happier-dev/protocol';
import { createBrowserTextMasker } from '@happier-dev/protocol/browser/context/textMasking';
import { BrowserViewOpenedEventV1Schema } from '@happier-dev/protocol/browser/events/v1';
import { BrowserHttpUrlV1Schema } from '@happier-dev/protocol/browser/url';
import { browserViewKey } from '@happier-dev/protocol/browser/view/key';
import {
  DEFAULT_BROWSER_TARGET_PERMISSION_POLICY_V1,
  evaluateUserBrowserExtensionPolicyV1,
  type BrowserUserBrowserExtensionPolicyV1,
} from '@happier-dev/protocol/browser/policy/v1';
import type { AdmittedSessionBrowserPolicyV1 } from '@happier-dev/protocol/sessions/access/sessionBrowserAccessV1';

import {
  BROWSER_ADAPTER_UNAVAILABLE_MESSAGE,
  browserCommandDispatchFailure,
  type BrowserCommandAccessTarget,
  type BrowserCommandScope,
  type BrowserDaemonControlAdapter,
  type BrowserDaemonControlViewIdentity,
  type BrowserDaemonViewLifecycleEvent,
} from '../control/types';
import type {
  BrowserSidecarCdpPageHandle,
  BrowserSidecarNavigationState,
  BrowserSidecarContextCaptureSurface,
} from '../sidecar/controlAdapter';
import type { BrowserDaemonFeatureGate } from '../featureGate';
import { createBrowserViewportOwner } from '../sidecar/viewport';
import { createBrowserSidecarInteractions } from '../sidecar/interactions';
import { readSidecarFrameAddress } from '../sidecar/frame';
import { projectBrowserNavigationEvent, type BrowserNavigationEvent } from '../sidecar/navigationEvent';
import type { SurfaceInputControl } from '../../surfaces/inputControl';
import {
  redactSidecarContextUrl,
  redactSidecarDiagnosticsHeaders,
  redactSidecarDiagnosticsUrl,
  type SidecarDiagnosticsHeaders,
} from '../sidecar/diagnostics/redaction';
import { assertAllowedExtensionNavigationUrl, CdpPolicyViolationError } from './cdpPolicy';
import {
  checkExtensionBridgeCustodyAccess,
  ExtensionBridgeDisconnectedError,
  ExtensionBridgeTransportError,
  type ExtensionBridgeCapturePayload,
  type ExtensionBridgePageHandle,
  type ExtensionBridgeTabLifecycleEvent,
  type ExtensionCdpControlTransport,
} from './extensionCdpControlTransport';

type BoundExtensionView = {
  browserSessionId: string;
  viewId: string;
  target: BrowserViewTargetV1;
  platform: BrowserPlatformV1;
  handle: ExtensionBridgePageHandle;
  /** This view uses the target alias, even when Chrome reconnects on a different native stream. */
  targetAlias?: true;
  navigationGeneration: number;
  /** Chrome's main frame, so an embedded frame never names the page. */
  frameId?: string;
  currentUrl?: string;
  navigationEvent?: BrowserNavigationEvent;
  opened?: ReturnType<typeof BrowserViewOpenedEventV1Schema.parse>;
};

/** Why a Chrome tab stopped showing its view: the extension's own detach reason, or the extension went away. */
type ExtensionViewEndReason = Exclude<ExtensionBridgeTabLifecycleEvent['reason'], undefined | 'view_closed'> | 'extension_disconnected';

export type ExtensionBridgeControlAdapter = BrowserDaemonControlAdapter & Readonly<{
  contextCapture: BrowserSidecarContextCaptureSurface;
  listViews: NonNullable<BrowserDaemonControlAdapter['listViews']>;
  ownsView: NonNullable<BrowserDaemonControlAdapter['ownsView']>;
  subscribeViewLifecycle: NonNullable<BrowserDaemonControlAdapter['subscribeViewLifecycle']>;
  getActiveBrowserSessionId(): string | undefined;
  dispose(): Promise<void>;
}>;

function resolveInitialUrl(command: Extract<BrowserCommandV1, { kind: 'openView' }>): string {
  if (command.currentUrl) return command.currentUrl;
  if (command.target.kind === 'externalUrl') return command.target.url;
  return 'about:blank';
}

function mapBridgeErrorToCommandFailure(
  commandId: string,
  error: unknown,
  workflowAction?: boolean,
): Extract<BrowserCommandDispatchResultV1, { status: 'failed' }> {
  if (workflowAction && error instanceof ExtensionBridgeDisconnectedError) {
    return browserCommandDispatchFailure({ commandId, adapterKind: 'userBrowserExtension',
      code: 'browser_adapter_unavailable', message: BROWSER_ADAPTER_UNAVAILABLE_MESSAGE });
  }
  if (error instanceof ExtensionBridgeTransportError) {
    const bridgeCode = error.code === 'group_exit' ? 'debugger_detached' : error.code;
    const code =
      bridgeCode === 'permission_denied' ||
      bridgeCode === 'user_revoked' ||
      bridgeCode === 'debugger_detached' ||
      bridgeCode === 'tab_still_open' ||
      bridgeCode === 'cdp_method_blocked' ||
      bridgeCode === 'url_scheme_blocked' ||
      bridgeCode === 'bridge_command_failed' ||
      bridgeCode === 'request_aborted'
        ? bridgeCode
        : 'adapter_unavailable';
    const knownCompletion =
      error.code === 'group_exit' ||
      code === 'permission_denied' ||
      code === 'user_revoked' ||
      code === 'tab_still_open' ||
      code === 'cdp_method_blocked' ||
      code === 'url_scheme_blocked';
    return browserCommandDispatchFailure({
      commandId,
      adapterKind: 'userBrowserExtension',
      code,
      ...(knownCompletion ? { completion: 'known' as const } : {}),
      message: error.message,
    });
  }
  if (error instanceof CdpPolicyViolationError) {
    return browserCommandDispatchFailure({
      commandId,
      adapterKind: 'userBrowserExtension',
      code: error.code,
      completion: 'known',
      message: error.message,
    });
  }
  return browserCommandDispatchFailure({
    commandId,
    adapterKind: 'userBrowserExtension',
    code: 'bridge_command_failed',
    message: 'Browser extension bridge command failed.',
  });
}

export async function admitExtensionAttachment(
  featureGate: Pick<BrowserDaemonFeatureGate, 'isEnabled'> | undefined,
  readPolicy: () => Promise<BrowserUserBrowserExtensionPolicyV1 | undefined>,
) {
  if (!featureGate?.isEnabled('browser.automation')) {
    return {
      allowed: false,
      errorCode: 'runtime_action_disabled',
      error: 'Browser control is turned off in Happier.',
    } as const;
  }
  const policy = await readPolicy() ?? DEFAULT_BROWSER_TARGET_PERMISSION_POLICY_V1.userBrowserExtension;
  return { ...evaluateUserBrowserExtensionPolicyV1(policy, 'attach'), policy };
}

/**
 * Exposes `ExtensionCdpControlTransport` as a first-class `'userBrowserExtension'` adapter
 * inside `createBrowserDaemonControlBroker()`, enforcing strict `actorAccountId === custodianAccountId`
 * custody and sharing one live `BrowserSidecarContextCaptureSurface` for `snapshotMasking.ts` and
 * `diagnostics/redaction.ts`.
 */
export function createExtensionBridgeControlAdapter(input: Readonly<{
  bridge: ExtensionCdpControlTransport;
  custodianAccountId?: string;
  featureGate?: Pick<BrowserDaemonFeatureGate, 'isEnabled'>;
  readSessionBrowserPolicy?: (sessionId: string) => Promise<AdmittedSessionBrowserPolicyV1 | null>;
  resolveInputControl?: (view: BrowserDaemonControlViewIdentity) => SurfaceInputControl | undefined;
  restoreConfidentiality?: (view: BrowserDaemonControlViewIdentity) => void;
  /** Whether any registered browser shows this view now. */
  ownsView?: (view: BrowserDaemonControlViewIdentity) => boolean;
}>): ExtensionBridgeControlAdapter {
  const viewsByKey = new Map<string, BoundExtensionView>();
  /** Views whose Chrome tab is gone, with why, until the same view opens again or the person closes it. */
  const endedViews = new Map<string, Readonly<{
    view: BrowserDaemonViewV1;
    handle: ExtensionBridgePageHandle;
    targetAlias?: true;
  }>>();
  const lifecycleListeners = new Set<(event: BrowserDaemonViewLifecycleEvent) => void>();
  const browserEventListeners = new Set<(event: BrowserEventV1) => void>();
  let openingSequence = 0;
  let navigationSequence = 0;

  function navigationState(view: BoundExtensionView): BrowserSidecarNavigationState {
    return {
      navigationGeneration: view.navigationGeneration,
      ...(view.currentUrl ? { currentUrl: view.currentUrl } : {}),
      // The extension does not yet publish loading or history observations.
      loadingState: 'idle',
      canGoBack: false,
      canGoForward: false,
    };
  }

  function navigationEvent(view: BoundExtensionView): BrowserNavigationEvent {
    return view.navigationEvent = projectBrowserNavigationEvent({
      view, state: navigationState(view),
      observationHeld: input.resolveInputControl?.(view)?.isObservationHeld() === true,
      previous: view.navigationEvent, nextEventId: () => `extension-navigation:${++navigationSequence}`,
    });
  }

  function showAddress(view: BoundExtensionView, address: unknown): void {
    const url = BrowserHttpUrlV1Schema.safeParse(address);
    if (url.success) view.currentUrl = url.data;
    const previous = view.navigationEvent;
    const event = navigationEvent(view);
    if (event === previous) return;
    for (const listener of [...browserEventListeners]) {
      try {
        listener(event);
      } catch {
        // A subscriber cannot break navigation delivery.
      }
    }
  }

  /** An attached tab arrives without its address, and Chrome only announces the next navigation. */
  async function readAddress(view: BoundExtensionView): Promise<void> {
    const reply = await dispatchPageCommand({ ...view.handle, method: 'Page.getFrameTree' }) as
      { frameTree?: { frame?: { id?: unknown } } } | undefined;
    const frame = reply?.frameTree?.frame;
    // A navigation that arrived meanwhile is newer than this reply.
    if (viewsByKey.get(browserViewKey(view)) !== view || view.frameId || typeof frame?.id !== 'string') return;
    view.frameId = frame.id;
    showAddress(view, readSidecarFrameAddress(frame));
  }

  function streamedTabTarget(view: BrowserDaemonControlViewIdentity): BrowserViewTargetV1 {
    const { browserSessionId, viewId } = view;
    return { kind: 'streamedBrowser', targetId: viewId, streamId: browserViewKey(view), daemonView: { browserSessionId, viewId } };
  }

  function bindView(binding: BoundExtensionView, confidentialityHeld?: boolean): BoundExtensionView {
    const view: BoundExtensionView = {
      ...binding, frameId: undefined, navigationEvent: undefined,
      target: confidentialityHeld ? streamedTabTarget(binding) : binding.target,
      currentUrl: confidentialityHeld
        ? undefined
        : binding.currentUrl ?? (binding.target.kind === 'externalUrl' ? binding.target.url : undefined),
    };
    if (view.handle.sessionId) {
      view.opened = BrowserViewOpenedEventV1Schema.parse({
        kind: 'viewOpened', eventId: `extension-opened:${++openingSequence}`, occurredAt: Date.now(),
        browserSessionId: view.browserSessionId, viewId: view.viewId, target: view.target, platform: view.platform,
        ...(view.target.kind === 'externalUrl' ? { currentUrl: view.target.url } : {}),
        adapterKind: 'userBrowserExtension', engineKind: 'streamedSurface', adapterCapabilities: {
          adapterKind: 'userBrowserExtension', supportedTargetKinds: [view.target.kind],
          supportedRenderEngines: ['streamedSurface'],
          navigation: { canNavigate: true, canReload: true, canStop: true },
          diagnosticsFidelityByFamily: {},
          contextKinds: ['browserPageReference', 'browserSelectedElement'],
          inputRouting: 'pmsControlSideband', supportsStreamingDisplay: true,
        },
      });
    }
    if (confidentialityHeld) input.restoreConfidentiality?.(view);
    viewsByKey.set(browserViewKey(view), view);
    endedViews.delete(browserViewKey(view));
    emitLifecycle({ browserSessionId: view.browserSessionId, viewId: view.viewId, type: 'bound' });
    void readAddress(view).catch(() => { /* The next navigation names the page. */ });
    return view;
  }

  function emitLifecycle(event: BrowserDaemonViewLifecycleEvent): void {
    for (const listener of [...lifecycleListeners]) {
      try {
        listener(event);
      } catch {
        // Never break adapter lifecycle delivery on listener throw.
      }
    }
  }

  function unbindView(bound: BoundExtensionView, transferred?: true): void {
    viewsByKey.delete(browserViewKey(bound));
    emitLifecycle({ browserSessionId: bound.browserSessionId, viewId: bound.viewId, type: 'unbound', sourceDestroyed: true,
      ...(transferred ? { transferred } : {}) });
  }

  function endView(
    view: Pick<BrowserDaemonViewV1, 'browserSessionId' | 'viewId' | 'target' | 'platform'>,
    reasonCode: ExtensionViewEndReason,
    handle: ExtensionBridgePageHandle,
    targetAlias?: true,
  ): void {
    const { browserSessionId, viewId, target, platform } = view;
    const key = browserViewKey(view);
    endedViews.set(key, {
      view: {
        browserSessionId, viewId, sourceId: key, target, platform, adapterKind: 'userBrowserExtension',
        events: [{ kind: 'adapterUnavailable', eventId: `extension-ended:${++openingSequence}`, occurredAt: Date.now(),
          browserSessionId, viewId, adapterKind: 'userBrowserExtension', reasonCode }],
      },
      handle,
      targetAlias,
    });
    viewsByKey.delete(key);
    emitLifecycle({ browserSessionId, viewId, type: 'unbound', sourceDestroyed: true });
  }

  function endBoundView(bound: BoundExtensionView, reasonCode: ExtensionViewEndReason): void {
    endView(bound, reasonCode, bound.handle, bound.targetAlias);
  }

  function forgetClosedAttachment(matches: (handle: ExtensionBridgePageHandle) => boolean): void {
    for (const bound of viewsByKey.values()) {
      if (matches(bound.handle)) unbindView(bound);
    }
    for (const [key, { view, handle }] of endedViews) {
      if (!matches(handle)) continue;
      endedViews.delete(key);
      emitLifecycle({ browserSessionId: view.browserSessionId, viewId: view.viewId, type: 'unbound', sourceDestroyed: true });
    }
  }

  function viewClosedEvent(view: BrowserDaemonControlViewIdentity): BrowserEventV1 {
    return { kind: 'viewClosed', eventId: `extension-closed:${++openingSequence}`, occurredAt: Date.now(),
      browserSessionId: view.browserSessionId, viewId: view.viewId };
  }

  function extensionTargetViewId(handle: ExtensionBridgePageHandle): string {
    return `ext-view-${handle.targetId}`;
  }

  function extensionAttachmentViewId(handle: ExtensionBridgePageHandle): string {
    return handle.attachmentId ? `ext-view-${handle.attachmentId}` : extensionTargetViewId(handle);
  }

  function isViewTaken(view: BrowserDaemonControlViewIdentity): boolean {
    return viewsByKey.has(browserViewKey(view)) || input.ownsView?.(view) === true;
  }

  function allocateExtensionViewIdentity(
    browserSessionId: string,
    handle: ExtensionBridgePageHandle,
    releasedViewId?: string,
  ): BrowserDaemonControlViewIdentity {
    const available = (viewId: string) => viewId !== releasedViewId && !isViewTaken({ browserSessionId, viewId });
    const attachmentViewId = extensionAttachmentViewId(handle);
    if (available(attachmentViewId)) return { browserSessionId, viewId: attachmentViewId };

    const targetViewId = extensionTargetViewId(handle);
    let viewId = targetViewId;
    for (let suffix = 2; !available(viewId); suffix++) viewId = `${targetViewId}:${suffix}`;
    return { browserSessionId, viewId };
  }

  function bindAttachedTab(tabInput: Readonly<{
    browserSessionId: string;
    viewId?: string;
    targetId: string;
    attachmentId?: string;
    sessionId?: string;
    url?: string;
    platform?: BrowserPlatformV1;
    confidentialityHeld?: true;
  }>): Readonly<{ browserSessionId: string; viewId: string }> {
    const browserSessionId = tabInput.browserSessionId;
    for (const bound of viewsByKey.values()) {
      if (bound.handle.targetId !== tabInput.targetId || bound.browserSessionId !== browserSessionId) continue;
      bound.handle = {
        ...bound.handle,
        ...(tabInput.attachmentId ? { attachmentId: tabInput.attachmentId } : {}),
      };
      if (tabInput.sessionId && bound.handle.sessionId !== tabInput.sessionId) {
        bindView({ ...bound, handle: { ...bound.handle, sessionId: tabInput.sessionId } }, tabInput.confidentialityHeld);
      } else if (tabInput.confidentialityHeld) {
        input.restoreConfidentiality?.(bound);
      }
      return { browserSessionId, viewId: bound.viewId };
    }
    const attachment = { browserSessionId, viewId: extensionAttachmentViewId(tabInput) };
    const named = { browserSessionId, viewId: tabInput.viewId?.trim() || attachment.viewId };
    // The target ID is stream-scoped. A replay of the same attachment keeps its allocated alias.
    const ended = tabInput.attachmentId && [...endedViews.values()].find(({ view, handle, targetAlias }) =>
      view.browserSessionId === browserSessionId && targetAlias && handle.attachmentId === tabInput.attachmentId);
    const replay = ended ? { browserSessionId, viewId: ended.view.viewId } : undefined;
    let identity = named;
    if (replay && !isViewTaken(replay)) {
      identity = replay;
    } else if (isViewTaken(named) || endedViews.has(browserViewKey(attachment))) {
      identity = allocateExtensionViewIdentity(browserSessionId, tabInput);
    }
    const { viewId } = identity;
    const url = BrowserHttpUrlV1Schema.safeParse(tabInput.url);
    bindView({
      browserSessionId: tabInput.browserSessionId,
      viewId,
      target: url.success
        ? { kind: 'externalUrl', targetId: `ext:${tabInput.targetId}`, url: url.data }
        : streamedTabTarget(identity),
      platform: tabInput.platform ?? 'desktop',
      ...(identity === replay || (identity !== named && identity.viewId !== attachment.viewId) ? { targetAlias: true } : {}),
      handle: {
        targetId: tabInput.targetId,
        ...(tabInput.attachmentId ? { attachmentId: tabInput.attachmentId } : {}),
        ...(tabInput.sessionId ? { sessionId: tabInput.sessionId } : {}),
      },
      navigationGeneration: 0,
    }, tabInput.confidentialityHeld);
    return identity;
  }

  const unregisterDragInAuthorizer = input.bridge.setDragInAuthorizer(async (sessionId) => {
    const admission = await admitExtensionAttachment(input.featureGate, async () => {
      const admitted = await input.readSessionBrowserPolicy?.(sessionId).catch(error => {
        if (isAuthenticationError(error)) return null;
        throw error;
      });
      return admitted ? admitted.userBrowserExtension : 'deny';
    });
    return 'policy' in admission ? { allowed: admission.allowed, policy: admission.policy } : admission;
  });

  const unsubscribeBridgeLifecycle = input.bridge.subscribeLifecycle((event) => {
    if (event.event === 'attached') {
      if (!event.browserSessionId) return;
      bindAttachedTab({
        browserSessionId: event.browserSessionId,
        ...(event.viewId ? { viewId: event.viewId } : {}),
        targetId: event.targetId,
        ...(event.attachmentId ? { attachmentId: event.attachmentId } : {}),
        ...(event.sessionId ? { sessionId: event.sessionId } : {}),
        ...(event.url ? { url: event.url } : {}),
        confidentialityHeld: event.confidentialityHeld,
      });
      return;
    }
    const matchesAttachment = (handle: ExtensionBridgePageHandle) => handle.targetId === event.targetId
      && (event.attachmentId === undefined || handle.attachmentId === event.attachmentId);
    const reason = event.reason ?? 'debugger_detached';
    if (reason === 'view_closed') {
      forgetClosedAttachment(matchesAttachment);
      return;
    }
    for (const bound of viewsByKey.values()) {
      if (matchesAttachment(bound.handle)) endBoundView(bound, reason);
    }
    if (reason === 'group_exit' || reason === 'tab_closed') {
      for (const { view, handle, targetAlias } of [...endedViews.values()]) {
        // A paused view is already ended. A new native stream may report its final departure using the same attachment.
        const sameAttachment = event.attachmentId === undefined ? matchesAttachment(handle) : event.attachmentId === handle.attachmentId;
        if (sameAttachment && isPausedView(view)) endView(view, reason, handle, targetAlias);
      }
    }
  });

  function isPausedView(view: BrowserDaemonViewV1): boolean {
    return view.events.some(item => item.kind === 'adapterUnavailable' && item.reasonCode === 'user_revoked');
  }

  const unsubscribeBridgeConnection = input.bridge.subscribeConnection((event) => {
    if ('nativeHostChanged' in event) return;
    if (!event.connected) {
      for (const bound of [...viewsByKey.values()]) endBoundView(bound, 'extension_disconnected');
      return;
    }
    const paused = event.pausedAttachmentIds && new Set(event.pausedAttachmentIds);
    if (event.attachedTabs) {
      const liveTargetIds = new Set(event.attachedTabs.map((item) => item.targetId));
      for (const bound of [...viewsByKey.values()]) {
        if (!liveTargetIds.has(bound.handle.targetId)) endBoundView(bound, 'debugger_detached');
      }
      for (const item of event.attachedTabs) {
        if (!item.browserSessionId) continue;
        bindAttachedTab({
          browserSessionId: item.browserSessionId,
          ...(item.viewId ? { viewId: item.viewId } : {}),
          targetId: item.targetId,
          ...(item.attachmentId ? { attachmentId: item.attachmentId } : {}),
          ...(item.sessionId ? { sessionId: item.sessionId } : {}),
          ...(item.url ? { url: item.url } : {}),
          confidentialityHeld: item.confidentialityHeld,
        });
      }
    }
    if (paused || event.attachedTabs) {
      for (const { view, handle, targetAlias } of [...endedViews.values()]) {
        const reportedPaused = handle.attachmentId ? paused?.has(handle.attachmentId) : undefined;
        if (reportedPaused === false && isPausedView(view)) {
          endView(view, 'group_exit', handle, targetAlias);
        } else if ((reportedPaused || event.attachedTabs)
          && view.events.some(item => item.kind === 'adapterUnavailable' && item.reasonCode === 'extension_disconnected')) {
          endView(view, reportedPaused ? 'user_revoked' : 'debugger_detached', handle, targetAlias);
        }
      }
    }
  });

  const unsubscribeBridgeCdpEvents = input.bridge.subscribeCdpEvents
    ? input.bridge.subscribeCdpEvents((event) => {
        if (!event.sessionId) return;
        const frame = event.params?.frame as Record<string, unknown> | undefined;
        if (event.method === 'Page.frameNavigated' && !frame?.parentId) {
          for (const bound of viewsByKey.values()) {
            if (bound.handle.sessionId !== event.sessionId) continue;
            bound.navigationGeneration += 1;
            if (typeof frame?.id === 'string') bound.frameId = frame.id;
            showAddress(bound, readSidecarFrameAddress(frame));
          }
        } else if (event.method === 'Page.navigatedWithinDocument') {
          for (const bound of viewsByKey.values()) {
            if (bound.handle.sessionId === event.sessionId && bound.frameId && bound.frameId === event.params?.frameId) {
              showAddress(bound, event.params?.url);
            }
          }
        }
      })
    : null;

  function hasBoundViewForSession(browserSessionId: string): boolean {
    for (const bound of viewsByKey.values()) {
      if (bound.browserSessionId === browserSessionId) return true;
    }
    return false;
  }

  function hasBoundTarget(targetId: string): boolean {
    for (const bound of viewsByKey.values()) {
      if (bound.handle.targetId === targetId) return true;
    }
    return false;
  }

  function getCommandAccessFailure(
    command: BrowserCommandAccessTarget,
    scope?: BrowserCommandScope,
  ): Extract<BrowserCommandDispatchResultV1, { status: 'failed' }> | undefined {
    // Non-control session checks (context/automation/recording) only apply to this
    // adapter when the target is explicitly userBrowserExtension or this session has
    // a bound extension view; otherwise unrelated sidecar sessions stay unaffected.
    if (!('kind' in command)) {
      const isExtensionTarget =
        command.existingProfile?.adapterKind === 'userBrowserExtension' ||
        hasBoundViewForSession(command.browserSessionId);
      if (!isExtensionTarget) return undefined;
    }
    return getCustodyFailure(command, scope);
  }

  function getCustodyFailure(
    command: Readonly<{ commandId: string; browserSessionId: string }>,
    scope?: BrowserCommandScope,
  ): Extract<BrowserCommandDispatchResultV1, { status: 'failed' }> | undefined {
    const decision = checkExtensionBridgeCustodyAccess({
      custodianAccountId: input.custodianAccountId,
      scope,
    });
    if (!decision.allowed) {
      return browserCommandDispatchFailure({
        commandId: command.commandId,
        adapterKind: 'userBrowserExtension',
        code: 'permission_denied',
        message: decision.message,
      });
    }
    const policy = scope?.sessionBrowserPolicy;
    if (policy && policy.sessionId !== command.browserSessionId) {
      return browserCommandDispatchFailure({
        commandId: command.commandId,
        adapterKind: 'userBrowserExtension',
        code: 'permission_denied',
        completion: 'known',
        message: 'Browser policy is admitted for a different Session.',
      });
    }
    const policyDecision = evaluateUserBrowserExtensionPolicyV1(policy?.userBrowserExtension, 'attach');
    if (!policyDecision.allowed) {
      return browserCommandDispatchFailure({
        commandId: command.commandId,
        adapterKind: 'userBrowserExtension',
        code: 'permission_denied',
        completion: 'known',
        message: policyDecision.message,
      });
    }
    return undefined;
  }

  function ownsView(identity: BrowserDaemonControlViewIdentity): boolean {
    return viewsByKey.has(browserViewKey(identity));
  }

  function resolvePageHandle(identity: BrowserDaemonControlViewIdentity): BrowserSidecarCdpPageHandle | null {
    return viewsByKey.get(browserViewKey(identity))?.handle ?? null;
  }

  function listViews(browserSessionId: string, scope?: BrowserCommandScope): readonly BrowserDaemonViewV1[] {
    if (!hasBoundViewForSession(browserSessionId) || getCommandAccessFailure({
      browserSessionId, commandId: 'listViews',
    }, scope)) return [];

    const out: BrowserDaemonViewV1[] = [];
    for (const bound of viewsByKey.values()) {
      if (bound.browserSessionId !== browserSessionId) continue;
      out.push({
        browserSessionId: bound.browserSessionId,
        viewId: bound.viewId,
        sourceId: browserViewKey(bound),
        target: bound.target,
        platform: bound.platform,
        adapterKind: 'userBrowserExtension',
        events: [...(bound.opened ? [bound.opened] : []), navigationEvent(bound)],
      });
    }
    return out;
  }

  function listTerminalViews(browserSessionId: string, scope?: BrowserCommandScope): readonly BrowserDaemonViewV1[] {
    const ended = [...endedViews.values()].flatMap(({ view }) => view.browserSessionId === browserSessionId ? [view] : []);
    return ended.length > 0 && !getCustodyFailure({ browserSessionId, commandId: 'listViews' }, scope) ? ended : [];
  }

  /** The tab stays open in its group and keeps serving the agent, under its own name. */
  function rehomeView(bound: BoundExtensionView, confidentialityHeld?: boolean): BrowserDaemonControlViewIdentity {
    const identity = allocateExtensionViewIdentity(bound.browserSessionId, bound.handle, bound.viewId);
    const { targetAlias: _releasedAlias, ...retained } = bound;
    const target = bound.target.kind === 'streamedBrowser'
      ? { ...bound.target, targetId: identity.viewId, streamId: browserViewKey(identity), daemonView: identity }
      : bound.target;
    bindView({
      ...retained, ...identity, target,
      ...(identity.viewId !== extensionAttachmentViewId(bound.handle) ? { targetAlias: true } : {}),
    }, confidentialityHeld);
    return identity;
  }

  function releaseView(view: BrowserDaemonControlViewIdentity): void {
    const key = browserViewKey(view);
    endedViews.delete(key);
    const bound = viewsByKey.get(key);
    if (!bound) return;
    const confidentialityHeld = input.resolveInputControl?.(bound)?.hasConfidentialityHold();
    unbindView(bound, true);
    rehomeView(bound, confidentialityHeld);
  }

  function subscribeViewLifecycle(listener: (event: BrowserDaemonViewLifecycleEvent) => void): () => void {
    lifecycleListeners.add(listener);
    return () => {
      lifecycleListeners.delete(listener);
    };
  }

  async function dispatchCommand(
    command: BrowserCommandV1,
    scope?: BrowserCommandScope,
  ): Promise<BrowserCommandDispatchResultV1> {
    const accessFailure = getCommandAccessFailure(command, scope);
    if (accessFailure) return accessFailure;

    try {
      if (command.kind === 'openView') {
        const url = resolveInitialUrl(command);
        assertAllowedExtensionNavigationUrl(url);
        const handle = await input.bridge.openPage({
          ...scope,
          url: command.emulation ? 'about:blank' : url,
          focus: command.focus,
          browserSessionId: command.browserSessionId,
          viewId: command.viewId,
        });
        let commitEmulation: Awaited<ReturnType<typeof viewportOwner.prepareOpenEmulation>> | undefined;
        if (command.emulation) {
          try {
            commitEmulation = await viewportOwner.prepareOpenEmulation(handle, command.emulation, scope);
            await input.bridge.dispatchPageCommand({ ...scope, ...handle, method: 'Page.navigate', params: { url } });
          } catch (error) {
            try {
              await input.bridge.closeTab({ ...scope, ...handle, signal: undefined, deadlineMs: undefined });
            } catch (cleanupError) {
              const failure = mapBridgeErrorToCommandFailure(command.commandId, cleanupError).error;
              logger.warn('[browser] Could not close a tab after emulated open failed', { code: failure.code });
              if (failure.code === 'tab_still_open') {
                const retained = bindAttachedTab({ ...handle, browserSessionId: command.browserSessionId, platform: command.platform });
                return {
                  ...mapBridgeErrorToCommandFailure(command.commandId, error, scope?.workflowAction),
                  cleanupFailure: { viewId: retained.viewId, error: failure },
                };
              }
            }
            throw error;
          }
        }
        const replaced = viewsByKey.get(browserViewKey(command));
        const replacedHold = replaced && input.resolveInputControl?.(replaced)?.hasConfidentialityHold();
        if (replaced) unbindView(replaced);
        const bound = bindView({
          browserSessionId: command.browserSessionId,
          viewId: command.viewId,
          target: command.target,
          platform: command.platform,
          handle,
          navigationGeneration: replaced ? replaced.navigationGeneration + 1 : 0,
        });
        commitEmulation?.(bound);
        let cleanupFailure: Extract<BrowserCommandDispatchResultV1, { status: 'dispatched' }>['cleanupFailure'];
        if (replaced) {
          try {
            await input.bridge.closeTab({ ...scope, ...replaced.handle });
          } catch (error) {
            const failure = mapBridgeErrorToCommandFailure(command.commandId, error).error;
            const retained = failure.code === 'tab_still_open' ? rehomeView(replaced, replacedHold) : replaced;
            cleanupFailure = { viewId: retained.viewId, error: failure };
          }
        }
        return {
          v: 1,
          commandId: command.commandId,
          status: 'dispatched',
          adapterKind: 'userBrowserExtension',
          events: viewsByKey.get(browserViewKey(command)) === bound && bound.opened ? [bound.opened] : [],
          ...(cleanupFailure ? { cleanupFailure } : {}),
        };
      }

      const key = browserViewKey(command);
      const bound = viewsByKey.get(key);
      if (!bound && command.kind === 'closeView' && endedViews.delete(key)) {
        emitLifecycle({ browserSessionId: command.browserSessionId, viewId: command.viewId, type: 'unbound', sourceDestroyed: true });
        return { v: 1, commandId: command.commandId, status: 'dispatched', adapterKind: 'userBrowserExtension', events: [viewClosedEvent(command)] };
      }
      if (!bound) {
        return browserCommandDispatchFailure({
          commandId: command.commandId,
          adapterKind: 'userBrowserExtension',
          code: 'view_not_found',
          message: 'No user-browser extension view matches this viewId.',
        });
      }

      if (command.kind === 'closeView') {
        await input.bridge.closeTab({ ...scope, ...bound.handle });
        // Legacy close replies carry no attachment. Retire only the handle that was closed, wherever it moved.
        forgetClosedAttachment(handle => handle.targetId === bound.handle.targetId && handle.attachmentId === bound.handle.attachmentId);
        return {
          v: 1, commandId: command.commandId, status: 'dispatched', adapterKind: 'userBrowserExtension',
          events: isViewTaken(command) || endedViews.has(key) ? [] : [viewClosedEvent(command)],
        };
      } else if (command.kind === 'navigate') {
        assertAllowedExtensionNavigationUrl(command.url);
        await input.bridge.dispatchPageCommand({
          ...scope,
          ...bound.handle,
          method: 'Page.navigate',
          params: { url: command.url },
        });
      } else if (command.kind === 'reload') {
        await input.bridge.dispatchPageCommand({
          ...scope,
          ...bound.handle,
          method: 'Page.reload',
        });
      } else if (command.kind === 'stop') {
        await input.bridge.dispatchPageCommand({
          ...scope,
          ...bound.handle,
          method: 'Page.stopLoading',
        });
      } else if (command.kind === 'focusView') {
        await input.bridge.dispatchPageCommand({
          ...scope,
          ...bound.handle,
          method: 'Page.bringToFront',
        });
      } else if (command.kind === 'setViewport') {
        await viewportOwner.setEmulation(bound, command.emulation, scope);
      } else {
        return browserCommandDispatchFailure({
          commandId: command.commandId,
          adapterKind: 'userBrowserExtension',
          code: 'unsupported_command',
          message: `User-browser extension adapter does not support command "${command.kind}".`,
        });
      }

      return {
        v: 1,
        commandId: command.commandId,
        status: 'dispatched',
        adapterKind: 'userBrowserExtension',
        events: [],
      };
    } catch (error) {
      return mapBridgeErrorToCommandFailure(command.commandId, error, scope?.workflowAction);
    }
  }

  const boundViewOwner = input.custodianAccountId ? {
    actorAccountId: input.custodianAccountId,
    custodianAccountId: input.custodianAccountId,
  } : undefined;
  const dispatchPageCommand: ExtensionCdpControlTransport['dispatchPageCommand'] = (cmd) => {
    // The existing capture and maintenance producers can run from a bound view.
    // Requester interactions below use the strictly scoped bridge directly.
    const requester = cmd.requester ?? (hasBoundTarget(cmd.targetId) ? boundViewOwner : undefined);
    return input.bridge.dispatchPageCommand({
      ...cmd,
      ...(requester ? { requester } : {}),
    });
  };
  const subscribeCdpEvents: NonNullable<BrowserSidecarContextCaptureSurface['subscribeCdpEvents']> =
    (listener) => input.bridge.subscribeCdpEvents!(listener);
  const interactions = createBrowserSidecarInteractions({
    transport: { dispatchPageCommand: cmd => input.bridge.dispatchPageCommand(cmd), subscribeCdpEvents },
    initializationScope: { requester: boundViewOwner },
    resolvePageHandle,
    subscribeViewLifecycle,
  });
  const contextCapture: BrowserSidecarContextCaptureSurface = {
    interactions,
    transport: {
      closed: input.bridge.closed,
      dispatchPageCommand,
      dispatchBrowserCommand: (cmd) => input.bridge.dispatchBrowserCommand(cmd),
      openPage: (cmd) => input.bridge.openPage(cmd),
    },
    resolvePageHandle,
    resolveViewportOwner: view => ownsView(view) ? viewportOwner : undefined,
    getNavigationState: (view) => {
      const bound = viewsByKey.get(browserViewKey(view));
      return bound ? navigationState(bound) : null;
    },
    getNavigationEvent: (view) => {
      const bound = viewsByKey.get(browserViewKey(view));
      return bound ? navigationEvent(bound) : null;
    },
    subscribeBrowserEvents: (listener) => {
      browserEventListeners.add(listener);
      return () => { browserEventListeners.delete(listener); };
    },
    subscribeCdpEvents,
    subscribeViewLifecycle,
  };
  const viewportOwner = createBrowserViewportOwner(contextCapture);

  return {
    adapterKind: 'userBrowserExtension',
    ownsView,
    listViews,
    listTerminalViews,
    releaseView,
    getCommandAccessFailure,
    subscribeViewLifecycle,
    supportsOpenView: (command) => command.engineOverride === 'userBrowser' && input.bridge.supportsCdpAutomation(),
    dispatchCommand,
    contextCapture,
    getActiveBrowserSessionId() {
      for (const bound of viewsByKey.values()) {
        return bound.browserSessionId;
      }
      return undefined;
    },
    async dispose() {
      const retireInteractions = interactions.dispose();
      viewportOwner.dispose();
      unregisterDragInAuthorizer();
      unsubscribeBridgeLifecycle();
      unsubscribeBridgeConnection();
      unsubscribeBridgeCdpEvents?.();
      viewsByKey.clear();
      endedViews.clear();
      lifecycleListeners.clear();
      browserEventListeners.clear();
      await retireInteractions;
    },
  };
}

const URL_FIELD_KEYS = new Set(['url', 'href', 'src', 'filename', 'action', 'documentURL', 'documentUrl']);
const INLINE_HTTP_URL_PATTERN = /https?:\/\/[^\s"'<>`]+/g;
const HTML_URL_ATTR_PATTERN =
  /(\b(?:href|src|action|formaction|poster|data|cite)\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi;
const INLINE_RELATIVE_QUERY_URL_PATTERN =
  /(?<![a-zA-Z0-9_])((?:\/\/[^\s"'<>`?#]+)?(?:\/|\.\.?\/)[^\s"'<>`?#]*\?[^\s"'<>`]+)/g;
const PASSWORD_INPUT_VALUE_PATTERN =
  /(<input\b[^>]*\btype\s*=\s*(?:"password"|'password'|password)[^>]*\bvalue\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
const VALUE_THEN_PASSWORD_INPUT_PATTERN =
  /(<input\b[^>]*\bvalue\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))([^>]*\btype\s*=\s*(?:"password"|'password'|password))/gi;

function redactRelativeOrAbsoluteUrl(rawUrl: string): string {
  const absolute = redactSidecarContextUrl(rawUrl);
  if (absolute !== undefined) return absolute;
  if (!rawUrl.includes('?') && !rawUrl.includes('#')) return rawUrl;
  const hashIndex = rawUrl.indexOf('#');
  const withoutFragment = hashIndex >= 0 ? rawUrl.slice(0, hashIndex) : rawUrl;
  const queryIndex = withoutFragment.indexOf('?');
  if (queryIndex < 0) return withoutFragment;
  const pathPart = withoutFragment.slice(0, queryIndex);
  try {
    const { queryKeys } = redactSidecarDiagnosticsUrl(
      new URL(withoutFragment, 'https://happier-relative.invalid').toString(),
    );
    if (queryKeys.length === 0) return pathPart;
    return `${pathPart}?${queryKeys.map((key) => encodeURIComponent(key)).join('&')}`;
  } catch {
    const queryKeys = [...new Set(Array.from(new URLSearchParams(withoutFragment.slice(queryIndex + 1)).keys()))];
    if (queryKeys.length === 0) return pathPart;
    return `${pathPart}?${queryKeys.map((key) => encodeURIComponent(key)).join('&')}`;
  }
}

function decodeBasicHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : _m;
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : _m;
    });
}

function redactInlineUrlsAndSensitiveMarkup(text: string): string {
  let result = text.replace(INLINE_HTTP_URL_PATTERN, (match) => {
    const redacted = redactSidecarContextUrl(decodeBasicHtmlEntities(match));
    return redacted ?? match;
  });
  result = result.replace(
    HTML_URL_ATTR_PATTERN,
    (full, prefix: string, doubleQuoted?: string, singleQuoted?: string, unquoted?: string) => {
      const rawValue = doubleQuoted ?? singleQuoted ?? unquoted ?? '';
      const decoded = decodeBasicHtmlEntities(rawValue);
      if (!decoded.includes('?') && !decoded.includes('#')) return full;
      const redacted = redactRelativeOrAbsoluteUrl(decoded);
      if (doubleQuoted !== undefined) return `${prefix}"${redacted}"`;
      if (singleQuoted !== undefined) return `${prefix}'${redacted}'`;
      return `${prefix}${redacted}`;
    },
  );
  result = result.replace(INLINE_RELATIVE_QUERY_URL_PATTERN, (match) => redactRelativeOrAbsoluteUrl(match));
  result = result.replace(PASSWORD_INPUT_VALUE_PATTERN, (_full, prefix: string) => `${prefix}"[REDACTED]"`);
  result = result.replace(
    VALUE_THEN_PASSWORD_INPUT_PATTERN,
    (_full, prefix: string, _d: string, _s: string, _u: string, suffix: string) => `${prefix}"[REDACTED]"${suffix}`,
  );
  return result;
}

function redactUnknownPayload(value: unknown, maskText: (text: string) => string, keyName?: string): unknown {
  if (typeof value === 'string') {
    if (keyName && URL_FIELD_KEYS.has(keyName)) {
      return maskText(redactRelativeOrAbsoluteUrl(value));
    }
    return maskText(redactInlineUrlsAndSensitiveMarkup(value));
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactUnknownPayload(item, maskText));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (key === 'sensitiveValues') {
        continue;
      }
      if (key === 'headers' && entry && typeof entry === 'object' && !Array.isArray(entry)) {
        out[key] = redactSidecarDiagnosticsHeaders(entry as SidecarDiagnosticsHeaders);
      } else {
        out[key] = redactUnknownPayload(entry, maskText, key);
      }
    }
    return out;
  }
  return value;
}

/**
 * Routes click-triggered `activeTab` captures through Happier's canonical URL and header
 * redaction owner (`diagnostics/redaction.ts`) and strips any reported sensitive values
 * before delivering to an Active Session or Side Chat.
 */
export function redactExtensionBridgeCapturePayload(
  capture: ExtensionBridgeCapturePayload,
): ExtensionBridgeCapturePayload & Readonly<{ redacted: true }> {
  const sensitiveValues: string[] = [];
  if (capture.payload && typeof capture.payload === 'object' && !Array.isArray(capture.payload)) {
    const rawSensitive = (capture.payload as Record<string, unknown>).sensitiveValues;
    if (Array.isArray(rawSensitive)) {
      for (const item of rawSensitive) {
        if (typeof item === 'string' && item.trim().length > 0) {
          sensitiveValues.push(item);
        }
      }
    }
  }

  const maskText = createBrowserTextMasker(sensitiveValues, '[REDACTED]');
  const redactedUrl = capture.url
    ? maskText(redactRelativeOrAbsoluteUrl(capture.url))
    : undefined;
  const redactedTitle = capture.title !== undefined
    ? maskText(redactInlineUrlsAndSensitiveMarkup(capture.title))
    : undefined;

  return {
    ...capture,
    ...(redactedUrl !== undefined ? { url: redactedUrl } : {}),
    ...(redactedTitle !== undefined ? { title: redactedTitle } : {}),
    payload: redactUnknownPayload(capture.payload, maskText),
    redacted: true,
  };
}
