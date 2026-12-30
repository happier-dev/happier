import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveInstalledFirstPartyComponentPaths, resolveManagedCliReleaseChannelSync } from '@happier-dev/cli-common/firstPartyRuntime';
import { FeaturesResponseSchema, type RuntimeActionExecuteArgs } from '@happier-dev/protocol';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import type { SocketRpcSessionBrowserAuthorizationContext } from '@happier-dev/protocol/sessions/access/sessionBrowserAccessV1';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import nacl from 'tweetnacl';

import { startDaemonControlServer } from '@/daemon/controlServer';
import { createDaemonSessionMutationCustody } from '@/daemon/connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import { executeExternalAction } from '@/daemon/externalActions/executeExternalAction';
import type { ExternalActionExecutor } from '@/daemon/externalActions/executeExternalAction';
import { createBrowserDaemonRuntimeActionExecutor } from '../actions/runtimeActionExecutor';
import { createBrowserRoutePublication } from '../control/routePublication';
import type { BrowserDaemonControlRoutes } from '../control/routes';
import {
  createExtensionBridgeActionHandler,
  type BrowserBridgeActionHandler,
} from './extensionBridgeActionHandler';
import { extensionIdFromPublicKey } from '../extensions/crx';
import { installNativeHostManifests, resolveNativeHostManifestTargets, SUPPORTED_NATIVE_HOST_BROWSERS } from './installNativeHost';
import {
  createExtensionCdpControlTransport,
  type ExtensionBridgeCapturePayload,
} from './extensionCdpControlTransport';
import {
  EXTENSION_BRIDGE_CONNECTION_HEADER,
  EXTENSION_BRIDGE_EVENTS_PATH,
  EXTENSION_BRIDGE_REPLY_PATH,
} from './nativeHost';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

async function readNdjsonStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onFrame: (frame: Record<string, unknown>) => void | Promise<void>,
): Promise<void> {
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

type BrowserBridgeContext = NonNullable<Parameters<BrowserBridgeActionHandler['execute']>[2]>;
type BrowserBridgeAuthorization = SocketRpcSessionBrowserAuthorizationContext;
type BrowserRuntimeActionContext = BrowserBridgeContext
  & RuntimeActionExecuteArgs['context']
  & Readonly<{ authorization: BrowserBridgeAuthorization }>;
type BrowserFixtureAccessLevel = BrowserBridgeAuthorization['effectiveAccess']['level'];

function createBrowserRuntimeActionContext(input: Readonly<{
  actorAccountId: string;
  custodianAccountId: string;
  sessionId: string;
  userBrowserExtension?: BrowserBridgeAuthorization['userBrowserExtension'];
  machineId?: string;
  installationId?: string;
  accessLevel?: BrowserFixtureAccessLevel;
  canApprovePermissions?: boolean;
}>): BrowserRuntimeActionContext {
  const accessLevel = input.accessLevel ?? (input.actorAccountId === input.custodianAccountId ? 'owner' : 'view');
  const effectiveAccess: BrowserBridgeAuthorization['effectiveAccess'] = accessLevel === 'owner'
    ? {
      v: 1,
      level: accessLevel,
      sources: [{ kind: 'owner' }],
      capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }),
    }
    : {
      v: 1,
      level: accessLevel,
      sources: [{ kind: 'direct', shareId: 'fixture-share' }],
      capabilities: projectSessionAccessCapabilitiesV1({
        owner: false,
        grants: [{ accessLevel, canApprovePermissions: input.canApprovePermissions === true }],
      }),
    };
  return {
    authorization: {
      kind: 'session.browser',
      sessionId: input.sessionId,
      actorAccountId: input.actorAccountId,
      custodianAccountId: input.custodianAccountId,
      machineId: input.machineId ?? 'machine-browser-fixture',
      installationId: input.installationId ?? 'installation-browser-fixture',
      effectiveAccess,
      ...(input.userBrowserExtension !== undefined
        ? { userBrowserExtension: input.userBrowserExtension }
        : {}),
    },
  };
}

