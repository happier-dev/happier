import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

vi.mock('socket.io-client', async (importOriginal) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(importOriginal),
);
import { HAPPIER_REPLAY_MIN_SEED_CHARS } from '@happier-dev/protocol/sessions/replay-seed-budget';
import { renderScreen as renderBaseScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { settingsParse } from '@/sync/domains/settings/settings';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import {
  installSessionSettingsEntryModuleMocks,
  resetSessionSettingsEntryState,
  sessionSettingsEntryState,
} from './sessionSettingsEntryTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Settings → Session → Side questions (PLAN 2026-11-29 F5): who answers (Same as this session, or any
 * runner) with its one permission field, Replay's strategy and size bound, and transcript access. Each
 * committed gesture is one Account settings write through the real settings owner.
 */
installSessionSettingsEntryModuleMocks({
  reactNative: async () => {
    const { createReactNativeWebMock } =
      await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
      View: 'View',
      useWindowDimensions: () => ({
        width: 1440,
        height: 900,
        scale: 1,
        fontScale: 1,
      }),
    });
  },
});
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { Item } = await import('@/components/ui/lists/Item');
const { LlmTaskRunnerPicker } =
  await import('@/components/settings/llmTasks/LlmTaskRunnerPicker');
const { SegmentedChoiceItem } =
  await import('@/components/ui/lists/SegmentedChoiceItem');
const resumeRoute = await import('@/app/(app)/settings/session/resume');
let account:
  | Awaited<ReturnType<typeof createSecretSettingsTestHarness>>
  | undefined;

vi.mock('@/agents/hooks/useEnabledAgentIds', () => ({
  useEnabledAgentIds: () => ['claude'],
}));
vi.mock(
  '@/components/sessions/new/hooks/screenModel/useNewSessionPreflightModelsState',
  () => ({
    useNewSessionPreflightModelsState: () => ({
      modelOptions: [],
      probe: { phase: 'idle', refresh: vi.fn() },
    }),
  }),
);

const executionRuns = { enabled: true };

async function renderResume() {
  account = await createSecretSettingsTestHarness({
    settings: settingsParse({
      ...sessionSettingsEntryState.settingsState,
      experiments: true,
      featureToggles: { 'execution.runs': executionRuns.enabled },
    }),
    sharedEnabled: false,
  });
  const credentials = account.credentials;
  const wrapper = ({ children }: React.PropsWithChildren) => (
    <InjectedAuthProvider credentials={credentials}>
      {children}
    </InjectedAuthProvider>
  );
  return renderBaseScreen(React.createElement(resumeRoute.default), {
    wrapper,
  });
}

type Screen = Awaited<ReturnType<typeof renderResume>>;

function sideQuestionRunner(screen: Screen) {
  return screen
    .findAllByType(LlmTaskRunnerPicker)
    .find((picker) => picker.props.task === 'side_question');
}

function sizeField(screen: Screen) {
  const row = screen
    .findAllByType(Item)
    .find(
      (node) =>
        node.props?.rightElement?.props?.testID ===
        'settings-session-sideQuestion-maxSeedChars-input',
    );
  if (!row) throw new Error('Missing the side question size field');
  return row.props.rightElement.props;
}

beforeEach(() => {
  resetSessionSettingsEntryState();
  executionRuns.enabled = true;
});

afterEach(async () => {
  await standardCleanup();
  await account?.dispose();
  account = undefined;
  resetSessionSettingsEntryState();
});

