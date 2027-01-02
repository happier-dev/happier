import { randomUUID } from 'node:crypto';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ComposerTransactionResultV1Schema, type ComposerTransactionResultV1 } from '@happier-dev/protocol/plugins/ui/composer';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { BrowserBridgeTabGroupSummaryV1Schema, type BrowserBridgeTabGroupSummaryV1, type BrowserBridgeTabReferenceV1 } from '@happier-dev/protocol/actions/browserBridgeActions';

import { logger } from '@/ui/logger';
import { createPendingCdpRequests } from '../pendingCdpRequests';
import { BrowserSidecarCdpTransportError, readBrowserSidecarCdpPageContextError } from '../sidecar/cdpTransport';
import type {
  BrowserSidecarCdpCommandScope,
  BrowserSidecarCdpEventCapableTransport,
  BrowserSidecarCdpEventNotification,
  BrowserSidecarCdpEventSubscriber,
  BrowserSidecarCdpPageHandle,
} from '../sidecar/controlAdapter';
import type { BrowserCommandScope } from '../control/types';
import {
  assertAllowedExtensionNavigationUrl,
  assertExtensionCdpCommandAllowed,
} from './cdpPolicy';
import {
  EXTENSION_BRIDGE_CONNECTION_HEADER,
  EXTENSION_BRIDGE_EVENTS_PATH,
  EXTENSION_BRIDGE_REPLY_PATH,
} from './nativeHost';

export type ExtensionBridgeErrorCode =
  | 'adapter_unavailable'
  | 'user_revoked'
  | 'debugger_detached'
  | 'group_exit'
  | 'tab_not_found'
  | 'tab_still_open'
  | 'cdp_method_blocked'
  | 'url_scheme_blocked'
  | 'permission_denied'
  | 'request_timeout'
  | 'request_aborted'
  | 'bridge_command_failed'
  | 'capture_console_empty'
  | 'capture_page_unavailable'
  | 'capture_target_unavailable'
  | 'runtime_action_disabled';

export type ExtensionBridgeCaptureDeliveryResult =
  | Readonly<{ captured: true }>
  | Readonly<{
    captured: false;
    details?: Extract<ComposerTransactionResultV1, { status: 'limitExceeded' }>;
  } & Pick<ActionExecuteFailure, 'errorCode' | 'error'>>;

type ExtensionBridgeCaptureListener = (capture: ExtensionBridgeCapturePayload) => Promise<ActionExecuteFailure | void> | ActionExecuteFailure | void;

type DragInAuthorizer = (sessionId: string) => Promise<ExtensionBridgeDragInAuthorizeResult | null>;
type TabHandoff = (input: Omit<BrowserBridgeTabReferenceV1, 'machineId'> & Readonly<{
  sessionId?: string;
  title?: string;
  url?: string;
}>) => Promise<{ ok: true } | { ok: false; errorCode: string; error: string }>;

export type ExtensionBridgeDragInAuthorizeResult = Readonly<{
  allowed: boolean;
  policy?: 'allow' | 'capture_only' | 'deny';
  errorCode?: 'runtime_action_disabled';
  error?: string;
}>;

export class ExtensionBridgeTransportError extends Error {
  readonly code: ExtensionBridgeErrorCode;

  constructor(code: ExtensionBridgeErrorCode, message: string) {
    super(message);
    this.name = 'ExtensionBridgeTransportError';
    this.code = code;
  }
}

// Replies from the extension can also report adapter_unavailable. Only the local
// connection owner can establish that a previously usable transport disappeared.
export class ExtensionBridgeDisconnectedError extends ExtensionBridgeTransportError {
  constructor(message: string) {
    super('adapter_unavailable', message);
  }
}

export type ExtensionBridgeCustodyDecision =
  | Readonly<{ allowed: true }>
  | Readonly<{ allowed: false; code: 'permission_denied'; message: string }>;

/**
 * Strict cross-person custody floor for the user's personal browser extension bridge.
 * A non-custodian Account requester in a shared Session is ALWAYS refused, even if
 * `attachTab` is configured to `Allow`.
 */
export function checkExtensionBridgeCustodyAccess(input: Readonly<{
  custodianAccountId?: string;
  scope?: BrowserCommandScope;
}>): ExtensionBridgeCustodyDecision {
  const expectedCustodian = input.custodianAccountId?.trim() || input.scope?.requester?.custodianAccountId?.trim();
  const actorAccountId = input.scope?.requester?.actorAccountId?.trim();

  if (!expectedCustodian) {
    return {
      allowed: false,
      code: 'permission_denied',
      message: 'User browser extension access requires a configured Machine custodianAccountId.',
    };
  }

  if (!actorAccountId || actorAccountId !== expectedCustodian) {
    return {
      allowed: false,
      code: 'permission_denied',
      message: 'User browser extension access requires the Machine custodian account (actorAccountId must match custodianAccountId).',
    };
  }

  return { allowed: true };
}