describe('browser.bridge.* daemon action handler & runtimeActionExecutor wiring', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    }
  });

  it('carries the authenticated terminal and Home Action requesters to Browser bridge status', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-bridge-status-'));
    tempDirs.push(homeDir);
    const custodianAccountId = 'account-owner';
    const machineId = 'machine-browser';
    const serverIdentityId = 'srv_browser_home';
    const installationId = 'browser-installation';
    const bridge = createExtensionCdpControlTransport({ custodianAccountId });
    const executeBrowserAction = createBrowserDaemonRuntimeActionExecutor({
      bridge: createExtensionBridgeActionHandler({ bridge, custodianAccountId, homeDir, platform: 'linux' }),
      featureGate: { isEnabled: () => true, refresh: async () => {} },
    });
    const actionId = 'browser.bridge.status';
    const executor: ExternalActionExecutor = {
      execute: async (_actionId, input, context) => {
        const result = await executeBrowserAction({ actionId, input, context: context ?? { surface: 'cli' } });
        return parseActionExecuteFailure(result) ?? { ok: true, result };
      },
    };
    const target = { kind: 'machine', machineId } as const;
    const envelope = { v: 1, input: {}, requestId: 'bridge-status', target } as const;
    const request = {
      actionId, envelope, currentMachineId: machineId, currentAccountId: custodianAccountId,
      currentInstallationId: installationId, currentServerId: serverIdentityId,
      resolveTarget: async () => target,
      executor,
    };
    const ready = { kind: 'response', response: { execution: { ok: true,
      result: { status: 'not_installed', attachedTabCount: 0 } } } };
    const refused = { kind: 'response', response: { execution: { ok: false, errorCode: 'permission_denied' } } };
    const terminal = { receivingCustody: testAccountActionCustody, ...request, surface: 'cli', principal: { authority: 'present_user' } } as const;
    await expect(executeExternalAction(terminal)).resolves.toMatchObject(refused);
    await expect(executeExternalAction({ ...terminal, authenticatedLocalRootCustody: {
      accountId: custodianAccountId, machineId, installationId, serverIdentityId,
    } })).resolves.toMatchObject(ready);

    const authentication = { kind: 'account', tokenEpoch: 1 } as const;
    const externalActionMachineRequestPrivateKey = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(17)).secretKey;
    for (const accountId of [custodianAccountId, 'account-guest']) {
      await expect(executeExternalAction({ receivingCustody: testAccountActionCustody, ...request, surface: 'ui',
        principal: { accountId, authentication, authority: 'present_user' },
        executionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-proof', binding: {
          accountId, authentication, actionId, requestId: envelope.requestId, target, custodianAccountId,
          machineId, serverIdentityId, installationId, admittedMachineRole: accountId === custodianAccountId ? 'manage' : 'use',
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        } }),
        externalActionMachineRequestPrivateKey,
        verifyExecutionAuthorization: async () => true,
      })).resolves.toMatchObject(accountId === custodianAccountId ? ready : refused);
    }
  });

  it('asks for setup again on Windows when the browser was never registered, though the manifest was written', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-bridge-windows-'));
    tempDirs.push(homeDir);
    const custodianAccountId = 'acct-custodian-windows';
    const registry = new Map<string, string>();
    let registryRefuses = true;
    const handler = createExtensionBridgeActionHandler({ bridge: createExtensionCdpControlTransport({ custodianAccountId }),
      custodianAccountId, hostExecutablePath: 'C:\\Happier\\happier.exe', homeDir, platform: 'win32',
      readWindowsRegistryKey: async key => registry.get(key) ?? null,
      installHost: input => installNativeHostManifests({ ...input, writeWindowsRegistryKey: (key, manifestPath) => {
        if (registryRefuses) throw new Error('Access is denied.');
        registry.set(key, manifestPath);
      } }) });
    const context = createBrowserRuntimeActionContext({ actorAccountId: custodianAccountId, custodianAccountId, sessionId: 'sess-windows' });
    const install = () => handler.execute('browser.bridge.installHost', { browsers: ['chrome'] }, context);
    const [target] = resolveNativeHostManifestTargets({ platform: 'win32', homeDir, browsers: ['chrome'] });
    try {
      expect(await install()).toMatchObject({ status: 'unavailable', code: 'install_failed' });
      await expect(readFile(target!.manifestPath, 'utf8')).resolves.toContain('happier');
      expect(await handler.execute('browser.bridge.status', {}, context)).toMatchObject({ status: 'not_installed' });
      registryRefuses = false;
      expect(await install()).toMatchObject({ status: 'installed' });
      expect(await handler.execute('browser.bridge.status', {}, context)).toMatchObject({ status: 'disconnected' });
    } finally {
      handler.dispose();
    }
  });

  it('removes the native host for the custodian only, and a later install puts it back', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-bridge-remove-'));
    tempDirs.push(homeDir);
    const custodianAccountId = 'acct-custodian-remove';
    const handler = createExtensionBridgeActionHandler({ bridge: createExtensionCdpControlTransport({ custodianAccountId }),
      custodianAccountId, hostExecutablePath: '/usr/local/bin/happier', homeDir, platform: 'linux' });
    const run = createBrowserDaemonRuntimeActionExecutor({ bridge: handler,
      featureGate: { isEnabled: () => true, refresh: async () => {} } });
    const as = (actorAccountId: string) => createBrowserRuntimeActionContext({ actorAccountId, custodianAccountId, sessionId: 'sess-remove' });
    const execute = (actionId: 'browser.bridge.installHost' | 'browser.bridge.removeHost' | 'browser.bridge.status', actor = custodianAccountId) =>
      run({ actionId, input: {}, context: as(actor) });
    const targets = resolveNativeHostManifestTargets({ platform: 'linux', homeDir, browsers: SUPPORTED_NATIVE_HOST_BROWSERS });
    try {
      expect(await execute('browser.bridge.removeHost')).toEqual({ status: 'removed', removedPaths: [] });
      expect(await execute('browser.bridge.installHost')).toMatchObject({ status: 'installed' });
      expect(await run({ actionId: 'browser.bridge.installHost', input: { extensionIds: ['browser-bridge@happier.dev'] }, context: as(custodianAccountId) }))
        .toMatchObject({ status: 'installed' });
      const { path: wrapperPath } = JSON.parse(await readFile(targets[0]!.manifestPath, 'utf8')) as { path: string };

      expect(await execute('browser.bridge.removeHost', 'acct-guest')).toMatchObject({ status: 'unavailable', code: 'permission_denied' });
      expect(await execute('browser.bridge.status')).toMatchObject({ status: 'disconnected' });

      expect(await execute('browser.bridge.removeHost')).toEqual({ status: 'removed', removedPaths: targets.map(target => target.manifestPath) });
      expect(await execute('browser.bridge.status')).toMatchObject({ status: 'not_installed' });
      for (const path of [wrapperPath, ...targets.map(target => target.manifestPath)]) {
        await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
      }

      expect(await execute('browser.bridge.installHost')).toMatchObject({ status: 'installed' });
      await rm(targets[0]!.manifestPath);
      await mkdir(targets[0]!.manifestPath); // A folder the clean-up cannot delete as a file.
      expect(await execute('browser.bridge.removeHost')).toMatchObject({ status: 'unavailable', code: 'remove_failed' });
    } finally {
      handler.dispose();
    }
  });

  it('publishes native host changes to an already open status watch without a browser peer', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-bridge-watch-'));
    tempDirs.push(homeDir);
    const custodianAccountId = 'acct-custodian-watch';
    const bridge = createExtensionCdpControlTransport({ custodianAccountId });
    const handler = createExtensionBridgeActionHandler({ bridge, custodianAccountId,
      hostExecutablePath: '/usr/local/bin/happier', homeDir, platform: 'linux' });
    const context = createBrowserRuntimeActionContext({ actorAccountId: custodianAccountId, custodianAccountId, sessionId: 'sess-watch' });
    const cycle = async (before: 'not_installed' | 'disconnected', action: 'browser.bridge.installHost' | 'browser.bridge.removeHost',
      after: 'not_installed' | 'disconnected') => {
      let observed: unknown;
      const known = { status: before, attachedTabCount: 0, supportsCdpAutomation: false } as const;
      expect(await handler.execute('browser.bridge.status', {}, context)).toEqual(known);
      void handler.watchStatus({ known }, context).then(value => { observed = value; }, () => {});
      await expect(handler.execute(action, {}, context)).resolves.toMatchObject({ status: after === 'disconnected' ? 'installed' : 'removed' });
      await vi.waitFor(() => expect(observed).toMatchObject({ status: after }));
    };
    try {
      await cycle('not_installed', 'browser.bridge.installHost', 'disconnected');
      await cycle('disconnected', 'browser.bridge.removeHost', 'not_installed');
    } finally { handler.dispose(); bridge.dispose(); }
  });

  it('executes the browser.bridge.* actions end-to-end through runtimeActionExecutor with strict custody and capture redaction', async () => {
    const tempHome = await mkdtemp(join(tmpdir(), 'happier-bridge-actions-'));
    tempDirs.push(tempHome);

    const custodianAccountId = 'acct-custodian-bridge';
    const guestAccountId = 'acct-guest-bridge';
    const extensionBridge = createExtensionCdpControlTransport({ custodianAccountId });
    const controlToken = 'bridge-actions-control-token';
    const acceptedCaptures: Array<ExtensionBridgeCapturePayload & Readonly<{ redacted: true }>> = [];

    const handler = createExtensionBridgeActionHandler({
      bridge: extensionBridge,
      custodianAccountId,
      featureGate: { isEnabled: () => true },
      hostExecutablePath: '/usr/local/bin/happier',
      homeDir: tempHome,
      platform: 'linux',
      onCaptureAccepted: (capture) => {
        acceptedCaptures.push(capture);
      },
    });

    const execute = createBrowserDaemonRuntimeActionExecutor({
      bridge: handler,
      featureGate: { isEnabled: () => true, refresh: async () => {} },
    });

    const custodianContext = createBrowserRuntimeActionContext({
      actorAccountId: custodianAccountId,
      custodianAccountId,
      sessionId: 'sess-bridge-1',
    });
    const guestContext = createBrowserRuntimeActionContext({
      actorAccountId: guestAccountId,
      custodianAccountId,
      sessionId: 'sess-bridge-1',
    });

    const controlServer = await startDaemonControlServer({
      getChildren: () => [],
      machineId: 'machine-bridge-actions',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({ type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'unused' }),
      requestShutdown: () => {},
      onHappySessionWebhook: () => {},
      controlToken,
      extensionBridge,
    });

    let bridgeReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      // 1. browser.bridge.status — a fresh Machine can distinguish no host from waiting for Chrome.
      expect(
        await execute({
          actionId: 'browser.bridge.status',
          input: {},
          context: custodianContext,
        }),
      ).toEqual({
        status: 'not_installed',
        attachedTabCount: 0,
        supportsCdpAutomation: false,
      });

      expect(
        await execute({
          actionId: 'browser.bridge.status',
          input: {},
          context: guestContext,
        }),
      ).toMatchObject({
        ok: false,
        errorCode: 'permission_denied',
      });

      // 2. browser.bridge.installHost — writes manifest for custodian, refuses guest
      const guestInstall = await execute({
        actionId: 'browser.bridge.installHost',
        input: { browsers: ['chrome'], extensionIds: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'] },
        context: guestContext,
      });
      expect(guestInstall).toMatchObject({
        status: 'unavailable',
        code: 'permission_denied',
      });

      const custodianInstall = await execute({
        actionId: 'browser.bridge.installHost',
        input: { browsers: ['chrome'], extensionIds: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'] },
        context: custodianContext,
      });
      expect(custodianInstall).toMatchObject({
        status: 'installed',
        writtenPaths: [expect.stringContaining('dev.happier.browser.json')],
      });
      const writtenPath = (custodianInstall as { writtenPaths: string[] }).writtenPaths[0]!;
      const writtenManifest = JSON.parse(await readFile(writtenPath, 'utf8')) as { path: string; allowed_origins: string[] };
      expect(writtenManifest.path).toMatch(/dev\.happier\.browser-host\.sh$/);
      expect(await readFile(writtenManifest.path, 'utf8')).toContain("'/usr/local/bin/happier' browser native-host");
      expect(writtenManifest.allowed_origins).toEqual(['chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/']);
      expect(await execute({ actionId: 'browser.bridge.status', input: {}, context: custodianContext }))
        .toEqual({ status: 'disconnected', attachedTabCount: 0, supportsCdpAutomation: false });

      // Connect simulated extension over live controlServer HTTP routes
      const baseUrl = `http://127.0.0.1:${controlServer.port}`;
      let resolveReady!: () => void;
      const bridgeReady = new Promise<void>((resolve) => {
        resolveReady = resolve;
      });
      const eventsResponse = await fetch(`${baseUrl}${EXTENSION_BRIDGE_EVENTS_PATH}`, {
        headers: { 'x-happier-daemon-token': controlToken },
      });
      bridgeReader = eventsResponse.body?.getReader();
      if (!bridgeReader) throw new Error('Expected the extension bridge event stream');
      const authHeaders = {
        'x-happier-daemon-token': controlToken,
        'content-type': 'application/json',
        [EXTENSION_BRIDGE_CONNECTION_HEADER]: eventsResponse.headers.get(EXTENSION_BRIDGE_CONNECTION_HEADER)!,
      };
      const streamTask = readNdjsonStream(bridgeReader, async (frame) => {
        if (frame.kind === 'bridge_ready') {
          resolveReady();
          return;
        }
        if (frame.kind === 'attach_tab' && typeof frame.requestId === 'string') {
          await fetch(`${baseUrl}${EXTENSION_BRIDGE_REPLY_PATH}`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
              kind: 'bridge_reply',
              requestId: frame.requestId,
              ok: true,
              result: {
                targetId: `chrome-tab-${String(frame.tabId)}`, sessionId: 'cdp-sess-attach-1',
                attachmentId: 'attached-tab-1', browserSessionId: frame.browserSessionId, mine: false,
              },
            }),
          });
        } else if (frame.kind === 'detach_all' && typeof frame.requestId === 'string') {
          await fetch(`${baseUrl}${EXTENSION_BRIDGE_REPLY_PATH}`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
              kind: 'tab_lifecycle', event: 'detached', reason: 'group_exit',
              targetId: 'chrome-tab-42', sessionId: 'cdp-sess-attach-1', attachmentId: 'attached-tab-1',
              browserSessionId: 'sess-bridge-1', mine: false,
            }),
          });
          await fetch(`${baseUrl}${EXTENSION_BRIDGE_REPLY_PATH}`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
              kind: 'bridge_reply',
              requestId: frame.requestId,
              ok: true,
              result: { detached: true },
            }),
          });
        }
      });
      expect((await fetch(`${baseUrl}${EXTENSION_BRIDGE_REPLY_PATH}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ kind: 'hello', browser: 'chromium', capabilities: { cdpAutomation: true }, attachedTabs: [] }),
      })).status).toBe(200);
      await bridgeReady;

      const captureOnlyContext = createBrowserRuntimeActionContext({
        actorAccountId: custodianAccountId,
        custodianAccountId,
        sessionId: 'sess-team-browser',
        userBrowserExtension: 'capture_only',
      });
      await expect(execute({ actionId: 'browser.bridge.status', input: {}, context: captureOnlyContext }))
        .resolves.toMatchObject({ status: 'connected', browserName: 'Chromium', supportsCdpAutomation: false });
      await expect(execute({ actionId: 'browser.bridge.status', input: {}, context: custodianContext }))
        .resolves.toMatchObject({ status: 'connected', browserName: 'Chromium', supportsCdpAutomation: true });

      // 3. browser.bridge.attachTab — refuses guest, succeeds for custodian and updates status
      const guestAttach = await execute({
        actionId: 'browser.bridge.attachTab',
        input: { browserSessionId: 'sess-bridge-1', tabId: 42 },
        context: guestContext,
      });
      expect(guestAttach).toMatchObject({
        status: 'failed',
        errorCode: 'permission_denied',
      });

      const custodianAttach = await execute({
        actionId: 'browser.bridge.attachTab',
        input: { browserSessionId: 'sess-bridge-1', tabId: 42, sessionLabel: 'Debug Tab' },
        context: custodianContext,
      });
      expect(custodianAttach).toEqual({
        status: 'attached',
        targetId: expect.stringMatching(/:chrome-tab-42$/),
        sessionId: 'cdp-sess-attach-1',
        mine: false,
      });

      expect(
        await execute({
          actionId: 'browser.bridge.status',
          input: {},
          context: custodianContext,
        }),
      ).toEqual({
        status: 'connected',
        browserName: 'Chromium',
        supportsCdpAutomation: true,
        attachedTabCount: 1,
      });

      // 4. browser.bridge.detachAll — refuses guest, succeeds for custodian and clears attached count
      const guestDetach = await execute({
        actionId: 'browser.bridge.detachAll',
        input: {},
        context: guestContext,
      });
      expect(guestDetach).toMatchObject({
        status: 'failed',
        errorCode: 'permission_denied',
      });

      const custodianDetach = await execute({
        actionId: 'browser.bridge.detachAll',
        input: {},
        context: custodianContext,
      });
      expect(custodianDetach).toEqual({
        status: 'detached',
        detachedCount: 1,
      });

      expect(
        await execute({
          actionId: 'browser.bridge.status',
          input: {},
          context: custodianContext,
        }),
      ).toEqual({
        status: 'connected',
        browserName: 'Chromium',
        supportsCdpAutomation: true,
        attachedTabCount: 0,
      });

      // 5. browser.bridge.captureToTarget — refuses guest, redacts sensitive URL/headers/values for custodian
      const guestCapture = await execute({
        actionId: 'browser.bridge.captureToTarget',
        input: {
          mode: 'tab',
          destination: 'active_session',
          sessionId: 'sess-bridge-1',
          url: 'https://app.example.com/secret?token=super-secret-query#frag',
          payload: { text: 'leaked' },
        },
        context: guestContext,
      });
      expect(guestCapture).toMatchObject({
        status: 'failed',
        errorCode: 'permission_denied',
      });
      expect(acceptedCaptures).toHaveLength(0);

      const custodianCapture = await execute({
        actionId: 'browser.bridge.captureToTarget',
        input: {
          mode: 'element',
          destination: 'side_chat',
          sessionId: 'sess-bridge-1',
          url: 'https://app.example.com/billing?token=topsecret123#hash-secret',
          title: 'Billing',
          payload: {
            text: 'Password is my-secret-passphrase in DOM',
            sensitiveValues: ['my-secret-passphrase'],
            headers: {
              authorization: 'Bearer secret-jwt',
              'x-public': 'ok',
            },
          },
        },
        context: custodianContext,
      });
      expect(custodianCapture).toEqual({
        status: 'captured',
        destination: 'side_chat',
        sessionId: 'sess-bridge-1',
        redacted: true,
      });
      expect(acceptedCaptures).toHaveLength(1);
      expect(acceptedCaptures[0]?.url).toBe('https://app.example.com/billing');
      expect(JSON.stringify(acceptedCaptures[0]?.payload)).not.toContain('my-secret-passphrase');
      expect(JSON.stringify(acceptedCaptures[0]?.payload)).not.toContain('secret-jwt');
      expect(JSON.stringify(acceptedCaptures[0]?.payload)).toContain('[REDACTED]');

      await bridgeReader.cancel();
      await streamTask;
    } finally {
      await bridgeReader?.cancel().catch(() => undefined);
      handler.dispose();
      extensionBridge.dispose();
      await controlServer.stop();
    }
  });

  it('publishes browser.bridge.* handler on control routes via createBrowserRoutePublication without managed Chromium', async () => {
    const custodianAccountId = 'acct-pub-custodian';
    const extensionBridge = createExtensionCdpControlTransport({ custodianAccountId });
    extensionBridge.handleIncomingBridgeMessage({ kind: 'hello', browser: 'chromium', capabilities: { cdpAutomation: true }, attachedTabs: [] });

    const credentials = { token: 'fixture', encryption: null } as const;
    const features = FeaturesResponseSchema.parse({
      features: {
        browser: {
          enabled: true,
          viewTargets: { enabled: true },
          internal: { enabled: true },
          sidecar: { enabled: false },
          context: { enabled: true },
        },
      },
    });
    let publishedControl: BrowserDaemonControlRoutes | null = null;
    const publication = createBrowserRoutePublication({
      params: {
        machineId: 'machine-pub-bridge',
        credentials,
        serverBaseUrl: 'http://127.0.0.1:3030',
        processEnv: {},
        getApiMachineForSessions: () => null,
        daemonSessionMutationCustody: createDaemonSessionMutationCustody({ credentials }),
        extensionBridge,
        extensionBridgeCustodianAccountId: custodianAccountId,
      },
      runtimeActionRouteProviderTarget: {
        setBrowserDaemonControlRoutesProvider: (provider) => {
          publishedControl = provider?.() ?? null;
        },
      },
      readSessionAccountId: () => custodianAccountId,
      setGuardBrowserResourceOwner: () => {},
      shutdownSignal: new AbortController().signal,
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }),
    });
    try {
      await publication.refreshBrowserRouteOwners();
      expect(publishedControl).not.toBeNull();
      const execute = createBrowserDaemonRuntimeActionExecutor({
        resolveControl: () => publishedControl,
        featureGate: { isEnabled: (id) => id === 'browser.context', refresh: async () => {} },
      });
      const statusResult = await execute({
        actionId: 'browser.bridge.status',
        input: {},
        context: createBrowserRuntimeActionContext({
          actorAccountId: custodianAccountId,
          custodianAccountId,
          sessionId: 'sess-published-bridge',
        }),
      });
      expect(statusResult).toEqual({ status: expect.stringMatching(/^(not_installed|disconnected)$/), attachedTabCount: 0, supportsCdpAutomation: false });
    } finally {
      await publication.dispose();
      extensionBridge.dispose();
    }
  });

  it('opens engineOverride: userBrowser views even when browser.sidecar is disabled and managed Chromium provisioner fails', async () => {
    const custodianAccountId = 'acct-custodian-no-sidecar';
    const extensionBridge = createExtensionCdpControlTransport({ custodianAccountId });
    const detachWriter = extensionBridge.attachBridgeWriter((frame) => {
      if (frame.kind === 'open_tab' && typeof frame.requestId === 'string') {
        extensionBridge.handleIncomingBridgeMessage({
          kind: 'bridge_reply',
          requestId: frame.requestId,
          ok: true,
          result: { targetId: 'ext-tab-99', sessionId: 'ext-cdp-99' },
        });
      }
    });

    extensionBridge.handleIncomingBridgeMessage({ kind: 'hello', browser: 'chromium', capabilities: { cdpAutomation: true }, attachedTabs: [] });

    const credentials = { token: 'fixture', encryption: null } as const;
    const features = FeaturesResponseSchema.parse({
      features: {
        browser: {
          enabled: true,
          viewTargets: { enabled: true },
          internal: { enabled: true },
          sidecar: { enabled: false },
          context: { enabled: true },
        },
      },
    });
    let publishedControl: BrowserDaemonControlRoutes | null = null;
    const publication = createBrowserRoutePublication({
      params: {
        machineId: 'machine-no-sidecar-ext',
        credentials,
        serverBaseUrl: 'http://127.0.0.1:3030',
        processEnv: {},
        getApiMachineForSessions: () => null,
        daemonSessionMutationCustody: createDaemonSessionMutationCustody({ credentials }),
        extensionBridge,
        extensionBridgeCustodianAccountId: custodianAccountId,
      },
      runtimeActionRouteProviderTarget: {
        setBrowserDaemonControlRoutesProvider: (provider) => {
          publishedControl = provider?.() ?? null;
        },
      },
      readSessionAccountId: () => custodianAccountId,
      setGuardBrowserResourceOwner: () => {},
      shutdownSignal: new AbortController().signal,
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }),
    });

    let provisionCalls = 0;
    try {
      await publication.refreshBrowserRouteOwners();
      expect(publishedControl).not.toBeNull();
      const execute = createBrowserDaemonRuntimeActionExecutor({
        resolveControl: () => publishedControl,
        featureGate: { isEnabled: (id) => id !== 'browser.sidecar', refresh: async () => {} },
        provisionAutomationRuntime: async () => {
          provisionCalls += 1;
          return 'failed';
        },
      });

      const opened = await execute({
        actionId: 'browser.view.open',
        input: {
          kind: 'openView',
          commandId: 'open-ext-no-sidecar',
          browserSessionId: 'sess-ext-only',
          viewId: 'view-ext-only',
          platform: 'web',
          engineOverride: 'userBrowser',
          target: {
            kind: 'externalUrl',
            targetId: 'target-ext-only',
            url: 'https://example.test/ext-only',
          },
        },
        context: {
          ...createBrowserRuntimeActionContext({
            actorAccountId: custodianAccountId,
            custodianAccountId,
            sessionId: 'sess-ext-only',
          }),
          defaultSessionId: 'sess-ext-only',
        },
      });

      expect(provisionCalls).toBe(0);
      expect(opened).toMatchObject({
        status: 'dispatched',
        adapterKind: 'userBrowserExtension',
      });
    } finally {
      detachWriter();
      await publication.dispose();
      extensionBridge.dispose();
    }
  });

  it('delivers redacted captures through both subscribeCaptures and captureToTarget when bound, and fails honestly with capture_target_unavailable when unbound', async () => {
    const custodianAccountId = 'acct-capture-sink-custodian';
    const unboundCustodianContext = createBrowserRuntimeActionContext({
      actorAccountId: custodianAccountId,
      custodianAccountId,
      sessionId: 'sess-unbound',
    });
    const boundCustodianContext = createBrowserRuntimeActionContext({
      actorAccountId: custodianAccountId,
      custodianAccountId,
      sessionId: 'sess-bound',
    });

    // (a) Unbound: neither captureToTarget nor capture_submit may falsely report captured: true
    const unboundBridge = createExtensionCdpControlTransport({ custodianAccountId });
    const unboundHandler = createExtensionBridgeActionHandler({
      bridge: unboundBridge,
      custodianAccountId,
    });
    const unboundControlToken = 'unbound-capture-token';
    const unboundServer = await startDaemonControlServer({
      getChildren: () => [],
      machineId: 'machine-unbound-capture',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({ type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'unused' }),
      requestShutdown: () => {},
      onHappySessionWebhook: () => {},
      controlToken: unboundControlToken,
      extensionBridge: unboundBridge,
    });

    try {
      const unboundActionResult = await unboundHandler.execute(
        'browser.bridge.captureToTarget',
        {
          mode: 'tab',
          destination: 'active_session',
          sessionId: 'sess-unbound',
          url: 'https://app.example.com/page?token=secret',
          payload: { text: 'hello' },
        },
        unboundCustodianContext,
      );
      expect(unboundActionResult).toMatchObject({
        status: 'failed',
        errorCode: 'capture_target_unavailable',
      });

      const stream = await fetch(`http://127.0.0.1:${unboundServer.port}${EXTENSION_BRIDGE_EVENTS_PATH}`, {
        headers: { 'x-happier-daemon-token': unboundControlToken },
      });
      const unboundSubmitResponse = await fetch(
        `http://127.0.0.1:${unboundServer.port}${EXTENSION_BRIDGE_REPLY_PATH}`,
        {
          method: 'POST',
          headers: {
            'x-happier-daemon-token': unboundControlToken,
            'content-type': 'application/json',
            [EXTENSION_BRIDGE_CONNECTION_HEADER]: stream.headers.get(EXTENSION_BRIDGE_CONNECTION_HEADER)!,
          },
          body: JSON.stringify({
            kind: 'capture_submit',
            mode: 'tab',
            destination: 'active_session',
            sessionId: 'sess-unbound',
            url: 'https://app.example.com/page?token=secret',
            payload: { text: 'hello' },
          }),
        },
      );
      const unboundSubmitJson = (await unboundSubmitResponse.json()) as Record<string, unknown>;
      expect(unboundSubmitJson).toMatchObject({
        ok: false,
        captured: false,
        errorCode: 'capture_target_unavailable',
      });
    } finally {
      unboundHandler.dispose();
      unboundBridge.dispose();
      await unboundServer.stop();
    }

    // (b) Bound via routePublication: both subscribeCaptures (capture_submit) and captureToTarget deliver redacted payloads
    const home = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (url.pathname !== '/v2/sessions/sess-bound' || url.searchParams.get('projection') !== 'browser-policy') {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ sessionId: 'sess-bound' }));
    });
    home.listen(0, '127.0.0.1');
    await once(home, 'listening');
    const address = home.address();
    if (!address || typeof address === 'string') throw new Error('Home fixture did not bind TCP');
    const homeUrl = `http://127.0.0.1:${address.port}`;
    const boundBridge = createExtensionCdpControlTransport({ custodianAccountId });
    const deliveredCaptures: Array<ExtensionBridgeCapturePayload & Readonly<{ redacted: true }>> = [];

    const credentials = { token: 'fixture', encryption: null } as const;
    const features = FeaturesResponseSchema.parse({
      features: {
        browser: {
          enabled: true,
          viewTargets: { enabled: true },
          internal: { enabled: true },
          sidecar: { enabled: false },
          context: { enabled: true },
        },
      },
    });
    let publishedControl: BrowserDaemonControlRoutes | null = null;
    const publication = createBrowserRoutePublication({
      params: {
        machineId: 'machine-bound-capture',
        credentials,
        serverBaseUrl: homeUrl,
        processEnv: {},
        getApiMachineForSessions: () => null,
        daemonSessionMutationCustody: createDaemonSessionMutationCustody({ credentials }),
        extensionBridge: boundBridge,
        extensionBridgeCustodianAccountId: custodianAccountId,
        onExtensionBridgeCapture: (capture) => {
          deliveredCaptures.push(capture);
        },
      },
      runtimeActionRouteProviderTarget: {
        setBrowserDaemonControlRoutesProvider: (provider) => {
          publishedControl = provider?.() ?? null;
        },
      },
      readSessionAccountId: () => custodianAccountId,
      setGuardBrowserResourceOwner: () => {},
      shutdownSignal: new AbortController().signal,
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }),
    });
    const boundControlToken = 'bound-capture-token';
    const boundServer = await startDaemonControlServer({
      getChildren: () => [],
      machineId: 'machine-bound-capture',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({ type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'unused' }),
      requestShutdown: () => {},
      onHappySessionWebhook: () => {},
      controlToken: boundControlToken,
      extensionBridge: boundBridge,
    });

    try {
      await publication.refreshBrowserRouteOwners();
      expect(publishedControl).not.toBeNull();

      // 1. Extension capture_submit via POST /reply -> subscribeCaptures -> redacted sink
      const stream = await fetch(`http://127.0.0.1:${boundServer.port}${EXTENSION_BRIDGE_EVENTS_PATH}`, {
        headers: { 'x-happier-daemon-token': boundControlToken },
      });
      const submitRes = await fetch(
        `http://127.0.0.1:${boundServer.port}${EXTENSION_BRIDGE_REPLY_PATH}`,
        {
          method: 'POST',
          headers: {
            'x-happier-daemon-token': boundControlToken,
            'content-type': 'application/json',
            [EXTENSION_BRIDGE_CONNECTION_HEADER]: stream.headers.get(EXTENSION_BRIDGE_CONNECTION_HEADER)!,
          },
          body: JSON.stringify({
            kind: 'capture_submit',
            mode: 'element',
            destination: 'active_session',
            sessionId: 'sess-bound',
            url: 'https://app.example.com/profile?token=leak123#hash',
            title: 'Profile',
            payload: {
              text: 'Secret ssn-9999 in element',
              sensitiveValues: ['ssn-9999'],
              headers: { authorization: 'Bearer hidden-jwt' },
            },
          }),
        },
      );
      expect(await submitRes.json()).toMatchObject({ ok: true, captured: true });
      expect(deliveredCaptures).toHaveLength(1);
      expect(deliveredCaptures[0]?.url).toBe('https://app.example.com/profile');
      expect(JSON.stringify(deliveredCaptures[0]?.payload)).not.toContain('ssn-9999');
      expect(JSON.stringify(deliveredCaptures[0]?.payload)).not.toContain('hidden-jwt');

      // 2. browser.bridge.captureToTarget action -> redacted sink
      const execute = createBrowserDaemonRuntimeActionExecutor({
        resolveControl: () => publishedControl,
        featureGate: { isEnabled: (id) => id === 'browser.context', refresh: async () => {} },
      });
      const actionRes = await execute({
        actionId: 'browser.bridge.captureToTarget',
        input: {
          mode: 'console',
          destination: 'side_chat',
          sessionId: 'sess-bound',
          url: 'https://app.example.com/logs?apiKey=secret456',
          payload: {
            text: 'Error with api-secret-token',
            sensitiveValues: ['api-secret-token'],
          },
        },
        context: boundCustodianContext,
      });
      expect(actionRes).toEqual({
        status: 'captured',
        destination: 'side_chat',
        sessionId: 'sess-bound',
        redacted: true,
      });
      expect(deliveredCaptures).toHaveLength(2);
      expect(deliveredCaptures[1]?.url).toBe('https://app.example.com/logs');
      expect(JSON.stringify(deliveredCaptures[1]?.payload)).not.toContain('api-secret-token');
    } finally {
      await publication.dispose();
      boundBridge.dispose();
      await boundServer.stop();
      home.close();
      await once(home, 'close');
    }
  });

  it('reports the Session policy for authenticated local Status while preserving the bridge capability', async () => {
    const accountId = 'account-local-browser-status';
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: accountId });
    const detachWriter = bridge.attachBridgeWriter(() => undefined);
    const handler = createExtensionBridgeActionHandler({
      bridge,
      custodianAccountId: accountId,
      // The signed Home Session projection is the external boundary of the daemon owner.
      readSessionBrowserPolicy: async sessionId => sessionId === 'team-session'
        ? { sessionId, userBrowserExtension: 'capture_only' }
        : { sessionId },
    });
    const context = {
      authenticatedLocalRootCustody: {
        serverIdentityId: 'home-local-browser', accountId,
        machineId: 'machine-local-browser', installationId: 'install-local-browser',
      },
    };
    try {
      bridge.handleIncomingBridgeMessage({ kind: 'hello', browser: 'chromium', capabilities: { cdpAutomation: true } });
      await expect(handler.execute('browser.bridge.status', { browserSessionId: 'team-session' }, context))
        .resolves.toMatchObject({ status: 'connected', browserName: 'Chromium', supportsCdpAutomation: false });
      await expect(handler.execute('browser.bridge.status', { browserSessionId: 'personal-session' }, context))
        .resolves.toMatchObject({ status: 'connected', browserName: 'Chromium', supportsCdpAutomation: true });
      await expect(handler.execute('browser.bridge.status', {}, context))
        .resolves.toMatchObject({ status: 'connected', browserName: 'Chromium', supportsCdpAutomation: true });
    } finally {
      detachWriter();
      handler.dispose();
      bridge.dispose();
    }
  });

  it('enforces canonical feature gating and userBrowserExtension Team policy (allow | capture_only | deny) at admission while preserving status and detach', async () => {
    const custodianAccountId = 'acct-custodian-policy';
    const custodianContext = createBrowserRuntimeActionContext({
      actorAccountId: custodianAccountId,
      custodianAccountId,
      sessionId: 'sess-policy',
      userBrowserExtension: 'allow',
    });
    const bridge = createExtensionCdpControlTransport({ custodianAccountId });
    const acceptedCaptures: Array<ExtensionBridgeCapturePayload & Readonly<{ redacted: true }>> = [];

    let automationEnabled = false;
    const featureGate = { isEnabled: (id: string) => id !== 'browser.automation' || automationEnabled, refresh: async () => {} };
    const handler = createExtensionBridgeActionHandler({
      bridge,
      custodianAccountId,
      featureGate,
      homeDir: join(tmpdir(), 'happier-browser-policy-test-no-native-host'),
      onCaptureAccepted: (capture) => {
        acceptedCaptures.push(capture);
      },
    });

    try {
      // 1. Disabled browser.automation feature refuses attachTab before bridge dispatch, while status & detachAll stay available.
      const execute = createBrowserDaemonRuntimeActionExecutor({ bridge: handler, featureGate });
      expect(
        await execute({
          actionId: 'browser.bridge.attachTab',
          input: { browserSessionId: 'sess-policy', tabId: 42 },
          context: custodianContext,
        }),
      ).toMatchObject({
        ok: false,
        errorCode: 'runtime_action_disabled',
      });
      expect(
        await execute({
          actionId: 'browser.bridge.status',
          input: {},
          context: custodianContext,
        }),
      ).toEqual({
        status: 'not_installed',
        attachedTabCount: 0,
        supportsCdpAutomation: false,
      });

      // 2. Team policy = capture_only refuses attachTab with permission_denied, permits captureToTarget, preserves status.
      automationEnabled = true;
      custodianContext.authorization.userBrowserExtension = 'capture_only';
      expect(
        await execute({
          actionId: 'browser.bridge.attachTab',
          input: { browserSessionId: 'sess-policy', tabId: 42 },
          context: custodianContext,
        }),
      ).toMatchObject({
        status: 'failed',
        errorCode: 'permission_denied',
      });
      expect(
        await execute({
          actionId: 'browser.bridge.captureToTarget',
          input: {
            mode: 'tab',
            destination: 'active_session',
            sessionId: 'sess-policy',
            payload: { text: 'Allowed in capture_only' },
          },
          context: custodianContext,
        }),
      ).toEqual({
        status: 'captured',
        destination: 'active_session',
        sessionId: 'sess-policy',
        redacted: true,
      });
      expect(acceptedCaptures).toHaveLength(1);

      // 3. Team policy = deny refuses both attachTab and captureToTarget, reports policy_disabled on status, and preserves detachAll.
      custodianContext.authorization.userBrowserExtension = 'deny';
      expect(
        await execute({
          actionId: 'browser.bridge.attachTab',
          input: { browserSessionId: 'sess-policy', tabId: 42 },
          context: custodianContext,
        }),
      ).toMatchObject({
        status: 'failed',
        errorCode: 'permission_denied',
      });
      expect(
        await execute({
          actionId: 'browser.bridge.captureToTarget',
          input: {
            mode: 'tab',
            destination: 'active_session',
            sessionId: 'sess-policy',
            payload: { text: 'Blocked in deny' },
          },
          context: custodianContext,
        }),
      ).toMatchObject({
        status: 'failed',
        errorCode: 'permission_denied',
      });
      expect(acceptedCaptures).toHaveLength(1);
      expect(
        await execute({
          actionId: 'browser.bridge.status',
          input: {},
          context: custodianContext,
        }),
      ).toEqual({
        status: 'policy_disabled',
        attachedTabCount: 0,
        supportsCdpAutomation: false,
      });
      // detachAll attempts bridge.detachAll (not refused by policy_denied — returns adapter_unavailable when disconnected)
      expect(
        await execute({
          actionId: 'browser.bridge.detachAll',
          input: {},
          context: custodianContext,
        }),
      ).toMatchObject({
        status: 'failed',
        errorCode: 'adapter_unavailable',
      });
    } finally {
      handler.dispose();
      bridge.dispose();
    }
  });

  it('connects a Machine that was never set up to the extension as shipped, then installs an explicit origin', async () => {
    const tempHome = await mkdtemp(join(tmpdir(), 'happier-bridge-fresh-install-'));
    tempDirs.push(tempHome);

    const processEnv = { HAPPIER_HOME_DIR: join(tempHome, '.happier') };
    const installed = resolveInstalledFirstPartyComponentPaths({
      componentId: 'happier-cli',
      channel: resolveManagedCliReleaseChannelSync({ processEnv }).ringId,
      processEnv,
    });
    const custodianAccountId = 'acct-custodian-fresh-install';
    const bridge = createExtensionCdpControlTransport({ custodianAccountId });
    const handler = createExtensionBridgeActionHandler({
      bridge,
      custodianAccountId,
      homeDir: tempHome,
      platform: 'linux',
      processEnv,
    });

    try {
      const context = createBrowserRuntimeActionContext({
        actorAccountId: custodianAccountId,
        custodianAccountId,
        sessionId: 'sess-fresh-install',
        machineId: 'machine-fresh-install',
        installationId: 'install-fresh-install',
        accessLevel: 'admin',
        canApprovePermissions: true,
      });
      // The App's Connect names only the Machine. What Chrome calls the extension follows from its own manifest.
      const shipped = JSON.parse(await readFile(new URL('../../../../../browser-extension/manifest.json', import.meta.url), 'utf8')) as { key: string };
      const shippedId = extensionIdFromPublicKey(Buffer.from(shipped.key, 'base64'));
      const chromePath = resolveNativeHostManifestTargets({ platform: 'linux', homeDir: tempHome, browsers: ['chrome'] })[0]!.manifestPath;
      expect(await handler.execute('browser.bridge.installHost', {}, context)).toMatchObject({
        status: 'unavailable', code: 'install_failed',
      });
      await expect(readFile(chromePath)).rejects.toMatchObject({ code: 'ENOENT' });

      await mkdir(dirname(installed.binaryPath), { recursive: true });
      await writeFile(installed.binaryPath, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
      const connected = await handler.execute('browser.bridge.installHost', {}, context) as { status: string; writtenPaths: string[] };
      expect(connected.status).toBe('installed');
      expect(connected.writtenPaths).toContain(chromePath);
      expect(JSON.parse(await readFile(chromePath, 'utf8'))).toMatchObject({ allowed_origins: [`chrome-extension://${shippedId}/`] });

      const chromiumId = 'abcdefghijklmnopabcdefghijklmnop';
      const result = await handler.execute('browser.bridge.installHost', {
        browsers: ['chrome', 'firefox'], extensionIds: [chromiumId],
      }, context);
      expect(result).toMatchObject({
        status: 'installed',
        writtenPaths: [
          expect.stringContaining('dev.happier.browser.json'),
          expect.stringContaining('dev.happier.browser.json'),
        ],
      });
      const writtenPaths = (result as { writtenPaths: string[] }).writtenPaths;
      const chromeManifest = JSON.parse(await readFile(writtenPaths[0]!, 'utf8')) as {
        path: string;
        allowed_origins: string[];
      };
      const firefoxManifest = JSON.parse(await readFile(writtenPaths[1]!, 'utf8')) as {
        path: string;
        allowed_extensions: string[];
      };
      expect(chromeManifest.allowed_origins).toEqual([`chrome-extension://${chromiumId}/`]);
      expect(firefoxManifest.allowed_extensions).toEqual(['browser-bridge@happier.dev']);
      const wrapperContent = await readFile(chromeManifest.path, 'utf8');
      expect(wrapperContent).not.toMatch(/\/node['"\s]/);
      expect(wrapperContent).toContain('browser native-host');
      if (process.platform !== 'win32') {
        expect(execFileSync(chromeManifest.path, ['from-browser'], { encoding: 'utf8' }).trim().split('\n')).toEqual([
          'browser', 'native-host', 'from-browser',
        ]);
      }
    } finally {
      handler.dispose();
      bridge.dispose();
    }
  });
});
