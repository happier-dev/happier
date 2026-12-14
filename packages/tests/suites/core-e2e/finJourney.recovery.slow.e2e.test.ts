import { expect, it } from 'vitest';
import { buildMachineContentRootUpgradePathV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';

import { startFinJourneyFixture } from '../../src/testkit/finJourney';
import { fetchJson } from '../../src/testkit/http';
import { createRunDirs } from '../../src/testkit/runDir';

it('pairs an enrolled encrypted Account with a daemon that only its Account can see', async () => {
  const run = createRunDirs({ runLabel: 'fin-recovery-fixture' });
  const fixture = await startFinJourneyFixture({ testDir: run.testDir('home'), requestObservation: {} });
  try {
    const owner = await fixture.createAccount('owner', { enrollPqRecovery: true });
    const requests = fixture.requestProxy;
    if (!requests) throw new Error('FIN recovery fixture did not expose a request observer');
    const requestOutcomes = () => requests.entries().map(({ method, path, statusCode }) => ({ method, path, statusCode }));
    expect(requestOutcomes()).toContainEqual(expect.objectContaining({
      method: 'PATCH', path: '/v1/account/encryption', statusCode: 200,
    }));

    const other = await fixture.createAccount('other-account');
    const machine = await fixture.enrollDaemon(owner, { recoverMachineContentRoot: true });
    expect(requestOutcomes()).toContainEqual(expect.objectContaining({
      method: 'POST', path: buildMachineContentRootUpgradePathV1(machine.target.machineId), statusCode: 200,
    }));

    const listMachines = (token: string) => fetchJson<unknown>(`${fixture.server.baseUrl}/v1/machines`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const [owned, unrelated] = await Promise.all([listMachines(owner.auth.token), listMachines(other.auth.token)]);
    expect(owned.status).toBe(200);
    expect(owned.data).toContainEqual(expect.objectContaining({
      id: machine.target.machineId,
      access: expect.objectContaining({ resourceMode: 'e2ee', accessState: 'ready' }),
    }));
    expect(unrelated.status).toBe(200);
    expect(unrelated.data).toEqual([]);
  } finally {
    await fixture.stop();
  }
});
