import { resolveBuiltinWorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ManagedRunMiniMap } from '@/components/sessions/work/WorkItemRow';
import { WorkflowRunReferenceCard } from '@/components/sessions/transcript/references/WorkflowRunActionResultReference';
import { SessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { createReadOnlySessionTranscriptSource } from '@/components/sessions/transcript/source/readOnlySessionTranscriptSource';
import { WorkflowRunFold } from '@/components/sessions/transcript/turns/WorkflowRunFold';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { WorkflowFlowView } from '@/components/workflows/flow/WorkflowFlowView';
import { projectWorkflowFlow } from '@/components/workflows/flow/workflowFlowProjection';
import { createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { getStorage, useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { publishOpenedWorkflowRunDetail } from '@/sync/engine/workflows/refreshWorkflowRun';

/**
 * Dev-only: the small Workflow maps inside a Session, drawn by their real owners: the card of a started Run, a Review
 * round and a Run that writes here. Below them the same Workflow as its Run's page draws it at this width. No Run starts.
 */
const step = (id: string, name: string) => ({ kind: 'step' as const, id, name, document: { text: name, references: [], attachments: [] }, input: [], result: { kind: 'text' as const } });
const always = { kind: 'compare' as const, operator: 'eq' as const, left: { kind: 'literal' as const, value: 1 }, right: { kind: 'literal' as const, value: 1 } };
/** Step names in long words, one alternative inside the other. */
const LONG_WORDS = { version: 1, inputs: [], defaults: {}, blocks: [step('read', 'Kundenbewertungen zusammenfassen'),
    { kind: 'if', id: 'good', name: 'Wenn die Zusammenfassung vollständig ist', when: always,
        then: [step('send', 'Abschlussbenachrichtigung verschicken')],
        otherwise: [{ kind: 'if', id: 'again', name: 'Wenn noch Bestellungen fehlen', when: always,
            then: [step('ask', 'Lagerverwaltung benachrichtigen')], otherwise: [step('stop', 'Veröffentlichung zurückstellen')] }] }] } as unknown as WorkflowDefinitionV1;
const keepGoing = resolveBuiltinWorkflowDefinitionV1('keep-going')!.definition;
const review = resolveBuiltinWorkflowDefinitionV1('review-and-converge')!.definition;

const invocation = (id: string, parentRecordId: string | null, memberOrdinal: number, lifecycle: 'completed' | 'skipped' | 'running') =>
    createWorkflowInvocationIndexFixture({ id, parentRecordId, memberOrdinal: String(memberOrdinal), sequence: '0', lifecycle });
const RUNS = [
    { id: 'specimen-card-goal', title: 'Keep going until done', definition: keepGoing, ref: 'builtin:keep-going' },
    { id: 'specimen-card-words', title: 'Kundenbewertungen', definition: LONG_WORDS, ref: null },
    { id: 'specimen-card-review', title: 'Review and converge', definition: review, ref: 'builtin:review-and-converge' },
] as const;

const styles = StyleSheet.create(theme => ({
    root: { flex: 1, backgroundColor: theme.colors.surface.base },
    content: { padding: theme.space.s16, gap: theme.space.s24, width: '100%', maxWidth: 760, alignSelf: 'center' },
}));

export function WorkflowCardsSpecimen() {
    const scope = useActiveServerAccountScope();
    const source = React.useMemo(() => ({ ...createReadOnlySessionTranscriptSource({ sessionId: 'specimen-cards', messages: [], agentState: null, metadata: null, reducerState: null }),
        kind: 'app' as const, serverId: scope?.serverId ?? null, navigate: () => {} }), [scope?.serverId]);
    const [ready, setReady] = React.useState(false);
    React.useEffect(() => {
        if (!scope) return;
        for (const { id, title, definition, ref } of RUNS) {
            const run = createWorkflowRunSummaryFixture({ id, state: 'running', ownerAccountId: scope.accountId, stepProgress: { completed: 3, total: 7 } });
            publishOpenedWorkflowRunDetail({ run, definition, authoredDefinition: definition, displayMetadata: { v: 1, title },
                acceptedContext: { source: ref ? { kind: 'catalog', ref } : { kind: 'authored' }, inputs: {} },
                callerAccess: { historyOnly: false, canEdit: true }, result: undefined } as never, scope);
            getStorage().getState().applyWorkflowRunInvocationPage({ scope, runId: id, nextCursor: null, parentRevision: run.revision, mode: 'replace',
                invocations: [invocation(`${id}-root`, null, 0, 'running'), invocation(`${id}-0`, `${id}-root`, 0, 'completed')].map(row => ({ ...row, runId: id })) });
        }
        setReady(true);
    }, [scope]);
    const serverId = scope?.serverId ?? null;
    if (!ready || serverId === null) return null;
    return <SessionTranscriptSourceProvider source={source as never}>
        <ScrollView testID="workflow-cards-specimen" style={styles.root} contentContainerStyle={styles.content}>
            <WorkflowRunReferenceCard reference={{ runId: RUNS[0].id } as never} serverId={serverId} />
            <WorkflowRunReferenceCard reference={{ runId: RUNS[1].id } as never} serverId={serverId} />
            <WorkflowRunFold turnId="review" run={{ runId: RUNS[2].id, turnCount: 0 } as never} serverId={serverId}>{null}</WorkflowRunFold>
            <ItemGroup title="Writes here"><View testID="workflow-cards-writes"><ManagedRunMiniMap runId={RUNS[0].id} serverId={serverId} testIDPrefix="writes-here" onOpen={() => {}} /></View></ItemGroup>
            {RUNS.slice(0, 2).map(({ id, definition }) => <View key={id} testID={`page-${id}`}><WorkflowFlowView projection={projectWorkflowFlow(definition, undefined, undefined, { presentation: 'run' })} selectedNodeId={null} testIDPrefix={`page-map-${id}`} /></View>)}
        </ScrollView>
    </SessionTranscriptSourceProvider>;
}