describe('Session settings: Side questions', () => {
  it('leads the runner with "Same as this session" and keeps its single permission field', async () => {
    const screen = await renderResume();
    const runner = sideQuestionRunner(screen);
    expect(runner?.props).toMatchObject({
      task: 'side_question',
      leading: 'session',
      value: { v: 1, mode: 'session' },
    });

    // Tools: the runner's one permission field, written with the leading choice kept.
    await act(async () => {
      runner!.props.onChange({
        v: 1,
        mode: 'session',
        permissionMode: 'no_tools',
      });
    });
    await vi.waitFor(() =>
      expect(storage.getState().settings.sideQuestionRunnerV1).toEqual({
        v: 1,
        mode: 'session',
        permissionMode: 'no_tools',
      }),
    );
  });

  it("uses Replay's own strategy labels and writes the side question strategy only", async () => {
    const screen = await renderResume();
    const strategy = screen
      .findAllByType(SegmentedChoiceItem)
      .find(
        (node) =>
          node.props.testIDPrefix === 'settings-session-sideQuestion-strategy',
      );
    expect(
      strategy?.props.options.map((option: { label: string }) => option.label),
    ).toEqual([
      'settingsSessionPages.resume.strategyRecent',
      'settingsSessionPages.resume.strategySummary',
    ]);
    const before = storage.getState().settings.sessionReplayStrategy;
    await act(async () => {
      strategy!.props.onChange('summary_plus_recent');
    });
    await vi.waitFor(() =>
      expect(storage.getState().settings.sideQuestionReplayStrategy).toBe(
        'summary_plus_recent',
      ),
    );
    expect(storage.getState().settings.sessionReplayStrategy).toBe(before);
  });

  it('bounds the size limit by the Replay budget owner and keeps the saved value on an invalid draft', async () => {
    const screen = await renderResume();
    await act(async () => {
      sizeField(screen).onChangeText(
        String(HAPPIER_REPLAY_MIN_SEED_CHARS + 1000),
      );
    });
    await act(async () => {
      sizeField(screen).onBlur();
    });
    await vi.waitFor(() =>
      expect(storage.getState().settings.sideQuestionReplayMaxSeedChars).toBe(
        HAPPIER_REPLAY_MIN_SEED_CHARS + 1000,
      ),
    );

    await act(async () => {
      sizeField(screen).onChangeText(String(HAPPIER_REPLAY_MIN_SEED_CHARS - 1));
    });
    await act(async () => {
      sizeField(screen).onBlur();
    });
    expect(storage.getState().settings.sideQuestionReplayMaxSeedChars).toBe(
      HAPPIER_REPLAY_MIN_SEED_CHARS + 1000,
    );
  });

  it('starts with full-transcript access enabled and lets the person turn it off', async () => {
    const screen = await renderResume();
    const toggle = screen
      .findAllByType(Item)
      .find((node) => node.props.testID === 'settings-session-sideQuestion-transcript')
      ?.props.rightElement;
    expect(toggle?.props.value).toBe(true);
    await act(async () => {
      toggle.props.onValueChange(false);
    });
    await vi.waitFor(() =>
      expect(storage.getState().settings.sideQuestionTranscriptAccess).toBe(
        false,
      ),
    );
  });

  it('says in the Answered by description whether it forks or answers from replayed context', async () => {
    const screen = await renderResume();
    // The consequence lives in Answered by's own description (lab), never in a row of its own.
    const answeredByDescription = () => screen.findAll((node) =>
      typeof node.props.testID === 'string'
      && /^settings-session-sideQuestion-runner-[A-Za-z]+-description$/.test(node.props.testID)
      && typeof node.type === 'string');
    const describedAs = (key: string) => answeredByDescription()
      .some((node) => JSON.stringify(node.props.children ?? '').includes(key));
    await vi.waitFor(() => expect(describedAs('sideQuestion.settings.sameAsSessionDescription')).toBe(true));
    await act(async () => {
      sideQuestionRunner(screen)!.props.onChange({
        v: 1,
        modelSelection: { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'default' },
      } as never);
    });
    await vi.waitFor(() => expect(describedAs('sideQuestion.settings.specificRunnerDescription')).toBe(true));
    expect(describedAs('sideQuestion.settings.sameAsSessionDescription')).toBe(false);
  });

  it('shows full-transcript access as unavailable while Tools is No tools, keeping the stored choice', async () => {
    const screen = await renderResume();
    await act(async () => {
      sideQuestionRunner(screen)!.props.onChange({ v: 1, mode: 'session', permissionMode: 'no_tools' });
    });
    await vi.waitFor(() => {
      const row = screen
        .findAllByType(Item)
        .find((node) => node.props.testID === 'settings-session-sideQuestion-transcript');
      expect(row?.props).toMatchObject({ disabled: true, subtitle: 'sideQuestion.settings.fullTranscriptNoTools' });
      expect(row?.props.rightElement.props).toMatchObject({ value: false, disabled: true });
    });
    expect(storage.getState().settings.sideQuestionTranscriptAccess).toBe(true);
  });

  it('hides the section where runs are off, since a side question is a Run', async () => {
    executionRuns.enabled = false;
    const screen = await renderResume();
    expect(sideQuestionRunner(screen)).toBeUndefined();
  });
});
