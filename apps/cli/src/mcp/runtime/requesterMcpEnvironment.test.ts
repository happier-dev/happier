import { describe, expect, it } from 'vitest';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { selectRequesterMcpEnvironment } from './requesterMcpEnvironment';

const MACHINE = { PATH: '/machine/bin', HAPPIER_TEST_MACHINE_ONLY: 'synthetic-machine-value' };
const OWN = { OWN_TOKEN: 'requester-own-value' };
const custodian = { actorAccountId: 'owner', custodianAccountId: 'owner' };
const guest = { actorAccountId: 'guest', custodianAccountId: 'owner' };

describe('selectRequesterMcpEnvironment', () => {
  it.each([
    { label: 'the installed Account’s own work', requester: null },
    { label: 'the custodian’s admitted operation', requester: { machineAdmission: custodian } },
    { label: 'the custodian’s Session attributed to themself', requester: { accountId: 'owner', machineAdmission: custodian } },
  ])('lets $label read and inherit the Machine environment', async ({ requester }) => {
    const selected = await selectRequesterMcpEnvironment({ requester, machineEnvironment: MACHINE, requesterEnvironment: OWN });
    expect(selected).toMatchObject({ machineCustodian: true, env: { ...MACHINE, ...OWN }, expansionEnv: { ...MACHINE, ...OWN } });
  });

  it.each([
    { label: 'a guest’s admitted operation', requester: { machineAdmission: guest } },
    // No custody evidence is not custody: a requester operation without its admission fails closed.
    { label: 'a requester operation without its admission', requester: { machineAdmission: undefined } },
    { label: 'a requester operation with a null admission', requester: { machineAdmission: null } },
    // The custodian's grant cannot lend the Machine environment to a Session attributed to someone else.
    { label: 'a Session attributed to another Account', requester: { accountId: 'guest', machineAdmission: custodian } },
  ])('keeps the Machine environment from $label', async ({ requester }) => {
    const selected = await selectRequesterMcpEnvironment({ requester, machineEnvironment: MACHINE, requesterEnvironment: OWN });
    expect(selected.machineCustodian).toBe(false);
    expect(selected.expansionEnv).toEqual(OWN);
    expect(selected.env).toMatchObject({ ...OWN, PATH: expect.any(String) });
    expect(JSON.stringify(selected)).not.toContain('synthetic-machine-value');
  });

  it('reads a hosted Session’s own launch environment, never the environment a caller passes', async () => {
    const session = { PATH: '/session/bin', SESSION_OWN: 'session-launch-value' };
    const selected = await runInHostedSessionScope({ environment: session }, () => selectRequesterMcpEnvironment({
      requester: { machineAdmission: undefined }, machineEnvironment: MACHINE, requesterEnvironment: OWN }));
    expect(selected).toMatchObject({ machineCustodian: true, expansionEnv: { ...session, ...OWN } });
    expect(JSON.stringify(selected)).not.toContain('synthetic-machine-value');
  });

  it('keeps another person’s Run out of the hosted Session environment', async () => {
    const request = {
      scope: { kind: 'execution_run', sessionAccountId: 'owner' } as const,
      requester: { accountId: 'guest', machineAdmission: guest },
      machineEnvironment: MACHINE,
      requesterEnvironment: OWN,
    };
    const selected = await runInHostedSessionScope({ environment: { SESSION_OWN: 'owner-launch-value' } },
      () => selectRequesterMcpEnvironment(request));
    expect(selected).toMatchObject({ machineCustodian: false, expansionEnv: OWN });
    expect(selected.env).toMatchObject(OWN);
    expect(JSON.stringify(selected)).not.toContain('owner-launch-value');
  });
});
