import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import {
  listBundledBotTemplates,
  readBundledBotTemplate,
} from '@happier-dev/plugins-bot-templates/catalog';
import type { BotTemplatePreviewResultV1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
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
const BOT_CARD_MIN_WIDTH = 300;
const BOT_CARD_MARK_PX = 32;
const noop = () => {};

/**
 * Dev-only: Store › Bots, the template page, New bot and the living-Bot cards through their real owners on the bundled
 * templates, for side-by-side comparison with lab session-orchestration-1126. `?scene=store|template|newbot|cards|phone`.
 * Never linked from product surfaces; nothing here writes.
 */
export default function BotsSurfacesSpecimen(
  props: Readonly<{ scene: string }>,
) {
  if (props.scene === 'template')
    return <TemplateScene contributionId="pr-reviewer" />;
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
        minCardWidth={BOT_CARD_MIN_WIDTH}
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

function TemplateScene(props: Readonly<{ contributionId: string }>) {
  const preview = useBundledPreview(props.contributionId);
  const mounted = useMountedActionExecution(SPECIMEN_SERVER);
  // Make my own reads as it does for a signed-in person; the specimen never creates anything.
  const execution = React.useMemo(
    () => ({ ...mounted, ready: true }),
    [mounted],
  );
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
  if (!preview) return null;
  return (
    <BotTemplateRecipientBody
      reader={reader}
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
