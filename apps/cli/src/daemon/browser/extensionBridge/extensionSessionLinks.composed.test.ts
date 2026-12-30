// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';

import { createBrowserDaemonControlBroker } from '../control/broker';
import { createBrowserDaemonControlRoutes } from '../control/routes';
import { createMockChrome } from './extension.testkit';
import { createExtensionBridgeControlAdapter } from './extensionBridgeBrokerAdapter';
import { createExtensionCdpControlTransport } from './extensionCdpControlTransport';

it('keeps the opener’s known Home on its Session link when the popup opens and after the worker wakes', async () => {
  const accountId = 'browser-owner';
  const mock = createMockChrome();
  const bridge = createExtensionCdpControlTransport({ custodianAccountId: accountId, readBoundHomeId: () => 'srv_home_b' });
  const broker = createBrowserDaemonControlBroker();
  const adapter = createExtensionBridgeControlAdapter({ bridge, custodianAccountId: accountId, ownsView: broker.ownsView });
  const unregister = broker.registerAdapter(adapter);
  const routes = createBrowserDaemonControlRoutes({ broker });
  const { createExtensionController } = await import('../../../../../browser-extension/background.js');
  const controller = createExtensionController(mock.chrome);
  let restarted: typeof controller | undefined;
  const detachWriter = bridge.attachBridgeWriter(frame => mock.emitNativeMessage(frame));
  const send = mock.nativePort.postMessage.getMockImplementation()!;
  mock.nativePort.postMessage.mockImplementation(message => { bridge.handleIncomingBridgeMessage(message); send(message); });
  vi.stubGlobal('chrome', { runtime: { sendMessage: mock.sendPopupMessage } });
  const popupHtml = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../../../browser-extension/popup.html'), 'utf8');

  function reopenPopup() {
    document.documentElement.innerHTML = popupHtml;
    document.dispatchEvent(new Event('DOMContentLoaded'));
  }

  function readGroupHref(key: string) {
    return document.querySelector<HTMLAnchorElement>(`#groupsList a[data-group-key="${key}"]`)?.getAttribute('href');
  }

  async function expectGroupLinks() {
    await vi.waitFor(() => expect(readGroupHref('unknown-group')).toBe('happier:///session/unknown-session'));
    expect(readGroupHref('known-group')).toBe('happier:///session/known-session?serverId=srv_home_b');
    expect(readGroupHref('remote-session')).toBe('happier:///session/remote-session?serverId=srv_home_b');
  }

  try {
    await controller.init();
    await mock.sendPopupMessage({ kind: 'popup_connect' });
    mock.emitNativeMessage({ kind: 'bridge_ready' });
    await expect(routes.dispatchCommand({
      kind: 'openView', commandId: 'known', browserSessionId: 'known-group', viewId: 'known-view',
      platform: 'desktop', focus: false, engineOverride: 'userBrowser',
      target: { kind: 'externalUrl', targetId: 'known', url: 'https://example.test/known' },
    }, {
      defaultSessionId: 'known-session',
      authenticatedLocalRootCustody: { accountId, machineId: 'machine-b', installationId: 'installation-b', serverIdentityId: 'srv_home_b' },
    })).resolves.toMatchObject({ status: 'dispatched' });
    await expect(routes.dispatchCommand({
      kind: 'openView', commandId: 'remote', browserSessionId: 'remote-session', viewId: 'remote-view',
      platform: 'desktop', focus: false, engineOverride: 'userBrowser',
      target: { kind: 'externalUrl', targetId: 'remote', url: 'https://example.test/remote' },
    }, { authorization: {
      kind: 'session.browser', sessionId: 'remote-session', actorAccountId: accountId, custodianAccountId: accountId,
      machineId: 'machine-b', installationId: 'installation-b',
      effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
    } })).resolves.toMatchObject({ status: 'dispatched' });
    await bridge.openPage({ url: 'https://example.test/unknown', focus: false, browserSessionId: 'unknown-group',
      viewId: 'unknown-view', callerSessionId: 'unknown-session', requester: { actorAccountId: accountId } });
    expect(bridge.readTabGroups()).toEqual(expect.arrayContaining([
      expect.objectContaining({ browserSessionId: 'known-group', sessionId: 'known-session' }),
    ]));

    await import('../../../../../browser-extension/popup.js');
    reopenPopup();
    await expectGroupLinks();

    mock.stopWorker();
    restarted = createExtensionController(mock.chrome);
    await restarted.init();
    mock.emitNativeMessage({ kind: 'bridge_ready' });
    reopenPopup();
    await expectGroupLinks();
  } finally {
    restarted?.disconnect();
    controller.disconnect();
    detachWriter();
    unregister();
    await adapter.dispose();
    bridge.dispose();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  }
});
