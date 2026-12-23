import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { updateMachineAddFlowDraft } from './machineAddFlowStore';

const localParams = vi.hoisted(() => ({ current: {} as Record<string, string | undefined> }));
const capturedFlowServerIds = vi.hoisted(() => [] as Array<string | undefined>);

vi.mock('@react-navigation/native', () => ({
  useIsFocused: () => true,
}));

vi.mock('@/sync/domains/server/serverRuntime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/sync/domains/server/serverRuntime')>();
  return {
    ...actual,
    useActiveServerSnapshot: () => ({ serverId: 'home-a', serverUrl: 'https://home-a.test', generation: 1 }),
  };
});

vi.mock('@/sync/domains/server/serverProfiles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/sync/domains/server/serverProfiles')>();
  return {
    ...actual,
    getServerProfileById: (id: string) => ({ id, name: id === 'home-b' ? 'Home B' : 'Home A', serverUrl: `https://${id}.test` }),
    areServerProfileIdentifiersEquivalent: (a?: string | null, b?: string | null) => a === b,
  };
});

vi.mock('./useMachineAddFlow', async () => {
  const actual = await vi.importActual<typeof import('./useMachineAddFlow')>('./useMachineAddFlow');
  return {
    ...actual,
    useMachineAddFlow: (options: { serverId?: string }) => {
      capturedFlowServerIds.push(options.serverId);
      return {
        paths: [],
        selectedPath: 'ssh',
        selectPath: vi.fn(),
        creating: false,
        setCreating: vi.fn(),
        arrivedMachine: null,
        hasActiveWork: false,
        draft: { serverId: undefined },
        command: '',
        refreshCommand: vi.fn(),
        sshTask: { status: 'idle' },
        approval: { approvalPending: false },
      };
    },
  };
});

vi.mock('./MachineAddForm', () => ({
  MachineAddForm: () => null,
  MachineAddFormWithFlow: () => null,
  useMachineAddPushesWays: () => false,
}));
vi.mock('./MachineAddFlowPage', () => ({
  MachineAddFlowPage: () => null,
}));

installApprovalCommonModuleMocks({
  router: async () => ({
    useLocalSearchParams: () => localParams.current,
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
    useNavigation: () => ({ addListener: () => () => {}, getParent: () => undefined }),
  }),
  text: async () => vi.importActual<typeof import('@/text')>('@/text'),
});

const { MachineAddDraftScreen } = await import('./MachineAddDraftScreen');

afterEach(() => {
  standardCleanup();
  updateMachineAddFlowDraft(current => ({ ...current, serverId: null }));
  localParams.current = {};
  capturedFlowServerIds.length = 0;
});

describe('MachineAddDraftScreen requested serverId without path=create', () => {
  it('honors the link serverId when no unfinished connection draft exists', async () => {
    localParams.current = { serverId: 'home-b' };
    const screen = await renderScreen(<MachineAddDraftScreen />);
    try {
      expect(capturedFlowServerIds.at(-1)).toBe('home-b');
    } finally {
      await screen.unmount();
    }
  });

  it('keeps an unfinished connection draft Home over a different link serverId when path is not create', async () => {
    updateMachineAddFlowDraft(current => ({ ...current, serverId: 'home-a' }));
    localParams.current = { serverId: 'home-b' };
    const screen = await renderScreen(<MachineAddDraftScreen />);
    try {
      expect(capturedFlowServerIds.at(-1)).toBe('home-a');
    } finally {
      await screen.unmount();
    }
  });
});
