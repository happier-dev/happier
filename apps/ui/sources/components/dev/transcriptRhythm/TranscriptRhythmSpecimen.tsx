import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { Message, ToolCall } from '@happier-dev/session-core/messages';

import { ChatList } from '@/components/sessions/transcript/ChatList';
import { createReadOnlySessionTranscriptSource } from '@/components/sessions/transcript/source/readOnlySessionTranscriptSource';
import { SessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionMessagesFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { getStorage } from '@/sync/domains/state/storageStore';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useLocalSettingPreview, useSettingPreview } from '@/sync/store/settingsPreview';
import type { TranscriptDensityPreference } from '@/sync/domains/settings/transcriptDensity';

const SESSION_ID = 'dev-transcript-rhythm';
const T0 = 1_764_340_000_000;

/**
 * The real session transcript (ChatList over a local read-only history) in the transcript-follow-1128 round-3
 * rhythm: thinking, a Tool calls group, a lone tool call and prose, so each neighbour pairing draws once
 * (run → run, run → prose, prose → run, prose → prose).
 */
function createMessages(run: 'live' | 'failed' | undefined): readonly Message[] {
  let seq = 0;
  const next = () => {
    seq += 1;
    return { id: `m${seq}`, realID: `devrhythm${seq}`, localId: null, seq, createdAt: T0 + seq * 4_000 };
  };
  const user = (text: string): Message => ({ kind: 'user-text', ...next(), text });
  // A thought carries its source row's timestamps, so Compact can say how long it took ("Thought for 6s").
  const agent = (text: string, isThinking = false): Message => {
    const base = next();
    return { kind: 'agent-text', ...base, text, isThinking, ...(isThinking ? { sourceCreatedAt: base.createdAt, sourceUpdatedAt: base.createdAt + 6_000 } : {}) };
  };
  const tool = (name: string, input: Record<string, unknown>, options?: Readonly<{ description?: string; running?: boolean; failure?: string }>): Message => {
    const base = next();
    const call: ToolCall = {
      name,
      state: options?.running ? 'running' : options?.failure ? 'error' : 'completed',
      input,
      result: options?.running ? undefined : options?.failure ?? 'ok',
      createdAt: base.createdAt,
      // A call still running started moments ago, so its live line counts a real elapsed time.
      startedAt: options?.running ? Date.now() - 48_000 : base.createdAt,
      completedAt: options?.running ? null : base.createdAt + 900,
      description: options?.description ?? null,
    };
    return { kind: 'tool-call', ...base, tool: call, children: [] };
  };
  if (run === 'failed') {
    // One group whose calls failed under short and long paths: every reason stands in the same place.
    const refused = 'Invalid arguments for tool "read":\n- filePath: Required';
    return [
      user('Read the README and the pear notes in the orchard folder and report what they say.'),
      agent('I will read the two named files.', true),
      tool('Read', { file_path: 'README.md' }, { failure: refused }),
      tool('Read', { file_path: 'work/harbor-ledger/QA Orchard 31/README.md' }, { failure: refused }),
      tool('Read', { file_path: '.happier/stacks/main-live/work-harbor-ledger/QA Orchard 31/sub folder/pear.txt' }, { failure: refused }),
      tool('Read', { file_path: 'notes/pear.txt' }, { failure: 'File not found: notes/pear.txt' }),
      agent('I could not read either file: the read tool refused its arguments.'),
    ];
  }
  if (run === 'live') {
    // A turn still working: finished edits, then the suite running (#996: one live line names it in Compact).
    return [
      user('Drafts vanish when I switch accounts. Make composer drafts persist per session.'),
      agent('Looking at where the composer keeps its draft and what clears it on an account switch.', true),
      tool('Read', { file_path: 'apps/ui/sources/components/sessions/composer/useComposerDraft.ts' }),
      tool('Grep', { pattern: 'clearDraft', path: 'apps/ui/sources' }),
      agent('The draft lives in a module-level map that the account switch resets. I’ll key it by session instead.'),
      tool('Edit', { file_path: 'apps/ui/sources/sync/ops/sessionDrafts/sessionDraftRepository.ts', old_string: 'drafts.clear()', new_string: '' },
        { description: 'Key drafts by session' }),
      tool('Edit', { file_path: 'apps/ui/sources/components/sessions/composer/useComposerDraft.ts', old_string: 'a', new_string: 'b' }),
      tool('Bash', { command: 'pnpm --dir apps/ui exec vitest run sessionDrafts' }, { description: 'Run the drafts suite', running: true }),
    ];
  }
  return [
    user('Drafts vanish when I switch accounts. Make composer drafts persist per session.'),
    agent('Looking at where the composer keeps its draft and what clears it on an account switch.', true),
    tool('Read', { file_path: 'apps/ui/sources/components/sessions/composer/useComposerDraft.ts' }),
    tool('Grep', { pattern: 'clearDraft', path: 'apps/ui/sources' }),
    tool('Read', { file_path: 'apps/ui/sources/sync/ops/sessionDrafts/sessionDraftRepository.ts' }),
    tool('Bash', { command: 'pnpm --dir apps/ui exec vitest run sessionDraftRepository' }, { description: 'Run the draft repository tests' }),
    agent('The draft lives in a module-level map that the account switch resets. I’ll key it by session in the device-local store instead.'),
    tool('Edit', { file_path: 'apps/ui/sources/sync/ops/sessionDrafts/sessionDraftRepository.ts', old_string: 'drafts.clear()', new_string: '' }),
    agent('Done. Drafts survive a reload and an account switch.'),
    agent('Nothing new is sent to the server: each draft lives with its session on this device.'),
  ];
}