export type ExtensionBridgeTabLifecycleEvent = Readonly<{
  event: 'attached' | 'detached';
  targetId: string;
  attachmentId?: string;
  sessionId?: string;
  browserSessionId?: string;
  viewId?: string;
  url?: string;
  mine?: boolean;
  confidentialityHeld?: true;
  reason?: 'user_revoked' | 'debugger_detached' | 'group_exit' | 'tab_closed' | 'view_closed';
}>;

export type ExtensionBridgeAttachedTabInventoryItem = Readonly<{
  targetId: string;
  attachmentId?: string;
  sessionId?: string;
  browserSessionId?: string;
  viewId?: string;
  url?: string;
  mine?: boolean;
  confidentialityHeld?: true;
}>;

export type ExtensionBridgeConnectionEvent =
  | Readonly<{ nativeHostChanged: true }>
  | Readonly<{ connected: false }>
  | Readonly<{
    connected: true;
    attachedTabs?: readonly ExtensionBridgeAttachedTabInventoryItem[];
    pausedAttachmentIds?: readonly string[];
  }>;

export type ExtensionBridgeCapturePayload = Readonly<{
  mode: 'tab' | 'element' | 'console';
  destination: 'active_session' | 'side_chat';
  newSideChat?: boolean;
  sessionId?: string;
  url?: string;
  title?: string;
  payload: unknown;
}>;

export type ExtensionBridgePageHandle = BrowserSidecarCdpPageHandle & Readonly<{
  attachmentId?: string;
}>;

export type ExtensionBridgeAttachedTabHandle = ExtensionBridgePageHandle & Readonly<{
  mine: false;
}>;

type BridgeEventStream = Readonly<{
  id: string;
  close(): void;
}>;

type BridgeConnection = {
  write(frame: Record<string, unknown>): void;
  readonly stream?: BridgeEventStream;
  readonly attachedTabs: Map<string, string | undefined>;
  tabGroups: readonly BrowserBridgeTabGroupSummaryV1[];
  browserName?: 'Chromium' | 'Firefox';
  supportsCdpAutomation?: boolean;
  supportsConfidentialText?: boolean;
};

