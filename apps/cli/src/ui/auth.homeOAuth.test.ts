import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { readStoredCredentials } from '@/persistence';
import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { setStdioTtyForTest } from '@/testkit/process/stdio';
import { doAuth } from './auth';

vi.mock('@/ui/openBrowser', async importOriginal => ({
  ...await importOriginal<typeof import('@/ui/openBrowser')>(),
  async openBrowser(url: string) {
    await fetch(url);
    return true;
  },
}));

vi.mock('ink', () => ({
  render(element: { props: { onCancel(): void } }) {
    queueMicrotask(() => element.props.onCancel());
    return { unmount() {} };
  },
}));

it.each([
  { providerId: 'github', providerKind: undefined, restore: false, interactive: true },
  { providerId: 'company', providerKind: 'oidc', restore: true, interactive: true },
  { providerId: 'company', providerKind: 'oidc', restore: false, interactive: false },
])('handles the published $providerId Home action (interactive=$interactive, encrypted=$restore)', async ({ providerId, providerKind, restore, interactive }) => {
  const dir = await createTempDir('happier-cli-home-oauth-');
  const env = createEnvKeyScope([
    'HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_ACTIVE_SERVER_ID',
    'HAPPIER_AUTH_METHOD', 'HAPPIER_TAILSCALE_AUTO_PUBLIC_URL',
  ]);
  const restoreTty = setStdioTtyForTest({ stdin: interactive, stdout: interactive });
  const rawMode = Object.getOwnPropertyDescriptor(process.stdin, 'setRawMode');
  Object.defineProperty(process.stdin, 'setRawMode', { value() {}, configurable: true });
  const notice = vi.spyOn(console, 'log').mockImplementation(() => {});
  const activity: string[] = [];
  let startedWithHomeScope = false;
  let finalizedWithBrowserProof = false;
  let origin = '';
  const token = 'e30.' + Buffer.from(JSON.stringify({
    sub: 'person', provenance: { v: 1, kind: 'account', authority: 'present_user' },
  })).toString('base64url') + '.fixture';
  const listener = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', origin);
    const send = (payload: unknown, status = 200) =>
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload));
    activity.push(url.pathname);
    if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') {
      return send({ features: {}, capabilities: {
        ...CURRENT_HOME_CAPABILITIES,
        serverIdentity: { serverIdentityId: 'srv_cli_oauth_home' },
        server: { canonicalServerUrl: origin },
      } });
    }
    if (url.pathname === '/v1/auth/entry') {
      const action = { methodId: providerId, action: 'login', mode: 'keyless' };
      return send({
        v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: action,
        actions: [{ ...action, kind: 'authenticate', origin: 'home', presentation: { displayName: 'Test provider', providerKind } }],
      });
    }
    if (url.pathname === `/v1/auth/external/${providerId}/params`) {
      const callbackOrigin = request.headers.origin ?? '';
      startedWithHomeScope = url.searchParams.get('mode') === 'keyless'
        && Boolean(url.searchParams.get('proofHash'))
        && !url.searchParams.has('purpose') && !url.searchParams.has('credentialTarget');
      return send({ url: `${callbackOrigin}/oauth/${providerId}?pending=browser-completion` });
    }
    if (url.pathname === `/v1/auth/external/${providerId}/finalize-keyless`) {
      const data: Buffer[] = [];
      for await (const chunk of request) data.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(data).toString('utf8'));
      finalizedWithBrowserProof = body.pending === 'browser-completion' && typeof body.proof === 'string';
      return restore ? send({ error: 'restore-required' }, 409) : send({ success: true, token });
    }
    if (url.pathname === '/v1/account/encryption') return send({ mode: 'plain', updatedAt: 1 });
    return send({ error: 'fixture-route-unavailable' }, 404);
  });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  origin = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
  try {
    env.patch({ HAPPIER_HOME_DIR: dir, HAPPIER_SERVER_URL: origin, HAPPIER_LOCAL_SERVER_URL: undefined,
      HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_AUTH_METHOD: undefined, HAPPIER_TAILSCALE_AUTO_PUBLIC_URL: '0' });
    reloadConfiguration();
    if (!interactive) {
      // The boundary has no pairing endpoint. It observes one pairing attempt
      // before returning its fixture refusal, and must never see OAuth start.
      await doAuth({ callerIntent: 'setup-managed' }).catch(() => undefined);
      expect(activity).toContain('/v1/auth/request');
      expect(activity).not.toContain(`/v1/auth/external/${providerId}/params`);
      await expect(readStoredCredentials()).resolves.toBeNull();
      return;
    }
    await (restore
      ? expect(doAuth({ callerIntent: 'setup-managed' })).rejects.toThrow()
      : expect(doAuth({ callerIntent: 'setup-managed' })).resolves.toMatchObject({ token }));
    expect(activity).toContain(`/v1/auth/external/${providerId}/finalize-keyless`);
    expect(startedWithHomeScope).toBe(true);
    expect(finalizedWithBrowserProof).toBe(true);
    if (restore) {
      expect(notice.mock.calls.flat().join(' ')).toContain('auth recovery-key login');
      await expect(readStoredCredentials()).resolves.toBeNull();
    } else {
      await expect(readStoredCredentials()).resolves.toMatchObject({ token, credentialProvenance: 'stored_session' });
    }
  } finally {
    if (rawMode) Object.defineProperty(process.stdin, 'setRawMode', rawMode);
    else delete (process.stdin as { setRawMode?: unknown }).setRawMode;
    restoreTty();
    notice.mockRestore();
    env.restore();
    reloadConfiguration();
    await new Promise<void>(resolve => listener.close(() => resolve()));
    await removeTempDir(dir);
  }
});
