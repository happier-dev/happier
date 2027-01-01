import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { PassThrough } from 'node:stream';
import fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDaemonControlAuthGuard } from '../../controlAuth';
import { createBrowserDaemonControlBroker } from '../control/broker';
import { CdpPolicyViolationError } from './cdpPolicy';
import { createMockChrome } from './extension.testkit';
import { createExtensionBridgeActionHandler } from './extensionBridgeActionHandler';
import { createExtensionBridgeControlAdapter } from './extensionBridgeBrokerAdapter';
import {
  checkExtensionBridgeCustodyAccess,
  createExtensionCdpControlTransport,
  ExtensionBridgeTransportError,
  registerExtensionBridgeControlRoutes,
} from './extensionCdpControlTransport';
import {
  connectNativeMessagingHostToDaemon,
  createNativeMessageFrameDecoder,
  encodeNativeMessageFrame,
  EXTENSION_BRIDGE_CONNECTION_HEADER,
} from './nativeHost';

describe('extensionBridge composed transport + controlServer auth + custody', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  async function startControlServer(configure?: (app: FastifyInstance) => void, controlToken = 'secret-daemon-token-123') {
    const app = fastify({ logger: false });
    configure?.(app);
    const bridge = createExtensionCdpControlTransport({
      custodianAccountId: 'acct-alice',
      readMachineLabel: () => 'Studio Mac',
    });
    registerExtensionBridgeControlRoutes(app, {
      requireAuth: createDaemonControlAuthGuard(controlToken),
      bridge,
    });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const port = Number(new URL(address).port);
    cleanups.push(async () => {
      bridge.dispose();
      await app.close();
    });
    return { app, port, controlToken, bridge };
  }

  async function connectBrowser({ port, controlToken }: Readonly<{ port: number; controlToken: string }>) {
    const baseUrl = `http://127.0.0.1:${port}/browser/extension-bridge`;
    const response = await fetch(`${baseUrl}/events`, { headers: { 'x-happier-daemon-token': controlToken } });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    cleanups.push(() => reader.cancel());
    let buffered = '';
    /** The next frame of this kind of work, past those the daemon sends on its own when it admits a tab. */
    async function readCommand(method: string): Promise<Record<string, unknown>> {
      for (;;) {
        const end = buffered.indexOf('\n');
        if (end < 0) {
          const { value, done } = await reader.read();
          if (done) throw new Error(`The stream ended before ${method}`);
          buffered += new TextDecoder().decode(value);
          continue;
        }
        const frame = JSON.parse(buffered.slice(0, end)) as Record<string, unknown>;
        buffered = buffered.slice(end + 1);
        if (frame.kind === method || frame.method === method || (method === 'retired' && frame.kind === 'bridge_error')) return frame;
      }
    }
    return {
      reader,
      readCommand,
      async readToEnd() { while (!(await reader.read()).done); },
      async post(body: Record<string, unknown>) {
        return await fetch(`${baseUrl}/reply`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-happier-daemon-token': controlToken,
            [EXTENSION_BRIDGE_CONNECTION_HEADER]: response.headers.get(EXTENSION_BRIDGE_CONNECTION_HEADER) ?? '',
          },
          body: JSON.stringify(body),
        });
      },
    };
  }

  it.each([undefined, false, 'true'])('BR1 capability admission excludes inventory and lifecycle without positive hello (%s)', async (cdpAutomation) => {
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: 'acct-alice' });
    const broker = createBrowserDaemonControlBroker();
    const adapter = createExtensionBridgeControlAdapter({ bridge, custodianAccountId: 'acct-alice' });
    const frames: Array<Record<string, unknown>> = [];
    cleanups.push(() => bridge.dispose(), () => adapter.dispose(), broker.registerAdapter(adapter));
    cleanups.push(bridge.attachBridgeWriter(frame => { frames.push(frame); }));
    const view = { browserSessionId: 'capture-session', viewId: 'capture-view' };
    const tab = { targetId: 'tab-7', sessionId: 'ext-tab-7', ...view };
    const group = { browserSessionId: view.browserSessionId, groupId: 7, title: 'Capture Session', tabCount: 1 };
    const scope = { requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' } };
    bridge.handleIncomingBridgeMessage({ kind: 'hello', browser: 'firefox',
      ...(cdpAutomation === undefined ? {} : { capabilities: { cdpAutomation } }), attachedTabs: [tab], tabGroups: [group] });
    expect(bridge.isConnected()).toBe(true);
    expect(bridge.readTabGroups()).toEqual([]);
    bridge.handleIncomingBridgeMessage({ kind: 'tab_groups', groups: [group] });
    expect(bridge.readTabGroups()).toEqual([]);
    expect(broker.ownsView(view)).toBe(false);
    bridge.handleIncomingBridgeMessage({ kind: 'tab_lifecycle', event: 'attached', ...tab });
    expect(broker.ownsView(view)).toBe(false);
    await expect(broker.dispatchCommand({ ...view, kind: 'navigate', commandId: 'capture-nav',
      url: 'https://example.test/' }, scope)).resolves.toMatchObject({ status: 'failed', error: { code: 'view_not_found' } });
    expect(frames).toEqual([]);
    // A positive hello admits a view; a later capture-only hello withdraws that inventory.
    bridge.handleIncomingBridgeMessage({ kind: 'hello', capabilities: { cdpAutomation: true }, attachedTabs: [tab], tabGroups: [group] });
    expect(broker.ownsView(view)).toBe(true);
    expect(bridge.readTabGroups()).toEqual([group]);
    const updatedGroup = { ...group, title: 'Updated Session' };
    bridge.handleIncomingBridgeMessage({ kind: 'tab_groups', groups: [updatedGroup] });
    expect(bridge.readTabGroups()).toEqual([updatedGroup]);
    bridge.handleIncomingBridgeMessage({ kind: 'hello', capabilities: { cdpAutomation: false } });
    expect(broker.ownsView(view)).toBe(false);
    expect(bridge.readTabGroups()).toEqual([]);
    // Only the positive hello reached the tab: admitting it asks Chrome for its page events and address.
    expect(frames).toMatchObject([{ kind: 'cdp_command', method: 'Page.enable' }, { kind: 'cdp_command', method: 'Page.getFrameTree' }]);
  });

  it('rejects unauthenticated or wrong-token bridge connections with 401', async () => {
    const { port } = await startControlServer(undefined, 'correct-token');

    const resNoHeader = await fetch(`http://127.0.0.1:${port}/browser/extension-bridge/events`);
    expect(resNoHeader.status).toBe(401);

    const resWrong = await fetch(`http://127.0.0.1:${port}/browser/extension-bridge/reply`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-happier-daemon-token': 'wrong-token',
      },
      body: JSON.stringify({ kind: 'hello' }),
    });
    expect(resWrong.status).toBe(401);
  });

  it('retires the previous native stream and isolates replies and lifecycle when browsers reuse tab IDs', async () => {
    const server = await startControlServer();
    const { bridge } = server;
    const broker = createBrowserDaemonControlBroker();
    const adapter = createExtensionBridgeControlAdapter({ bridge, custodianAccountId: 'acct-alice' });
    cleanups.push(() => adapter.dispose(), broker.registerAdapter(adapter));
    const scope = { requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' } };
    const firstView = { browserSessionId: 'browser-first', viewId: 'view-first' };
    const secondView = { browserSessionId: 'browser-second', viewId: 'view-second' };
    const tab = { targetId: 'tab-7', sessionId: 'ext-tab-7' };
    const navigate = (view: typeof firstView) => broker.dispatchCommand({
      ...view, kind: 'navigate', commandId: `navigate-${view.viewId}`, url: 'https://example.test/',
    }, scope);
    const first = await connectBrowser(server);
    expect((await first.post({ kind: 'hello', capabilities: { cdpAutomation: true }, attachedTabs: [{ ...tab, ...firstView }] })).status).toBe(200);
    expect(broker.ownsView(firstView)).toBe(true);
    expect(broker.listViews(firstView.browserSessionId, scope)).toMatchObject([{
      ...firstView, events: [{ kind: 'viewOpened', target: { kind: 'streamedBrowser', daemonView: firstView } }, { kind: 'navigationStateChanged' }],
    }]);
    expect(broker.listViews(firstView.browserSessionId, scope)[0].events[0]).not.toHaveProperty('currentUrl');
    const firstHandle = adapter.contextCapture.resolvePageHandle(firstView)!;
    const pending = navigate(firstView);
    await first.readCommand('Page.navigate');

    const second = await connectBrowser(server);
    expect((await second.post({ kind: 'hello', capabilities: { cdpAutomation: true }, attachedTabs: [{ ...tab, ...secondView, url: 'https://example.test/' }] })).status).toBe(200);
    expect(broker.ownsView(firstView)).toBe(false);
    await expect(pending).resolves.toMatchObject({ status: 'failed', error: { code: 'adapter_unavailable' } });
    expect(await first.readCommand('retired')).toMatchObject({ kind: 'bridge_error', code: 'browser_replaced' });
    await first.readToEnd();
    expect(broker.ownsView(secondView)).toBe(true);
    expect(broker.listViews(secondView.browserSessionId, scope)).toMatchObject([{
      ...secondView, events: [{ kind: 'viewOpened', target: { kind: 'externalUrl' }, currentUrl: 'https://example.test/' },
        { kind: 'navigationStateChanged', currentUrl: 'https://example.test/' }],
    }]);
    await expect(navigate(firstView)).resolves.toMatchObject({ status: 'failed', error: { code: 'view_not_found' } });
    await expect(adapter.contextCapture.transport.dispatchPageCommand({
      ...scope, ...firstHandle, method: 'Page.reload',
    })).rejects.toMatchObject({ code: 'adapter_unavailable' });

    const command = navigate(secondView);
    const frame = await second.readCommand('Page.navigate');
    expect(frame).toMatchObject({ kind: 'cdp_command', method: 'Page.navigate', ...tab });
    expect((await first.post({ kind: 'hello', capabilities: { cdpAutomation: true }, attachedTabs: [{ ...tab, ...firstView }] })).status).toBe(409);
    expect((await first.post({ kind: 'tab_lifecycle', event: 'detached', ...tab, reason: 'user_revoked' })).status).toBe(409);
    expect((await first.post({ kind: 'bridge_reply', requestId: frame.requestId, ok: false, errorCode: 'user_revoked' })).status).toBe(409);
    expect(broker.ownsView(firstView)).toBe(false);
    expect(broker.ownsView(secondView)).toBe(true);
    expect((await second.post({ kind: 'bridge_reply', requestId: frame.requestId, ok: true, result: {} })).status).toBe(200);
    await expect(command).resolves.toMatchObject({ status: 'dispatched' });
  });

  it('only acknowledges a replacement browser once its hello has taken over', async () => {
    const helloReceived = Promise.withResolvers<void>();
    const allowHello = Promise.withResolvers<void>();
    const server = await startControlServer(app => app.addHook('preHandler', async request => {
      const body = request.body as { kind?: string; replacement?: boolean } | null;
      if (body?.kind === 'hello' && body.replacement) {
        helloReceived.resolve();
        await allowHello.promise;
      }
    }));
    const first = await connectBrowser(server);
    await first.post({ kind: 'hello', browser: 'chromium', capabilities: { cdpAutomation: true } });
    const handedOff: number[] = [];
    cleanups.push(server.bridge.setTabHandoff(async ({ tabId }) => {
      handedOff.push(tabId);
      return { ok: true };
    }));
    cleanups.push(server.bridge.subscribeCaptures(() => {}));

    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const frames: unknown[] = [];
    const captureAck = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<void>();
    const handoffAck = Promise.withResolvers<unknown>();
    const decoder = createNativeMessageFrameDecoder(message => {
      frames.push(message);
      const frame = message as { kind?: string };
      if (frame.kind === 'capture_ack') captureAck.resolve();
      if (frame.kind === 'bridge_ready') ready.resolve();
      if (frame.kind === 'tab_handoff_ack') handoffAck.resolve(message);
    });
    stdout.on('data', chunk => decoder.push(chunk));
    const host = await connectNativeMessagingHostToDaemon({ ...server, daemonPort: server.port, stdin, stdout });
    cleanups.push(() => host.close());
    const send = (frame: unknown) => stdin.write(encodeNativeMessageFrame(frame));
    send({ kind: 'hello', replacement: true, browser: 'chromium', capabilities: { cdpAutomation: true } });
    try {
      await helloReceived.promise;
      send({ kind: 'capture_submit', requestId: 'side-channel', mode: 'tab', destination: 'active_session', payload: {} });
      await captureAck.promise;
      const stillWorking = await first.post({ kind: 'tab_handoff', tabId: 7 });
      expect(await stillWorking.json()).toMatchObject({ ok: true, handedOff: true });
      expect(frames).toMatchObject([{ kind: 'capture_ack', requestId: 'side-channel' }]);
    } finally { allowHello.resolve(); }

    await ready.promise;
    send({ kind: 'tab_handoff', requestId: 'handoff', tabId: 8 });
    await expect(handoffAck.promise).resolves.toMatchObject({ kind: 'tab_handoff_ack', requestId: 'handoff', ok: true });
    expect(handedOff).toEqual([7, 8]);
    expect(await first.readCommand('retired')).toMatchObject({ code: 'browser_replaced' });
    expect((await first.post({ kind: 'tab_handoff', tabId: 9 })).status).toBe(409);
  });

  it('keeps an HTTP refusal distinct from a policy refusal at the native port', async () => {
    const statuses: Record<string, number> = {};
    const server = await startControlServer(app => app.addHook('onSend', async (request, reply) => {
      const body = request.body as { kind?: string; requestId?: string } | null;
      if (body?.kind === 'drag_in_authorize' && body.requestId) statuses[body.requestId] = reply.statusCode;
    }));
    cleanups.push(server.bridge.setDragInAuthorizer(async sessionId => {
      if (sessionId === 'unreadable') throw new Error('Home unavailable');
      return { allowed: false, policy: 'deny' };
    }));
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const acknowledgements: unknown[] = [];
    const ready = Promise.withResolvers<void>();
    const done = Promise.withResolvers<void>();
    const decoder = createNativeMessageFrameDecoder(message => {
      const { kind } = message as { kind?: string };
      if (kind === 'bridge_ready') ready.resolve();
      if (kind !== 'drag_in_ack') return;
      acknowledgements.push(message);
      if (acknowledgements.length === 2) done.resolve();
    });
    stdout.on('data', chunk => decoder.push(chunk));
    const host = await connectNativeMessagingHostToDaemon({ ...server, daemonPort: server.port, stdin, stdout });
    cleanups.push(() => host.close());
    stdin.write(encodeNativeMessageFrame({ kind: 'hello', browser: 'chromium', capabilities: { cdpAutomation: true } }));
    await ready.promise;
    for (const tabId of [7, 8]) {
      stdin.write(encodeNativeMessageFrame({ kind: 'drag_in_authorize', browserSessionId: tabId === 8 ? 'unreadable' : 'session', requestId: String(tabId), tabId }));
    }
    await done.promise;
    expect(statuses).toEqual({ 7: 200, 8: 503 });
    expect(acknowledgements).toEqual([
      { kind: 'drag_in_ack', requestId: '7', allowed: false, policy: 'deny' },
      { kind: 'drag_in_ack', requestId: '8' },
    ]);
  });

  it.each([
    { action: 'browser.bridge.attachTab', command: 'attach_tab', input: { tabId: 7, browserSessionId: 'session' } },
    { action: 'browser.bridge.detachAll', command: 'detach_all', input: {} },
  ] as const)('reports a refusal and a pre-aborted request for $action', async ({ action, command, input }) => {
    const server = await startControlServer();
    const browser = await connectBrowser(server);
    expect((await browser.post({ kind: 'hello', browser: 'chromium', capabilities: { cdpAutomation: true } })).status).toBe(200);
    const actions = createExtensionBridgeActionHandler({
      bridge: server.bridge, custodianAccountId: 'acct-alice', featureGate: { isEnabled: () => true },
    });
    cleanups.push(() => actions.dispose());
    const scope = { authenticatedLocalRootCustody: {
      accountId: 'acct-alice', machineId: 'machine', installationId: 'install', serverIdentityId: 'server',
    } };

    const refused = actions.execute(action, input, scope);
    const { requestId } = await browser.readCommand(command);
    expect((await browser.post({
      kind: 'bridge_reply', requestId, ok: false, error: 'The extension refused this command.',
    })).status).toBe(200);
    const aborted = await actions.execute(action, input, { ...scope, signal: AbortSignal.abort() });

    expect({ refused: await refused, aborted }).toMatchObject({
      refused: { ok: false, errorCode: 'bridge_command_failed', error: 'The extension refused this command.' },
      aborted: { ok: false, errorCode: 'request_aborted' },
    });
  });

  it.each(['attachTab', 'detachAll'])('returns the active Firefox reply for %s and stays connected', async (command) => {
    const server = await startControlServer();
    const actions = createExtensionBridgeActionHandler({
      bridge: server.bridge, custodianAccountId: 'acct-alice', featureGate: { isEnabled: () => true },
    });
    cleanups.push(() => actions.dispose());
    const mock = createMockChrome();
    const { debugger: _debugger, tabGroups: _tabGroups, ...firefox } = mock.chrome;
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(firefox);
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const ready = Promise.withResolvers<void>();
    const decoder = createNativeMessageFrameDecoder(message => {
      mock.emitNativeMessage(message);
      if ((message as { kind?: string }).kind === 'bridge_ready') ready.resolve();
    });
    stdout.on('data', chunk => decoder.push(chunk));
    const host = await connectNativeMessagingHostToDaemon({ ...server, daemonPort: server.port, stdin, stdout });
    cleanups.push(() => host.close(), () => controller.disconnect());
    mock.nativePort.postMessage.mockImplementation(message => { stdin.write(encodeNativeMessageFrame(message)); });
    mock.nativePort.disconnect.mockImplementation(() => { stdin.end(); });
    await controller.init();
    cleanups.push(mock.openPopup(() => {}));
    await ready.promise;

    const scope = { authenticatedLocalRootCustody: {
      accountId: 'acct-alice', machineId: 'machine', installationId: 'install', serverIdentityId: 'server',
    } };
    if (command === 'attachTab') {
      expect(await actions.execute('browser.bridge.attachTab', { tabId: 7, browserSessionId: 'session' }, scope))
        .toMatchObject({ status: 'failed', errorCode: 'adapter_unavailable', message: expect.stringContaining('Chromium-based browser') });
    } else {
      expect(await actions.execute('browser.bridge.detachAll', {}, scope)).toMatchObject({ status: 'detached', detachedCount: 0 });
    }
    expect(await actions.execute('browser.bridge.status', {}, scope))
      .toMatchObject({ status: 'connected', browserName: 'Firefox', supportsCdpAutomation: false });
    expect(mock.nativePort.disconnect).not.toHaveBeenCalled();
  });

  it('publishes Firefox readiness when its greeting arrives after Chromium leaves', async () => {
    const bridge = createExtensionCdpControlTransport();
    const changes: boolean[] = [];
    cleanups.push(() => bridge.dispose(), bridge.subscribeConnection(event => {
      if ('connected' in event) changes.push(event.connected);
    }));
    const chromium = bridge.attachBridgeWriter(() => {}, { id: 'chromium', close: () => {} });
    bridge.handleIncomingBridgeMessage({ kind: 'hello', browser: 'chromium', capabilities: { cdpAutomation: true } }, 'chromium');
    const frames: unknown[] = [];
    cleanups.push(bridge.attachBridgeWriter(frame => frames.push(frame), { id: 'firefox', close: () => {} }));
    chromium();
    bridge.handleIncomingBridgeMessage({ kind: 'hello', browser: 'firefox', capabilities: { cdpAutomation: false } }, 'firefox');

    expect(frames).toContainEqual(expect.objectContaining({ kind: 'bridge_ready' }));
    expect(changes).toEqual([true, false, true]);
    expect(bridge.readBrowserName()).toBe('Firefox');
    expect(bridge.supportsCdpAutomation()).toBe(false);
  });

  it.each([false, true])('takes a Firefox capture alongside Chromium (Firefox connected first: %s)', async (firefoxFirst) => {
    const server = await startControlServer();
    const { bridge } = server;
    const broker = createBrowserDaemonControlBroker();
    const adapter = createExtensionBridgeControlAdapter({ bridge, custodianAccountId: 'acct-alice' });
    const captures: unknown[] = [];
    cleanups.push(() => adapter.dispose(), broker.registerAdapter(adapter),
      bridge.subscribeCaptures(async capture => { captures.push(capture); }));
    const scope = { requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' } };
    const view = { browserSessionId: 'agent-session', viewId: 'agent-view' };
    const tab = { targetId: 'tab-7', sessionId: 'ext-tab-7', ...view };
    const firstFirefox = firefoxFirst ? await connectBrowser(server) : undefined;
    if (firstFirefox) {
      expect((await firstFirefox.post({ kind: 'hello', browser: 'firefox', capabilities: { cdpAutomation: false } })).status).toBe(200);
    }
    const chromium = await connectBrowser(server);
    await chromium.post({ kind: 'hello', browser: 'chromium', capabilities: { cdpAutomation: true }, attachedTabs: [tab] });
    const command = broker.dispatchCommand({ ...view, kind: 'navigate', commandId: 'nav', url: 'https://example.test/' }, scope);
    const frame = await chromium.readCommand('Page.navigate');

    // The person opens the Firefox toolbar menu twice while the Agent's command is still running.
    for (const [index, url] of ['https://first.test/', 'https://second.test/'].entries()) {
      const firefox = (index === 0 ? firstFirefox : undefined) ?? await connectBrowser(server);
      if (firefox !== firstFirefox) {
        expect((await firefox.post({ kind: 'hello', browser: 'firefox', capabilities: { cdpAutomation: false } })).status).toBe(200);
      }
      const sent = await firefox.post({ kind: 'capture_submit', mode: 'tab', destination: 'active_session', url, payload: {} });
      expect(await sent.json()).toMatchObject({ captured: true });
      // It can only send: it neither speaks for the Agent's tab nor answers for it.
      expect((await firefox.post({ kind: 'tab_lifecycle', event: 'detached', ...tab, reason: 'user_revoked' })).status).toBe(409);
      expect((await firefox.post({ kind: 'bridge_reply', requestId: frame.requestId, ok: false, errorCode: 'user_revoked' })).status).toBe(409);
      await firefox.reader.cancel();
    }

    const firefox = await connectBrowser(server);
    expect((await firefox.post({ kind: 'hello', browser: 'firefox', capabilities: { cdpAutomation: false } })).status).toBe(200);
    expect(captures).toMatchObject([{ url: 'https://first.test/' }, { url: 'https://second.test/' }]);
    expect(bridge.readBrowserName()).toBe('Chromium');
    expect(broker.ownsView(view)).toBe(true);
    expect((await chromium.post({ kind: 'bridge_reply', requestId: frame.requestId, ok: true, result: {} })).status).toBe(200);
    await expect(command).resolves.toMatchObject({ status: 'dispatched' });

    await chromium.reader.cancel();
    await vi.waitFor(() => expect(bridge.readBrowserName()).toBe('Firefox'));
    expect(bridge.isConnected()).toBe(true);
    expect(bridge.supportsCdpAutomation()).toBe(false);
    expect(bridge.readAttachedTabCount()).toBe(0);
    const sent = await firefox.post({ kind: 'capture_submit', mode: 'tab', url: 'https://remaining.test/', payload: {} });
    expect(await sent.json()).toMatchObject({ captured: true });
    expect(captures.at(-1)).toMatchObject({ url: 'https://remaining.test/' });
    await firefox.reader.cancel();
    await vi.waitFor(() => expect(bridge.isConnected()).toBe(false));
  });

  it('connects native host over authenticated controlServer, runs openPage/attachTab/CDP, blocks forbidden methods, and settles on user_revoked', async () => {
    const { port, controlToken, bridge } = await startControlServer();

    const stdin = new PassThrough();
    const stdout = new PassThrough();

    // Simulate Chrome extension on the other end of stdio
    const receivedFromDaemon: Array<Record<string, unknown>> = [];
    const screenshotsDispatched = Promise.withResolvers<unknown>();
    const policyEntered = Promise.withResolvers<void>();
    const releasePolicy = Promise.withResolvers<void>();
    cleanups.push(bridge.setDragInAuthorizer(async () => {
      policyEntered.resolve();
      await releasePolicy.promise;
      return { allowed: false, policy: 'deny' };
    }));
    let screenshotCount = 0;
    const extDecoder = createNativeMessageFrameDecoder((msg) => {
      const record = msg as Record<string, unknown>;
      receivedFromDaemon.push(record);

      if (record.kind === 'open_tab') {
        stdin.write(
          encodeNativeMessageFrame({
            kind: 'bridge_reply',
            requestId: record.requestId,
            ok: true,
            result: { targetId: 'tab-101', sessionId: 'ext-tab-101', mine: true },
          }),
        );
      } else if (record.kind === 'attach_tab') {
        stdin.write(
          encodeNativeMessageFrame({
            kind: 'bridge_reply',
            requestId: record.requestId,
            ok: true,
            result: { targetId: `tab-${record.tabId}`, sessionId: `ext-tab-${record.tabId}`, mine: false },
          }),
        );
      } else if (record.kind === 'cdp_command' && record.method === 'Runtime.evaluate') {
        stdin.write(
          encodeNativeMessageFrame({
            kind: 'bridge_reply',
            requestId: record.requestId,
            ok: true,
            result: { result: { type: 'number', value: 42 } },
          }),
        );
      } else if (record.kind === 'cdp_command' && record.method === 'Page.captureScreenshot') {
        // Leave the commands in flight until the test sends a single Cancel event.
        if (++screenshotCount === 2) screenshotsDispatched.resolve(record.targetId);
      } else if (record.kind === 'close_tab') {
        stdin.write(
          encodeNativeMessageFrame({
            kind: 'bridge_reply',
            requestId: record.requestId,
            ok: true,
            result: { closed: record.targetId === 'tab-101' },
          }),
        );
      }
    });
    stdout.on('data', (chunk: Buffer) => extDecoder.push(chunk));

    const hostSession = await connectNativeMessagingHostToDaemon({
      daemonPort: port,
      controlToken,
      stdin,
      stdout,
    });
    cleanups.push(() => hostSession.close());

    // Extension sends hello
    stdin.write(
      encodeNativeMessageFrame({
        kind: 'hello',
        browser: 'chromium',
        extensionVersion: '0.1.0',
        capabilities: { cdpAutomation: true },
      }),
    );

    // Wait briefly for connected status
    await vi.waitFor(() => expect(bridge.isConnected()).toBe(true));
    await vi.waitFor(() => expect(receivedFromDaemon).toContainEqual({ kind: 'bridge_ready', machineLabel: 'Studio Mac' }));

    // 1. Open sandbox tab (mine = true)
    const handle = await bridge.openPage({
      url: 'https://example.com',
      focus: false,
      requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' },
    });
    expect(handle).toEqual({ targetId: expect.stringMatching(/:tab-101$/), sessionId: 'ext-tab-101' });

    // 2. Dispatch allowed CDP command
    const evalResult = await bridge.dispatchPageCommand({
      targetId: handle.targetId,
      sessionId: handle.sessionId,
      method: 'Runtime.evaluate',
      params: { expression: '21 * 2' },
      requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' },
    });
    expect(evalResult).toEqual({ result: { type: 'number', value: 42 } });

    // 3. Block forbidden CDP methods & URL schemes BEFORE hitting wire
    const countBeforeBlocked = receivedFromDaemon.length;
    await expect(
      bridge.dispatchBrowserCommand({
        method: 'Browser.close',
        requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' },
      }),
    ).rejects.toMatchObject({ code: 'cdp_method_blocked' });

    await expect(
      bridge.dispatchPageCommand({
        targetId: handle.targetId,
        method: 'Network.getAllCookies',
        requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' },
      }),
    ).rejects.toBeInstanceOf(CdpPolicyViolationError);

    await expect(
      bridge.openPage({
        url: 'file:///etc/passwd',
        focus: false,
        requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' },
      }),
    ).rejects.toMatchObject({ code: 'url_scheme_blocked' });
    expect(receivedFromDaemon.length).toBe(countBeforeBlocked);

    // 4. attachTab moves existing user tab with mine = false
    const attached = await bridge.attachTab({
      tabId: 55,
      sessionLabel: 'auth-fix',
      requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' },
    });
    expect(attached).toEqual({ targetId: expect.stringMatching(/:tab-55$/), sessionId: 'ext-tab-55', mine: false });

    // One browser detach settles both outstanding commands for the revoked tab.
    const pending = [1, 2].map(() => expect(bridge.dispatchPageCommand({
      targetId: attached.targetId,
      sessionId: 'ext-tab-55',
      method: 'Page.captureScreenshot',
      requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' },
    })).rejects.toSatisfy(
      (err: unknown) => err instanceof ExtensionBridgeTransportError && err.code === 'user_revoked',
    ));
    const targetId = await screenshotsDispatched.promise;
    const cancellations = Promise.all(pending);
    let cancelSettled = false;
    void cancellations.then(() => { cancelSettled = true; }, () => {});
    try {
      stdin.write(encodeNativeMessageFrame({
        kind: 'drag_in_authorize',
        browserSessionId: 'session',
        requestId: 'held-drag',
        tabId: 101,
      }));
      await policyEntered.promise;
      stdin.write(encodeNativeMessageFrame({
        kind: 'tab_lifecycle',
        event: 'detached',
        targetId,
        reason: 'user_revoked',
      }));
      await vi.waitFor(() => expect(cancelSettled).toBe(true));
    } finally {
      releasePolicy.resolve();
      await cancellations;
    }
    expect(screenshotCount).toBe(2);

    await expect(bridge.closeTab({
      targetId: handle.targetId,
      requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' },
    })).resolves.toEqual({ closed: true });

    // 6. Stdio EOF cleanly disconnects bridge
    stdin.end();
    await hostSession.closed;
    await new Promise((r) => setTimeout(r, 30));
    expect(bridge.isConnected()).toBe(false);
  });

  it('enforces strict actorAccountId === custodianAccountId cross-person refusal even for attachTab', async () => {
    const { bridge } = await startControlServer();

    const denied = checkExtensionBridgeCustodyAccess({
      custodianAccountId: 'acct-alice',
      scope: { requester: { actorAccountId: 'acct-bob', custodianAccountId: 'acct-alice' } },
    });
    expect(denied).toEqual({
      allowed: false,
      code: 'permission_denied',
      message: expect.stringMatching(/custodian/i),
    });

    // Missing actorAccountId also fails closed when custodianAccountId is configured
    const missingActor = checkExtensionBridgeCustodyAccess({
      custodianAccountId: 'acct-alice',
      scope: { requester: { custodianAccountId: 'acct-alice' } },
    });
    expect(missingActor.allowed).toBe(false);

    // Same account is allowed
    const allowed = checkExtensionBridgeCustodyAccess({
      custodianAccountId: 'acct-alice',
      scope: { requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' } },
    });
    expect(allowed).toEqual({ allowed: true });

    // Direct attachTab & openPage calls refuse cross-person requester with permission_denied
    await expect(
      bridge.attachTab({
        tabId: 12,
        requester: { actorAccountId: 'acct-bob', custodianAccountId: 'acct-alice' },
      }),
    ).rejects.toMatchObject({ code: 'permission_denied' });

    await expect(
      bridge.openPage({
        url: 'https://example.com',
        focus: false,
        requester: { actorAccountId: 'acct-bob', custodianAccountId: 'acct-alice' },
      }),
    ).rejects.toMatchObject({ code: 'permission_denied' });
  });

  it('fails closed with permission_denied whenever custodianAccountId is absent, empty, or whitespace', async () => {
    for (const badCustodian of [undefined, '', '   ']) {
      const decision = checkExtensionBridgeCustodyAccess({
        custodianAccountId: badCustodian,
        scope: { requester: { actorAccountId: 'acct-alice', custodianAccountId: badCustodian } },
      });
      expect(decision).toEqual({
        allowed: false,
        code: 'permission_denied',
        message: expect.stringMatching(/custodian/i),
      });
    }

    const unconfiguredBridge = createExtensionCdpControlTransport();
    cleanups.push(() => unconfiguredBridge.dispose());

    await expect(
      unconfiguredBridge.attachTab({
        tabId: 12,
        requester: { actorAccountId: 'acct-alice' },
      }),
    ).rejects.toMatchObject({ code: 'permission_denied' });

    await expect(
      unconfiguredBridge.openPage({
        url: 'https://example.com',
        focus: false,
        requester: { actorAccountId: 'acct-alice' },
      }),
    ).rejects.toMatchObject({ code: 'permission_denied' });
  });

  it('sends browser grouping and view identity separately from an admitted capture Session', async () => {
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: 'acct-alice' });
    cleanups.push(() => bridge.dispose());

    const sentFrames: Array<Record<string, unknown>> = [];
    const detach = bridge.attachBridgeWriter((frame) => {
      sentFrames.push(frame);
      if (typeof frame.requestId === 'string') {
        bridge.handleIncomingBridgeMessage({
          kind: 'bridge_reply',
          requestId: frame.requestId,
          ok: true,
          result: { targetId: 'tab-10', sessionId: 'ext-tab-10', mine: frame.kind === 'open_tab' },
        });
      }
    });
    cleanups.push(detach);

    const requester = { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' };
    await bridge.openPage({
      url: 'https://example.test/',
      focus: true,
      browserSessionId: 'browser_surface:details:browser_launchpad',
      viewId: 'view-global',
      requester,
    });
    await bridge.attachTab({
      tabId: 10,
      browserSessionId: 'browser-session-view',
      sessionBrowserAccess: {
        kind: 'session.browser',
        sessionId: 'sess-stable-2',
        actorAccountId: 'acct-alice',
        custodianAccountId: 'acct-alice',
        machineId: 'machine-1',
        installationId: 'installation-1',
        effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
          capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
      },
      sessionLabel: 'Docs',
      requester,
    });

    expect(sentFrames[0]).toMatchObject({
      kind: 'open_tab',
      url: 'https://example.test/',
      browserSessionId: 'browser_surface:details:browser_launchpad',
      viewId: 'view-global',
    });
    expect(sentFrames[1]).toMatchObject({
      kind: 'attach_tab',
      tabId: 10,
      browserSessionId: 'browser-session-view',
      captureSessionId: 'sess-stable-2',
      sessionLabel: 'Docs',
    });
    expect(sentFrames[0]).not.toHaveProperty('captureSessionId');
  });

  it('refuses a retained popup tab after a different profile reconnects with the same tab ID', async () => {
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: 'acct-alice' });
    cleanups.push(() => bridge.dispose());
    bridge.attachBridgeWriter(() => {}, { id: 'original-connection', close: () => {} });
    bridge.handleIncomingBridgeMessage({ kind: 'hello', capabilities: { cdpAutomation: true } }, 'original-connection');
    const receive = vi.fn((frame: Record<string, unknown>) => {
      bridge.handleIncomingBridgeMessage({
        kind: 'bridge_reply', requestId: frame.requestId, ok: true, result: { targetId: 'tab-10', mine: false },
      });
    });
    bridge.attachBridgeWriter(receive, { id: 'replacement-connection', close: () => {} });
    bridge.handleIncomingBridgeMessage({ kind: 'hello', capabilities: { cdpAutomation: true } }, 'replacement-connection');
    receive.mockClear();
    const tab = {
      tabId: 10,
      connectionId: 'original-connection',
      requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' },
    };
    await expect(bridge.attachTab(tab)).rejects.toMatchObject({ code: 'adapter_unavailable' });
    expect(receive).not.toHaveBeenCalled();
    await expect(bridge.attachTab({ ...tab, connectionId: 'replacement-connection' }))
      .resolves.toMatchObject({ targetId: 'replacement-connection:tab-10' });
  });
});
