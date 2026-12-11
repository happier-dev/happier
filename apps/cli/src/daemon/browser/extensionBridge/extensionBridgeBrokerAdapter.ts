import type {
  BrowserCommandDispatchResultV1,
  BrowserCommandV1,
  BrowserDaemonViewV1,
  BrowserPlatformV1,
  BrowserViewTargetV1,
} from '@happier-dev/protocol';
import { browserViewKey } from '@happier-dev/protocol/browser/view/key';
import {
  isActionEnabledByActionsSettings,
  type ActionsSettingsV1,
} from '@happier-dev/protocol/actions/actionSettings';
import {
  BrowserUserBrowserExtensionPolicyV1Schema,
  DEFAULT_BROWSER_TARGET_PERMISSION_POLICY_V1,
  evaluateUserBrowserExtensionPolicyV1,
  type BrowserUserBrowserExtensionPolicyV1,
} from '@happier-dev/protocol/browser/policy/v1';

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
  redactSidecarDiagnosticsUrl,
  type SidecarDiagnosticsHeaders,
} from '../sidecar/diagnostics/redaction';
import { assertAllowedExtensionNavigationUrl, CdpPolicyViolationError } from './cdpPolicy';
import {
  checkExtensionBridgeCustodyAccess,
  ExtensionBridgeTransportError,
  type ExtensionBridgeCapturePayload,
  type ExtensionCdpControlTransport,
} from './extensionCdpControlTransport';

type BoundExtensionView = {
  browserSessionId: string;
  viewId: string;
  target: BrowserViewTargetV1;
  platform: BrowserPlatformV1;
  handle: BrowserSidecarCdpPageHandle;
  navigationGeneration: number;
};

export type ExtensionBridgeControlAdapter = BrowserDaemonControlAdapter & Readonly<{
  contextCapture: BrowserSidecarContextCaptureSurface;
  listViews: NonNullable<BrowserDaemonControlAdapter['listViews']>;
  ownsView: NonNullable<BrowserDaemonControlAdapter['ownsView']>;
  subscribeViewLifecycle: NonNullable<BrowserDaemonControlAdapter['subscribeViewLifecycle']>;
  bindAttachedTab(input: Readonly<{
    browserSessionId: string;
    viewId?: string;
    targetId: string;
    sessionId?: string;
    url?: string;
    platform?: BrowserPlatformV1;
  }>): Readonly<{ browserSessionId: string; viewId: string }>;
  getActiveBrowserSessionId(): string | undefined;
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
    const code =
      error.code === 'permission_denied' ||
      error.code === 'user_revoked' ||
      error.code === 'debugger_detached' ||
      error.code === 'cdp_method_blocked' ||
      error.code === 'url_scheme_blocked'
        ? error.code
        : 'adapter_unavailable';
    const knownCompletion =
      code === 'permission_denied' ||
      code === 'user_revoked' ||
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
    code: 'adapter_unavailable',
    message: error instanceof Error ? error.message : 'Browser extension bridge command failed.',
  });
}

const USER_BROWSER_EXTENSION_POLICY_RANK: Readonly<Record<BrowserUserBrowserExtensionPolicyV1, number>> = {
  allow: 0,
  capture_only: 1,
  deny: 2,
};

/**
 * Canonical daemon-side resolver for `userBrowserExtension` policy from Account/Team
 * `actionsSettingsV1` and optional operator env override (`HAPPIER_USER_BROWSER_EXTENSION_POLICY`).
 * Tightens monotonically (`deny > capture_only > allow`) and fails closed on invalid values.
 */
