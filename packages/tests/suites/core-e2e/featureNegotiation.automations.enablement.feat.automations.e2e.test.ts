import { afterEach, describe, expect, it } from 'vitest';

import { createTestAuth } from '../../src/testkit/auth';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchJson } from '../../src/testkit/http';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';

const run = createRunDirs({ runLabel: 'core' });

describe('core e2e: feature negotiation automations enablement', () => {
  let server: StartedServer | null = null;

  afterEach(async () => {
    await server?.stop();
    server = null;
  });

  it('closes the Automation route when Workflows are disabled', async () => {
    const testDir = run.testDir('feature-negotiation-automations-disabled');
    server = await startServerLight({
      testDir,
      dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
        HAPPIER_FEATURE_WORKFLOWS__ENABLED: '0',
      },
    });

    const features = await fetchJson<any>(`${server.baseUrl}/v1/features`);
    expect(features.status).toBe(200);
    expect(features.data?.features?.workflows?.enabled).toBe(false);

    const auth = await createTestAuth(server.baseUrl);
    const automations = await fetchJson(`${server.baseUrl}/v3/automations`, {
      headers: { authorization: `Bearer ${auth.token}` },
    });
    expect(automations.status).toBe(404);
  }, 180_000);

  it('serves the Automation route when Workflows are enabled', async () => {
    const testDir = run.testDir('feature-negotiation-automations-enabled');
    server = await startServerLight({
      testDir,
      dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
        HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
      },
    });

    const features = await fetchJson<any>(`${server.baseUrl}/v1/features`);
    expect(features.status).toBe(200);
    expect(features.data?.features?.workflows?.enabled).toBe(true);

    const auth = await createTestAuth(server.baseUrl);
    const automations = await fetchJson(`${server.baseUrl}/v3/automations`, {
      headers: { authorization: `Bearer ${auth.token}` },
    });
    expect(automations.status).toBe(200);
  }, 180_000);
});
