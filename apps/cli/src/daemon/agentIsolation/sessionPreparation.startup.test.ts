import { describe, expect, it } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { prepareDaemonAgentIsolationIdentity } from '../spawn/prepareDaemonAgentIsolationIdentity';
import type {
  HostAgentIsolationLaunchContext,
  HostAgentIsolationLaunchSnapshot,
} from './agentIsolationLaunchPolicy';
import { createSessionAgentIsolationMemberPreparation, resolveRequesterWorkFolder } from './sessionPreparation';

// The daemon reads the Machine's isolation policy from its registered Machine
// client. Until registration settles the read is "unread" (metadata_unavailable),
// which must never be taken as "isolation off".
const machineId = 'machine-startup';
const home = 'canonical-home';
const unread: HostAgentIsolationLaunchSnapshot = {
  enabled: true,
  status: { kind: 'unavailable', code: 'metadata_unavailable' },
  workspaceRoots: [],
};
const isolationOff: HostAgentIsolationLaunchSnapshot = {
  enabled: false,
  status: { kind: 'disabled' },
  workspaceRoots: [],
};
const isolationOnNotSetUp: HostAgentIsolationLaunchSnapshot = {
  enabled: true,
  status: { kind: 'unavailable', code: 'provisioning_unavailable' },
  workspaceRoots: [],
};

/** A daemon whose Machine registration settles when the test says so. */
function startingMachine(
  initial: HostAgentIsolationLaunchSnapshot,
  settledPolicy: HostAgentIsolationLaunchSnapshot,
) {
  let settle!: () => void;
  const registered = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const waiting = Promise.withResolvers<void>();
  let current = initial;
  const counts = { reads: 0, awaits: 0 };
  const context: HostAgentIsolationLaunchContext = {
    read: () => {
      counts.reads += 1;
      return current;
    },
    awaitReadable: () => {
      counts.awaits += 1;
      waiting.resolve();
      return registered;
    },
  };
  return {
    context,
    counts,
    waiting: waiting.promise,
    settle() {
      current = settledPolicy;
      settle();
    },
  };
}

const attribution = (accountId: string) => ({
  serverId: 'saved-home',
  machineId,
  installationId: 'installation',
  accountId,
});

function prepareFor(
  context: HostAgentIsolationLaunchContext,
  accountId: string,
) {
  return createSessionAgentIsolationMemberPreparation({
    machineId,
    custodianAccountId: 'owner',
    agentIsolation: context,
    resolveCurrentMachineExecutionOriginContext: async () => ({
      machineId,
      serverIdentityId: home,
    }),
  })(
    {
      bootstrap: {
        attribution: attribution(accountId),
        homeServerIdentityId: home,
        savedSecretOperationContext: {},
      },
    },
    new AbortController().signal,
  );
}

const nextTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const settled = <T>(promise: Promise<T>) =>
  promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );

describe('the folder of a Run without one', () => {
  const separateUsers = { ...isolationOnNotSetUp, memberProvisioning: 'linuxUsersV1' as const };
  const folder = (snapshot: HostAgentIsolationLaunchSnapshot, accountId: string, work: 'agent' | 'command', ready = true) =>
    resolveRequesterWorkFolder({ machineId, custodianAccountId: 'owner',
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId: home }),
      agentIsolation: { read: () => snapshot, prepareMember: async ({ requesterIdentity }) => {
        if (!ready) throw new PluginError({ code: 'agent_isolation_unavailable', message: 'not ready' });
        return { identity: { workspaceRoot: `/srv/${requesterIdentity.requester.accountId}` } } as never;
      } },
    }, { bootstrap: { attribution: attribution(accountId), homeServerIdentityId: home, savedSecretOperationContext: {} } },
    work, new AbortController().signal);

  it.runIf(process.platform === 'linux')('is the one of the user its work runs as', async () => {
    await expect(folder(separateUsers, 'owner', 'agent')).resolves.toBe('/srv/owner');
    await expect(folder(separateUsers, 'guest', 'agent')).resolves.toBe('/srv/guest');
    await expect(folder(separateUsers, 'guest', 'command')).resolves.toBe('/srv/guest');
    await expect(folder(separateUsers, 'guest', 'agent', false)).rejects.toMatchObject({ code: 'agent_isolation_unavailable' });
  });

  it('stays the home of the computer for the owner\'s own command and without separate users', async () => {
    await expect(folder(separateUsers, 'owner', 'command', false)).resolves.toBeUndefined();
    await expect(folder(isolationOnNotSetUp, 'guest', 'agent', false)).resolves.toBeUndefined();
    await expect(folder(isolationOff, 'owner', 'agent', false)).resolves.toBeUndefined();
  });
});

describe('Session isolation preparation during daemon startup', () => {
  it('starts the custodian Session once Machine registration settles on isolation off', async () => {
    const machine = startingMachine(unread, isolationOff);
    const outcome = settled(
      prepareFor(
        machine.context,
        'owner',
      )({ requesterWorkAttributionV1: attribution('owner') }),
    );
    await nextTurn();
    machine.settle();
    expect(await outcome).toEqual({ ok: true, value: undefined });
    expect(machine.counts.awaits).toBe(1);
  });

  it('preserves the shutdown reason when Machine registration is still pending', async () => {
    const machine = startingMachine(unread, isolationOff);
    const request = new AbortController();
    const prepared = settled(prepareDaemonAgentIsolationIdentity({
      hasAgentRuntime: true,
      signal: request.signal,
      requesterWorkAttributionV1: attribution('owner'),
      prepareAgentIsolationMember: prepareFor(machine.context, 'owner'),
    }));
    await machine.waiting;
    const shutdown = new Error('Daemon shutdown');
    request.abort(shutdown);
    const outcome = await prepared;
    expect(outcome.ok ? undefined : outcome.error).toBe(shutdown);
    expect(machine.counts.awaits).toBe(1);
  });

  it('adds no wait and no extra read once the Machine policy is read', async () => {
    const machine = startingMachine(isolationOff, isolationOff);
    await expect(
      prepareFor(
        machine.context,
        'owner',
      )({ requesterWorkAttributionV1: attribution('owner') }),
    ).resolves.toBeUndefined();
    expect(machine.counts).toEqual({ reads: 1, awaits: 0 });
  });

  it('still refuses a guest when the settled policy requires isolation that is not set up', async () => {
    const machine = startingMachine(unread, isolationOnNotSetUp);
    const outcome = settled(
      prepareFor(
        machine.context,
        'guest',
      )({ requesterWorkAttributionV1: attribution('guest') }),
    );
    await nextTurn();
    machine.settle();
    const result = await outcome;
    expect(result.ok).toBe(false);
    const error = result.ok ? undefined : result.error;
    expect(error).toBeInstanceOf(PluginError);
    expect(error).toMatchObject({
      code: 'agent_isolation_unavailable',
      retryable: false,
      details: { reason: 'provisioning_unavailable' },
    });
  });
});