export function resolveEffectiveUserBrowserExtensionPolicy(input: Readonly<{
  actionsSettings?: ActionsSettingsV1 | null;
  env?: NodeJS.ProcessEnv;
}>): BrowserUserBrowserExtensionPolicyV1 {
  let effective: BrowserUserBrowserExtensionPolicyV1 = 'allow';
  const tighten = (candidate: BrowserUserBrowserExtensionPolicyV1) => {
    if (USER_BROWSER_EXTENSION_POLICY_RANK[candidate] > USER_BROWSER_EXTENSION_POLICY_RANK[effective]) {
      effective = candidate;
    }
  };

  const envRaw = input.env?.HAPPIER_USER_BROWSER_EXTENSION_POLICY?.trim();
  if (envRaw) {
    const parsed = BrowserUserBrowserExtensionPolicyV1Schema.safeParse(envRaw);
    tighten(parsed.success ? parsed.data : 'deny');
  }

  if (input.actionsSettings) {
    const attachEnabled = isActionEnabledByActionsSettings('browser.bridge.attachTab', input.actionsSettings);
    const captureEnabled = isActionEnabledByActionsSettings('browser.bridge.captureToTarget', input.actionsSettings);
    if (!attachEnabled && !captureEnabled) {
      tighten('deny');
    } else if (!attachEnabled) {
      tighten('capture_only');
    }
  }

  return effective;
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
  userBrowserExtensionPolicy?:
    | BrowserUserBrowserExtensionPolicyV1
    | ((scope: BrowserCommandScope | undefined) => BrowserUserBrowserExtensionPolicyV1 | undefined);
}>): ExtensionBridgeControlAdapter {
  const viewsByKey = new Map<string, BoundExtensionView>();
  const lifecycleListeners = new Set<(event: BrowserDaemonViewLifecycleEvent) => void>();

  function resolveExtensionPolicy(scope?: BrowserCommandScope): BrowserUserBrowserExtensionPolicyV1 {
    const raw = typeof input.userBrowserExtensionPolicy === 'function'
      ? input.userBrowserExtensionPolicy(scope)
      : input.userBrowserExtensionPolicy;
    return raw ?? DEFAULT_BROWSER_TARGET_PERMISSION_POLICY_V1.userBrowserExtension;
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

  function bindAttachedTab(tabInput: Readonly<{
    browserSessionId: string;
    viewId?: string;
    targetId: string;
    sessionId?: string;
    url?: string;
    platform?: BrowserPlatformV1;
  }>): Readonly<{ browserSessionId: string; viewId: string }> {
    const viewId = tabInput.viewId?.trim() || `ext-view-${tabInput.targetId}`;
    const identity = { browserSessionId: tabInput.browserSessionId, viewId };
    const key = browserViewKey(identity);
    const existing = viewsByKey.get(key);
    if (existing && existing.handle.targetId === tabInput.targetId) {
      return identity;
    }
    // Avoid duplicate bindings for the same targetId under another generated viewId
    for (const bound of viewsByKey.values()) {
      if (bound.handle.targetId === tabInput.targetId && bound.browserSessionId === tabInput.browserSessionId) {
        return { browserSessionId: bound.browserSessionId, viewId: bound.viewId };
      }
    }
    const url = tabInput.url && tabInput.url.trim().length > 0 ? tabInput.url : 'about:blank';
    viewsByKey.set(key, {
      browserSessionId: tabInput.browserSessionId,
      viewId,
      target: {
        kind: 'externalUrl',
        targetId: `ext:${tabInput.targetId}`,
        url,
      },
      platform: tabInput.platform ?? 'desktop',
      handle: {
        targetId: tabInput.targetId,
        ...(tabInput.sessionId ? { sessionId: tabInput.sessionId } : {}),
      },
      navigationGeneration: 0,
    });
    emitLifecycle({
      browserSessionId: tabInput.browserSessionId,
      viewId,
      type: 'bound',
    });
    return identity;
  }

  const unregisterDragInAuthorizer = input.bridge.setDragInAuthorizer(() => {
    const policy = resolveExtensionPolicy(undefined);
    const decision = evaluateUserBrowserExtensionPolicyV1(policy, 'attach');
    return { allowed: decision.allowed, policy };
  });

  const unsubscribeBridgeLifecycle = input.bridge.subscribeLifecycle((event) => {
    if (event.event === 'attached') {
      if (!event.browserSessionId) return;
      const policyDecision = evaluateUserBrowserExtensionPolicyV1(resolveExtensionPolicy(undefined), 'attach');
      if (!policyDecision.allowed) return;
      bindAttachedTab({
        browserSessionId: event.browserSessionId,
        ...(event.viewId ? { viewId: event.viewId } : {}),
        targetId: event.targetId,
        ...(event.sessionId ? { sessionId: event.sessionId } : {}),
        ...(event.url ? { url: event.url } : {}),
      });
      return;
    }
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

  const unsubscribeBridgeConnection = input.bridge.subscribeConnection((event) => {
    if (!event.connected) {
      for (const [key, bound] of [...viewsByKey.entries()]) {
        viewsByKey.delete(key);
        emitLifecycle({
          browserSessionId: bound.browserSessionId,
          viewId: bound.viewId,
          type: 'unbound',
          sourceDestroyed: true,
        });
      }
      return;
    }
    if (event.attachedTabs) {
      const liveTargetIds = new Set(event.attachedTabs.map((item) => item.targetId));
      for (const [key, bound] of [...viewsByKey.entries()]) {
        if (!liveTargetIds.has(bound.handle.targetId)) {
          viewsByKey.delete(key);
          emitLifecycle({
            browserSessionId: bound.browserSessionId,
            viewId: bound.viewId,
            type: 'unbound',
            sourceDestroyed: true,
          });
        }
      }
      const attachPolicyDecision = evaluateUserBrowserExtensionPolicyV1(resolveExtensionPolicy(undefined), 'attach');
      if (attachPolicyDecision.allowed) {
        for (const item of event.attachedTabs) {
          if (!item.browserSessionId) continue;
          bindAttachedTab({
            browserSessionId: item.browserSessionId,
            ...(item.viewId ? { viewId: item.viewId } : {}),
            targetId: item.targetId,
            ...(item.sessionId ? { sessionId: item.sessionId } : {}),
            ...(item.url ? { url: item.url } : {}),
          });
        }
      }
    }
  });

  const unsubscribeBridgeCdpEvents = input.bridge.subscribeCdpEvents
    ? input.bridge.subscribeCdpEvents((event) => {
        if (event.method !== 'Page.frameNavigated' || !event.sessionId) return;
        const frame = event.params?.frame as Record<string, unknown> | undefined;
        if (frame && frame.parentId) return;
        for (const bound of viewsByKey.values()) {
          if (bound.handle.sessionId === event.sessionId) {
            bound.navigationGeneration += 1;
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
    const policyDecision = evaluateUserBrowserExtensionPolicyV1(resolveExtensionPolicy(scope), 'attach');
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
          viewId: command.viewId,
        });
        const bound: BoundExtensionView = {
          browserSessionId: command.browserSessionId,
          viewId: command.viewId,
          target: command.target,
          platform: command.platform,
          handle,
          navigationGeneration: 0,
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
        bound.navigationGeneration += 1;
      } else if (command.kind === 'reload') {
        await input.bridge.dispatchPageCommand({
          ...scope,
          ...bound.handle,
          method: 'Page.reload',
        });
        bound.navigationGeneration += 1;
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
    getNavigationState: (view) => {
      const bound = viewsByKey.get(browserViewKey(view));
      if (!bound) return null;
      return {
        navigationGeneration: bound.navigationGeneration,
        // The extension does not yet publish loading or history observations.
        loadingState: 'idle',
        canGoBack: false,
        canGoForward: false,
      };
    },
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
    bindAttachedTab,
    getActiveBrowserSessionId() {
      for (const bound of viewsByKey.values()) {
        return bound.browserSessionId;
      }
      return undefined;
    },
    dispose() {
      unregisterDragInAuthorizer();
      unsubscribeBridgeLifecycle();
      unsubscribeBridgeConnection();
      unsubscribeBridgeCdpEvents?.();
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

function redactUnknownPayload(value: unknown, sensitiveValues: readonly string[], keyName?: string): unknown {
  if (typeof value === 'string') {
    if (keyName && URL_FIELD_KEYS.has(keyName)) {
      return maskSensitiveStrings(redactRelativeOrAbsoluteUrl(value), sensitiveValues);
    }
    return maskSensitiveStrings(redactInlineUrlsAndSensitiveMarkup(value), sensitiveValues);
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
        out[key] = redactUnknownPayload(entry, sensitiveValues, key);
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

  const redactedUrl = capture.url
    ? maskSensitiveStrings(redactRelativeOrAbsoluteUrl(capture.url), sensitiveValues)
    : undefined;
  const redactedTitle = capture.title !== undefined
    ? maskSensitiveStrings(redactInlineUrlsAndSensitiveMarkup(capture.title), sensitiveValues)
    : undefined;

  return {
    ...capture,
    ...(redactedUrl !== undefined ? { url: redactedUrl } : {}),
    ...(redactedTitle !== undefined ? { title: redactedTitle } : {}),
    payload: redactUnknownPayload(capture.payload, sensitiveValues),
    redacted: true,
  };
}
