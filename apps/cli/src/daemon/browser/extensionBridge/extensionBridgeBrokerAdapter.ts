import type {
  BrowserCommandDispatchResultV1,
  BrowserCommandV1,
  BrowserDaemonViewV1,
  BrowserPlatformV1,
  BrowserViewTargetV1,
} from '@happier-dev/protocol';
import { browserViewKey } from '@happier-dev/protocol/browser/view/key';

import { readSnapshotMasking } from '../context/cdp/snapshotMasking';
import {
  browserCommandDispatchFailure,
  type BrowserCommandAccessTarget,
  type BrowserCommandScope,
  type BrowserDaemonControlAdapter,
  type BrowserDaemonControlViewIdentity,
  type BrowserDaemonViewLifecycleEvent,
} from '../control/types';
import type {
  BrowserSidecarCdpPageHandle,
  BrowserSidecarContextCaptureSurface,
} from '../sidecar/controlAdapter';
import {
  redactSidecarContextUrl,
  redactSidecarDiagnosticsHeaders,
  type SidecarDiagnosticsHeaders,
} from '../sidecar/diagnostics/redaction';
import { assertAllowedExtensionNavigationUrl, CdpPolicyViolationError } from './cdpPolicy';
import {
  checkExtensionBridgeCustodyAccess,
  ExtensionBridgeTransportError,
  type ExtensionBridgeCapturePayload,
  type ExtensionCdpControlTransport,
} from './extensionCdpControlTransport';

type BoundExtensionView = Readonly<{
  browserSessionId: string;
  viewId: string;
  target: BrowserViewTargetV1;
  platform: BrowserPlatformV1;
  handle: BrowserSidecarCdpPageHandle;
}>;

export type ExtensionBridgeControlAdapter = BrowserDaemonControlAdapter & Readonly<{
  contextCapture: BrowserSidecarContextCaptureSurface;
  dispose(): void;
}>;

function resolveInitialUrl(command: Extract<BrowserCommandV1, { kind: 'openView' }>): string {
  if (command.currentUrl) return command.currentUrl;
  if (command.target.kind === 'externalUrl') return command.target.url;
  return 'about:blank';
}

function mapBridgeErrorToCommandFailure(
  commandId: string,
  error: unknown,
): Extract<BrowserCommandDispatchResultV1, { status: 'failed' }> {
  if (error instanceof ExtensionBridgeTransportError) {
    const code = error.code === 'permission_denied' ? 'permission_denied' : 'adapter_unavailable';
    return browserCommandDispatchFailure({
      commandId,
      adapterKind: 'userBrowserExtension',
      code,
      message: error.message,
    });
  }
  if (error instanceof CdpPolicyViolationError) {
    return browserCommandDispatchFailure({
      commandId,
      adapterKind: 'userBrowserExtension',
      code: 'permission_denied',
      message: error.message,
    });
  }
  return browserCommandDispatchFailure({
    commandId,
    adapterKind: 'userBrowserExtension',
    code: 'adapter_unavailable',
    message: error instanceof Error ? error.message : 'Browser extension bridge command failed.',
  });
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
}>): ExtensionBridgeControlAdapter {
  const viewsByKey = new Map<string, BoundExtensionView>();
  const lifecycleListeners = new Set<(event: BrowserDaemonViewLifecycleEvent) => void>();

  function emitLifecycle(event: BrowserDaemonViewLifecycleEvent): void {
    for (const listener of [...lifecycleListeners]) {
      try {
        listener(event);
      } catch {
        // Never break adapter lifecycle delivery on listener throw.
      }
    }
  }

  const unsubscribeBridgeLifecycle = input.bridge.subscribeLifecycle((event) => {
    if (event.event !== 'detached') return;
    for (const [key, bound] of [...viewsByKey.entries()]) {
      if (bound.handle.targetId === event.targetId) {
        viewsByKey.delete(key);
        emitLifecycle({
          browserSessionId: bound.browserSessionId,
          viewId: bound.viewId,
          type: 'unbound',
          sourceDestroyed: true,
        });
      }
    }
  });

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
    return undefined;
  }

  function ownsView(identity: BrowserDaemonControlViewIdentity): boolean {
    return viewsByKey.has(browserViewKey(identity));
  }

  function resolvePageHandle(identity: BrowserDaemonControlViewIdentity): BrowserSidecarCdpPageHandle | null {
    return viewsByKey.get(browserViewKey(identity))?.handle ?? null;
  }

  function listViews(browserSessionId: string, scope?: BrowserCommandScope): readonly BrowserDaemonViewV1[] {
    const custody = checkExtensionBridgeCustodyAccess({
      custodianAccountId: input.custodianAccountId,
      scope,
    });
    if (!custody.allowed) return [];

    const out: BrowserDaemonViewV1[] = [];
    for (const bound of viewsByKey.values()) {
      if (bound.browserSessionId !== browserSessionId) continue;
      out.push({
        browserSessionId: bound.browserSessionId,
        viewId: bound.viewId,
        sourceId: `extension:${bound.handle.targetId}`,
        target: bound.target,
        platform: bound.platform,
        adapterKind: 'userBrowserExtension',
        events: [],
      });
    }
    return out;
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
          url,
          focus: command.focus,
          browserSessionId: command.browserSessionId,
        });
        const bound: BoundExtensionView = {
          browserSessionId: command.browserSessionId,
          viewId: command.viewId,
          target: command.target,
          platform: command.platform,
          handle,
        };
        viewsByKey.set(browserViewKey(command), bound);
        emitLifecycle({
          browserSessionId: command.browserSessionId,
          viewId: command.viewId,
          type: 'bound',
        });
        return {
          v: 1,
          commandId: command.commandId,
          status: 'dispatched',
          adapterKind: 'userBrowserExtension',
          events: [],
        };
      }

      const key = browserViewKey(command);
      const bound = viewsByKey.get(key);
      if (!bound) {
        return browserCommandDispatchFailure({
          commandId: command.commandId,
          adapterKind: 'userBrowserExtension',
          code: 'view_not_found',
          message: 'No user-browser extension view matches this viewId.',
        });
      }

      if (command.kind === 'closeView') {
        await input.bridge.closeTab({ ...scope, targetId: bound.handle.targetId });
        viewsByKey.delete(key);
        emitLifecycle({
          browserSessionId: bound.browserSessionId,
          viewId: bound.viewId,
          type: 'unbound',
          sourceDestroyed: true,
        });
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
      return mapBridgeErrorToCommandFailure(command.commandId, error);
    }
  }

  const contextCapture: BrowserSidecarContextCaptureSurface = {
    transport: {
      closed: input.bridge.closed,
      dispatchPageCommand: (cmd) => {
        // Bound views were already admitted under strict custodian custody. Internal
        // context/automation consumers omit `requester` behind the admission boundary;
        // explicit requester contexts are always forwarded verbatim so cross-person calls fail closed.
        const requester =
          cmd.requester ??
          (input.custodianAccountId && hasBoundTarget(cmd.targetId)
            ? {
                actorAccountId: input.custodianAccountId,
                custodianAccountId: input.custodianAccountId,
              }
            : undefined);
        return input.bridge.dispatchPageCommand({
          ...cmd,
          ...(requester ? { requester } : {}),
        });
      },
      dispatchBrowserCommand: (cmd) => input.bridge.dispatchBrowserCommand(cmd),
      openPage: (cmd) => input.bridge.openPage(cmd),
    },
    resolvePageHandle,
    subscribeCdpEvents: (listener) => input.bridge.subscribeCdpEvents!(listener),
    subscribeViewLifecycle,
  };

  return {
    adapterKind: 'userBrowserExtension',
    ownsView,
    listViews,
    getCommandAccessFailure,
    subscribeViewLifecycle,
    supportsOpenView: (command) => command.engineOverride === 'userBrowser' && input.bridge.isConnected(),
    dispatchCommand,
    contextCapture,
    dispose() {
      unsubscribeBridgeLifecycle();
      viewsByKey.clear();
      lifecycleListeners.clear();
    },
  };
}

