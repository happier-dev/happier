import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { storage } from '@/sync/domains/state/storageStore';
import { useAppAccountIdentity } from '@/components/settings/machines/localControl/useThisComputerConnection';
import { reconcileMachineCollection, type MachineCollection, type MachineCollectionSection } from '@/components/settings/machines/collection/machineCollectionModel';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});

vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});

vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock({ translate: (key) => key });
});

vi.mock('@/agents/machineAgents/signIn/useAgentSignIn', () => ({
  useMachineCliSignIns: () => ({ items: [], start: vi.fn(), phase: 'loaded' }),
  useAgentSignIn: () => ({
    phase: 'idle',
    state: { phase: 'idle', terminalKey: 'key-1', authUrl: null, startedAtMs: null, failure: null, launchId: undefined },
    terminalKey: 'key-1',
    terminalId: null,
    accountLabel: null,
    signInScope: null,
    reportTerminalUrl: vi.fn(),
    reportTerminalExit: vi.fn(),
    reportTerminalFailure: vi.fn(),
    cancel: vi.fn(async () => ({ ok: true })),
    restart: vi.fn(async () => ({ ok: true })),
    openTerminalUrl: vi.fn(),
    checkAgain: vi.fn(async () => {}),
    copyTerminalDeviceCode: vi.fn(async () => {}),
  }),
}));

vi.mock('@/components/approvals/useMountedActionExecution', () => ({
  useMountedActionExecution: () => ({
    isCurrent: () => true,
    execute: vi.fn(async () => ({ ok: true })),
    executeForPresentation: vi.fn(async () => ({ ok: true })),
    binding: null,
  }),
}));

vi.mock('@/components/appShell/workspace/destinationRoute', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));

vi.mock('@/components/machines/agents/signInTerminalHost', () => ({
  useAgentSignInTerminalHost: () => null,
}));

vi.mock('@/components/sessions/model/useMachinePresenceSummary', () => ({
  useMachinePresenceSummary: () => ({ reachability: 'reachable', lastSeenAt: null }),
}));

vi.mock('@/hooks/machine/useMachineTerminalSession', () => ({
  useMachineTerminalSession: () => ({
    status: 'idle',
    terminalId: null,
    detectedUrl: null,
    error: null,
  }),
}));

vi.mock('@/components/terminal/embedded/EmbeddedTerminalPane', () => ({
  EmbeddedTerminalPane: () => null,
}));

vi.mock('@/components/machines/agents/AgentSignInTerminalView', () => ({
  AgentSignInTerminalView: () => null,
}));

vi.mock('@/components/machines/agents/MachineAgentMark', () => ({
  MachineAgentMark: () => null,
}));

vi.mock('@/hooks/server/useMachineCapabilitiesCache', () => ({
  useMachineCapabilitiesCache: () => ({
    state: { status: 'loaded', snapshot: { response: { results: {} } } },
    refresh: vi.fn(),
  }),
}));

vi.mock('@/agents/backendCatalog/useDaemonMergedProjectionInputs', () => ({
  useDaemonMergedProjectionInputs: () => ({ inputs: null }),
}));

vi.mock('@/sync/domains/scope/useServerCredentialAccountScopes', () => ({
  useServerCredentialAccountScopeBindings: () => new Map(),
}));

vi.mock('@/capabilities/installablesRegistry', () => ({
  getInstallablesRegistryEntries: () => [],
  INSTALLABLES_PROJECTION_SECTIONS: [],
}));

const { MachineSignInsSection } = await import('@/components/machines/setup/MachineSignInsSection');
const { AgentSignInTerminal } = await import('@/components/machines/agents/AgentSignInTerminal');
const { MachineInstallablesSection } = await import('@/components/machines/installables/MachineInstallablesSection');

afterEach(() => {
  standardCleanup();
  vi.restoreAllMocks();
});

