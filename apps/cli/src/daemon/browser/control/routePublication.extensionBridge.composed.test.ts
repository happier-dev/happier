import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema, RPC_ERROR_CODES } from '@happier-dev/protocol';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { BROWSER_CAPTURE_TARGET_CLIENT_RPC_METHOD, BrowserCaptureTargetResultV1Schema } from '@happier-dev/protocol/actions/clientDispatchV1';
import { BrowserCaptureComposerContextV1Schema } from '@happier-dev/protocol/browser/context/composerAttachment';
import { BrowserEventBatchV1Schema } from '@happier-dev/protocol/browser/events/v1';
import { browserViewKey } from '@happier-dev/protocol/browser/view/key';
import { MachineLiveStreamStartRequestV1Schema } from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import type { MachineLiveStreamFrameV1 } from '@happier-dev/protocol';

import { startDaemonControlServer } from '@/daemon/controlServer';
import { createDaemonSessionMutationCustody } from '@/daemon/connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import { createBrowserRoutePublication } from './routePublication';
import { createBrowserDaemonFeatureGate } from '../featureGate';
import { createBrowserDaemonRuntimeActionExecutor } from '../actions/runtimeActionExecutor';
import type { BrowserSidecarCdpCommandScope } from '../sidecar/controlAdapter';
import type { BrowserDaemonControlRoutes } from './routes';
import type { BrowserContextRoutes } from '../context/routes';
import type { BrowserAutomationRoutes } from '../automation/routes';
import { createExtensionCdpControlTransport } from '../extensionBridge/extensionCdpControlTransport';
import {
  connectNativeMessagingHostToDaemon,
  createNativeMessageFrameDecoder,
  encodeNativeMessageFrame,
  EXTENSION_BRIDGE_CONNECTION_HEADER,
  EXTENSION_BRIDGE_EVENTS_PATH,
  EXTENSION_BRIDGE_REPLY_PATH,
} from '../extensionBridge/nativeHost';
import { createMockChrome } from '../extensionBridge/extension.testkit';
import type { BrowserSidecarControlAdapterFactory } from '../sidecar/controlAdapter';
import { createBrowserSidecarInteractions } from '../sidecar/interactions';
import { createSnapshotMaskingFixture } from '../context/cdp/snapshotMasking.testkit';
import type { BrowserDaemonControlAdapter } from './types';
import { createMachineLiveStreamCaptureRegistry } from '../../peer/mediation/stream/captureRegistry';

const environment = vi.hoisted(() => ({ home: '' }));
vi.mock('@/configuration', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/configuration')>();
  return {
    ...actual,
    configuration: new Proxy(actual.configuration, {
      get(target, key, receiver) {
        if (key === 'happyHomeDir') return environment.home;
        if (key === 'logsDir') return join(environment.home, 'logs');
        return Reflect.get(target, key, receiver);
      },
    }),
  };
});

async function readNdjsonStream(
  response: Response,
  onFrame: (frame: Record<string, unknown>) => void | Promise<void>,
): Promise<void> {
  const reader = response.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) {
          await onFrame(JSON.parse(line) as Record<string, unknown>);
        }
        nl = buffer.indexOf('\n');
      }
    }
  } catch {
    // Stream aborted when disconnecting the simulated extension bridge.
  }
}