function maskSensitiveStrings(text: string, sensitiveValues: readonly string[]): string {
  let masked = text;
  const ordered = [...sensitiveValues]
    .filter((value) => value.length > 0)
    .sort((a, b) => b.length - a.length);
  for (const secret of ordered) {
    masked = masked.split(secret).join('[REDACTED]');
  }
  return masked;
}

function redactUnknownPayload(value: unknown, sensitiveValues: readonly string[]): unknown {
  if (typeof value === 'string') {
    return maskSensitiveStrings(value, sensitiveValues);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactUnknownPayload(item, sensitiveValues));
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
        out[key] = redactUnknownPayload(entry, sensitiveValues);
      }
    }
    return out;
  }
  return value;
}

/**
 * Captures and masks a user-browser extension page through Happier's canonical
 * `snapshotMasking.ts` (`readSnapshotMasking`) and `diagnostics/redaction.ts`
 * (`redactSidecarContextUrl` / `redactSidecarDiagnosticsHeaders`) owners.
 */
export async function captureMaskedExtensionBridgePage(input: Readonly<{
  bridge: ExtensionCdpControlTransport;
  targetId: string;
  sessionId?: string;
  rawText: string;
  url?: string;
  headers?: SidecarDiagnosticsHeaders;
  scope?: BrowserCommandScope;
}>): Promise<Readonly<{
  hasSensitiveFields: boolean;
  text: string;
  url?: string;
  headers: Readonly<Record<string, string>>;
}>> {
  const snapshot = await input.bridge.dispatchPageCommand({
    ...input.scope,
    targetId: input.targetId,
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    method: 'DOMSnapshot.captureSnapshot',
    params: { computedStyles: ['-webkit-text-security'] },
  });
  const masking = readSnapshotMasking(snapshot);
  return {
    hasSensitiveFields: masking.hasSensitiveFields,
    text: maskSensitiveStrings(input.rawText, masking.values),
    ...(input.url ? { url: redactSidecarContextUrl(input.url) } : {}),
    headers: redactSidecarDiagnosticsHeaders(input.headers),
  };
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

  return {
    ...capture,
    ...(capture.url ? { url: redactSidecarContextUrl(capture.url) } : {}),
    payload: redactUnknownPayload(capture.payload, sensitiveValues),
    redacted: true,
  };
}
