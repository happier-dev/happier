import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { activate } from '../activate.js';
import { PLUGIN_MANIFEST } from '../manifest.js';
import { createStubGithubTransport } from '../triage/testkit/githubTriage.test-support.js';

const starPath = '/user/starred/happier-dev/happier';
const status = 'github/stars/status';
const star = 'github/stars/star';

let disposeFixture: (() => Promise<void>) | undefined;
afterEach(async () => {
  await disposeFixture?.();
  disposeFixture = undefined;
});

async function setup(code: number, credential: 'github' | 'gh' | 'missing' = 'github') {
  const bound = { login: 'test-user' };
  const stub = createStubGithubTransport({
    ...(credential === 'github' ? {} : { binding: null }),
    ...(credential === 'gh' ? { nativeMaterialization: { kind: 'httpHeaders' as const, headers: { authorization: 'Bearer fixture' } } } : {}),
    respond: request => {
      const path = new URL(request.url).pathname;
      if (path === '/user' && request.method === 'GET') return { status: 200, body: { login: bound.login } };
      if (path === starPath) return { status: code };
      return undefined;
    },
  });
  const plugin = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate },
    services: { http: stub.context.services.http, connectedAccounts: stub.context.services.connectedAccounts } });
  disposeFixture = () => plugin.dispose();
  return { invoke: (action: string, input: Record<string, string> = {}) =>
    plugin.invokeAction(action, input, { surface: 'ui', authority: 'present_user' }),
    bound, requests: stub.requests, dispose: disposeFixture };
}

describe('GitHub star Actions', () => {
  it.each([
    [204, { status: 'starred' }],
    [404, { status: 'unstarred', login: 'test-user', source: 'github' }],
    [403, { status: 'web' }],
    [503, { status: 'unknown' }],
  ])('classifies status %i through the registered Action', async (code, expected) => {
    const fixture = await setup(code);
    await expect(fixture.invoke(status)).resolves.toEqual(expected);
  });

  it('names the native login and falls back to the web when unavailable', async () => {
    const native = await setup(404, 'gh');
    await expect(native.invoke(status)).resolves.toEqual({ status: 'unstarred', login: 'test-user', source: 'gh' });
    await native.dispose();
    const missing = await setup(204, 'missing');
    await expect(missing.invoke(status)).resolves.toEqual({ status: 'web' });
    expect(missing.requests).toEqual([]);
  });

  it.each([
    [204, 'starred'],
    [403, 'web'],
    [503, 'unknown'],
  ])('writes the fixed repository once and classifies status %i', async (code, result) => {
    const fixture = await setup(code);
    await expect(fixture.invoke(star, { expectedLogin: 'Test-User' })).resolves.toEqual({ status: result });
    expect(fixture.requests.map(({ method, url }) => [method, url])).toEqual([
      ['GET', 'https://api.github.com/user'],
      ['PUT', `https://api.github.com${starPath}`],
    ]);
  });

  it('refuses to star from an account other than the one it showed, and names the new one', async () => {
    const fixture = await setup(404);
    await expect(fixture.invoke(status)).resolves.toEqual({ status: 'unstarred', login: 'test-user', source: 'github' });
    fixture.bound.login = 'other-user';
    await expect(fixture.invoke(star, { expectedLogin: 'test-user' }))
      .resolves.toEqual({ status: 'account_changed', login: 'other-user', source: 'github' });
    expect(fixture.requests.filter(({ method }) => method === 'PUT')).toEqual([]);
  });
});