export type ExtensionCdpControlTransport = Omit<BrowserSidecarCdpEventCapableTransport, 'openPage' | 'dispatchPageCommand'> & Readonly<{
  isConnected(): boolean;
  supportsCdpAutomation(): boolean;
  readBrowserName(): BridgeConnection['browserName'];
  readAttachedTabCount(): number;
  readTabGroups(): readonly BrowserBridgeTabGroupSummaryV1[];
  openPage(input: Parameters<BrowserSidecarCdpEventCapableTransport['openPage']>[0] & Readonly<{
    browserSessionId?: string;
    viewId?: string;
    sessionLabel?: string;
  }>): Promise<ExtensionBridgePageHandle>;
  dispatchPageCommand(input: Parameters<BrowserSidecarCdpEventCapableTransport['dispatchPageCommand']>[0]
    & Pick<ExtensionBridgePageHandle, 'attachmentId'>): Promise<unknown>;
  attachTab(input: BrowserSidecarCdpCommandScope & Readonly<{
    tabId: number;
    connectionId?: string;
    browserSessionId?: string;
    viewId?: string;
    sessionLabel?: string;
  }>): Promise<ExtensionBridgeAttachedTabHandle>;
  closeTab(input: BrowserSidecarCdpCommandScope & Readonly<{
    targetId: string;
    attachmentId?: string;
  }>): Promise<Readonly<{ closed: boolean }>>;
  detachAll(scope?: BrowserSidecarCdpCommandScope): Promise<void>;
  subscribeLifecycle(listener: (event: ExtensionBridgeTabLifecycleEvent) => void): () => void;
  subscribeConnection(listener: (event: ExtensionBridgeConnectionEvent) => void): () => void;
  notifyNativeHostChanged(): void;
  subscribeCaptures(listener: ExtensionBridgeCaptureListener): () => void;
  /** Internal ingress called by the authenticated controlServer.ts route. */
  attachBridgeWriter(writer: BridgeConnection['write'], stream?: BridgeEventStream): () => void;
  /** Whether this connection may send `kind`: one beside the controlling browser may only introduce itself and capture. */
  admitsBridgeMessage(id: unknown, kind: unknown): boolean;
  handleIncomingBridgeMessage(message: unknown, connectionId?: string): void;
  handleCaptureSubmit(message: unknown): Promise<ExtensionBridgeCaptureDeliveryResult>;
  setTabHandoff(handoff: TabHandoff): () => void;
  handleTabHandoff(message: Record<string, unknown>): ReturnType<TabHandoff>;
  setDragInAuthorizer(authorizer: DragInAuthorizer | null): () => void;
  /** `null`: the Session's rule couldn't be read, so nothing was decided. */
  handleDragInAuthorize(message: unknown): Promise<ExtensionBridgeDragInAuthorizeResult | null>;
  dispose(): void;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function parseTabGroups(value: unknown): readonly BrowserBridgeTabGroupSummaryV1[] {
  return (Array.isArray(value) ? value : []).flatMap((group) => {
    const parsed = BrowserBridgeTabGroupSummaryV1Schema.safeParse(group);
    return parsed.success ? [parsed.data] : [];
  });
}

export function createExtensionCdpControlTransport(options?: Readonly<{
  custodianAccountId?: string;
  readMachineLabel?: () => string | null | undefined;
  /** What the person calls a Session: names its tab group when the opener sends no name (an Agent never does). */
  readSessionLabel?: (sessionId: string) => string | null | undefined;
  /** Home of Session Browser access admitted by this daemon's bound Home. */
  readBoundHomeId?: () => string | null;
}>): ExtensionCdpControlTransport {
  const pending = createPendingCdpRequests<string>();
  const cdpEventListeners = new Set<BrowserSidecarCdpEventSubscriber>();
  const lifecycleListeners = new Set<(event: ExtensionBridgeTabLifecycleEvent) => void>();
  const connectionListeners = new Set<(event: ExtensionBridgeConnectionEvent) => void>();
  const captureListeners = new Set<ExtensionBridgeCaptureListener>();

  function emitConnection(event: ExtensionBridgeConnectionEvent): void {
    for (const listener of [...connectionListeners]) {
      try {
        listener(event);
      } catch {
        // Never break transport connection transitions on listener throw.
      }
    }
  }

  let activeConnection: BridgeConnection | null = null;
  // Browsers connected while another one is under control. A hello that offers control takes over; a capture-only
  // browser (Firefox) stays here, so sending from it never interrupts the Agent's tab.
  const besideConnections = new Map<string, BridgeConnection>();
  let dragInAuthorizer: DragInAuthorizer | null = null;
  let tabHandoff: TabHandoff | null = null;
  let disposed = false;
  let settleClosed!: (error: BrowserSidecarCdpTransportError) => void;
  const closed = new Promise<BrowserSidecarCdpTransportError>((resolve) => {
    settleClosed = resolve;
  });


  function assertCustody(scope?: BrowserCommandScope): void {
    const decision = checkExtensionBridgeCustodyAccess({
      custodianAccountId: options?.custodianAccountId,
      scope,
    });
    if (!decision.allowed) {
      throw new ExtensionBridgeTransportError('permission_denied', decision.message);
    }
  }

  function retireConnection(connection: BridgeConnection): void {
    if (activeConnection !== connection) return;
    activeConnection = null;
    pending.rejectAll(new ExtensionBridgeDisconnectedError('Browser extension disconnected.'));
    emitConnection({ connected: false });
    connection.stream?.close();
  }

  // Chromium tab IDs are local to a profile. Do not let a retained CDP handle
  // address a tab with the same ID through a replacement native stream.
  function qualifyTargetId(localId: string): string {
    const streamId = activeConnection?.stream?.id;
    return streamId ? `${streamId}:${localId}` : localId;
  }

  function readLocalTargetId(targetId: string): string {
    const streamId = activeConnection?.stream?.id;
    if (!streamId) return targetId;
    const prefix = `${streamId}:`;
    if (!targetId.startsWith(prefix)) {
      throw new ExtensionBridgeDisconnectedError('Browser target belongs to a disconnected extension.');
    }
    return targetId.slice(prefix.length);
  }

  async function sendBridgeRequest(
    frame: Record<string, unknown>,
    scope?: BrowserSidecarCdpCommandScope & Readonly<{ targetId?: string; connectionId?: string }>,
  ): Promise<unknown> {
    const connection = activeConnection;
    if (disposed || !connection) {
      throw new ExtensionBridgeDisconnectedError('Browser extension bridge is not connected.');
    }
    if (scope?.connectionId !== undefined && scope.connectionId !== connection.stream?.id) {
      throw new ExtensionBridgeDisconnectedError('This tab belongs to a disconnected browser. Open the extension and attach the tab again.');
    }
    if (scope?.signal?.aborted) {
      throw new ExtensionBridgeTransportError('request_aborted', 'Browser extension bridge request was aborted.');
    }
    if (scope?.deadlineMs !== undefined && scope.deadlineMs <= Date.now()) {
      throw new ExtensionBridgeTransportError('request_timeout', 'Browser extension bridge request timed out.');
    }

    const requestId = randomUUID();
    const result = await pending.send({
      id: requestId,
      // A successful Close may cause Chrome to detach before replying.
      targetId: frame.kind === 'close_tab' ? undefined : scope?.targetId,
      signal: scope?.signal,
      deadlineMs: scope?.deadlineMs,
      abortError: () => new ExtensionBridgeTransportError('request_aborted', 'Browser extension bridge request was aborted.'),
      timeoutError: () => new ExtensionBridgeTransportError('request_timeout', 'Browser extension bridge request timed out.'),
      sendError: () => new ExtensionBridgeDisconnectedError('Browser extension bridge stream failed.'),
      dispatch: () => connection.write({ ...frame, requestId }),
    }).catch((error: unknown) => {
      if ((frame.kind === 'attach_tab' || frame.kind === 'open_tab') && activeConnection === connection
        && error instanceof ExtensionBridgeTransportError
        && (error.code === 'request_aborted' || error.code === 'request_timeout')) {
        try {
          connection.write({ kind: 'cancel_attach_tab', requestId, tabId: frame.tabId });
        } catch {
          // The caller still receives its original cancellation or timeout.
        }
      }
      throw error;
    });
    if (activeConnection !== connection) {
      throw new ExtensionBridgeDisconnectedError('Browser extension disconnected.');
    }
    return result;
  }

  function parseCaptureSubmit(message: Record<string, unknown>): ExtensionBridgeCapturePayload {
    const mode =
      message.mode === 'element' || message.mode === 'console' ? message.mode : 'tab';
    const destination = message.destination === 'side_chat' ? 'side_chat' : 'active_session';
    return {
      mode,
      destination,
      ...(destination === 'side_chat' && message.newSideChat === true ? { newSideChat: true } : {}),
      ...(typeof message.sessionId === 'string' ? { sessionId: message.sessionId } : {}),
      ...(typeof message.url === 'string' ? { url: message.url } : {}),
      ...(typeof message.title === 'string' ? { title: message.title } : {}),
      payload: message.payload,
    };
  }

  async function handleCaptureSubmit(message: unknown): Promise<ExtensionBridgeCaptureDeliveryResult> {
    if (disposed || !isRecord(message) || message.kind !== 'capture_submit') {
      return {
        captured: false,
        errorCode: 'capture_target_unavailable',
        error: 'Capture target is unavailable.',
      };
    }
    const listeners = [...captureListeners];
    if (listeners.length === 0) {
      return {
        captured: false,
        errorCode: 'capture_target_unavailable',
        error: 'No capture target or delivery sink is bound.',
      };
    }
    const capture = parseCaptureSubmit(message);
    try {
      const outcomes = await Promise.all(listeners.map((listener) => listener(capture)));
      const refusal = outcomes.find((outcome) => outcome);
      if (refusal) {
        const details = ComposerTransactionResultV1Schema.safeParse(refusal.details);
        return {
          captured: false, errorCode: refusal.errorCode, error: refusal.error,
          ...(details.success && details.data.status === 'limitExceeded' ? { details: details.data } : {}),
        };
      }
      return { captured: true };
    } catch (error) {
      const errorCode: ExtensionBridgeErrorCode =
        error instanceof ExtensionBridgeTransportError
          ? error.code
          : 'capture_target_unavailable';
      return {
        captured: false,
        errorCode,
        error: error instanceof Error ? error.message : 'Capture target is unavailable.',
      };
    }
  }

  async function handleDragInAuthorize(message: unknown): Promise<ExtensionBridgeDragInAuthorizeResult | null> {
    if (disposed || !isRecord(message) || message.kind !== 'drag_in_authorize'
      || typeof message.browserSessionId !== 'string' || !message.browserSessionId.trim() || !dragInAuthorizer) {
      return { allowed: false, policy: 'deny' };
    }
    try {
      return await dragInAuthorizer(message.browserSessionId.trim());
    } catch {
      return null;
    }
  }

  const readMachineLabel = () => options?.readMachineLabel?.()?.trim() || undefined;

  function rejectTabCommands(targetId: string, reason?: ExtensionBridgeTabLifecycleEvent['reason']): void {
    const error = reason === 'user_revoked'
      ? new ExtensionBridgeTransportError('user_revoked', 'User revoked browser debugger access.')
      : new ExtensionBridgeTransportError('debugger_detached', reason
        ? `Browser debugger detached (${reason}).`
        : 'Browser debugger detached.');
    pending.rejectAll(error, { targetId });
  }

  function handleIncomingBridgeMessage(message: unknown, connectionId?: string): void {
    if (disposed || !isRecord(message)) return;
    const kind = message.kind;

    if (kind === 'hello') {
      const beside = connectionId === undefined ? undefined : besideConnections.get(connectionId);
      const connection = beside ?? activeConnection;
      if (!connection) return;
      connection.browserName = message.browser === 'chromium' ? 'Chromium'
        : message.browser === 'firefox' ? 'Firefox' : undefined;
      connection.supportsCdpAutomation = isRecord(message.capabilities) && message.capabilities.cdpAutomation === true;
      connection.supportsConfidentialText = connection.supportsCdpAutomation
        && isRecord(message.capabilities) && message.capabilities.confidentialText === true;
      connection.tabGroups = connection.supportsCdpAutomation ? parseTabGroups(message.tabGroups) : [];
      if (beside && activeConnection && !connection.supportsCdpAutomation) {
        connection.write({ kind: 'bridge_ready', machineLabel: readMachineLabel() });
        return;
      }
      if (beside) {
        besideConnections.delete(connectionId!);
        if (activeConnection?.supportsCdpAutomation) {
          activeConnection.write({ kind: 'bridge_error', code: 'browser_replaced' });
          retireConnection(activeConnection);
        } else if (activeConnection?.stream) {
          besideConnections.set(activeConnection.stream.id, activeConnection);
        }
        activeConnection = beside;
      }
      const rawTabs = connection.supportsCdpAutomation
        ? (Array.isArray(message.attachedTabs) ? message.attachedTabs : undefined)
        : [];
      let attachedTabs: ExtensionBridgeAttachedTabInventoryItem[] | undefined;
      if (rawTabs) {
        const inventory = activeConnection?.attachedTabs;
        inventory?.clear();
        attachedTabs = [];
        for (const entry of rawTabs) {
          if (!isRecord(entry) || typeof entry.targetId !== 'string') continue;
          const targetId = qualifyTargetId(entry.targetId);
          inventory?.set(targetId, typeof entry.attachmentId === 'string' ? entry.attachmentId : undefined);
          attachedTabs.push({
            targetId,
            ...(typeof entry.sessionId === 'string' ? { sessionId: entry.sessionId } : {}),
            ...(typeof entry.browserSessionId === 'string' ? { browserSessionId: entry.browserSessionId } : {}),
            ...(typeof entry.viewId === 'string' ? { viewId: entry.viewId } : {}),
            ...(typeof entry.attachmentId === 'string' ? { attachmentId: entry.attachmentId } : {}),
            ...(typeof entry.url === 'string' ? { url: entry.url } : {}),
            ...(typeof entry.mine === 'boolean' ? { mine: entry.mine } : {}),
            ...(entry.confidentialityHeld === true ? { confidentialityHeld: true } : {}),
          });
        }
      }
      if (connection.stream) connection.write({ kind: 'bridge_ready', machineLabel: readMachineLabel() });
      const pausedAttachmentIds = connection.supportsCdpAutomation && Array.isArray(message.pausedAttachmentIds)
        ? message.pausedAttachmentIds.filter((id): id is string => typeof id === 'string') : undefined;
      emitConnection({
        connected: true,
        ...(attachedTabs ? { attachedTabs } : {}),
        ...(pausedAttachmentIds ? { pausedAttachmentIds } : {}),
      });
      return;
    }

    if (kind === 'tab_groups') {
      if (activeConnection?.supportsCdpAutomation === true) {
        activeConnection.tabGroups = parseTabGroups(message.groups);
        emitConnection({ connected: true });
      }
      return;
    }

    if (kind === 'bridge_reply' && typeof message.requestId === 'string') {
      const result = message.result;
      if (message.ok === true) {
        const awaited = pending.has(message.requestId);
        if (awaited) pending.resolve(message.requestId, result);
        if (isRecord(result) && isRecord(result.released)) {
          handleIncomingBridgeMessage({ ...result.released, kind: 'tab_lifecycle', event: 'detached', reason: 'view_closed' });
        } else if (!awaited && isRecord(result) && typeof result.targetId === 'string' && activeConnection) {
          const inventory = activeConnection.attachedTabs;
          const attachmentId = typeof result.attachmentId === 'string' ? result.attachmentId : undefined;
          const targetId = qualifyTargetId(result.targetId);
          // The caller left before the reply. Release only this attachment, including on borrowed tabs.
          if ((result.mine === true || (result.mine === false && attachmentId !== undefined))
            && (!inventory.has(targetId) || (attachmentId !== undefined && inventory.get(targetId) !== attachmentId))) {
            void sendBridgeRequest({ kind: 'close_tab', targetId: result.targetId, attachmentId }).catch(() => {
              console.warn('Happier could not release an abandoned browser tab attachment.');
            });
          }
        }
      } else if (pending.has(message.requestId)) {
        const rawCode = typeof message.errorCode === 'string' ? message.errorCode : 'bridge_command_failed';
        const code: ExtensionBridgeErrorCode =
          rawCode === 'user_revoked' ||
          rawCode === 'debugger_detached' ||
          rawCode === 'group_exit' ||
          rawCode === 'tab_not_found' ||
          rawCode === 'tab_still_open' ||
          rawCode === 'cdp_method_blocked' ||
          rawCode === 'url_scheme_blocked' ||
          rawCode === 'permission_denied' ||
          rawCode === 'adapter_unavailable'
            ? rawCode
            : 'bridge_command_failed';
        const msg =
          typeof message.error === 'string' && message.error.length > 0
            ? message.error
            : 'Browser extension command failed.';
        let replyError: unknown;
        if (message.errorCode === 'bridge_command_failed') {
          try {
            replyError = JSON.parse(msg);
          } catch {
            // The extension also sends plain text errors.
          }
        }
        pending.reject(message.requestId, readBrowserSidecarCdpPageContextError(replyError) ?? new ExtensionBridgeTransportError(code, msg));
      }
      return;
    }

    if (kind === 'tab_commands_withdrawn' && typeof message.targetId === 'string') {
      if (typeof message.attachmentId === 'string'
        && activeConnection?.attachedTabs.get(qualifyTargetId(message.targetId)) === message.attachmentId) {
        rejectTabCommands(message.targetId);
      }
      return;
    }

    if (kind === 'tab_lifecycle' && typeof message.targetId === 'string') {
      const event = message.event === 'attached' ? 'attached' : 'detached';
      if (event === 'attached' && activeConnection?.supportsCdpAutomation !== true) return;
      const reason =
        message.reason === 'user_revoked' ||
        message.reason === 'debugger_detached' ||
        message.reason === 'group_exit' ||
        message.reason === 'tab_closed' ||
        message.reason === 'view_closed'
          ? message.reason
          : 'debugger_detached';

      const targetId = qualifyTargetId(message.targetId);
      const inventory = activeConnection?.attachedTabs;
      const attachmentId = typeof message.attachmentId === 'string' ? message.attachmentId : undefined;
      const currentAttachmentId = inventory?.get(targetId);
      if (event === 'detached' && (currentAttachmentId === undefined || attachmentId === undefined || currentAttachmentId === attachmentId)) {
        const wasAttached = inventory?.delete(targetId);
        if (wasAttached || attachmentId === undefined) rejectTabCommands(message.targetId, reason);
      }

      if (event === 'attached') inventory?.set(targetId, attachmentId);
      const lifecycleEvent: ExtensionBridgeTabLifecycleEvent = {
        event,
        targetId,
        ...(typeof message.sessionId === 'string' ? { sessionId: message.sessionId } : {}),
        ...(typeof message.browserSessionId === 'string' ? { browserSessionId: message.browserSessionId } : {}),
        ...(typeof message.viewId === 'string' ? { viewId: message.viewId } : {}),
        ...(typeof message.attachmentId === 'string' ? { attachmentId: message.attachmentId } : {}),
        ...(typeof message.url === 'string' ? { url: message.url } : {}),
        ...(typeof message.mine === 'boolean' ? { mine: message.mine } : {}),
        ...(message.confidentialityHeld === true ? { confidentialityHeld: true } : {}),
        ...(event === 'detached' ? { reason } : {}),
      };
      for (const listener of [...lifecycleListeners]) {
        try {
          listener(lifecycleEvent);
        } catch {
          // Never break bridge processing on listener throw.
        }
      }
      if (activeConnection) emitConnection({ connected: true });
      return;
    }

    if (kind === 'overlay_diagnostic' && message.event === 'overlay_skipped') {
      logger.debug('[browser-extension] Agent pointer overlay skipped');
      return;
    }

    if (kind === 'cdp_event' && typeof message.method === 'string') {
      const notification: BrowserSidecarCdpEventNotification = {
        method: message.method,
        ...(isRecord(message.params) ? { params: message.params } : {}),
        ...(typeof message.sessionId === 'string' ? { sessionId: message.sessionId } : {}),
      };
      for (const listener of [...cdpEventListeners]) {
        try {
          listener(notification);
        } catch {
          // Diagnostics listeners never break transport correlation.
        }
      }
      return;
    }

    if (kind === 'capture_submit') {
      const capture = parseCaptureSubmit(message);
      for (const listener of [...captureListeners]) {
        try {
          void Promise.resolve(listener(capture)).catch(() => {
            // Never break bridge processing on async listener rejection.
          });
        } catch {
          // Never break bridge processing on listener throw.
        }
      }
    }
  }

  /** The Session a page belongs to and the name its group takes, the same for a page opened and one attached. */
  function readGroupSession(input: Readonly<Pick<Parameters<ExtensionCdpControlTransport['attachTab']>[0],
    'sessionBrowserPolicy' | 'sessionBrowserAccess' | 'callerSessionId' | 'sessionHome' | 'sessionLabel'>>) {
    const captureSessionId = input.sessionBrowserPolicy?.sessionId ?? input.sessionBrowserAccess?.sessionId ?? input.callerSessionId;
    const sessionLabel = input.sessionLabel || (captureSessionId && options?.readSessionLabel?.(captureSessionId));
    const captureSessionServerId = input.sessionHome && input.sessionHome.sessionId === captureSessionId
      ? input.sessionHome.serverId
      : (input.sessionBrowserAccess || input.sessionBrowserPolicy) && options?.readBoundHomeId?.();
    return {
      ...(captureSessionId ? { captureSessionId } : {}),
      ...(captureSessionServerId ? { captureSessionServerId } : {}),
      ...(sessionLabel ? { sessionLabel } : {}),
    };
  }

  return {
    closed,
    isConnected: () => !disposed && activeConnection !== null
      && (!activeConnection.stream || activeConnection.supportsCdpAutomation !== undefined),
    supportsCdpAutomation: () => !disposed && activeConnection?.supportsCdpAutomation === true,
    readBrowserName: () => activeConnection?.browserName,
    readAttachedTabCount: () => activeConnection?.attachedTabs.size ?? 0,
    readTabGroups: () => activeConnection?.tabGroups ?? [],
    async openPage(input) {
      assertCustody(input);
      assertAllowedExtensionNavigationUrl(input.url);
      const inventory = activeConnection?.attachedTabs;
      const result = await sendBridgeRequest(
        {
          kind: 'open_tab',
          url: input.url,
          focus: input.focus,
          ...(input.browserSessionId ? { browserSessionId: input.browserSessionId } : {}),
          ...(input.viewId ? { viewId: input.viewId } : {}),
          ...readGroupSession(input),
        },
        input,
      );
      if (!isRecord(result) || typeof result.targetId !== 'string') {
        throw new ExtensionBridgeTransportError('bridge_command_failed', 'Extension open_tab returned malformed targetId.');
      }
      const targetId = qualifyTargetId(result.targetId);
      inventory?.set(targetId, typeof result.attachmentId === 'string' ? result.attachmentId : undefined);
      if (inventory && activeConnection?.attachedTabs === inventory) emitConnection({ connected: true });
      return {
        targetId,
        ...(typeof result.sessionId === 'string' ? { sessionId: result.sessionId } : {}),
        ...(typeof result.attachmentId === 'string' ? { attachmentId: result.attachmentId } : {}),
      };
    },
    async attachTab(input) {
      assertCustody(input);
      const result = await sendBridgeRequest(
        {
          kind: 'attach_tab',
          tabId: input.tabId,
          ...(input.browserSessionId ? { browserSessionId: input.browserSessionId } : {}),
          ...(input.viewId ? { viewId: input.viewId } : {}),
          ...readGroupSession(input),
        },
        input,
      );
      if (!isRecord(result) || typeof result.targetId !== 'string' || result.mine !== false) {
        throw new ExtensionBridgeTransportError('bridge_command_failed', 'Extension attach_tab returned malformed targetId.');
      }
      const targetId = qualifyTargetId(result.targetId);
      handleIncomingBridgeMessage({
        ...result, kind: 'tab_lifecycle', event: 'attached',
        browserSessionId: result.browserSessionId ?? input.browserSessionId,
        viewId: result.viewId ?? input.viewId,
      });
      return {
        targetId,
        ...(typeof result.sessionId === 'string' ? { sessionId: result.sessionId } : {}),
        ...(typeof result.attachmentId === 'string' ? { attachmentId: result.attachmentId } : {}),
        mine: result.mine,
      };
    },
    async closeTab(input) {
      assertCustody(input);
      const targetId = readLocalTargetId(input.targetId);
      const inventory = activeConnection?.attachedTabs;
      const attachmentId = input.attachmentId ?? inventory?.get(input.targetId);
      const result = await sendBridgeRequest(
        {
          kind: 'close_tab',
          targetId,
          ...(attachmentId ? { attachmentId } : {}),
        },
        input,
      );
      // Older peers return no released attachment in the reply.
      if (inventory && inventory.get(input.targetId) === attachmentId && inventory.delete(input.targetId)
        && activeConnection?.attachedTabs === inventory) emitConnection({ connected: true });
      const closedTab = isRecord(result) && result.closed === true;
      return { closed: closedTab };
    },
    async detachAll(scope) {
      assertCustody(scope);
      await sendBridgeRequest({ kind: 'detach_all' }, scope);
    },
    async dispatchPageCommand(input) {
      assertCustody(input);
      if (input.confidential && activeConnection?.supportsConfidentialText !== true) {
        throw new BrowserSidecarCdpTransportError('cdp_unavailable', 'Browser bridge cannot retain confidential text protection.', 'not_dispatched');
      }
      // Re-enabling Page for diagnostics also replaces Chrome's chooser event setting.
      const params = input.method === 'Page.enable'
        ? { ...input.params, enableFileChooserOpenedEvent: true }
        : input.params;
      assertExtensionCdpCommandAllowed({ method: input.method, params });
      const targetId = readLocalTargetId(input.targetId);
      return await sendBridgeRequest(
        {
          kind: 'cdp_command',
          targetId,
          ...(input.attachmentId ? { attachmentId: input.attachmentId } : {}),
          ...(input.sessionId ? { sessionId: input.sessionId } : {}),
          method: input.method,
          ...(params ? { params } : {}),
          ...(input.agentPointer ? { agentPointer: input.agentPointer } : {}),
          ...(input.confidential ? { confidential: true } : {}),
        },
        { ...input, targetId },
      );
    },
    async dispatchBrowserCommand(input) {
      assertCustody(input);
      assertExtensionCdpCommandAllowed({ method: input.method, params: input.params });
      return await sendBridgeRequest(
        {
          kind: 'cdp_browser_command',
          method: input.method,
          ...(input.params ? { params: input.params } : {}),
        },
        input,
      );
    },
    subscribeCdpEvents(listener) {
      cdpEventListeners.add(listener);
      return () => {
        cdpEventListeners.delete(listener);
      };
    },
    subscribeLifecycle(listener) {
      lifecycleListeners.add(listener);
      return () => {
        lifecycleListeners.delete(listener);
      };
    },
    subscribeConnection(listener) {
      connectionListeners.add(listener);
      return () => {
        connectionListeners.delete(listener);
      };
    },
    notifyNativeHostChanged() {
      emitConnection({ nativeHostChanged: true });
    },
    subscribeCaptures(listener) {
      captureListeners.add(listener);
      return () => {
        captureListeners.delete(listener);
      };
    },
    attachBridgeWriter(write, stream) {
      const connection: BridgeConnection = { write, stream, attachedTabs: new Map(), tabGroups: [] };
      if (stream && activeConnection) {
        besideConnections.set(stream.id, connection);
      } else {
        if (activeConnection) retireConnection(activeConnection);
        activeConnection = connection;
      }
      return () => {
        if (stream) besideConnections.delete(stream.id);
        retireConnection(connection);
        if (disposed || activeConnection) return;
        for (const [id, remaining] of besideConnections) {
          if (remaining.supportsCdpAutomation !== false) continue;
          besideConnections.delete(id);
          activeConnection = remaining;
          emitConnection({ connected: true, attachedTabs: [] });
          break;
        }
      };
    },
    admitsBridgeMessage(id, kind) {
      if (disposed || typeof id !== 'string') return false;
      const active = activeConnection?.stream?.id === id;
      if (active && (kind === 'bridge_reply' || activeConnection?.supportsCdpAutomation === true)) return true;
      return (active || besideConnections.has(id)) && (kind === 'hello' || kind === 'capture_submit');
    },
    handleIncomingBridgeMessage,
    handleCaptureSubmit,
    setDragInAuthorizer(authorizer) {
      dragInAuthorizer = authorizer;
      return () => {
        if (dragInAuthorizer === authorizer) {
          dragInAuthorizer = null;
        }
      };
    },
    handleDragInAuthorize,
    setTabHandoff(handoff) {
      tabHandoff = handoff;
      return () => { if (tabHandoff === handoff) tabHandoff = null; };
    },
    async handleTabHandoff(message) {
      const connectionId = activeConnection?.stream?.id;
      if (!connectionId || !tabHandoff) {
        return { ok: false, errorCode: 'adapter_unavailable', error: 'Happier cannot receive this tab.' };
      }
      if (typeof message.tabId !== 'number' || !Number.isSafeInteger(message.tabId) || message.tabId < 0
        || (message.sessionId !== undefined && (typeof message.sessionId !== 'string' || !message.sessionId.trim()))) {
        return { ok: false, errorCode: 'invalid_action_input', error: 'The browser tab or Session is invalid.' };
      }
      return await tabHandoff({
        connectionId, tabId: message.tabId,
        ...(typeof message.sessionId === 'string' ? { sessionId: message.sessionId.trim() } : {}),
        ...(typeof message.title === 'string' ? { title: message.title } : {}),
        ...(typeof message.url === 'string' ? { url: message.url } : {}),
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (activeConnection) retireConnection(activeConnection);
      for (const connection of besideConnections.values()) connection.stream?.close();
      besideConnections.clear();
      dragInAuthorizer = null;
      tabHandoff = null;
      const err = new BrowserSidecarCdpTransportError(
        'cdp_transport_disposed',
        'Browser extension CDP transport was disposed.',
      );
      settleClosed(err);
      pending.rejectAll(
        new ExtensionBridgeDisconnectedError('Browser extension CDP transport was disposed.'),
      );
    },
  };
}

export function registerExtensionBridgeControlRoutes(
  app: FastifyInstance,
  options: Readonly<{
    requireAuth: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    bridge: ExtensionCdpControlTransport;
  }>,
): void {
  app.get(
    EXTENSION_BRIDGE_EVENTS_PATH,
    { preHandler: options.requireAuth },
    async (request, reply) => {
      const id = randomUUID();
      reply.hijack();
      reply.raw.writeHead(200, {
        'content-type': 'application/x-ndjson',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
        [EXTENSION_BRIDGE_CONNECTION_HEADER]: id,
      });

      const detach = options.bridge.attachBridgeWriter((frame) => {
        if (!reply.raw.destroyed && reply.raw.writable) {
          reply.raw.write(`${JSON.stringify(frame)}\n`);
        }
      }, { id, close: () => reply.raw.end() });

      const onClose = () => {
        detach();
      };
      request.raw.once('close', onClose);
      reply.raw.once('close', onClose);
      reply.raw.flushHeaders();
    },
  );

  app.post(
    EXTENSION_BRIDGE_REPLY_PATH,
    { preHandler: options.requireAuth },
    async (request, reply) => {
      const connectionId = request.headers[EXTENSION_BRIDGE_CONNECTION_HEADER];
      if (!options.bridge.admitsBridgeMessage(connectionId, isRecord(request.body) ? request.body.kind : undefined)) {
        return reply.code(409).send({ ok: false, errorCode: 'adapter_unavailable', error: 'Browser extension disconnected.' });
      }
      if (isRecord(request.body) && request.body.kind === 'drag_in_authorize') {
        const decision = await options.bridge.handleDragInAuthorize(request.body);
        if (!decision) {
          return reply.code(503).send({ ok: false, errorCode: 'adapter_unavailable', error: 'Session browser policy is unavailable.' });
        }
        return reply.code(200).send({
          ok: decision.allowed,
          allowed: decision.allowed,
          ...(decision.policy ? { policy: decision.policy } : {}),
          ...(decision.errorCode ? { errorCode: decision.errorCode, error: decision.error } : {}),
        });
      }
      if (isRecord(request.body) && request.body.kind === 'capture_submit') {
        const delivery = await options.bridge.handleCaptureSubmit(request.body);
        if (delivery.captured) {
          return reply.code(200).send({ ok: true, captured: true });
        }
        return reply.code(200).send({ ok: false, ...delivery });
      }
      if (isRecord(request.body) && request.body.kind === 'tab_handoff') {
        const outcome = await options.bridge.handleTabHandoff(request.body);
        return reply.code(200).send(outcome.ok ? { ok: true, handedOff: true } : outcome);
      }
      options.bridge.handleIncomingBridgeMessage(request.body, String(connectionId));
      return reply.code(200).send({ ok: true });
    },
  );
}