describe('W31-Y UI machines scoped subscriptions & O(N) collection reconciliation cost contracts', () => {
  it('useAppAccountIdentity subscribes strictly with scoped profile selectors (0 selector wakeups on unrelated store writes)', async () => {
    const previous = storage.getState();
    try {
      let profileNameReads = 0;
      const instrumentedProfile = { ...profileDefaults, id: 'acct-1', username: 'ada' };
      Object.defineProperty(instrumentedProfile, 'name', {
        configurable: true,
        enumerable: true,
        get() {
          profileNameReads += 1;
          return 'Ada';
        },
      });
      await act(async () => {
        storage.setState({ profile: instrumentedProfile });
      });

      let observed: Readonly<{ accountId: string | null; accountLabel: string | null }> = {
        accountId: null,
        accountLabel: null,
      };
      function Probe() {
        observed = useAppAccountIdentity();
        return null;
      }
      const screen = await renderScreen(<Probe />);
      expect(observed).toEqual({ accountId: 'acct-1', accountLabel: 'Ada' });
      const readsAfterMount = profileNameReads;

      for (let i = 0; i < 30; i += 1) {
        await act(async () => {
          storage.setState({
            sessionMessages: { ...storage.getState().sessionMessages },
            machines: { ...storage.getState().machines },
          });
        });
      }

      // Scoped to profile.{id,name,username}: 0 selector evaluations on unrelated store mutations.
      expect(profileNameReads).toBe(readsAfterMount);
      await screen.unmount();
    } finally {
      await act(async () => {
        storage.setState(previous, true);
      });
    }
  });

  it('MachineSignInsSection registers 0 unscoped storage subscriptions and stays quiet on profile/settings churn', async () => {
    const previous = storage.getState();
    const subscribeSpy = vi.spyOn(storage, 'subscribe');
    try {
      let commits = 0;
      const screen = await renderScreen(
        <React.Profiler id="machine-sign-ins" onRender={() => { commits += 1; }}>
          <MachineSignInsSection
            serverId="srv-1"
            machineId="machine-1"
            machineName="Devbox"
            presented
            editable
          />
        </React.Profiler>,
      );

      const unscoped = subscribeSpy.mock.calls.filter((call) => call[1] === undefined);
      expect(unscoped).toHaveLength(0);

      const commitsAfterMount = commits;
      for (let i = 0; i < 10; i += 1) {
        await act(async () => {
          storage.setState({
            profile: { ...storage.getState().profile, connectedAccountsV4: [] },
            settings: {
              ...storage.getState().settings,
              connectedServicesDefaultProfileByServiceId: { [`svc-${i}`]: `acct-${i}` },
            },
          });
        });
      }
      expect(commits).toBe(commitsAfterMount);
      await screen.unmount();
    } finally {
      storage.setState(previous, true);
    }
  });

  it('AgentSignInTerminal and MachineInstallablesSection do not wake on 20s machine heartbeat or daemonState updates', async () => {
    const previous = storage.getState();
    try {
      const baseMachine = createMachineFixture({
        id: 'machine-hb',
        active: true,
        activeAt: 1_000,
        metadata: {
          ...createMachineFixture({ id: 'machine-hb' }).metadata!,
          username: 'alice',
          homeDir: '/home/alice',
        },
      });
      storage.setState({
        machines: { 'machine-hb': baseMachine },
        machineListByServerId: { 'srv-1': [baseMachine] },
      });

      let terminalCommits = 0;
      let installablesCommits = 0;

      const screen = await renderScreen(
        <>
          <React.Profiler id="agent-sign-in-terminal" onRender={() => { terminalCommits += 1; }}>
            <AgentSignInTerminal
              serverId="srv-1"
              machineId="machine-hb"
              machineName="Devbox"
              agentId="claude"
              agentTitle="Claude"
              layout="pane"
              onClose={() => {}}
            />
          </React.Profiler>
          <React.Profiler id="machine-installables" onRender={() => { installablesCommits += 1; }}>
            <MachineInstallablesSection
              serverId="srv-1"
              machineId="machine-hb"
              machineSentenceName="Devbox"
            />
          </React.Profiler>
        </>,
      );

      const terminalAfterMount = terminalCommits;
      const installablesAfterMount = installablesCommits;

      for (let tick = 1; tick <= 15; tick += 1) {
        await act(async () => {
          const updated = {
            ...baseMachine,
            activeAt: 1_000 + tick * 20_000,
            updatedAt: 1_000 + tick * 20_000,
            daemonStateVersion: tick,
            daemonState: { cliVersion: `0.3.${tick}` } as never,
          };
          storage.setState({
            machines: { 'machine-hb': updated },
            machineListByServerId: { 'srv-1': [updated] },
          });
        });
      }

      expect(terminalCommits).toBe(terminalAfterMount);
      expect(installablesCommits).toBe(installablesAfterMount);
      await screen.unmount();
    } finally {
      storage.setState(previous, true);
    }
  });

  it('reconcileMachineCollection indexes previous sections and presetSections in O(N) instead of O(N^2) scans', () => {
    const count = 400;
    const makeSections = (): MachineCollectionSection[] =>
      Array.from({ length: count }, (_, idx) => ({
        key: `section-${idx}`,
        serverId: `srv-${idx}`,
        title: `Home ${idx}`,
        status: 'idle' as const,
        rows: [],
      }));

    let sectionIndexReads = 0;
    const rawPrevSections = makeSections();
    const countedPrevSections = new Proxy(rawPrevSections, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          sectionIndexReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const previous: MachineCollection = {
      count: 0,
      machineCount: 0,
      firstAnswerPending: false,
      sections: countedPrevSections,
      presetSections: [],
    };
    const next: MachineCollection = {
      count: 0,
      machineCount: 0,
      firstAnswerPending: false,
      sections: makeSections(),
      presetSections: [],
    };

    const reconciled = reconcileMachineCollection(previous, next);
    expect(reconciled).toBe(previous);
    // O(N) map construction + reconcileStableRows stays strictly linear (<= 5 * N vs ~80,000 for O(N^2)).
    expect(sectionIndexReads).toBeLessThanOrEqual(count * 5);
  });
});
