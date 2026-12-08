import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import {
  isHostAgentIsolationPolicyUnread,
  type HostAgentIsolationLaunchContext,
  type HostAgentIsolationLaunchSnapshot,
} from './agentIsolationLaunchPolicy';
import { prepareRequesterNativeOperation } from './prepareNativeOperation';
import {
  createMachineIsolationReadinessSignal,
  createSessionAgentIsolationMemberPreparation,
} from './sessionPreparation';

const native = vi.hoisted(() => ({ home: '' }));

// Only the public OS account lookup and RunAs controls are substituted.
vi.mock('@happier-dev/cli-common/process', async importOriginal => {
  const actual = await importOriginal<typeof import('@happier-dev/cli-common/process')>();
  return {
    ...actual,
    execFileWithDeadline: async (...request: Parameters<typeof actual.execFileWithDeadline>) => {
      if (request[0] === 'getent' && request[1]?.at(-1) === 'happier-agent') {
        return {
          stdout: `happier-agent:x:99998:99998::${native.home}:/usr/sbin/nologin\n`,
          stderr: '',
        };
      }
      if (request[0] === 'sudo' || (request[2]?.inputBytes && request[1]?.at(-1) === 'agent-launch')) {
        return { stdout: '', stderr: '' };
      }
      return actual.execFileWithDeadline(...request);
    },
  };
});

afterEach(() => vi.restoreAllMocks());

const unread: HostAgentIsolationLaunchSnapshot = {
  enabled: true,
  status: { kind: 'unavailable', code: 'metadata_unavailable' },
  workspaceRoots: [],
};

const effective: HostAgentIsolationLaunchSnapshot = {
  enabled: true,
  status: { kind: 'effective', platform: 'linux' },
  workspaceRoots: [],
};

const requesterIdentity = {
  kind: 'isolated' as const,
  separationRequired: false,
  requester: {
    serverId: 'home',
    accountId: 'owner',
    machineId: 'machine',
    installationId: 'installation',
  },
};

const material = {
  materializationKey: 'startup-readiness',
  environment: {},
  selectedMaterials: [],
};

const nextTurn = () => new Promise<void>(resolve => setTimeout(resolve, 0));

const settled = <T>(promise: Promise<T>) =>
  promise.then(
    value => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );

