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

// The answer comes from the person's terminal. Keep the loopback listener,
// provider redirect and sign-in owner real.
const answerPrompt = vi.hoisted(() => vi.fn(async (_prompt: string) => ''));
vi.mock('@/terminal/prompts/promptInput', async importOriginal => ({
  ...await importOriginal<typeof import('@/terminal/prompts/promptInput')>(),
  promptInput: answerPrompt,
}));

vi.mock('ink', () => ({
  render(element: { props: { onCancel(): void } }) {
    queueMicrotask(() => element.props.onCancel());
    return { unmount() {} };
  },
}));

it.each([
  { name: 'returning GitHub account', providerId: 'github', interactive: true, outcome: 'signed-in' },
  { name: 'returning plain OpenID account refused by the Home', providerId: 'company', interactive: true, outcome: 'keyless-disabled' },
  { name: 'returning encrypted OpenID account', providerId: 'company', interactive: true, outcome: 'restore' },
  { name: 'no interactive terminal', providerId: 'company', interactive: false, outcome: 'pairing' },
  { name: 'OpenID newcomer accepts', providerId: 'company', interactive: true, outcome: 'signed-in', modes: 'plain', answer: 'yes' },
  { name: 'GitHub newcomer accepts', providerId: 'github', interactive: true, outcome: 'signed-in', modes: 'plain,e2ee', answer: 'yes' },
  { name: 'OpenID newcomer declines', providerId: 'company', interactive: true, outcome: 'declined', modes: 'plain', answer: 'no' },
  { name: 'Home disallows signup', providerId: 'company', interactive: true, outcome: 'disabled', modes: '' },
  { name: 'Home only allows encrypted signup', providerId: 'company', interactive: true, outcome: 'disabled', modes: 'e2ee' },
  { name: 'Home refuses signup at finalization', providerId: 'company', interactive: true, outcome: 'disabled', modes: 'plain', answer: 'yes' },
  { name: 'Home needs a username before signup', providerId: 'github', interactive: true, outcome: 'username', modes: 'plain' },
])('handles the published Home browser action for $name', async ({ providerId, interactive, outcome, modes, answer }) => {
  const newcomer = modes !== undefined;
  const providerKind = providerId === 'company' ? 'oidc' : undefined;
  answerPrompt.mockReset().mockResolvedValue(answer ?? (outcome === 'username' ? 'yes' : ''));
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
  const finalizations: { validProof: boolean; approved: boolean; provisionPlain: unknown }[] = [];
  let callbackOrigin = '';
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
      callbackOrigin = request.headers.origin ?? '';
      startedWithHomeScope = url.searchParams.get('mode') === 'keyless'
        && Boolean(url.searchParams.get('proofHash'))
        && !url.searchParams.has('purpose') && !url.searchParams.has('credentialTarget');
      return send({ url: `${origin}/browser-callback` });
    }
    if (url.pathname === '/browser-callback') {
      // The Home external-auth callback uses these query parameters on its 302.
      const redirect = new URL(`/oauth/${providerId}`, callbackOrigin);
      redirect.search = new URLSearchParams({
        pending: 'browser-completion',
        ...(outcome === 'username' ? { status: 'username_required', reason: 'invalid_login' } : {}),
        storagePolicy: modes?.includes('e2ee') ? 'optional' : 'plaintext_only',
        ...(newcomer ? { provisioning: 'required', provisioningModes: modes }
          : { accountMode: outcome === 'restore' ? 'e2ee' : 'plain' }),
      }).toString();
      return response.writeHead(302, { location: redirect.href }).end();
    }
    if (url.pathname === `/v1/auth/external/${providerId}/finalize-keyless`) {
      const data: Buffer[] = [];
      for await (const chunk of request) data.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(data).toString('utf8'));
      finalizations.push({
        validProof: body.pending === 'browser-completion' && typeof body.proof === 'string',
        approved: answerPrompt.mock.calls.length > 0 && answer === 'yes',
        provisionPlain: body.provisionPlain,
      });
      if (outcome === 'username') return send({ error: 'username-required' }, 400);
      if (outcome === 'keyless-disabled') return send({ error: 'keyless-disabled' }, 403);
      if (outcome === 'restore') return send({ error: 'restore-required' }, 409);
      if (outcome === 'disabled') return send({ error: 'not-eligible' }, 403);
      return send({ success: true, token, ...(newcomer ? { accountCreated: true } : {}) });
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
    const result = await doAuth({ callerIntent: 'setup-managed' }).catch(() => undefined);
    expect(startedWithHomeScope).toBe(true);
    expect(activity).toContain('/browser-callback');
    const shouldFinalize = outcome === 'signed-in' || outcome === 'restore' || outcome === 'keyless-disabled' || answer === 'yes';
    expect.soft(finalizations).toEqual(shouldFinalize
      ? [{ validProof: true, approved: newcomer, provisionPlain: undefined }] : []);
    if (answer !== undefined) {
      expect(answerPrompt).toHaveBeenCalledTimes(1);
      expect(answerPrompt).toHaveBeenCalledWith(expect.stringContaining('without encryption'), expect.anything());
    } else {
      expect.soft(answerPrompt).not.toHaveBeenCalled();
    }
    if (outcome === 'signed-in') {
      expect(result).toMatchObject({ token });
      await expect(readStoredCredentials()).resolves.toMatchObject({ token, credentialProvenance: 'stored_session' });
    } else {
      const shown = notice.mock.calls.flat().join(' ');
      if (outcome === 'keyless-disabled') {
        expect(shown).toContain('This Home does not let accounts without encryption sign in this way. Sign in another way, or ask the person who runs this Home.');
        expect(shown).not.toContain('auth recovery-key login');
      }
      if (outcome === 'restore') expect(shown).toContain('auth recovery-key login');
      if (outcome === 'disabled') {
        expect(shown).toContain("This Home can't create your Account from the terminal with this sign-in method. Choose another way to continue.");
      }
      if (outcome === 'username') {
        expect(shown).toMatch(/needs a username.*finish.*app or.*browser/iu);
      }
      await expect(readStoredCredentials()).resolves.toBeNull();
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
