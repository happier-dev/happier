import { expect, it } from 'vitest';

import type { NpmRegistryHttpsClient } from '../httpsClient';
import { startNpmWebLogin } from './webLogin';

it.each(['http://localhost:4873', 'https://registry.example.test'])("finishes npm's browser sign-in at the chosen registry %s", async registryOrigin => {
  const client = { requestJsonResponse: async () => ({ statusCode: 200, headers: {}, body: {
    loginUrl: 'https://www.npmjs.com/login/abc', doneUrl: 'https://registry.npmjs.org/-/v1/done?sessionId=abc',
  } }) } as unknown as NpmRegistryHttpsClient;
  await expect(startNpmWebLogin(client, registryOrigin)).resolves.toMatchObject({ doneUrl: `${registryOrigin}/-/v1/done?sessionId=abc` });
});