/**
 * A planned turn for plan-step grouping (`by_plan_step`, transcript-follow-1128 concept T): prose before the plan,
 * the plan row, two finished steps and a long third step (live: still running, so its header scrolls away and the
 * step title pins). The steps' transcript spans are what the CLI work-state owner stamps.
 */
type PlannedTurn = Readonly<{ messages: readonly Message[]; metadata: Record<string, unknown> }>;
function createPlannedTurn(plan: 'live' | 'done'): PlannedTurn {
  let seq = 0;
  const next = () => {
    seq += 1;
    return { id: `p${seq}`, realID: `devplan${seq}`, localId: null, seq, createdAt: T0 + seq * 9_000 };
  };
  const user = (text: string): Message => ({ kind: 'user-text', ...next(), text });
  // A thought carries its source row's timestamps, so Compact can say how long it took.
  const agent = (text: string, isThinking = false): Message => {
    const base = next();
    return { kind: 'agent-text', ...base, text, isThinking, ...(isThinking ? { sourceCreatedAt: base.createdAt, sourceUpdatedAt: base.createdAt + 6_000 } : {}) };
  };
  const tool = (name: string, input: Record<string, unknown>, running = false): Message => {
    const base = next();
    const call: ToolCall = {
      name, state: running ? 'running' : 'completed', input, result: running ? undefined : 'ok',
      // A call still running started moments ago, so its live line counts a real elapsed time.
      createdAt: base.createdAt, startedAt: running ? Date.now() - 48_000 : base.createdAt,
      completedAt: running ? null : base.createdAt + 900, description: null,
    };
    return { kind: 'tool-call', ...base, tool: call, children: [] };
  };
  const messages: Message[] = [
    user('Settings sheets lose their scroll position after a sync. Fix it and keep the tests green.'),
    agent('I’ll reproduce it first, then key the sheet by its setting, lift the draft out, and run the suite.'),
    tool('TodoWrite', { todos: [] }),
  ];
  const step1Start = seq;
  messages.push(
    agent('Reproducing with a sync while the sheet is open.', true),
    tool('Read', { file_path: 'apps/ui/sources/components/settings/SettingsSheet.tsx' }),
    tool('Bash', { command: 'pnpm --dir apps/ui exec vitest run SettingsSheet' }),
    agent('Reproduced: the sheet remounts when the settings object is replaced.'),
  );
  const step1End = seq;
  messages.push(
    tool('Edit', { file_path: 'apps/ui/sources/components/settings/SettingsSheet.tsx', old_string: 'key={settings}', new_string: 'key={settingId}' }),
    tool('Read', { file_path: 'apps/ui/sources/sync/store/settingsReadHooks.ts' }),
    agent('Keyed by the setting id, so a sync no longer remounts it.'),
  );
  const step2End = seq;
  messages.push(agent('Lifting the draft out of the sheet so it survives a remount.'));
  const files = ['useSettingDraft.ts', 'SettingsSheet.tsx', 'SettingRow.tsx', 'settingsPreview.ts', 'SettingsSheet.test.tsx', 'settingDraftStore.ts'];
  files.forEach((file) => messages.push(tool('Read', { file_path: `apps/ui/sources/components/settings/${file}` })));
  messages.push(agent('The draft now lives in the device-local store, keyed by the setting.'));
  files.slice(0, 4).forEach((file) => messages.push(tool('Edit', { file_path: `apps/ui/sources/components/settings/${file}`, old_string: 'a', new_string: 'b' })));
  messages.push(tool('Bash', { command: 'pnpm --dir apps/ui run typecheck' }, plan === 'live'));
  const step3End = seq;
  if (plan === 'done') {
    messages.push(tool('Bash', { command: 'pnpm --dir apps/ui exec vitest run settings' }));
    messages.push(agent('Fixed. The sheet keeps its scroll and its draft through a sync, and the settings suite passes.'));
  }
  const item = (index: number, title: string, status: string, startedSeq?: number, completedSeq?: number) => ({
    id: `todo:${index}`, kind: 'todo', origin: 'vendor', status, title, updatedAt: T0, order: index,
    ...(startedSeq === undefined ? {} : { startedSeq }), ...(completedSeq === undefined ? {} : { completedSeq }),
  });
  const items = [
    item(0, 'Reproduce the lost scroll', 'complete', step1Start, step1End),
    item(1, 'Key the sheet by its setting', 'complete', step1End, step2End),
    item(2, 'Lift the draft out of the sheet', plan === 'live' ? 'active' : 'complete', step2End, plan === 'live' ? undefined : step3End),
    item(3, 'Run the settings suite', plan === 'live' ? 'pending' : 'complete', plan === 'live' ? undefined : step3End, plan === 'live' ? undefined : seq),
  ];
  return {
    messages,
    metadata: { sessionWorkStateV1: { v: 1, backendId: 'claude', updatedAt: T0, items } },
  };
}