describe('daemon live extension bridge wiring (composed)', () => {
  const tempDirs: string[] = [];

  let homeUrl: string;
  let home: ReturnType<typeof createServer>;
  const teamPolicies = new Map<string, 'allow' | 'capture_only' | 'deny' | 403 | 503>();
  let holdPolicyRead: (() => void) | undefined;
  beforeEach(async () => {
    teamPolicies.clear();
    holdPolicyRead = undefined;
    home = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (!url.pathname.startsWith('/v2/sessions/') || url.searchParams.get('projection') !== 'browser-policy'
        || !request.headers.authorization?.startsWith('Bearer ')) {
        response.writeHead(404).end();
        return;
      }
      const sessionId = decodeURIComponent(url.pathname.slice('/v2/sessions/'.length));
      if (holdPolicyRead) {
        const started = holdPolicyRead;
        holdPolicyRead = undefined;
        started();
        return;
      }
      const userBrowserExtension = teamPolicies.get(sessionId);
      if (userBrowserExtension === 403 || userBrowserExtension === 503) { response.writeHead(userBrowserExtension).end(); return; }
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        sessionId, ...(userBrowserExtension ? { userBrowserExtension } : {}),
      }));
    });
    home.listen(0, '127.0.0.1');
    await once(home, 'listening');
    const address = home.address();
    if (!address || typeof address === 'string') throw new Error('Home fixture did not bind TCP');
    homeUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    home.close();
    await once(home, 'close');
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    }
  });

  it('routes engineOverride: userBrowser to userBrowserExtension when connected over controlServer and returns typed adapter_unavailable when disconnected', async () => {
    const root = await mkdtemp(join(tmpdir(), 'daemon-ext-bridge-composed-'));
    tempDirs.push(root);
    environment.home = root;

    const custodianAccountId = 'acct-custodian-1';
    const extensionBridge = createExtensionCdpControlTransport({ custodianAccountId });
    const controlToken = 'test-daemon-control-token';

    // Register a sidecar adapter alongside the extension bridge to prove
    // engineOverride: 'userBrowser' never silently falls back to the managed sidecar.
    const sidecarOpenCalls: string[] = [];
    const sidecarAdapter: BrowserDaemonControlAdapter = {
      adapterKind: 'chromiumSidecar',
      ownsView: () => false,
      supportsOpenView: (command) =>
        command.target.kind === 'externalUrl' && command.engineOverride !== 'userBrowser',
      dispatchCommand: async (command) => {
        sidecarOpenCalls.push(command.commandId);
        return {
          v: 1,
          commandId: command.commandId,
          status: 'dispatched',
          adapterKind: 'chromiumSidecar',
          events: [],
        };
      },
    };
    const sidecarFactory: BrowserSidecarControlAdapterFactory = async () => ({
      ok: true,
      adapter: sidecarAdapter,
      readProcessRoots: () => [],
      readResourceTargets: () => [],
      dispose: async () => {},
    });

    let publishedControlRoutes: BrowserDaemonControlRoutes | null = null;
    const credentials = { token: 'fixture', encryption: null } as const;
    const features = FeaturesResponseSchema.parse({
      features: {
        browser: {
          enabled: true,
          viewTargets: { enabled: true },
          internal: { enabled: true },
          sidecar: { enabled: true },
          context: { enabled: false },
        },
      },
    });

    const publication = createBrowserRoutePublication({
      params: {
        machineId: 'machine-ext-test',
        credentials,
        serverBaseUrl: homeUrl,
        processEnv: {},
        getApiMachineForSessions: () => null,
        browserSidecarControlAdapterFactory: sidecarFactory,
        daemonSessionMutationCustody: createDaemonSessionMutationCustody({ credentials }),
        extensionBridge,
        extensionBridgeCustodianAccountId: custodianAccountId,
        onBrowserControlRoutesReady: (routes) => {
          publishedControlRoutes = routes;
        },
      },
      readSessionAccountId: () => custodianAccountId,
      runtimeActionRouteProviderTarget: {},
      setGuardBrowserResourceOwner: () => {},
      shutdownSignal: new AbortController().signal,
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }),
    });

    const controlServer = await startDaemonControlServer({
      getChildren: () => [],
      machineId: 'machine-ext-test',
      stopSession: async () => false,
      spawnSession: async () => ({ type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'unused' }),
      requestShutdown: () => {},
      onHappySessionWebhook: () => {},
      controlToken,
      extensionBridge,
    });

    const streamAbort = new AbortController();
    try {
      await publication.refreshBrowserRouteOwners();
      expect(publishedControlRoutes).not.toBeNull();
      const routes = publishedControlRoutes!;

      const custodianScope = {
        authorization: {
          kind: 'session.browser' as const,
          actorAccountId: custodianAccountId,
          custodianAccountId,
        },
      };

      // 1. Disconnected state: zero idle cost, clean typed adapter_unavailable, no sidecar fallback.
      expect(extensionBridge.isConnected()).toBe(false);
      const unavailableResult = await routes.dispatchCommand(
        {
          kind: 'openView',
          commandId: 'cmd-user-browser-disconnected',
          browserSessionId: 'sess-1',
          viewId: 'view-ext-1',
          platform: 'desktop',
          engineOverride: 'userBrowser',
          target: {
            kind: 'externalUrl',
            targetId: 'ext-1',
            url: 'https://example.com/dashboard',
          },
          focus: true,
        },
        custodianScope,
      );
      expect(unavailableResult).toMatchObject({
        v: 1,
        commandId: 'cmd-user-browser-disconnected',
        status: 'failed',
        completion: 'known',
        error: { code: 'adapter_unavailable' },
      });
      expect(sidecarOpenCalls).toEqual([]);

      // Normal openView still routes to the managed sidecar.
      const managedResult = await routes.dispatchCommand(
        {
          kind: 'openView',
          commandId: 'cmd-managed-1',
          browserSessionId: 'sess-1',
          viewId: 'view-managed-1',
          platform: 'desktop',
          target: {
            kind: 'externalUrl',
            targetId: 'ext-managed',
            url: 'https://example.com/managed',
          },
          focus: false,
        },
        custodianScope,
      );
      expect(managedResult).toMatchObject({
        status: 'dispatched',
        adapterKind: 'chromiumSidecar',
      });
      expect(sidecarOpenCalls).toEqual(['cmd-managed-1']);

      // 2. Connect the extension bridge over the live authenticated controlServer HTTP routes.
      const baseUrl = `http://127.0.0.1:${controlServer.port}`;
      const authHeaders = {
        'x-happier-daemon-token': controlToken,
        'content-type': 'application/json',
        [EXTENSION_BRIDGE_CONNECTION_HEADER]: '',
      };

      const receivedFrames: Array<Record<string, unknown>> = [];
      let resolveReady!: () => void;
      const bridgeReady = new Promise<void>((resolve) => {
        resolveReady = resolve;
      });

      const eventsResponse = await fetch(`${baseUrl}${EXTENSION_BRIDGE_EVENTS_PATH}`, {
        headers: { 'x-happier-daemon-token': controlToken },
        signal: streamAbort.signal,
      });
      expect(eventsResponse.status).toBe(200);
      authHeaders[EXTENSION_BRIDGE_CONNECTION_HEADER] = eventsResponse.headers.get(EXTENSION_BRIDGE_CONNECTION_HEADER)!;

      const streamTask = readNdjsonStream(eventsResponse, async (frame) => {
        receivedFrames.push(frame);
        if (frame.kind === 'bridge_ready') {
          resolveReady();
          return;
        }
        if (frame.kind === 'open_tab' && typeof frame.requestId === 'string') {
          await fetch(`${baseUrl}${EXTENSION_BRIDGE_REPLY_PATH}`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
              kind: 'bridge_reply',
              requestId: frame.requestId,
              ...(frame.url === 'https://example.com/refused' ? { ok: false, errorCode: 'bridge_command_failed', error: 'Chrome refused to open the tab.' }
                : { ok: true, result: { targetId: 'chrome-tab-99', sessionId: 'cdp-sess-99', mine: true } }),
            }),
          });
        }
      });

      expect((await fetch(`${baseUrl}${EXTENSION_BRIDGE_REPLY_PATH}`, {
        method: 'POST', headers: authHeaders,
        body: JSON.stringify({ kind: 'hello', browser: 'chromium', capabilities: { cdpAutomation: true }, attachedTabs: [] }),
      })).status).toBe(200);
      await bridgeReady;
      expect(extensionBridge.isConnected()).toBe(true);

      // 3. Connected state: engineOverride: 'userBrowser' routes to userBrowserExtension.
      const connectedResult = await routes.dispatchCommand(
        {
          kind: 'openView',
          commandId: 'cmd-user-browser-connected',
          browserSessionId: 'sess-1',
          viewId: 'view-ext-2',
          platform: 'desktop',
          engineOverride: 'userBrowser',
          target: {
            kind: 'externalUrl',
            targetId: 'ext-2',
            url: 'https://example.com/user-tab',
          },
          focus: true,
        },
        custodianScope,
      );
      expect(connectedResult).toMatchObject({
        v: 1,
        commandId: 'cmd-user-browser-connected',
        status: 'dispatched',
        adapterKind: 'userBrowserExtension',
      });
      expect(receivedFrames.some((f) => f.kind === 'open_tab' && f.url === 'https://example.com/user-tab')).toBe(true);

      const refusedOpen = {
        kind: 'openView', commandId: 'cmd-refused-open', browserSessionId: 'sess-1', viewId: 'view-refused',
        platform: 'desktop', engineOverride: 'userBrowser', focus: true,
        target: { kind: 'externalUrl', targetId: 'ext-refused', url: 'https://example.com/refused' },
      } as const;
      const framesBeforeRefusal = receivedFrames.length;
      expect.soft(await routes.dispatchCommand(refusedOpen, custodianScope)).toMatchObject({
        status: 'failed', error: { code: 'bridge_command_failed', message: 'Chrome refused to open the tab.' },
      });
      expect(receivedFrames.slice(framesBeforeRefusal).filter(frame => frame.kind === 'open_tab')).toHaveLength(1);
      const framesBeforeCancel = receivedFrames.length;
      expect.soft(await routes.dispatchCommand({ ...refusedOpen, commandId: 'cmd-cancelled-open' }, {
        ...custodianScope, signal: AbortSignal.abort(),
      })).toMatchObject({ status: 'failed', completion: 'known', error: { code: 'request_aborted' } });
      expect(receivedFrames).toHaveLength(framesBeforeCancel);

      // 4. Cross-person requester is refused even when connected.
      const guestResult = await routes.dispatchCommand(
        {
          kind: 'openView',
          commandId: 'cmd-user-browser-guest',
          browserSessionId: 'sess-1',
          viewId: 'view-ext-3',
          platform: 'desktop',
          engineOverride: 'userBrowser',
          target: {
            kind: 'externalUrl',
            targetId: 'ext-3',
            url: 'https://example.com/forbidden',
          },
          focus: true,
        },
        {
          authorization: {
            kind: 'session.browser' as const,
            actorAccountId: 'acct-guest-2',
            custodianAccountId,
          },
        },
      );
      expect(guestResult).toMatchObject({
        status: 'failed',
        adapterKind: 'userBrowserExtension',
        error: { code: 'permission_denied' },
      });

      // 5. Disconnect stream -> reverts cleanly to typed adapter_unavailable.
      streamAbort.abort();
      await streamTask;
      await vi.waitFor(() => {
        expect(extensionBridge.isConnected()).toBe(false);
      });

      const afterDisconnect = await routes.dispatchCommand(
        {
          kind: 'openView',
          commandId: 'cmd-user-browser-after-disconnect',
          browserSessionId: 'sess-1',
          viewId: 'view-ext-4',
          platform: 'desktop',
          engineOverride: 'userBrowser',
          target: {
            kind: 'externalUrl',
            targetId: 'ext-4',
            url: 'https://example.com/after-disconnect',
          },
          focus: true,
        },
        custodianScope,
      );
      expect(afterDisconnect).toMatchObject({
        status: 'failed',
        completion: 'known',
        error: { code: 'adapter_unavailable' },
      });
    } finally {
      streamAbort.abort();
      await publication.dispose();
      extensionBridge.dispose();
      await controlServer.stop();
    }
  });

  it('routes browser context and automation queries targeting userBrowserExtension views through extensionBridgeControlAdapter.contextCapture', async () => {
    const root = await mkdtemp(join(tmpdir(), 'daemon-ext-bridge-ctx-auto-'));
    tempDirs.push(root);
    environment.home = root;

    const custodianAccountId = 'acct-custodian-ctx';
    const extensionBridge = createExtensionCdpControlTransport({ custodianAccountId });
    const controlToken = 'test-daemon-ctx-auto-token';

    const managedView = { browserSessionId: 'sess-ext-ctx', viewId: 'view-managed-ctx' };
    const managedPage = { targetId: 'managed-target', sessionId: 'managed-cdp' };
    const ownsManagedView = (view: typeof managedView) =>
      view.browserSessionId === managedView.browserSessionId && view.viewId === managedView.viewId;
    const resolveManagedPage = (view: typeof managedView) => ownsManagedView(view) ? managedPage : null;
    const managedClipboardScopes: BrowserSidecarCdpCommandScope[] = [];
    const managedTransport = {
      async dispatchPageCommand(command: BrowserSidecarCdpCommandScope & { targetId: string; method: string }) {
        expect(command.targetId).toBe(managedPage.targetId);
        if (command.method !== 'Runtime.evaluate') return {};
        managedClipboardScopes.push(command);
        return { result: { value: 'Managed selection' } };
      },
      async dispatchBrowserCommand() { return {}; },
      subscribeCdpEvents() { return () => {}; },
    };
    const managedInteractions = createBrowserSidecarInteractions({
      transport: managedTransport,
      resolvePageHandle: resolveManagedPage,
      subscribeViewLifecycle(listener) {
        listener({ type: 'bound', ...managedView });
        return () => {};
      },
    });
    const sidecarAdapter: BrowserDaemonControlAdapter = {
      adapterKind: 'chromiumSidecar',
      ownsView: ownsManagedView,
      supportsOpenView: (command) =>
        command.target.kind === 'externalUrl' && command.engineOverride !== 'userBrowser',
      dispatchCommand: async (command) => ({
        v: 1,
        commandId: command.commandId,
        status: 'dispatched',
        adapterKind: 'chromiumSidecar',
        events: [],
      }),
    };
    const sidecarFactory: BrowserSidecarControlAdapterFactory = async () => ({
      ok: true,
      adapter: sidecarAdapter,
      contextCapture: {
        transport: managedTransport,
        resolvePageHandle: resolveManagedPage,
        resolveProfile: () => null,
        interactions: managedInteractions,
      },
      readProcessRoots: () => [],
      readResourceTargets: () => [],
      dispose: () => managedInteractions.dispose(),
    });

    let publishedControlRoutes: BrowserDaemonControlRoutes | null = null;
    let publishedContextRoutes: BrowserContextRoutes | null = null;
    let publishedAutomationRoutes: BrowserAutomationRoutes | null = null;
    const credentials = { token: 'fixture', encryption: null } as const;
    const features = FeaturesResponseSchema.parse({
      features: {
        browser: {
          enabled: true,
          viewTargets: { enabled: true },
          internal: { enabled: true },
          sidecar: { enabled: true },
          context: { enabled: true },
          automation: { enabled: true },
        },
      },
    });

    const publication = createBrowserRoutePublication({
      params: {
        machineId: 'machine-ext-ctx-auto',
        credentials,
        serverBaseUrl: homeUrl,
        processEnv: {},
        getApiMachineForSessions: () => null,
        browserSidecarControlAdapterFactory: sidecarFactory,
        daemonSessionMutationCustody: createDaemonSessionMutationCustody({ credentials }),
        extensionBridge,
        extensionBridgeCustodianAccountId: custodianAccountId,
        onBrowserControlRoutesReady: (routes) => {
          publishedControlRoutes = routes;
        },
        onBrowserContextRoutesReady: (routes) => {
          publishedContextRoutes = routes;
        },
        onBrowserAutomationRoutesReady: (routes) => {
          publishedAutomationRoutes = routes;
        },
      },
      readSessionAccountId: () => custodianAccountId,
      runtimeActionRouteProviderTarget: {},
      setGuardBrowserResourceOwner: () => {},
      shutdownSignal: new AbortController().signal,
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }),
    });

    const controlServer = await startDaemonControlServer({
      getChildren: () => [],
      machineId: 'machine-ext-ctx-auto',
      stopSession: async () => false,
      spawnSession: async () => ({ type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'unused' }),
      requestShutdown: () => {},
      onHappySessionWebhook: () => {},
      controlToken,
      extensionBridge,
    });

    const streamAbort = new AbortController();
    const extensionCdpMethods: string[] = [];
    const pageEnableParams: unknown[] = [];
    let clipboardFailure: 'user_revoked' | 'debugger_detached' | undefined;
    try {
      await publication.refreshBrowserRouteOwners();
      expect(publishedControlRoutes).not.toBeNull();
      expect(publishedContextRoutes).not.toBeNull();
      expect(publishedAutomationRoutes).not.toBeNull();

      const baseUrl = `http://127.0.0.1:${controlServer.port}`;
      const authHeaders = {
        'x-happier-daemon-token': controlToken,
        'content-type': 'application/json',
        [EXTENSION_BRIDGE_CONNECTION_HEADER]: '',
      };
      let resolveReady!: () => void;
      const bridgeReady = new Promise<void>((resolve) => {
        resolveReady = resolve;
      });
      const eventsResponse = await fetch(`${baseUrl}${EXTENSION_BRIDGE_EVENTS_PATH}`, {
        headers: { 'x-happier-daemon-token': controlToken },
        signal: streamAbort.signal,
      });
      authHeaders[EXTENSION_BRIDGE_CONNECTION_HEADER] = eventsResponse.headers.get(EXTENSION_BRIDGE_CONNECTION_HEADER)!;
      const streamTask = readNdjsonStream(eventsResponse, async (frame) => {
        if (frame.kind === 'bridge_ready') {
          resolveReady();
          return;
        }
        if (frame.kind === 'open_tab' && typeof frame.requestId === 'string') {
          await fetch(`${baseUrl}${EXTENSION_BRIDGE_REPLY_PATH}`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
              kind: 'bridge_reply',
              requestId: frame.requestId,
              ok: true,
              result: { targetId: 'chrome-tab-ctx-1', sessionId: 'cdp-sess-ctx-1' },
            }),
          });
          return;
        }
        if (frame.kind === 'cdp_command' && typeof frame.requestId === 'string') {
          const method = String(frame.method ?? '');
          extensionCdpMethods.push(method);
          if (method === 'Page.enable') pageEnableParams.push(frame.params);
          let result: unknown = {};
          if (method === 'Page.getNavigationHistory') {
            result = {
              currentIndex: 0,
              entries: [{ url: 'https://app.example.com/ext-page?token=secret', title: 'Ext Page' }],
            };
          } else if (method === 'DOMSnapshot.captureSnapshot') {
            result = createSnapshotMaskingFixture();
          } else if (method === 'Runtime.evaluate') {
            const params = frame.params as Readonly<{ expression?: unknown }> | undefined;
            const isClipboardRead = typeof params?.expression === 'string'
              && params.expression.includes('window.getSelection()');
            if (isClipboardRead && clipboardFailure) {
              await fetch(`${baseUrl}${EXTENSION_BRIDGE_REPLY_PATH}`, {
                method: 'POST',
                headers: authHeaders,
                body: JSON.stringify({
                  kind: 'bridge_reply', requestId: frame.requestId, ok: false, errorCode: clipboardFailure,
                }),
              });
              return;
            }
            result = {
              result: {
                type: 'string',
                value: isClipboardRead ? 'Extension selection' : 'Extension Page Content',
              },
            };
          }
          await fetch(`${baseUrl}${EXTENSION_BRIDGE_REPLY_PATH}`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
              kind: 'bridge_reply',
              requestId: frame.requestId,
              ok: true,
              result,
            }),
          });
        }
      });
      expect((await fetch(`${baseUrl}${EXTENSION_BRIDGE_REPLY_PATH}`, {
        method: 'POST', headers: authHeaders,
        body: JSON.stringify({ kind: 'hello', browser: 'chromium', capabilities: { cdpAutomation: true }, attachedTabs: [] }),
      })).status).toBe(200);
      await bridgeReady;

      const custodianScope = {
        authorization: {
          kind: 'session.browser' as const,
          actorAccountId: custodianAccountId,
          custodianAccountId,
        },
      };

      const opened = await publishedControlRoutes!.dispatchCommand(
        {
          kind: 'openView',
          commandId: 'cmd-open-ext-ctx',
          browserSessionId: 'sess-ext-ctx',
          viewId: 'view-ext-ctx',
          platform: 'desktop',
          engineOverride: 'userBrowser',
          target: {
            kind: 'externalUrl',
            targetId: 'ext-ctx-1',
            url: 'https://app.example.com/ext-page',
          },
          focus: true,
        },
        custodianScope,
      );
      expect(opened).toMatchObject({ status: 'dispatched', adapterKind: 'userBrowserExtension' });

      // Context capture routes through extensionBridgeControlAdapter.contextCapture
      const capturedContext = await publishedContextRoutes!.captureSnapshot!({
        browserSessionId: 'sess-ext-ctx',
        viewId: 'view-ext-ctx',
        navigationGeneration: 0,
        contextId: 'ext-snapshot',
      });
      expect(capturedContext).toMatchObject({
        visibleText: 'Extension Page Content',
        sourceViewId: 'view-ext-ctx',
      });

      // Automation status query routes through extensionBridgeControlAdapter.contextCapture
      const automationStatus = await publishedAutomationRoutes!.dispatch(
        'browser.automation.status',
        {
          browserSessionId: 'sess-ext-ctx',
          viewId: 'view-ext-ctx',
        },
        {},
      );
      expect(automationStatus).toMatchObject({
        status: 'succeeded',
      });
      expect(extensionCdpMethods).toContain('Page.getNavigationHistory');

      const interactionView = { v: 1, browserSessionId: 'sess-ext-ctx', viewId: 'view-ext-ctx', navigationGeneration: 0,
        requestedBy: 'user', requesterRef: { kind: 'streamViewer', id: 'extension-fixture' } };
      const humanContext = { ...custodianScope, surface: 'ui', authority: 'present_user' } as const;
      const runtimeExecutor = createBrowserDaemonRuntimeActionExecutor({
        control: publishedControlRoutes!,
        automation: publishedAutomationRoutes!,
        featureGate: { isEnabled: () => true, refresh: async () => {} },
      });
      const clipboardRequest = { ...interactionView, actionKind: 'clipboardRead', payload: {} };
      const managedClipboard = await runtimeExecutor({
        actionId: 'browser.automation.clipboardRead',
        input: { ...clipboardRequest, ...managedView, automationRequestId: 'managed-clipboard', requestedBy: 'agent', timeoutMs: 5_000,
          requesterRef: { kind: 'session', id: managedView.browserSessionId } },
        context: { ...custodianScope, surface: 'agent', authority: 'account_automation' },
      });
      expect(managedClipboard).toMatchObject({
        status: 'succeeded',
        interactionResult: { kind: 'clipboard', text: 'Managed selection' },
      });
      expect(managedClipboardScopes).toMatchObject([{
        requester: { actorAccountId: custodianAccountId, custodianAccountId },
        sessionBrowserAccess: custodianScope.authorization,
      }]);
      const extensionClipboardRequest = { ...clipboardRequest, automationRequestId: 'extension-clipboard' };
      const clipboard = await runtimeExecutor({
        actionId: 'browser.automation.clipboardRead', input: extensionClipboardRequest, context: humanContext,
      });
      expect(clipboard).toMatchObject({
        status: 'succeeded',
        interactionResult: { kind: 'clipboard', text: 'Extension selection' },
      });
      expect(pageEnableParams).toEqual([{ enableFileChooserOpenedEvent: true }]);
      expect(extensionCdpMethods).not.toContain('Page.setInterceptFileChooserDialog');
      const commandsBeforeRefusal = extensionCdpMethods.length;
      const crossPerson = await runtimeExecutor({
        actionId: 'browser.automation.clipboardRead', input: extensionClipboardRequest,
        context: { ...humanContext, authorization: { ...custodianScope.authorization, actorAccountId: 'other-account' } },
      });
      expect(crossPerson).toMatchObject({ ok: false, errorCode: 'permission_denied' });
      expect(extensionCdpMethods).toHaveLength(commandsBeforeRefusal);
      const commandsBeforeDownload = extensionCdpMethods.length;
      const state = await publishedAutomationRoutes!.dispatch('browser.automation.getInteractionState', {
        ...interactionView, automationRequestId: 'extension-state', actionKind: 'getInteractionState', payload: {},
      }, humanContext);
      expect(state).toMatchObject({ status: 'succeeded', resultSummary: { unavailable: { download: 'runtime_unavailable' } } });
      const download = await publishedAutomationRoutes!.dispatch('browser.automation.download', {
        ...interactionView, automationRequestId: 'extension-download', actionKind: 'download',
        payload: { downloadId: 'fixture', offset: 0, byteLength: 1 },
      }, humanContext);
      expect(download).toMatchObject({ status: 'failed', errorCode: 'runtime_unavailable' });
      expect(extensionCdpMethods).toHaveLength(commandsBeforeDownload);
      for (const cause of ['user_revoked', 'debugger_detached'] as const) {
        clipboardFailure = cause;
        const refused = await publishedAutomationRoutes!.dispatch('browser.automation.clipboardRead', {
          ...interactionView, automationRequestId: cause, actionKind: 'clipboardRead', payload: {},
        }, humanContext);
        expect(refused).toMatchObject({ status: 'failed', errorCode: cause });
      }

      streamAbort.abort();
      await streamTask;
    } finally {
      streamAbort.abort();
      await publication.dispose();
      extensionBridge.dispose();
      await controlServer.stop();
    }
  });

  it('publishes the admitted view, tab handoff and redacted draft capture through the authenticated Native Host', async () => {
    const custodianAccountId = 'acct-custodian-diag';
    const extensionBridge = createExtensionCdpControlTransport({ custodianAccountId });
    const captureRegistry = createMachineLiveStreamCaptureRegistry();
    const stagedMessages: Array<Record<string, unknown>> = [];
    const appendedDrafts: Array<{ sessionId: string }> = [];
    const handedOffTabs: unknown[] = [];
    let draftLimit: { status: 'limitExceeded'; limit: string; maximum: number; actual: number } | undefined;
    const fakeMachineClient = {
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (method: string, params: unknown) => {
        const req = params as Record<string, unknown>;
        if (method === BROWSER_CAPTURE_TARGET_CLIENT_RPC_METHOD) {
          return {
            ok: true as const,
            result: BrowserCaptureTargetResultV1Schema.parse({ v: 1, sessionId: draftLimit ? 'sess-diag-1' : null }),
            answeringClientId: 'native-host-home-app',
          };
        }
        if (req.actionId === 'ui.side_chat.list') {
          return { ok: true as const, answeringClientId: 'native-host-home-app',
            result: { v: 1, execution: { ok: true, result: { status: 'ready', chats: [] } } } };
        }
        if (req.actionId === 'session.authoring.open') {
          handedOffTabs.push(req.input);
          return { ok: true as const, result: { v: 1, execution: { ok: true, result: { kind: 'browser_tab_handoff_opened' } } } };
        }
        if (req.actionId === 'session.draft.append') {
          const input = req.input as { sessionId: string };
          if (draftLimit) return {
            ok: true as const,
            result: { v: 1, execution: {
              ok: false, errorCode: 'composer_attachment_limit',
              error: 'Attachment limit reached (64). Remove one first.', details: draftLimit, effectAttempted: false,
            } },
          };
          appendedDrafts.push(input);
          return {
            ok: true as const,
            result: {
              v: 1,
              execution: {
                ok: true,
                result: { status: 'appended', sessionId: input.sessionId, createdAtMs: Date.now() },
              },
            },
          };
        }
        return { ok: false as const, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
      },
    };

    let publishedControlRoutes: BrowserDaemonControlRoutes | null = null;
    let publishedDiagnosticsRoutes: import('../diagnostics/routes').BrowserDiagnosticsRoutes | null = null;
    let publishedDiagnosticsActionRoutes: import('../diagnostics/actionRoutes').BrowserDiagnosticsActionRoutes | null = null;

    const publication = createBrowserRoutePublication({
      readSessionAccountId: (sessionId) => (sessionId === 'sess-diag-1' ? custodianAccountId : null),
      params: {
        machineId: 'machine-ext-diag',
        credentials: {
          token: 'test-token',
          encryption: { type: 'legacy', secret: new Uint8Array(32) },
        },
        serverBaseUrl: homeUrl,
        daemonSessionMutationCustody: {
          stageTranscriptEvent: async () => ({ persisted: true, delivered: true }),
          stageTranscriptMessage: async (mutation) => {
            stagedMessages.push(mutation as unknown as Record<string, unknown>);
          },
        },
        getApiMachineForSessions: () => fakeMachineClient as unknown as import('@/api/apiMachine').ApiMachineClient,
        browserDaemonFeatureGate: createBrowserDaemonFeatureGate({
          env: {},
          resolveServerFeaturesSnapshot: () => ({
            status: 'ready',
            features: FeaturesResponseSchema.parse({
              features: {
                browser: {
                  enabled: true,
                  viewTargets: { enabled: true },
                  internal: { enabled: true },
                  context: { enabled: true },
                  diagnostics: { enabled: true },
                  automation: { enabled: true },
                  sidecar: { enabled: false },
                },
              },
            }),
          }),
        }),
        onBrowserControlRoutesReady: (routes) => {
          publishedControlRoutes = routes;
        },
        onBrowserDiagnosticsRoutesReady: (routes) => {
          publishedDiagnosticsRoutes = routes;
        },
        extensionBridge,
        extensionBridgeCustodianAccountId: custodianAccountId,
        liveStreamCaptureRegistry: captureRegistry,
        processEnv: {},
      },
      runtimeActionRouteProviderTarget: {
        setBrowserDiagnosticsActionRoutesProvider: (provider) => {
          publishedDiagnosticsActionRoutes = provider ? provider() : null;
        },
      },
      resolveServerFeaturesSnapshot: () => undefined,
      setGuardBrowserResourceOwner: () => {},
      shutdownSignal: new AbortController().signal,
    });

    const controlToken = 'test-daemon-native-capture-token';
    const controlServer = await startDaemonControlServer({
      getChildren: () => [],
      machineId: 'machine-ext-diag',
      stopSession: async () => false,
      spawnSession: async () => ({ type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'unused' }),
      requestShutdown: () => {},
      onHappySessionWebhook: () => {},
      controlToken,
      extensionBridge,
    });

    // Browser APIs and the connected UI are the boundaries. The native shim and authenticated daemon routes run for real.
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const sendBrowserFrame = (message: unknown): void => { stdin.write(encodeNativeMessageFrame(message)); };
    const acknowledgements = new Map<string, Record<string, unknown>>();
    const decoder = createNativeMessageFrameDecoder((message) => {
      const frame = message as Record<string, unknown>;
      if (typeof frame.requestId !== 'string') return;
      if (frame.kind === 'capture_ack' || frame.kind === 'tab_handoff_ack') {
        acknowledgements.set(frame.requestId, frame);
      } else if (frame.kind === 'open_tab') {
        sendBrowserFrame({
          kind: 'bridge_reply',
          requestId: frame.requestId,
          ok: true,
          result: { targetId: 'tab-diag-1', sessionId: 'ext-diag-1', mine: true },
        });
      } else if (frame.kind === 'cdp_command') {
        sendBrowserFrame({
          kind: 'bridge_reply',
          requestId: frame.requestId,
          ok: true,
          result: frame.method === 'Runtime.evaluate'
            ? { result: { type: 'string', value: 'ext-eval-ok' } }
            : {},
        });
      }
    });
    stdout.on('data', (chunk: Buffer) => decoder.push(chunk));

    const submitCapture = async (
      requestId: string,
      frame: Parameters<typeof extensionBridge.handleCaptureSubmit>[0],
    ) => {
      sendBrowserFrame({ ...frame, requestId });
      return await vi.waitFor(() => {
        const acknowledgement = acknowledgements.get(requestId);
        expect(acknowledgement).toBeDefined();
        return acknowledgement;
      });
    };
    let nativeHost: Awaited<ReturnType<typeof connectNativeMessagingHostToDaemon>> | undefined;

    try {
      await expect(connectNativeMessagingHostToDaemon({
        daemonPort: controlServer.port, controlToken: 'invalid-token', stdin, stdout,
      })).rejects.toThrow('HTTP 401');
      expect(extensionBridge.isConnected()).toBe(false);
      nativeHost = await connectNativeMessagingHostToDaemon({
        daemonPort: controlServer.port, controlToken, stdin, stdout,
      });
      sendBrowserFrame({ kind: 'hello', browser: 'chromium', capabilities: { cdpAutomation: true }, attachedTabs: [] });
      await vi.waitFor(() => expect(extensionBridge.supportsCdpAutomation()).toBe(true));
      await publication.refreshBrowserRouteOwners();
      expect(publishedControlRoutes).not.toBeNull();
      expect(publishedDiagnosticsRoutes).not.toBeNull();
      expect(publishedDiagnosticsActionRoutes).not.toBeNull();

      const custodianScope = {
        authorization: {
          kind: 'session.browser' as const,
          actorAccountId: custodianAccountId,
          custodianAccountId,
        },
      };

      // Open extension view on extension-only machine (sidecar disabled)
      const opened = await publishedControlRoutes!.dispatchCommand(
        {
          kind: 'openView',
          commandId: 'cmd-open-diag',
          browserSessionId: 'sess-diag-1',
          viewId: 'view-diag-1',
          platform: 'desktop',
          engineOverride: 'userBrowser',
          target: { kind: 'externalUrl', targetId: 'ext-diag', url: 'https://app.example.com/diag' },
          focus: false,
        },
        custodianScope,
      );
      expect(opened).toMatchObject({
        status: 'dispatched', adapterKind: 'userBrowserExtension',
        events: [{ kind: 'viewOpened', viewId: 'view-diag-1', adapterKind: 'userBrowserExtension', engineKind: 'streamedSurface' }],
      });
      if (opened.status !== 'dispatched') throw new Error('Extension view did not open');
      const sourceId = browserViewKey({ browserSessionId: 'sess-diag-1', viewId: 'view-diag-1' });
      const streamFamily = 'browser.streamed';
      expect(publishedControlRoutes!.listViews('sess-diag-1', custodianScope)).toMatchObject([
        { viewId: 'view-diag-1', sourceId, events: [...opened.events, { kind: 'navigationStateChanged', currentUrl: 'https://app.example.com/diag' }],
          captureSource: { health: { status: 'available' } } },
      ]);
      const admitted = publishedControlRoutes!.admitSourceViewing?.({ sourceId, streamFamily }, custodianScope);
      if (!admitted?.ok) throw new Error('Extension stream was not admitted');
      expect(publishedControlRoutes!.admitSourceViewing?.({ sourceId, streamFamily }, {
        authorization: { ...custodianScope.authorization, actorAccountId: 'another-account' },
      })).toEqual({ ok: false, reasonCode: 'capture_source_denied' });
      expect(publishedControlRoutes!.admitSourceViewing?.({ sourceId, streamFamily }, {
        authorization: { ...custodianScope.authorization, sessionId: 'sess-diag-1', userBrowserExtension: 'capture_only' },
      })).toEqual({ ok: false, reasonCode: 'capture_source_denied' });
      const streamId = 'signed-in-viewer';
      const maxFrameBytes = 8192;
      const startRequest = MachineLiveStreamStartRequestV1Schema.parse({
        v: 1, streamId, sourceId, streamFamily, sourceMachineId: 'machine-ext-diag',
        targetMachineId: 'viewer', routeKind: 'loopback_direct', maxFrameBytes,
      });
      const frames: MachineLiveStreamFrameV1[] = [];
      const started = await admitted.source.adapter.start({
        streamId, streamFamily, startRequest, callerAuthority: 'present_user',
        sourceMachineId: 'machine-ext-diag', targetMachineId: 'viewer', caps: { maxFrameBytes },
        nowMs: Date.now, startedAtMs: Date.now(), expiresAtMs: Date.now() + 60_000,
        applyControl: () => ({ ok: true }), emitReceipt: () => undefined,
        offerFrame: frame => { frames.push(frame); return { ok: true }; },
      });
      if (!started.ok) throw new Error(`Extension stream did not start: ${started.reasonCode}`);
      try {
        sendBrowserFrame({
          kind: 'cdp_event', sessionId: 'ext-diag-1', method: 'Page.screencastFrame',
          params: { sessionId: 7, data: 'YWJj', metadata: { deviceWidth: 800, deviceHeight: 600 } },
        });
        await vi.waitFor(() => expect(frames).toContainEqual(expect.objectContaining({ payloadBase64: 'YWJj' })));
        const viewport = { width: 390, height: 800, deviceScaleFactor: 2 };
        expect(started.session.applySidebandControl?.({
          v: 1, kind: 'browser_input', streamId, sourceId, eventId: 'resize-signed-in', controlEpoch: 0,
          event: { kind: 'viewport', target: 'page', sequence: 1, ...viewport },
        })).toEqual({ ok: true });
        await vi.waitFor(() => {
          expect(frames.filter(frame => frame.payloadKind === 'metadata').map(frame =>
            BrowserEventBatchV1Schema.parse(JSON.parse(Buffer.from(frame.payloadBase64, 'base64').toString('utf8'))),
          )).toContainEqual(expect.objectContaining({ viewport }));
        });
      } finally {
        await started.session.stop();
      }

      // Emit a CDP console error event from the extension -> reaches diagnostics store
      sendBrowserFrame({
        kind: 'cdp_event',
        sessionId: 'ext-diag-1',
        method: 'Runtime.consoleAPICalled',
        params: {
          type: 'error',
          timestamp: Date.now() / 1000,
          args: [{ type: 'string', value: 'Extension diagnostics error' }],
        },
      });

      await vi.waitFor(async () => {
        const { snapshot } = await publishedDiagnosticsRoutes!.readViewSnapshot({
          browserSessionId: 'sess-diag-1',
          viewId: 'view-diag-1',
          navigationGeneration: 0,
        });
        expect(snapshot.events.some(
          entry => entry.kind === 'console.entry' && JSON.stringify(entry).includes('Extension diagnostics error'),
        )).toBe(true);
      });

      // Default production capture sink delivers to session.draft.append (never stageTranscriptMessage)
      // with ALL outgoing fields redacted (including relative URL query values in markup and title).
      const delivery = await submitCapture('capture-element', {
        kind: 'capture_submit',
        mode: 'element',
        destination: 'active_session',
        sessionId: 'sess-diag-1',
        url: 'https://app.example.com/diag?token=secret-val',
        title: 'Diag Page CENSUSED-TITLE-SECRET',
        payload: {
          kind: 'element',
          tagName: 'a',
          text: 'Reset',
          outerHTML: '<a href="/reset?token=rel-markup-secret&mode=1">Reset</a>',
          sensitiveValues: ['CENSUSED-TITLE-SECRET'],
        },
      });
      expect(delivery).toEqual({ kind: 'capture_ack', requestId: 'capture-element', ok: true });
      const handoff = await submitCapture('handoff-tab', {
        kind: 'tab_handoff', sessionId: 'sess-diag-1', tabId: 7, url: 'https://app.example.com/review',
      });
      expect(handoff).toEqual({ kind: 'tab_handoff_ack', requestId: 'handoff-tab', ok: true });
      expect(handedOffTabs).toEqual([expect.objectContaining({ sessionId: 'sess-diag-1', browserTab: {
        machineId: 'machine-ext-diag', tabId: 7, connectionId: expect.any(String),
      } })]);
      expect(stagedMessages).toHaveLength(0);
      expect(appendedDrafts).toHaveLength(1);
      expect(appendedDrafts[0]!.sessionId).toBe('sess-diag-1');
      const serialized = JSON.stringify(appendedDrafts[0]);
      expect(serialized).not.toContain('secret-val');
      expect(serialized).not.toContain('CENSUSED-TITLE-SECRET');
      expect(serialized).not.toContain('rel-markup-secret');
      expect(appendedDrafts[0]).toMatchObject({
        browserContext: {
          contexts: expect.arrayContaining([
            expect.objectContaining({ kind: 'browserPageReference', sourceAdapterKind: 'userBrowserExtension',
              url: 'https://app.example.com/diag' }),
            expect.objectContaining({ kind: 'browserSelectedElement', selectorPath: 'read-only=a', accessibleName: 'Reset' }),
            expect.objectContaining({ kind: 'browserDomSnapshotSummary', summary: expect.stringContaining('/reset?mode') }),
          ]),
          attachments: expect.arrayContaining([expect.objectContaining({ state: 'available' })]),
        },
      });
      expect(appendedDrafts[0]).not.toHaveProperty('text');

      draftLimit = { status: 'limitExceeded', limit: 'composerAttachments', maximum: 64, actual: 65 };
      for (const sessionId of ['sess-diag-1', undefined]) {
        const requestId = sessionId ? 'capture-full-named-draft' : 'capture-full-active-draft';
        const refused = await submitCapture(requestId, {
          kind: 'capture_submit', mode: 'tab', destination: 'active_session', ...(sessionId ? { sessionId } : {}),
          url: 'https://app.example.com/review', payload: { kind: 'tab', textExcerpt: 'Review' },
        });
        expect(refused).toEqual({
          kind: 'capture_ack', requestId, ok: false, errorCode: 'composer_attachment_limit',
          error: 'Attachment limit reached (64). Remove one first.', details: draftLimit,
        });
      }
      draftLimit = undefined;

      // Capture without an explicit sessionId MUST NOT fall back blindly to the first bound Browser Session.
      const missingSession = await submitCapture('capture-without-session', {
        kind: 'capture_submit',
        mode: 'tab',
        destination: 'active_session',
        url: 'https://app.example.com/diag',
        title: 'No Session Target',
        payload: { kind: 'tab', textExcerpt: 'hello' },
      });
      expect(missingSession).toMatchObject({ ok: false, errorCode: 'capture_target_unavailable' });
      expect(appendedDrafts).toHaveLength(1);
      expect(stagedMessages).toHaveLength(0);

      // Side Chat destination without an open Side Chat MUST fail closed without dumping into stageTranscriptMessage.
      const unboundSideChat = await submitCapture('capture-without-side-chat', {
        kind: 'capture_submit',
        mode: 'tab',
        destination: 'side_chat',
        url: 'https://app.example.com/diag',
        title: 'Side Chat Target',
        payload: { kind: 'tab', textExcerpt: 'hello' },
      });
      expect(unboundSideChat).toMatchObject({ ok: false, errorCode: 'capture_target_unavailable' });
      expect(appendedDrafts).toHaveLength(1);
      expect(stagedMessages).toHaveLength(0);

      stdin.end();
      await nativeHost.closed;
      await vi.waitFor(() => expect(extensionBridge.isConnected()).toBe(false));
    } finally {
      nativeHost?.close();
      stdin.destroy();
      stdout.destroy();
      await publication.dispose();
      extensionBridge.dispose();
      await controlServer.stop();
    }
  });

  it('delivers Active Session (bound & unbound) and Side Chat captures via canonical composer draft and Side Chat reverse-dispatch owners without falling back to stageTranscriptMessage (browser-r4-routing)', async () => {
    const custodianAccountId = 'acct-custodian-routing';
    const extensionBridge = createExtensionCdpControlTransport({ custodianAccountId });
    const stagedMessages: Array<Record<string, unknown>> = [];
    const clientRpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
    let currentSessionId: string | null = 'sess-active-from-ui';
    let sideChats: Array<{ target: { serverId: string; sessionId: string }; collapsed: boolean; focused: boolean }> = [
      { target: { serverId: 'home-1', sessionId: 'sess-sidechat-1' }, collapsed: false, focused: true },
    ];
    let connectedClient = true;
    let targetFailure: string | undefined;
    const published: { routes?: BrowserDaemonControlRoutes } = {};

    const fakeApiMachine = {
      hasConnectedClientRpcHandler: () => connectedClient,
      callConnectedClientRpc: async (method: string, params: unknown, options?: { principalAccountId?: string; answeringClient?: { requireSingle?: boolean } }) => {
        if (!connectedClient) {
          return { ok: false as const, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
        }
        const req = params as Record<string, unknown>;
        clientRpcCalls.push({ method, params: req });
        if (method === BROWSER_CAPTURE_TARGET_CLIENT_RPC_METHOD) {
          if (targetFailure) return { ok: false as const, errorCode: targetFailure };
          expect(req).toEqual({ v: 1 });
          expect(options).toMatchObject({ principalAccountId: custodianAccountId, answeringClient: { requireSingle: true } });
          return { ok: true as const, result: { v: 1, sessionId: currentSessionId }, answeringClientId: 'app-with-session' };
        }
        const actionId = req.actionId;
        if (actionId === 'ui.current_context.read') {
          return {
            ok: true as const,
            result: {
              v: 1,
              execution: {
                ok: true,
                result: {
                  navigation: { area: 'session', screen: 'session/:id', presentation: 'screen' },
                  commands: [],
                },
              },
            },
          };
        }
        if (actionId === 'ui.side_chat.list') {
          return {
            ok: true as const,
            answeringClientId: 'app-with-session',
            result: {
              v: 1,
              execution: {
                ok: true,
                result: {
                  status: 'ready',
                  chats: sideChats,
                },
              },
            },
          };
        }
        if (actionId === 'session.draft.append') {
          const input = req.input as { sessionId: string; text: string };
          return {
            ok: true as const,
            result: {
              v: 1,
              execution: {
                ok: true,
                result: {
                  status: 'appended',
                  sessionId: input.sessionId,
                  createdAtMs: Date.now(),
                },
              },
            },
          };
        }
        return { ok: false as const, errorCode: 'method_not_found' };
      },
    };

    const publication = createBrowserRoutePublication({
      readSessionAccountId: (sessionId) =>
        sessionId === 'sess-other-account' ? 'other-account'
        : sessionId === 'sess-active-from-ui' || sessionId === 'sess-bound-1' || sessionId === 'sess-sidechat-1'
          ? custodianAccountId
          : null,
      params: {
        machineId: 'machine-ext-routing',
        serverId: 'home-1',
        credentials: {
          token: 'test-token',
          encryption: { type: 'legacy', secret: new Uint8Array(32) },
        },
        serverBaseUrl: homeUrl,
        daemonSessionMutationCustody: {
          stageTranscriptEvent: async () => ({ persisted: true, delivered: true }),
          stageTranscriptMessage: async (mutation) => {
            stagedMessages.push(mutation as unknown as Record<string, unknown>);
          },
        },
        getApiMachineForSessions: () => fakeApiMachine as unknown as import('@/api/apiMachine').ApiMachineClient,
        browserDaemonFeatureGate: { isEnabled: () => true, refresh: async () => {} },
        extensionBridge,
        extensionBridgeCustodianAccountId: custodianAccountId,
        onBrowserControlRoutesReady: routes => { published.routes = routes; },
        processEnv: {},
      },
      runtimeActionRouteProviderTarget: {},
      resolveServerFeaturesSnapshot: () => undefined,
      setGuardBrowserResourceOwner: () => {},
      shutdownSignal: new AbortController().signal,
    });

    try {
      // 1. Native capture appends to the exact App and Session even when its public snapshot has no address.
      const unboundActive = await extensionBridge.handleCaptureSubmit({
        kind: 'capture_submit',
        mode: 'tab',
        destination: 'active_session',
        url: 'https://app.example.com/docs?token=SECRET_UNBOUND',
        title: 'Docs',
        payload: { kind: 'tab', textExcerpt: 'Unbound active capture' },
      });
      expect(unboundActive).toEqual({ captured: true });
      expect(stagedMessages).toHaveLength(0);
      const unboundAppend = clientRpcCalls.find((c) => c.params.actionId === 'session.draft.append');
      expect(unboundAppend?.params.input).toMatchObject({
        sessionId: 'sess-active-from-ui',
        clientId: 'app-with-session',
        browserContext: {
          contexts: expect.arrayContaining([expect.objectContaining({ kind: 'browserPageTextSummary', summary: 'Unbound active capture' })]),
        },
      });
      expect(JSON.stringify(unboundAppend?.params.input)).not.toContain('SECRET_UNBOUND');

      // 2. Bound Active Session capture (explicit sessionId) appends to composer draft, NOT stageTranscriptMessage
      clientRpcCalls.length = 0;
      const boundActive = await extensionBridge.handleCaptureSubmit({
        kind: 'capture_submit',
        mode: 'element',
        destination: 'active_session',
        sessionId: 'sess-bound-1',
        url: 'https://app.example.com/page',
        title: 'Bound Page',
        payload: { kind: 'element', text: 'Clicked button' },
      });
      expect(boundActive).toEqual({ captured: true });
      expect(stagedMessages).toHaveLength(0);
      expect(clientRpcCalls).toContainEqual(
        expect.objectContaining({
          params: expect.objectContaining({
            actionId: 'session.draft.append',
            input: expect.objectContaining({ sessionId: 'sess-bound-1' }),
          }),
        }),
      );

      // 3. Side Chat capture resolves focused open Side Chat via ui.side_chat.list and appends to its composer draft
      clientRpcCalls.length = 0;
      const sideChatDelivery = await extensionBridge.handleCaptureSubmit({
        kind: 'capture_submit',
        mode: 'console',
        destination: 'side_chat',
        url: 'https://app.example.com/side',
        title: 'Side Chat Page',
        payload: { kind: 'console', errors: [{ text: 'Captured for side chat' }] },
      });
      expect(sideChatDelivery).toEqual({ captured: true });
      expect(stagedMessages).toHaveLength(0);
      expect(clientRpcCalls.some((c) => c.params.actionId === 'ui.side_chat.list')).toBe(true);
      expect(clientRpcCalls).toContainEqual(
        expect.objectContaining({
          params: expect.objectContaining({
            actionId: 'session.draft.append',
            input: expect.objectContaining({ sessionId: 'sess-sidechat-1', browserContext: {
              contexts: expect.arrayContaining([expect.objectContaining({ kind: 'browserConsoleSummary', summary: 'Captured for side chat' })]),
              attachments: expect.arrayContaining([expect.objectContaining({ state: 'available' })]),
            } }),
          }),
        }),
      );

      publication.publishBrowserRouteOwners();
      const actions = published.routes?.bridge;
      if (!actions) throw new Error('Expected the published Browser capture Action');
      const scope = { authorization: {
        kind: 'session.browser' as const, actorAccountId: custodianAccountId, custodianAccountId,
      } };
      for (const { mode, destination, payload, kind, summary, sessionId } of [
        {
          mode: 'tab', destination: 'active_session', payload: { text: 'Structured page text' },
          kind: 'browserPageTextSummary', summary: 'Structured page text', sessionId: 'sess-active-from-ui',
        },
        {
          mode: 'console', destination: 'side_chat', payload: { errors: [{ text: 'Structured console text' }] },
          kind: 'browserConsoleSummary', summary: 'Structured console text', sessionId: 'sess-sidechat-1',
        },
        {
          mode: 'tab', destination: 'active_session', payload: 'Page text https://app.example.com/details?token=CAPTURE_SECRET',
          kind: 'browserPageTextSummary', summary: 'Page text https://app.example.com/details', sessionId: 'sess-active-from-ui',
        },
        {
          mode: 'element', destination: 'active_session', payload: 'Selected element text',
          kind: 'browserDomSnapshotSummary', summary: 'Selected element text', sessionId: 'sess-active-from-ui',
        },
        {
          mode: 'console', destination: 'side_chat', payload: 'Console text',
          kind: 'browserConsoleSummary', summary: 'Console text', sessionId: 'sess-sidechat-1',
        },
        {
          mode: 'console', destination: 'side_chat',
          payload: { errors: [{ message: 'Console message CAPTURE_SECRET' }], sensitiveValues: ['CAPTURE_SECRET'] },
          kind: 'browserConsoleSummary', summary: 'Console message [REDACTED]', sessionId: 'sess-sidechat-1',
        },
      ] as const) {
        clientRpcCalls.length = 0;
        expect(await actions.execute('browser.bridge.captureToTarget', { mode, destination, payload }, scope))
          .toMatchObject({ status: 'captured', redacted: true });
        const draftInput = clientRpcCalls.find(call => call.params.actionId === 'session.draft.append')?.params.input as
          { sessionId: string; browserContext: unknown } | undefined;
        expect(draftInput?.sessionId).toBe(sessionId);
        const context = BrowserCaptureComposerContextV1Schema.parse(draftInput?.browserContext);
        const capturedItem = context.contexts.find(item => item.kind === kind);
        expect.soft(capturedItem, summary).toMatchObject({ kind, summary });
        if (capturedItem) {
          expect(context.attachments).toContainEqual(
            expect.objectContaining({ contextId: capturedItem.contextId, state: 'available' }),
          );
        }
        expect(JSON.stringify(context)).not.toContain('CAPTURE_SECRET');
      }

      clientRpcCalls.length = 0;
      const empty = { mode: 'tab', destination: 'side_chat', payload: { selection: '  ', ignored: 'unrecognized' } };
      expect.soft(await actions.execute('browser.bridge.captureToTarget', empty, scope))
        .toMatchObject({ ok: false, errorCode: 'capture_page_unavailable' });
      expect.soft(await extensionBridge.handleCaptureSubmit({ kind: 'capture_submit', ...empty, newSideChat: true }))
        .toMatchObject({ captured: false, errorCode: 'capture_page_unavailable' });
      expect.soft(clientRpcCalls.filter(call => ['session.draft.append', 'session.authoring.open'].includes(call.params.actionId)))
        .toHaveLength(0);

      for (const { capture, item } of [
        { capture: { url: 'https://app.example.com/review', payload: {} },
          item: { kind: 'browserPageReference', url: 'https://app.example.com/review' } },
        { capture: { payload: { selection: 'Selected words' } },
          item: { kind: 'browserTextSelection', text: 'Selected words' } },
      ]) {
        clientRpcCalls.length = 0;
        expect(await actions.execute('browser.bridge.captureToTarget', { ...empty, ...capture }, scope))
          .toMatchObject({ status: 'captured' });
        const draft = clientRpcCalls.find(call => call.params.actionId === 'session.draft.append')?.params.input as
          { browserContext: unknown } | undefined;
        expect(BrowserCaptureComposerContextV1Schema.parse(draft?.browserContext).contexts)
          .toContainEqual(expect.objectContaining(item));
      }

      // 4. When no Side Chat is open or client is disconnected, fail closed without dumping into stageTranscriptMessage
      sideChats = [];
      const noOpenSideChat = await extensionBridge.handleCaptureSubmit({
        kind: 'capture_submit',
        mode: 'tab',
        destination: 'side_chat',
        url: 'https://app.example.com/side',
        title: 'No Side Chat',
        payload: { kind: 'tab', textExcerpt: 'hello' },
      });
      expect(noOpenSideChat).toMatchObject({ captured: false, errorCode: 'method_not_found' });
      expect(stagedMessages).toHaveLength(0);

      currentSessionId = 'sess-other-account';
      clientRpcCalls.length = 0;
      const otherAccount = await extensionBridge.handleCaptureSubmit({
        kind: 'capture_submit', mode: 'tab', destination: 'active_session',
        url: 'https://app.example.com/review', title: 'Review', payload: { kind: 'tab', textExcerpt: 'Private capture' },
      });
      expect(otherAccount).toMatchObject({ captured: false, errorCode: 'permission_denied' });
      expect(clientRpcCalls.some(call => call.params.actionId === 'session.draft.append')).toBe(false);

      currentSessionId = null;
      const captureActive = () => extensionBridge.handleCaptureSubmit({
        kind: 'capture_submit', mode: 'tab', destination: 'active_session',
        payload: { kind: 'tab', textExcerpt: 'Capture recovery' },
      });
      // A settled Home response, an unreachable App and several answering Apps have different recovery.
      expect(await captureActive()).toMatchObject({ captured: false, errorCode: 'capture_target_unavailable',
        error: "Open the Session in Happier's main window, close other Session windows, then capture again." });
      targetFailure = RPC_ERROR_CODES.CLIENT_AMBIGUOUS;
      expect(await captureActive()).toMatchObject({ captured: false, errorCode: 'capture_target_unavailable',
        error: 'More than one Happier app can receive this capture. Open the Session in one app, then capture again.' });
      targetFailure = undefined;
      connectedClient = false;
      expect(await captureActive()).toMatchObject({ captured: false, errorCode: 'adapter_unavailable',
        error: "Happier isn't reachable. Open Happier, then capture again." });
      const offlineActive = await extensionBridge.handleCaptureSubmit({
        kind: 'capture_submit',
        mode: 'tab',
        destination: 'active_session',
        sessionId: 'sess-bound-1',
        url: 'https://app.example.com/offline',
        title: 'Offline',
        payload: { kind: 'tab', textExcerpt: 'hello' },
      });
      expect(offlineActive).toMatchObject({ captured: false, errorCode: 'capture_target_unavailable' });
      expect(stagedMessages).toHaveLength(0);
    } finally {
      await publication.dispose();
      extensionBridge.dispose();
    }
  });

  it.each(['request', 'shutdown', 'unavailable', 'foreign-session', 'no-target', 'draft-refused', 'pre-aborted', 'request-during-open', 'request-during-policy', 'shutdown-during-policy'] as const)('preserves the typed Browser capture failure for %s after successful delivery', async failure => {
    const custodianAccountId = 'acct-capture-cancel';
    const extensionBridge = createExtensionCdpControlTransport({ custodianAccountId });
    const shutdown = new AbortController();
    const request = new AbortController();
    const published: { routes?: BrowserDaemonControlRoutes } = {};
    let observedSignal: AbortSignal | undefined;
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    let transportMode: 'ready' | 'pending' | 'offline' | 'empty' | 'draft-refused' = 'ready';
    const finishOpen = Promise.withResolvers<void>();
    let appendedDrafts = 0;
    const draftRefusal = {
      ok: false as const, errorCode: 'client_not_available', error: 'The selected app disconnected.', effectAttempted: false,
    };
    // Only the socket boundary is substituted; target selection, policy and draft dispatch remain real.
    const fakeApiMachine = {
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (method: string, params: unknown, options?: { signal?: AbortSignal }) => {
        if (method !== BROWSER_CAPTURE_TARGET_CLIENT_RPC_METHOD) {
          if (failure === 'request-during-open' && (params as { actionId: string }).actionId === 'ui.side_chat.open') {
            observedSignal = options?.signal;
            markStarted?.();
            await finishOpen.promise;
            // The App can have finished opening before its reply reaches the daemon.
            return { ok: true, answeringClientId: 'app-capture-control',
              result: { v: 1, execution: { ok: true, result: { status: 'applied' } } } };
          }
          expect(params).toMatchObject({ actionId: 'session.draft.append' });
          appendedDrafts++;
          if (transportMode === 'draft-refused') return { ok: true, result: { v: 1, execution: draftRefusal } };
          return { ok: true, result: { v: 1, execution: { ok: true, result: {
            status: 'appended', sessionId: 'sess-capture-control', createdAtMs: Date.now(),
          } } } };
        }
        if (transportMode === 'ready' || transportMode === 'draft-refused') {
          return { ok: true, result: { v: 1, sessionId: 'sess-capture-control' }, answeringClientId: 'app-capture-control' };
        }
        if (transportMode === 'empty') return { ok: true, result: { v: 1, sessionId: null }, answeringClientId: 'app-capture-control' };
        if (transportMode === 'offline') return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
        observedSignal = options?.signal;
        markStarted?.();
        if (!observedSignal) throw new Error('Expected the capture target cancellation signal');
        const signal = observedSignal;
        return await new Promise<{ ok: false; error: string }>(resolve => {
          const stop = () => resolve({ ok: false, error: 'RPC call failed' });
          if (signal.aborted) stop();
          else signal.addEventListener('abort', stop, { once: true });
        });
      },
    };
    const publication = createBrowserRoutePublication({
      params: {
        machineId: 'machine-capture-cancel', serverId: 'home-capture-cancel',
        credentials: { token: 'test-token', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
        serverBaseUrl: homeUrl,
        daemonSessionMutationCustody: {
          stageTranscriptEvent: async () => ({ persisted: true, delivered: true }),
          stageTranscriptMessage: async () => {},
        },
        getApiMachineForSessions: () => fakeApiMachine as unknown as import('@/api/apiMachine').ApiMachineClient,
        extensionBridge, extensionBridgeCustodianAccountId: custodianAccountId,
        browserDaemonFeatureGate: { isEnabled: () => true, refresh: async () => {} },
        onBrowserControlRoutesReady: value => { published.routes = value; }, processEnv: {},
      },
      readSessionAccountId: sessionId => sessionId === 'sess-other-account' ? 'other-account' : custodianAccountId,
      runtimeActionRouteProviderTarget: {}, resolveServerFeaturesSnapshot: () => undefined,
      setGuardBrowserResourceOwner: () => {}, shutdownSignal: shutdown.signal,
    });
    publication.publishBrowserRouteOwners();
    if (!published.routes?.bridge) throw new Error('Expected the production Browser capture Action route');
    const bridge = published.routes.bridge;
    const capture = { mode: 'tab', destination: 'active_session', payload: { kind: 'tab', textExcerpt: 'Capture content' } };
    const scope = { signal: request.signal, authorization: {
      kind: 'session.browser' as const, actorAccountId: custodianAccountId, custodianAccountId,
    } };
    let pending: Promise<unknown> | undefined;
    try {
      expect(await bridge.execute('browser.bridge.captureToTarget', capture, scope)).toMatchObject({ status: 'captured' });
      if (failure === 'unavailable') transportMode = 'offline';
      else if (failure === 'no-target') transportMode = 'empty';
      else if (failure === 'draft-refused') transportMode = 'draft-refused';
      else transportMode = 'pending';
      const duringPolicy = failure === 'request-during-policy' || failure === 'shutdown-during-policy';
      if (duringPolicy) {
        transportMode = 'ready';
        holdPolicyRead = markStarted;
      }
      if (failure === 'pre-aborted') request.abort();
      pending = bridge.execute('browser.bridge.captureToTarget', {
        ...capture,
        ...(failure === 'foreign-session' ? { sessionId: 'sess-other-account' } : {}),
        ...(failure === 'request-during-open' ? { destination: 'side_chat', sessionId: 'sess-capture-control' } : {}),
      }, scope);
      if (failure === 'request-during-open') {
        await started;
        request.abort();
        finishOpen.resolve();
        const result = await pending;
        expect({ result, openAborted: observedSignal?.aborted, appendedDrafts }).toMatchObject({
          result: { ok: false, errorCode: 'cancelled' },
          openAborted: true,
          appendedDrafts: 1,
        });
        return;
      }
      if (failure === 'request' || failure === 'shutdown') {
        await started;
        expect(observedSignal?.aborted).toBe(false);
        (failure === 'request' ? request : shutdown).abort();
        expect(observedSignal?.aborted).toBe(true);
      }
      if (duringPolicy) {
        await started;
        (failure === 'request-during-policy' ? request : shutdown).abort();
        expect.soft(parseActionExecuteFailure(await pending)).toMatchObject({ ok: false, errorCode: 'request_aborted' });
        expect(appendedDrafts).toBe(1);
        if (failure === 'request-during-policy') {
          expect(await bridge.execute('browser.bridge.captureToTarget', capture, { authorization: scope.authorization }))
            .toMatchObject({ status: 'captured' });
          expect(appendedDrafts).toBe(2);
        }
        return;
      }
      const result = await pending;
      if (failure === 'foreign-session' || failure === 'no-target') {
        expect(result).toMatchObject({
          status: 'failed', errorCode: failure === 'foreign-session' ? 'permission_denied' : 'capture_target_unavailable',
        });
        expect(parseActionExecuteFailure(result)).toBeNull();
      } else if (failure === 'draft-refused') {
        const nativeResult = await extensionBridge.handleCaptureSubmit({ kind: 'capture_submit', ...capture });
        expect({ action: parseActionExecuteFailure(result), native: nativeResult }).toEqual({
          action: draftRefusal,
          native: { captured: false, errorCode: draftRefusal.errorCode, error: draftRefusal.error },
        });
      } else {
        expect(parseActionExecuteFailure(result)).toMatchObject({
          ok: false, errorCode: failure === 'unavailable' ? 'adapter_unavailable' : 'request_aborted',
        });
      }
    } finally {
      request.abort();
      shutdown.abort();
      finishOpen.resolve();
      await pending;
      await publication.dispose();
      extensionBridge.dispose();
    }
  });

  it('uses the exact admitted Team for extension control and Native Host drag-in through activateDevicesRole', async () => {
    const { activateDevicesRole } = await import('../../roles/devices/entry');
    const custodianAccountId = 'acct-devices-policy';
    teamPolicies.set('sess-devices-policy', 'capture_only');
    const extensionBridge = createExtensionCdpControlTransport({ custodianAccountId });
    const delivered: string[] = [];
    const featuresReady = Promise.withResolvers<void>();
    const publishDiscovery = vi.fn<(discovery: import('./viewDiscovery').BrowserDaemonViewDiscovery) => void>();
    let controlRoutes: BrowserDaemonControlRoutes | null = null;
    const activation = await activateDevicesRole({
      params: {
        machineId: 'machine-devices-policy',
        credentials: {
          token: 'test-token',
          encryption: { type: 'legacy', secret: new Uint8Array(32) },
        },
        serverBaseUrl: homeUrl,
        daemonSessionMutationCustody: {
          stageTranscriptEvent: async () => ({ persisted: true, delivered: true }),
          stageTranscriptMessage: async () => {},
        },
        getApiMachineForSessions: () => null,
        onBrowserViewDiscoveryReady: publishDiscovery,
        onBrowserControlRoutesReady: (routes) => {
          controlRoutes = routes;
        },
        extensionBridge,
        deliverExtensionBridgeSessionComposerCapture: ({ sessionId }) => { delivered.push(sessionId); },
        extensionBridgeCustodianAccountId: custodianAccountId,
        processEnv: {
          HAPPIER_USER_BROWSER_EXTENSION_POLICY: 'deny',
        },
      },
      runtimeActionRouteProviderTarget: {},
      resolveServerFeaturesSnapshot: async () => {
        await featuresReady.promise;
        return {
          status: 'ready',
          features: FeaturesResponseSchema.parse({ features: {
            browser: { enabled: true, internal: { enabled: true }, context: { enabled: true }, viewTargets: { enabled: true }, automation: { enabled: true } },
          } }),
        };
      },
      readSessionAccountId: () => custodianAccountId,
      sessionAccounts: {
        resolveSessionAccountContext: async () => null,
        releaseSessionAccountContext: () => {},
      },
      computerRequesterHost: {
        installationId: null,
        openDesktopSurface: async () => {
          throw new Error('unused');
        },
        agentIsolation: undefined,
        prepareNativeOperation: async () => {
          throw new Error('unused');
        },
      },
      shutdownSignal: new AbortController().signal,
    });

    const detachWriter = extensionBridge.attachBridgeWriter(() => {});
    extensionBridge.handleIncomingBridgeMessage({ kind: 'hello', browser: 'chromium', capabilities: { cdpAutomation: true }, attachedTabs: [] });
    try {
      expect(publishDiscovery.mock.calls[0]?.[0].listViews('sess-devices-policy')).toEqual([]);
      featuresReady.resolve();
      await activation.browser.refreshRouteOwners();
      expect(
        await extensionBridge.handleDragInAuthorize({
          kind: 'drag_in_authorize',
          tabId: 77,
          browserSessionId: 'sess-devices-policy',
        }),
      ).toEqual({
        allowed: false,
        policy: 'capture_only',
      });

      await expect(extensionBridge.handleDragInAuthorize({
        kind: 'drag_in_authorize', browserSessionId: 'sess-personal',
      })).resolves.toEqual({ allowed: true, policy: 'allow' });
      const drag = () => extensionBridge.handleDragInAuthorize({ kind: 'drag_in_authorize', browserSessionId: 'sess-devices-policy' });
      teamPolicies.set('sess-devices-policy', 503);
      await expect(drag()).resolves.toBeNull();
      teamPolicies.set('sess-devices-policy', 403);
      await expect(drag()).resolves.toEqual({ allowed: false, policy: 'deny' });
      teamPolicies.set('sess-devices-policy', 'deny');
      await expect(drag()).resolves.toEqual({ allowed: false, policy: 'deny' });
      teamPolicies.set('sess-devices-policy', 'capture_only');
      const capture = (sessionId: string) => extensionBridge.handleCaptureSubmit({
        kind: 'capture_submit', mode: 'tab', destination: 'active_session', sessionId,
        payload: { kind: 'tab', textExcerpt: 'test' },
      });
      await expect(capture('sess-devices-policy')).resolves.toEqual({ captured: true });
      teamPolicies.set('sess-devices-policy', 'deny');
      await expect(capture('sess-devices-policy')).resolves.toMatchObject({ captured: false, errorCode: 'permission_denied' });
      await expect(capture('sess-personal')).resolves.toEqual({ captured: true });
      expect(delivered).toEqual(['sess-devices-policy', 'sess-personal']);
      expect(controlRoutes).not.toBeNull();
      const openResult = await controlRoutes!.dispatchCommand(
        {
          kind: 'openView',
          commandId: 'cmd-devices-policy-open',
          browserSessionId: 'sess-devices-policy',
          viewId: 'view-devices-policy',
          platform: 'desktop',
          engineOverride: 'userBrowser',
          target: { kind: 'externalUrl', targetId: 'ext-policy', url: 'https://example.com' },
          focus: false,
        },
        {
          authorization: {
            kind: 'session.browser',
            sessionId: 'sess-devices-policy',
            userBrowserExtension: 'capture_only',
            actorAccountId: custodianAccountId,
            custodianAccountId,
          },
        },
      );
      expect(openResult).toMatchObject({
        status: 'failed',
        error: { code: 'permission_denied' },
      });
    } finally {
      featuresReady.resolve();
      detachWriter();
      await activation.stop('shutdown');
      extensionBridge.dispose();
    }
  });

  it('uses the current App route when Active Session is chosen or the Side Chat host is unavailable', async () => {
    const custodianAccountId = 'acct-w6a-routing';
    const extensionBridge = createExtensionCdpControlTransport({ custodianAccountId });
    const stagedMessages: Array<Record<string, unknown>> = [];
    const clientRpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
    let activeRouteSessionId: string | null = 'sess-active-route';
    let sideChatOpenReason: string | undefined;
    let machineClientAvailable = true;
    const listRefusal = { ok: false as const, errorCode: 'client_not_available', error: 'The selected app disconnected.' };
    let sideChatList: 'ready' | 'refused' | 'unavailable' | 'no-responder' = 'ready';
    const sideChats: Array<{ collapsed: boolean; focused: boolean; target: { serverId: string; sessionId: string } }> = [];

    const fakeApiMachine = {
      hasConnectedClientRpcHandler: () => true,
      callConnectedClientRpc: async (method: string, params: unknown, options?: { answeringClient?: { sessionId?: string; clientId?: string } }) => {
        const req = params as Record<string, unknown>;
        const selected = options?.answeringClient;
        // The socket only advertises the visible Session. An account request can reach its App.
        if (selected?.sessionId && selected.sessionId !== activeRouteSessionId) {
          return { ok: false as const, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
        }
        clientRpcCalls.push({ method, params: req });
        const actionId = String(req.actionId ?? '');
        if (method === BROWSER_CAPTURE_TARGET_CLIENT_RPC_METHOD) {
          return { ok: true as const, result: { v: 1, sessionId: activeRouteSessionId }, answeringClientId: 'app-with-session' };
        }
        if (actionId === 'ui.side_chat.list') {
          if (sideChatList === 'no-responder') return { ok: false as const, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
          return {
            ok: true as const,
            answeringClientId: 'side-chat-app',
            result: {
              v: 1,
              execution: sideChatList === 'refused' ? listRefusal : {
                ok: true,
                result: sideChatList === 'unavailable' ? { status: 'unavailable', reason: 'side_chat_unmounted' } : { status: 'ready', chats: sideChats },
              },
            },
          };
        }
        if (actionId === 'ui.side_chat.open') {
          return {
            ok: true as const,
            answeringClientId: selected?.clientId ?? 'side-chat-app',
            result: {
              v: 1,
              execution: {
                ok: true,
                result: sideChatOpenReason
                  ? { status: 'unavailable', reason: sideChatOpenReason }
                  : { status: 'applied' },
              },
            },
          };
        }
        if (actionId === 'session.draft.append') {
          const input = req.input as { sessionId: string; text: string };
          return {
            ok: true as const,
            result: {
              v: 1,
              execution: {
                ok: true,
                result: {
                  status: 'appended',
                  sessionId: input.sessionId,
                  createdAtMs: Date.now(),
                },
              },
            },
          };
        }
        return { ok: false as const, errorCode: 'method_not_found' };
      },
    };

    const publication = createBrowserRoutePublication({
      readSessionAccountId: (sessionId) =>
        sessionId === 'sess-active-route' || sessionId === 'sess-next-active-route'
          ? custodianAccountId
          : null,
      params: {
        machineId: 'machine-w6a-routing',
        serverId: 'home-w6a',
        credentials: {
          token: 'test-token',
          encryption: { type: 'legacy', secret: new Uint8Array(32) },
        },
        serverBaseUrl: homeUrl,
        daemonSessionMutationCustody: {
          stageTranscriptEvent: async () => ({ persisted: true, delivered: true }),
          stageTranscriptMessage: async (mutation) => {
            stagedMessages.push(mutation as unknown as Record<string, unknown>);
          },
        },
        getApiMachineForSessions: () => machineClientAvailable
          ? fakeApiMachine as unknown as import('@/api/apiMachine').ApiMachineClient
          : null,
        browserDaemonFeatureGate: { isEnabled: () => true, refresh: async () => {} },
        extensionBridge,
        extensionBridgeCustodianAccountId: custodianAccountId,
        processEnv: {},
      },
      runtimeActionRouteProviderTarget: {},
      resolveServerFeaturesSnapshot: () => undefined,
      setGuardBrowserResourceOwner: () => {},
      shutdownSignal: new AbortController().signal,
    });

    try {
      // The route owner supplies the exact Session and answering App.
      const firstCapture = await extensionBridge.handleCaptureSubmit({
        kind: 'capture_submit',
        mode: 'tab',
        destination: 'active_session',
        url: 'https://app.example.com/first',
        title: 'First Session',
        payload: { kind: 'tab', textExcerpt: 'First body' },
      });
      expect(firstCapture).toEqual({ captured: true });
      expect(clientRpcCalls).toContainEqual(
        expect.objectContaining({
          params: expect.objectContaining({
            actionId: 'session.draft.append',
            input: expect.objectContaining({ sessionId: 'sess-active-route' }),
          }),
        }),
      );

      const before = clientRpcCalls.length;
      await expect(extensionBridge.handleCaptureSubmit({
        kind: 'capture_submit', mode: 'console', destination: 'active_session',
        url: 'https://app.example.com/first', title: 'First Session', payload: { kind: 'console', errors: [] },
      })).resolves.toEqual({
        captured: false, errorCode: 'capture_console_empty', error: 'Happier saw no console errors on this page.',
      });
      expect(clientRpcCalls).toHaveLength(before);
      expect(stagedMessages).toEqual([]);

      clientRpcCalls.length = 0;
      const namedCapture = await extensionBridge.handleCaptureSubmit({
        kind: 'capture_submit', mode: 'tab', destination: 'active_session', sessionId: 'sess-named-draft',
        url: 'https://app.example.com/named', payload: { kind: 'tab', textExcerpt: 'Only in the named draft' },
      });
      expect.soft(namedCapture).toEqual({ captured: true });
      expect.soft(clientRpcCalls.map(call => call.params)).toEqual([
        expect.objectContaining({ actionId: 'session.draft.append', input: expect.objectContaining({ sessionId: 'sess-named-draft' }) }),
      ]);

      // Switching the App route supplies the new Session at the next capture.
      clientRpcCalls.length = 0;
      activeRouteSessionId = 'sess-next-active-route';
      const targetCapture = await extensionBridge.handleCaptureSubmit({
        kind: 'capture_submit',
        mode: 'tab',
        destination: 'active_session',
        url: 'https://app.example.com/target',
        title: 'Target Session',
        payload: { kind: 'tab', textExcerpt: 'Target body' },
      });
      expect(targetCapture).toEqual({ captured: true });
      expect(clientRpcCalls).toContainEqual(
        expect.objectContaining({
          params: expect.objectContaining({
            actionId: 'session.draft.append',
            input: expect.objectContaining({ sessionId: 'sess-next-active-route' }),
          }),
        }),
      );

      const captureSideChat = () => extensionBridge.handleCaptureSubmit({
        kind: 'capture_submit',
        mode: 'tab',
        destination: 'side_chat',
        url: 'https://app.example.com/new-side',
        title: 'New Side Chat',
        payload: { kind: 'tab', textExcerpt: 'Open new side chat' },
      });
      sideChats.push({
        collapsed: false,
        focused: true,
        target: { serverId: 'home-w6a', sessionId: 'sess-existing-sidechat' },
      });
      clientRpcCalls.length = 0;
      expect.soft(await captureSideChat()).toEqual({ captured: true });
      expect.soft(clientRpcCalls).toContainEqual(expect.objectContaining({
        params: expect.objectContaining({
          actionId: 'session.draft.append',
          input: expect.objectContaining({ sessionId: 'sess-existing-sidechat', clientId: 'side-chat-app' }),
        }),
      }));

      clientRpcCalls.length = 0;
      sideChatList = 'refused';
      const refusedList = await captureSideChat();
      expect({ result: refusedList, actions: clientRpcCalls.map(call => call.params.actionId) }).toEqual({
        result: { captured: false, errorCode: listRefusal.errorCode, error: listRefusal.error },
        actions: ['ui.side_chat.list'],
      });

      clientRpcCalls.length = 0;
      sideChatList = 'no-responder';
      expect.soft(await captureSideChat()).toMatchObject({ captured: false, errorCode: 'client_not_available' });
      expect.soft(clientRpcCalls.map(call => call.params.actionId)).toEqual(['ui.side_chat.list']);
      clientRpcCalls.length = 0;
      sideChatList = 'ready';
      sideChats.length = 0;
      expect(await captureSideChat()).toEqual({ captured: true });
      expect(clientRpcCalls).toContainEqual(
        expect.objectContaining({
          params: expect.objectContaining({
            actionId: 'ui.side_chat.open',
            input: {
              clientId: 'app-with-session',
              target: { serverId: 'home-w6a', sessionId: 'sess-next-active-route' },
            },
          }),
        }),
      );
      expect(clientRpcCalls).toContainEqual(
        expect.objectContaining({
          params: expect.objectContaining({
            actionId: 'session.draft.append',
            input: expect.objectContaining({ sessionId: 'sess-next-active-route' }),
          }),
        }),
      );

      // 3b. Explicit New Side Chat (popup "New Side Chat" option with newSideChat: true) invokes ui.side_chat.open
      // in canonical fresh-draft form with the capture attachment instead of reusing an already-open Side Chat
      // or binding to the active session's existing Side Chat!
      clientRpcCalls.length = 0;
      sideChats.push({
        collapsed: false,
        focused: true,
        target: { serverId: 'home-w6a', sessionId: 'sess-existing-sidechat' },
      });
      const explicitNewSideChat = await extensionBridge.handleCaptureSubmit({
        kind: 'capture_submit',
        mode: 'tab',
        destination: 'side_chat',
        newSideChat: true,
        url: 'https://app.example.com/fresh-side',
        title: 'Fresh Side Chat',
        payload: { kind: 'tab', textExcerpt: 'Must open fresh side chat' },
      });
      expect(explicitNewSideChat).toEqual({ captured: true });
      expect(clientRpcCalls.some((c) => c.params.actionId === 'ui.side_chat.list')).toBe(false);
      expect(clientRpcCalls.some((c) => c.params.actionId === 'session.draft.append')).toBe(false);
      expect(clientRpcCalls).toContainEqual(
        expect.objectContaining({
          params: expect.objectContaining({
            actionId: 'ui.side_chat.open',
            input: {
              fresh: true,
              browserContext: {
                contexts: expect.arrayContaining([expect.objectContaining({ kind: 'browserPageTextSummary', summary: 'Must open fresh side chat' })]),
                attachments: expect.arrayContaining([expect.objectContaining({ state: 'available' })]),
              },
            },
          }),
        }),
      );
      for (const [id, selectorPath] of [['short-id', 'read-only=div#short-id'], ['x'.repeat(15_500), 'read-only=div']]) {
        clientRpcCalls.length = 0;
        const captured = await extensionBridge.handleCaptureSubmit({
          kind: 'capture_submit', mode: 'element', destination: 'side_chat', newSideChat: true,
          url: 'https://app.example.com/element',
          payload: { kind: 'element', tagName: 'div', id, text: 'Hi', outerHTML: '<div>Hi</div>' },
        });
        expect.soft(captured).toEqual({ captured: true });
        expect.soft(clientRpcCalls.map(call => call.params.actionId)).toEqual(['ui.side_chat.open']);
        const openInput = clientRpcCalls[0]?.params.input as { browserContext?: unknown } | undefined;
        const parsed = BrowserCaptureComposerContextV1Schema.safeParse(openInput?.browserContext);
        expect.soft(parsed.success && parsed.data.contexts).toEqual(expect.arrayContaining([
          expect.objectContaining({ kind: 'browserSelectedElement', selectorPath, accessibleName: 'Hi' }),
          expect.objectContaining({ kind: 'browserDomSnapshotSummary', summary: '<div>Hi</div>' }),
        ]));
      }
      sideChats.length = 0;

      // An unmounted host answers List and Open differently.
      clientRpcCalls.length = 0;
      sideChatList = 'unavailable';
      sideChatOpenReason = 'side_chat_unmounted';
      const unavailableSideChat = await extensionBridge.handleCaptureSubmit({
        kind: 'capture_submit',
        mode: 'tab',
        destination: 'side_chat',
        url: 'https://app.example.com/new-side-fail',
        title: 'Unavailable Side Chat',
        payload: { kind: 'tab', textExcerpt: 'Should fail closed' },
      });
      expect(unavailableSideChat).toEqual({ captured: true });
      expect(clientRpcCalls.filter(call => call.params.actionId === 'ui.side_chat.open')).toEqual([
        expect.objectContaining({ params: expect.objectContaining({
          input: { clientId: 'app-with-session', target: { serverId: 'home-w6a', sessionId: 'sess-next-active-route' } },
        }) }),
      ]);
      expect(clientRpcCalls.filter(call => call.params.actionId === 'session.draft.append')).toEqual([
        expect.objectContaining({ params: expect.objectContaining({
          input: expect.objectContaining({ sessionId: 'sess-next-active-route' }),
        }) }),
      ]);
      sideChatList = 'ready';

      clientRpcCalls.length = 0;
      const unavailableFreshSideChat = await extensionBridge.handleCaptureSubmit({
        kind: 'capture_submit',
        mode: 'tab',
        destination: 'side_chat',
        newSideChat: true,
        url: 'https://app.example.com/fresh-side-fail',
        payload: { kind: 'tab', textExcerpt: 'Falls back to the active Session' },
      });
      expect(unavailableFreshSideChat).toEqual({ captured: true });
      expect(clientRpcCalls).toContainEqual(expect.objectContaining({
        params: expect.objectContaining({
          actionId: 'session.draft.append',
          input: expect.objectContaining({ sessionId: 'sess-next-active-route' }),
        }),
      }));

      sideChatOpenReason = 'side_chat_scope_retired';
      for (const destination of [{ sessionId: 'sess-active-route' }, { newSideChat: true as const }, {}]) {
        clientRpcCalls.length = 0;
        const refusedSideChat = await extensionBridge.handleCaptureSubmit({
          kind: 'capture_submit',
          mode: 'tab',
          destination: 'side_chat',
          ...destination,
          url: 'https://app.example.com/refused',
          payload: { kind: 'tab', textExcerpt: 'Keep this out of both Session drafts' },
        });
        expect(refusedSideChat).toMatchObject({ captured: false, errorCode: 'side_chat_scope_retired' });
        expect(clientRpcCalls.some((c) => c.params.actionId === 'session.draft.append')).toBe(false);
      }

      // A route without a Session has no capture target.
      activeRouteSessionId = null;
      const nonSessionActive = await extensionBridge.handleCaptureSubmit({
        kind: 'capture_submit',
        mode: 'tab',
        destination: 'active_session',
        url: 'https://app.example.com/settings',
        title: 'Settings',
        payload: { kind: 'tab', textExcerpt: 'No active session' },
      });
      expect(nonSessionActive).toMatchObject({ captured: false, errorCode: 'capture_target_unavailable' });

      clientRpcCalls.length = 0;
      machineClientAvailable = false;
      expect(await captureSideChat()).toEqual({
        captured: false, errorCode: 'adapter_unavailable', error: "Happier isn't reachable. Open Happier, then capture again.",
      });
      expect(clientRpcCalls).toHaveLength(0);
      expect(stagedMessages).toHaveLength(0);
    } finally {
      await publication.dispose();
      extensionBridge.dispose();
    }
  });

  it('uses the normal Attach feature decision for drag-in and Hand back over the real native host', async () => {
    const accountId = 'acct-native-attachment';
    const browserSessionId = 'sess-native-attachment';
    teamPolicies.set(browserSessionId, 'allow');
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: accountId });
    let enabled = true;
    const gate = createBrowserDaemonFeatureGate({
      env: {},
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
        features: { browser: { enabled: true, internal: { enabled: true }, viewTargets: { enabled: true },
          context: { enabled: true }, automation: { enabled } } },
      }) }),
    });
    let actions: import('../extensionBridge/extensionBridgeActionHandler').BrowserBridgeActionHandler | null = null;
    const delivered: string[] = [];
    const publication = createBrowserRoutePublication({
      readSessionAccountId: () => accountId,
      params: {
        machineId: 'native-attach-machine',
        credentials: { token: 'test-token', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
        serverBaseUrl: homeUrl,
        daemonSessionMutationCustody: {
          stageTranscriptEvent: async () => ({ persisted: true, delivered: true }),
          stageTranscriptMessage: async () => {},
        },
        getApiMachineForSessions: () => null,
        browserDaemonFeatureGate: gate,
        onBrowserViewDiscoveryReady: (_discovery, handler) => { actions = handler ?? null; },
        extensionBridge: bridge,
        extensionBridgeCustodianAccountId: accountId,
        deliverExtensionBridgeSessionComposerCapture: ({ sessionId }) => { delivered.push(sessionId); },
        processEnv: {},
      },
      runtimeActionRouteProviderTarget: {},
      resolveServerFeaturesSnapshot: () => undefined,
      setGuardBrowserResourceOwner: () => {},
      shutdownSignal: new AbortController().signal,
    });
    const controlToken = 'test-daemon-native-attachment-token';
    const control = await startDaemonControlServer({
      getChildren: () => [],
      machineId: 'native-attach-machine',
      stopSession: async () => false,
      spawnSession: async () => ({ type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'unused' }),
      requestShutdown: () => {},
      onHappySessionWebhook: () => {},
      controlToken,
      extensionBridge: bridge,
    });
    const mock = createMockChrome();
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const worker = createExtensionController(mock.chrome);
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    mock.nativePort.postMessage.mockImplementation(message => { stdin.write(encodeNativeMessageFrame(message)); });
    const dragAcks: unknown[] = [];
    const decoder = createNativeMessageFrameDecoder(message => {
      if ((message as { kind?: string }).kind === 'drag_in_ack') dragAcks.push(message);
      mock.emitNativeMessage(message);
    });
    stdout.on('data', (chunk: Buffer) => decoder.push(chunk));
    let native: Awaited<ReturnType<typeof connectNativeMessagingHostToDaemon>> | undefined;
    try {
      native = await connectNativeMessagingHostToDaemon({ daemonPort: control.port, controlToken, stdin, stdout });
      await publication.refreshBrowserRouteOwners();
      await worker.init();
      await mock.sendPopupMessage({ kind: 'popup_connect' });
      await vi.waitFor(() => expect(worker.isConnected()).toBe(true));
      await bridge.openPage({ url: 'https://example.test/kept', focus: false, browserSessionId, requester: { actorAccountId: accountId } });
      await bridge.openPage({ url: 'https://example.test/paused', focus: false, browserSessionId, requester: { actorAccountId: accountId } });
      const groupId = mock.tabs.get(10)!.groupId;
      mock.emitDebuggerDetach(11, 'canceled_by_user');
      const status = () => mock.sendPopupMessage({ kind: 'popup_status' }) as Promise<{ groups: Array<{ browserSessionId: string }> }>;
      await vi.waitFor(async () => expect(await status()).toMatchObject({ groups: [{ tabCount: 2, pausedTabCount: 1 }] }));
      const [{ browserSessionId: key }] = (await status()).groups;
      const incoming = await mock.chrome.tabs.create({ url: 'https://example.test/drag' });
      const drag = () => {
        incoming.groupId = groupId;
        mock.emitTabUpdated(incoming.id, { groupId });
      };
      const handBack = () => mock.sendPopupMessage({ kind: 'popup_handback', groupKey: key });
      enabled = false;
      await publication.refreshBrowserRouteOwners();
      const execute = createBrowserDaemonRuntimeActionExecutor({ featureGate: gate, bridge: actions! });
      const refusal = {
        errorCode: 'runtime_action_disabled',
        error: 'Browser control is turned off in Happier.',
      };
      await expect(execute({
        actionId: 'browser.bridge.attachTab', input: { tabId: incoming.id, browserSessionId },
        context: { surface: 'ui', authority: 'account_automation',
          authenticatedLocalRootCustody: { accountId, machineId: 'native-attach-machine', installationId: 'i', serverIdentityId: 'h' } },
      })).resolves.toMatchObject({ ok: false, ...refusal });
      drag();
      const handBackResult = await handBack();
      await vi.waitFor(() => expect(dragAcks).toHaveLength(2));
      expect({ handBackResult, dragAcks, attached: [...worker.getAttachedTabs().keys()] }).toMatchObject({
        handBackResult: { ok: false, ...refusal },
        dragAcks: [{ allowed: false, ...refusal }, { allowed: false, ...refusal }],
        attached: [10],
      });
      await expect(bridge.handleCaptureSubmit({
        kind: 'capture_submit', mode: 'tab', destination: 'active_session', sessionId: browserSessionId,
        payload: { kind: 'tab', textExcerpt: 'Capture remains enabled' },
      })).resolves.toEqual({ captured: true });
      expect(delivered).toEqual([browserSessionId]);

      enabled = true;
      await publication.refreshBrowserRouteOwners();
      incoming.groupId = -1;
      mock.emitTabUpdated(incoming.id, { groupId: -1 });
      drag();
      await expect(handBack()).resolves.toMatchObject({ ok: true });
      await vi.waitFor(() => expect([...worker.getAttachedTabs().keys()].sort()).toEqual([10, 11, incoming.id]));
    } finally {
      worker.disconnect();
      native?.close();
      await control.stop();
      await publication.dispose();
      bridge.dispose();
    }
  });

  it('refuses native capture_submit with the same typed runtime_action_disabled cause when browser.context feature is disabled', async () => {
    const custodianAccountId = 'acct-custodian-feature-gate';
    const extensionBridge = createExtensionCdpControlTransport({ custodianAccountId });
    const deliveredSessions: string[] = [];

    const disabledFeatures = FeaturesResponseSchema.parse({
      features: {
        browser: {
          enabled: true,
          viewTargets: { enabled: true },
          internal: { enabled: true },
          sidecar: { enabled: true },
          context: { enabled: false },
        },
      },
    });

    const publication = createBrowserRoutePublication({
      readSessionAccountId: () => custodianAccountId,
      params: {
        machineId: 'machine-ext-feature-gate',
        serverId: 'home-fg',
        credentials: {
          token: 'test-token',
          encryption: { type: 'legacy', secret: new Uint8Array(32) },
        },
        serverBaseUrl: homeUrl,
        daemonSessionMutationCustody: {
          stageTranscriptEvent: async () => ({ persisted: true, delivered: true }),
          stageTranscriptMessage: async () => {},
        },
        getApiMachineForSessions: () => null,
        extensionBridge,
        extensionBridgeCustodianAccountId: custodianAccountId,
        deliverExtensionBridgeSessionComposerCapture: ({ sessionId }) => {
          deliveredSessions.push(sessionId);
        },
        processEnv: {},
      },
      runtimeActionRouteProviderTarget: {},
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: disabledFeatures }),
      setGuardBrowserResourceOwner: () => {},
      shutdownSignal: new AbortController().signal,
    });

    try {
      await publication.refreshBrowserRouteOwners();
      const result = await extensionBridge.handleCaptureSubmit({
        kind: 'capture_submit',
        mode: 'tab',
        destination: 'active_session',
        sessionId: 'sess-fg-1',
        url: 'https://app.example.com/page',
        title: 'Blocked Page',
        payload: { kind: 'tab', textExcerpt: 'Should be blocked by browser.context gate' },
      });
      expect(result).toEqual({
        captured: false,
        errorCode: 'runtime_action_disabled',
        error: 'Sending pages to Happier is turned off.',
      });
      expect(deliveredSessions).toEqual([]);
    } finally {
      await publication.dispose();
      extensionBridge.dispose();
    }
  });
});
