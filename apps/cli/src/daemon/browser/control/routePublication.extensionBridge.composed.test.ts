import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';

import { startDaemonControlServer } from '@/daemon/controlServer';
import { createDaemonSessionMutationCustody } from '@/daemon/connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import { createBrowserRoutePublication } from './routePublication';
import { createBrowserDaemonFeatureGate } from '../featureGate';
import type { BrowserDaemonControlRoutes } from './routes';
import type { BrowserContextRoutes } from '../context/routes';
import type { BrowserAutomationRoutes } from '../automation/routes';
import { createExtensionCdpControlTransport } from '../extensionBridge/extensionCdpControlTransport';
import {
  EXTENSION_BRIDGE_EVENTS_PATH,
  EXTENSION_BRIDGE_REPLY_PATH,
} from '../extensionBridge/nativeHost';
import type { BrowserSidecarControlAdapterFactory } from '../sidecar/controlAdapter';
import { createSnapshotMaskingFixture } from '../context/cdp/snapshotMasking.testkit';
import type { BrowserDaemonControlAdapter } from './types';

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

  afterEach(async () => {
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
        serverBaseUrl: 'http://127.0.0.1:3030',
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
              ok: true,
              result: { targetId: 'chrome-tab-99', sessionId: 'cdp-sess-99', mine: true },
            }),
          });
        }
      });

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

    const sidecarAdapter: BrowserDaemonControlAdapter = {
      adapterKind: 'chromiumSidecar',
      ownsView: () => false,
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
        transport: {
          dispatchPageCommand: async () => {
            throw new Error('Sidecar contextCapture must not be called for userBrowserExtension views');
          },
        },
        resolvePageHandle: () => null,
        resolveProfile: () => null,
      },
      readProcessRoots: () => [],
      readResourceTargets: () => [],
      dispose: async () => {},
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
        serverBaseUrl: 'http://127.0.0.1:3030',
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
    try {
      await publication.refreshBrowserRouteOwners();
      expect(publishedControlRoutes).not.toBeNull();
      expect(publishedContextRoutes).not.toBeNull();
      expect(publishedAutomationRoutes).not.toBeNull();

      const baseUrl = `http://127.0.0.1:${controlServer.port}`;
      const authHeaders = {
        'x-happier-daemon-token': controlToken,
        'content-type': 'application/json',
      };
      let resolveReady!: () => void;
      const bridgeReady = new Promise<void>((resolve) => {
        resolveReady = resolve;
      });
      const eventsResponse = await fetch(`${baseUrl}${EXTENSION_BRIDGE_EVENTS_PATH}`, {
        headers: { 'x-happier-daemon-token': controlToken },
        signal: streamAbort.signal,
      });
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
          let result: unknown = {};
          if (method === 'Page.getNavigationHistory') {
            result = {
              currentIndex: 0,
              entries: [{ url: 'https://app.example.com/ext-page?token=secret', title: 'Ext Page' }],
            };
          } else if (method === 'DOMSnapshot.captureSnapshot') {
            result = createSnapshotMaskingFixture();
          } else if (method === 'Runtime.evaluate') {
            result = {
              result: {
                type: 'string',
                value: 'Extension Page Content',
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

      streamAbort.abort();
      await streamTask;
    } finally {
      streamAbort.abort();
      await publication.dispose();
      extensionBridge.dispose();
      await controlServer.stop();
    }
  });

  it('delivers extension captures via default daemonSessionMutationCustody sink and wires composite diagnostics on extension-only machines (BR-C1 / BR-C5 / BR-R5)', async () => {
    const custodianAccountId = 'acct-custodian-diag';
    const controlToken = 'test-control-token-ext-diag';
    const extensionBridge = createExtensionCdpControlTransport({ custodianAccountId });
    const stagedMessages: Array<Record<string, unknown>> = [];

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
        serverBaseUrl: 'https://api.happier.example.test',
        daemonSessionMutationCustody: {
          stageTranscriptEvent: async () => ({ persisted: true, delivered: true }),
          stageTranscriptMessage: async (mutation) => {
            stagedMessages.push(mutation as unknown as Record<string, unknown>);
          },
        },
        getApiMachineForSessions: () => null,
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

    const detach = extensionBridge.attachBridgeWriter((frame) => {
      if (frame.kind === 'open_tab' && typeof frame.requestId === 'string') {
        extensionBridge.handleIncomingBridgeMessage({
          kind: 'bridge_reply',
          requestId: frame.requestId,
          ok: true,
          result: { targetId: 'tab-diag-1', sessionId: 'ext-diag-1', mine: true },
        });
        return;
      }
      if (frame.kind === 'cdp_command' && typeof frame.requestId === 'string') {
        if (frame.method === 'Runtime.evaluate') {
          extensionBridge.handleIncomingBridgeMessage({
            kind: 'bridge_reply',
            requestId: frame.requestId,
            ok: true,
            result: { result: { type: 'string', value: 'ext-eval-ok' } },
          });
          return;
        }
        extensionBridge.handleIncomingBridgeMessage({
          kind: 'bridge_reply',
          requestId: frame.requestId,
          ok: true,
          result: {},
        });
      }
    });

    try {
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
      expect(opened).toMatchObject({ status: 'dispatched', adapterKind: 'userBrowserExtension' });

      // Emit a CDP console error event from the extension -> reaches diagnostics store
      extensionBridge.handleIncomingBridgeMessage({
        kind: 'cdp_event',
        sessionId: 'ext-diag-1',
        method: 'Runtime.consoleAPICalled',
        params: {
          type: 'error',
          timestamp: Date.now() / 1000,
          args: [{ type: 'string', value: 'Extension diagnostics error' }],
        },
      });

      const { snapshot } = await publishedDiagnosticsRoutes!.readViewSnapshot({
        browserSessionId: 'sess-diag-1',
        viewId: 'view-diag-1',
        navigationGeneration: 0,
      });
      expect(
        snapshot.events.some(
          (entry) => entry.kind === 'console.entry' && JSON.stringify(entry).includes('Extension diagnostics error'),
        ),
      ).toBe(true);

      // Default production capture sink delivers to daemonSessionMutationCustody.stageTranscriptMessage
      // with ALL outgoing fields redacted (including relative URL query values in markup and title).
      const delivery = await extensionBridge.handleCaptureSubmit({
        kind: 'capture_submit',
        mode: 'element',
        destination: 'active_session',
        sessionId: 'sess-diag-1',
        url: 'https://app.example.com/diag?token=secret-val',
        title: 'Diag Page CENSUSED-TITLE-SECRET',
        payload: {
          kind: 'element',
          outerHTML: '<a href="/reset?token=rel-markup-secret&mode=1">Reset</a>',
          sensitiveValues: ['CENSUSED-TITLE-SECRET'],
        },
      });
      expect(delivery).toEqual({ captured: true });
      expect(stagedMessages).toHaveLength(1);
      expect(stagedMessages[0]!.sessionId).toBe('sess-diag-1');
      const serialized = JSON.stringify(stagedMessages[0]);
      expect(serialized).not.toContain('secret-val');
      expect(serialized).not.toContain('CENSUSED-TITLE-SECRET');
      expect(serialized).not.toContain('rel-markup-secret');
      expect(String((stagedMessages[0] as { payload?: { content?: { text?: string } } }).payload?.content?.text)).toContain('/reset?mode');

      // Capture without an explicit sessionId MUST NOT fall back blindly to the first bound Browser Session.
      const missingSession = await extensionBridge.handleCaptureSubmit({
        kind: 'capture_submit',
        mode: 'tab',
        destination: 'active_session',
        url: 'https://app.example.com/diag',
        title: 'No Session Target',
        payload: { kind: 'tab', textExcerpt: 'hello' },
      });
      expect(missingSession).toMatchObject({ captured: false, errorCode: 'capture_target_unavailable' });
      expect(stagedMessages).toHaveLength(1);

      // Side Chat destination MUST NOT dump into stageTranscriptMessage as mere metadata when no Side Chat owner is bound.
      const unboundSideChat = await extensionBridge.handleCaptureSubmit({
        kind: 'capture_submit',
        mode: 'tab',
        destination: 'side_chat',
        sessionId: 'sess-diag-1',
        url: 'https://app.example.com/diag',
        title: 'Side Chat Target',
        payload: { kind: 'tab', textExcerpt: 'hello' },
      });
      expect(unboundSideChat).toMatchObject({ captured: false, errorCode: 'capture_target_unavailable' });
      expect(stagedMessages).toHaveLength(1);
    } finally {
      detach();
      await publication.dispose();
      extensionBridge.dispose();
    }
  });
});
