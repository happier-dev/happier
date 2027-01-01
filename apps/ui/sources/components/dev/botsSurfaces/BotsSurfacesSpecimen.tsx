import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import {
  listBundledBotTemplates,
  readBundledBotTemplate,
} from '@happier-dev/plugins-bot-templates/catalog';
import type { BotTemplatePreviewResultV1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import { useSpecimenBotTemplateExecution } from '@/components/dev/botTemplates/useSpecimenBotTemplateExecution';
import { openSpecimenBotDraft } from '@/components/dev/sessions/openSpecimenBotDraft';
import type { BotDraftNeed, BotTemplateTryModel } from '@/components/sessions/bots/draft/botTemplateDraftModel';
import { BotTemplateRecipientBody } from '@/components/sessions/bots/templates/BotTemplateRecipientScreen';
import { openNewBotChooser } from '@/components/sessions/bots/newBot/openNewBotChooser';
import { BundledBotTemplateSection } from '@/components/store/BundledBotTemplateSection';
import { StoreKindFrame } from '@/components/store/StoreKindPage';
import type { ToolCall } from '@happier-dev/session-core/messages';
import { MemoryMutationActionResultReference } from '@/components/sessions/transcript/references/MemoryMutationActionResultReference';
import { AutomationDraftActionResultReference } from '@/components/sessions/transcript/references/AutomationDraftActionResultReference';
import { createReadOnlySessionTranscriptSource } from '@/components/sessions/transcript/source/readOnlySessionTranscriptSource';
import { SessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';

const SPECIMEN_SERVER = 'specimen';
const BOT_CARD_MARK_PX = 32;
const noop = () => {};

/**
 * Dev-only: Store › Bots, the template page, New bot and the living-Bot cards through their real owners on the bundled
 * templates, for side-by-side comparison with lab session-orchestration-1126. `?scene=store|template[:<template id>]|newbot|cards|phone`.
 * Never linked from product surfaces; nothing here writes.
 */
export default function BotsSurfacesSpecimen(
  props: Readonly<{ scene: string }>,
) {
  const [scene, contributionId] = props.scene.split(':');
  if (scene === 'template')
    return <TemplateScene contributionId={contributionId ?? 'pr-reviewer'} />;
  if (props.scene === 'newbot') return <NewBotScene />;
  if (props.scene === 'cards') return <CardsScene />;
  return <StoreScene />;
}

function StoreScene() {
  const [query, setQuery] = React.useState('');
  return (
    <StoreKindFrame kind="bot" query={query} onQueryChange={setQuery} presented>
      <BundledBotTemplateSection
        query={query}
        presented
        open={noop}
        markSize={BOT_CARD_MARK_PX}
      />
    </StoreKindFrame>
  );
}

function useBundledPreview(
  contributionId: string,
): BotTemplatePreviewResultV1 | null {
  return React.useMemo(() => {
    const entry = listBundledBotTemplates().find(
      (template) => template.source.contributionId === contributionId,
    );
    const resolved = entry ? readBundledBotTemplate(entry.source) : null;
    return resolved
      ? ({
          source: resolved.source,
          release: resolved.release,
        } as BotTemplatePreviewResultV1)
      : null;
  }, [contributionId]);
}

/** Long enough to see a sign-in or an answer on its way. */
const SPECIMEN_WAIT_MS = 1500;

/** Every account the template needs can be given here, and taken back. */
function useSpecimenSetup(preview: BotTemplatePreviewResultV1 | null) {
  const [states, setStates] = React.useState<Readonly<Record<string, 'working' | 'ready' | undefined>>>({});
  const set = (key: string, state?: 'working' | 'ready') => setStates((all) => ({ ...all, [key]: state }));
  const needs = (preview?.release.content.needs.connectedAccounts ?? []).map((need): BotDraftNeed => {
    const key = `account:${need.key}`;
    const state = states[key] ?? 'missing';
    return { key, kind: 'account', name: need.name, serviceId: need.serviceId, purpose: need.purpose, requirement: need.requirement,
      state, canRepair: true, ...(state === 'ready' ? { connectedAs: 'nora-littlekiln', onRemove: () => set(key) } : {}) };
  });
  return { needs, onRepair: (key: string) => { set(key, 'working'); setTimeout(() => set(key, 'ready'), SPECIMEN_WAIT_MS); } };
}

/** Answers every question the same way; one that holds "fail" is refused. */
function useSpecimenTry(): BotTemplateTryModel {
  const [state, setState] = React.useState<BotTemplateTryModel['state']>({ kind: 'idle' });
  return { agentName: 'Claude', state, ask: (question) => {
    setState({ kind: 'asking', question });
    setTimeout(() => setState(question.includes('fail') ? { kind: 'failed', question, error: { code: 'execution_run_failed' } }
      : { kind: 'answered', question, answer: 'I’d compare the last run that failed with the last one that passed.\n\nThen I’d show you the first line that differs, and the **smallest** change that repairs it.' }), SPECIMEN_WAIT_MS);
  } };
}

function TemplateScene(props: Readonly<{ contributionId: string }>) {
  const preview = useBundledPreview(props.contributionId);
  const execution = useSpecimenBotTemplateExecution();
  const reader = React.useMemo(
    () => ({
      preview,
      failed: false,
      refusal: null,
      reload: async () => null,
      execution,
    }),
    [preview, execution],
  );
  const setup = useSpecimenSetup(preview);
  const tryIt = useSpecimenTry();
  if (!preview) return null;
  return (
    <BotTemplateRecipientBody
      setup={setup}
      tryIt={tryIt}
      reader={reader}
      onMakeOwn={openSpecimenBotDraft}
      source={preview.source}
      serverId={SPECIMEN_SERVER}
    />
  );
}

/** New bot through its real modal owner (the roster's own opener), opened once on arrival. */
function NewBotScene() {
    React.useEffect(() => { openNewBotChooser(PassThrough); }, []);
    return <View style={styles.fill} />;
}

function PassThrough(props: Readonly<{ children: React.ReactNode }>) {
    return <>{props.children}</>;
}

/** A completed Happier Action call, as the transcript holds it. */
function actionTool(actionId: string, input: unknown, result: unknown): ToolCall {
    return { name: 'mcp__happier__action_execute', state: 'completed', createdAt: 0, startedAt: 0, completedAt: 0,
        description: null, input: { actionId, input }, result: { ok: true, result } };
}

/** Release captain remembers what the person just asked (lab M1). */
const MEMORY_TOOL = actionTool('memory.remember', { text: 'Ask before sending a build to TestFlight testers.' }, {
    ok: true, artifactId: 'specimen-memory', factId: 'fact-testflight',
    revision: { headerVersion: 1, bodyVersion: 14 },
    receipt: { changes: [{ kind: 'added', factId: 'fact-testflight' }],
        undo: { artifactId: 'specimen-memory', bodyVersion: 13, expectedRevision: { headerVersion: 1, bodyVersion: 14 } } },
});

/** "Check CI every weekday at 9", drafted off (lab A5). */
const AUTOMATION_TOOL = actionTool('workflow.trigger.add', {}, {
    set: { automationId: 'specimen-ci', revision: 7, enabled: true, health: 'available', scopeSessionId: 'specimen-release-captain',
        target: { kind: 'inline', definition: { version: 1, inputs: [], blocks: [{ kind: 'step', id: 'ci', name: 'Check CI',
            document: { text: 'Check CI on main every weekday at 09:00 and tell me here only when a run failed.', references: [], attachments: [] },
            input: [], result: { kind: 'text' } }] } },
        triggers: [{ id: 'specimen-ci-weekday', revision: 2, kind: 'schedule', enabled: false, createdAt: 10, updatedAt: 20,
            nextRunAt: null, triggerDefinitionEnvelope: null,
            schedule: { kind: 'cron', scheduleExpr: '0 9 * * 1-5', everyMs: null, timezone: 'Europe/Amsterdam' } }] },
    triggerId: 'specimen-ci-weekday', triggerRevision: 2,
});

/** The living-Bot transcript cards at the transcript's column width, light or dark by the browser's scheme. */
function CardsScene() {
    const source = React.useMemo(() => ({
        ...createReadOnlySessionTranscriptSource({ sessionId: 'specimen-release-captain', serverId: SPECIMEN_SERVER,
            messages: [], agentState: null, metadata: null, reducerState: null }),
        kind: 'app' as const, navigate: () => {},
    }), []);
    return <SessionTranscriptSourceProvider source={source}>
        <ScrollView style={styles.pane} contentContainerStyle={styles.transcript}>
            <View style={styles.column}>
                <MemoryMutationActionResultReference tool={MEMORY_TOOL} serverId={SPECIMEN_SERVER} />
                <AutomationDraftActionResultReference tool={AUTOMATION_TOOL} serverId={SPECIMEN_SERVER} />
            </View>
        </ScrollView>
    </SessionTranscriptSourceProvider>;
}

const styles = StyleSheet.create((theme) => ({
    fill: { flex: 1 },
    // The session pane's own ground, so the cards stand on the transcript as they do in the shell.
    pane: { flex: 1, backgroundColor: theme.colors.surface.elevated },
    transcript: { flexGrow: 1, padding: theme.space.s24 },
    // The lab transcript column (session-orchestration M1/A5): 660 wide at 1440.
    column: { width: '100%', maxWidth: 660, alignSelf: 'center', gap: theme.space.s16 },
}));