describe('Native operation preparation during daemon startup', () => {
  it.skipIf(process.platform !== 'linux')(
    'waits on the canonical isolation readiness signal until metadata is readable (not only binding settlement) and succeeds alongside Session preparation',
    async () => {
      await withTempDir('native-operation-startup-', async home => {
        native.home = home;
        let current: HostAgentIsolationLaunchSnapshot = unread;
        const readiness = createMachineIsolationReadinessSignal({
          read: () => current,
          isUnread: isHostAgentIsolationPolicyUnread,
        });
        let awaits = 0;
        const machine: HostAgentIsolationLaunchContext = {
          managedHappierBinaryPath: '/managed/happier',
          read: () => current,
          awaitReadable: () => {
            awaits += 1;
            return readiness.awaitReadable();
          },
        };

        let nativeSettledEarly = false;
        const pendingNative = prepareRequesterNativeOperation(
          {
            requesterIdentity,
            readMaterial: () => material,
            signal: new AbortController().signal,
          },
          {
            machine,
            homeServerIdentityId: 'home',
            machineId: 'machine',
            installationId: 'installation',
            reloadController: createPluginReloadController(),
          },
        );
        void pendingNative.then(
          () => { nativeSettledEarly = true; },
          () => { nativeSettledEarly = true; },
        );

        let sessionSettledEarly = false;
        const prepareSession = createSessionAgentIsolationMemberPreparation({
          machineId: 'machine',
          custodianAccountId: 'owner',
          agentIsolation: machine,
          resolveCurrentMachineExecutionOriginContext: async () => ({
            machineId: 'machine',
            serverIdentityId: 'home',
          }),
        })(
          {
            bootstrap: {
              attribution: requesterIdentity.requester,
              homeServerIdentityId: 'home',
              savedSecretOperationContext: {},
            },
          },
          new AbortController().signal,
        );
        const pendingSession = prepareSession({
          requesterWorkAttributionV1: requesterIdentity.requester,
        });
        void pendingSession.then(
          () => { sessionSettledEarly = true; },
          () => { sessionSettledEarly = true; },
        );

        await nextTurn();
        expect(nativeSettledEarly).toBe(false);
        expect(sessionSettledEarly).toBe(false);
        expect(awaits).toBe(2);

        // Binding settles while metadata is still unread: neither caller may wake early.
        readiness.notifyChanged();
        await nextTurn();
        expect(nativeSettledEarly).toBe(false);
        expect(sessionSettledEarly).toBe(false);

        // Metadata becomes readable: both native-operation and Session preparation succeed.
        current = effective;
        readiness.notifyChanged();

        const [operation, sessionPrepared] = await Promise.all([pendingNative, pendingSession]);
        try {
          expect(operation.workingDirectory).toBe(home);
          expect(sessionPrepared).toMatchObject({ kind: 'sharedAgent', identity: { home } });
        } finally {
          await operation.dispose();
        }
      });
    },
  );

  it('settles immediately with typed refusal when the caller AbortSignal aborts before metadata becomes readable', async () => {
    const controller = new AbortController();
    const readiness = createMachineIsolationReadinessSignal({
      read: () => unread,
      isUnread: isHostAgentIsolationPolicyUnread,
    });
    const machine: HostAgentIsolationLaunchContext = {
      managedHappierBinaryPath: '/managed/happier',
      read: () => unread,
      awaitReadable: readiness.awaitReadable,
    };

    let settledBeforeAbort = false;
    const pending = prepareRequesterNativeOperation(
      {
        requesterIdentity,
        readMaterial: () => material,
        signal: controller.signal,
      },
      {
        machine,
        homeServerIdentityId: 'home',
        machineId: 'machine',
        installationId: 'installation',
        reloadController: createPluginReloadController(),
      },
    );
    const outcome = settled(pending);
    void outcome.then(() => { settledBeforeAbort = true; });

    await nextTurn();
    expect(settledBeforeAbort).toBe(false);
    controller.abort();

    const result = await outcome;
    expect(result.ok).toBe(false);
    const error = result.ok ? undefined : result.error;
    expect(error).toBeInstanceOf(PluginError);
    expect(error).toMatchObject({
      code: 'agent_isolation_unavailable',
      message: 'This Machine is still starting',
      retryable: true,
      details: {
        reason: 'metadata_unavailable',
        phase: 'native_execution_preparation',
      },
    });
  });

  it('settles immediately with typed refusal when the daemon stops before metadata becomes readable', async () => {
    const readiness = createMachineIsolationReadinessSignal({
      read: () => unread,
      isUnread: isHostAgentIsolationPolicyUnread,
    });
    const machine: HostAgentIsolationLaunchContext = {
      managedHappierBinaryPath: '/managed/happier',
      read: () => unread,
      awaitReadable: readiness.awaitReadable,
    };

    let settledBeforeClose = false;
    const pending = prepareRequesterNativeOperation(
      {
        requesterIdentity,
        readMaterial: () => material,
        signal: new AbortController().signal,
      },
      {
        machine,
        homeServerIdentityId: 'home',
        machineId: 'machine',
        installationId: 'installation',
        reloadController: createPluginReloadController(),
      },
    );
    const outcome = settled(pending);
    void outcome.then(() => { settledBeforeClose = true; });

    await nextTurn();
    expect(settledBeforeClose).toBe(false);
    readiness.close();

    const result = await outcome;
    expect(result.ok).toBe(false);
    const error = result.ok ? undefined : result.error;
    expect(error).toBeInstanceOf(PluginError);
    expect(error).toMatchObject({
      code: 'agent_isolation_unavailable',
      message: 'This Machine is still starting',
      retryable: true,
      details: {
        reason: 'metadata_unavailable',
        phase: 'native_execution_preparation',
      },
    });
  });

  it.skipIf(process.platform !== 'linux')(
    'adds no await when isolation metadata is already readable',
    async () => {
      await withTempDir('native-operation-ready-', async home => {
        native.home = home;
        let awaits = 0;
        const readiness = createMachineIsolationReadinessSignal({
          read: () => effective,
          isUnread: isHostAgentIsolationPolicyUnread,
        });
        const machine: HostAgentIsolationLaunchContext = {
          managedHappierBinaryPath: '/managed/happier',
          read: () => effective,
          awaitReadable: () => {
            awaits += 1;
            return readiness.awaitReadable();
          },
        };

        const operation = await prepareRequesterNativeOperation(
          {
            requesterIdentity,
            readMaterial: () => material,
            signal: new AbortController().signal,
          },
          {
            machine,
            homeServerIdentityId: 'home',
            machineId: 'machine',
            installationId: 'installation',
            reloadController: createPluginReloadController(),
          },
        );
        try {
          expect(operation.workingDirectory).toBe(home);
          expect(awaits).toBe(0);
        } finally {
          await operation.dispose();
        }
      });
    },
  );
});