function publishToSessionStore(messages: readonly Message[]) {
  getStorage().setState((state) => ({
    sessionMessages: {
      ...state.sessionMessages,
      [SESSION_ID]: createSessionMessagesFixture({
        messagesById: Object.fromEntries(messages.map((message) => [message.id, message])),
        messageIdsOldestFirst: messages.map((message) => message.id),
        isLoaded: true,
      }),
    },
  }));
}

/** A finished call the running turn adds a few seconds after the page opens (`grow`): a new row under the person's open/fold choices. */
function createGrownRow(messages: readonly Message[]): Message {
  const last = messages[messages.length - 1]!;
  const seq = (last.seq ?? messages.length) + 1;
  const createdAt = last.createdAt + 4_000;
  const call: ToolCall = {
    name: 'Read', state: 'completed', input: { file_path: 'apps/ui/sources/sync/store/settingsReadHooks.ts' }, result: 'ok',
    createdAt, startedAt: createdAt, completedAt: createdAt + 900, description: null,
  };
  return { kind: 'tool-call', id: `grown${seq}`, realID: `devgrown${seq}`, localId: null, seq, createdAt, tool: call, children: [] };
}

/**
 * `plan`: draw a planned turn grouped by its plan steps (previews the `by_plan_step` setting, never saves it).
 * `density`: preview this device's transcript density (#996) without saving it. `run=live`: a turn still running; `run=failed`: a group of failed calls.
 * `grow`: six seconds after opening, the turn adds one more row, so an open or folded choice can be seen to hold.
 */
export function TranscriptRhythmSpecimen(props: Readonly<{ plan?: 'live' | 'done'; density?: TranscriptDensityPreference; run?: 'live' | 'failed'; grow?: boolean }>) {
  const [planned] = React.useState(() => props.plan ? createPlannedTurn(props.plan) : null);
  const [messages] = React.useState(() => planned?.messages ?? createMessages(props.run));
  const previewGroupStrategy = useSettingPreview('transcriptTurnToolCallsGroupStrategy');
  React.useLayoutEffect(() => {
    if (planned) previewGroupStrategy('by_plan_step');
  }, [planned, previewGroupStrategy]);
  const previewDensity = useLocalSettingPreview('transcriptDensity');
  React.useLayoutEffect(() => {
    if (props.density) previewDensity(props.density);
  }, [previewDensity, props.density]);
  const [session] = React.useState(() => createSessionFixture({
    id: SESSION_ID,
    seq: messages.length,
    createdAt: T0,
    updatedAt: T0 + messages.length * 4_000,
    lastViewedSessionSeq: messages.length,
    ...(planned ? { metadata: { ...createSessionFixture().metadata, ...planned.metadata } as Session['metadata'] } : {}),
    ...(props.plan === 'live' || props.run === 'live' ? { thinking: true, active: true } : {}),
  }));
  const [source] = React.useState(() => createReadOnlySessionTranscriptSource({
    sessionId: SESSION_ID,
    messages,
    reducerState: null,
    metadata: session.metadata,
    agentState: null,
    historyState: { isLoaded: true, hasOlder: false, isLoadingOlder: false },
  }));
  // The transcript reads its rows from the stored Session, as for an app Session: store it first.
  const [stored, setStored] = React.useState(false);
  React.useLayoutEffect(() => {
    publishToSessionStore(messages);
    getStorage().setState((state) => ({ sessions: { ...state.sessions, [SESSION_ID]: session } }));
    setStored(true);
    return () => getStorage().setState((state) => {
      const { [SESSION_ID]: _removed, ...sessionMessages } = state.sessionMessages;
      const { [SESSION_ID]: _session, ...sessions } = state.sessions;
      return { sessionMessages, sessions };
    });
  }, [messages, session]);
  React.useEffect(() => {
    if (!props.grow || !stored) return;
    const timer = setTimeout(() => {
      const grown = [...messages, createGrownRow(messages)];
      publishToSessionStore(grown);
      getStorage().setState((state) => ({ sessions: { ...state.sessions, [SESSION_ID]: { ...session, seq: grown.length } } }));
      source.update({ messages: grown, reducerState: null, metadata: session.metadata, agentState: null,
        historyState: { isLoaded: true, hasOlder: false, isLoadingOlder: false } });
    }, 6_000);
    return () => clearTimeout(timer);
  }, [messages, props.grow, session, source, stored]);
  return (
    <View style={styles.container} testID="dev-transcript-rhythm">
      <PluginSurfaceFocusEligibilityProvider active>
        <SessionTranscriptSourceProvider source={source}>
          {stored ? <ChatList session={session} sessionSurfaceKey={JSON.stringify(['dev', SESSION_ID])} /> : null}
        </SessionTranscriptSourceProvider>
      </PluginSurfaceFocusEligibilityProvider>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface.base,
  },
}));
