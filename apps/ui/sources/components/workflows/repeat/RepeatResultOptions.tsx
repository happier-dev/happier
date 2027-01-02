import * as React from 'react';
import { View } from 'react-native';
import { HappierDisclosureToggle } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useSessionComputer } from '@/components/sessions/agents/presentation/useSessionComputer';
import { readSessionAgentLabel } from '@/components/sessions/companion/summary/useSessionSummaryModel';
import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { useCoreDisclosureToggleBinding } from '@/components/ui/lists/DisclosureCaret';
import { Text } from '@/components/ui/text/Text';
import { useWorkflowPlace } from '@/components/workflows/editor/WorkflowProjectTargetControl';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { useServerScopedMachine, useSession } from '@/sync/domains/state/storage';
import { isWorkflowPoolProject, readWorkflowRunMachineId } from '@/sync/domains/workflows/workflowProjectTarget';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';
import type { RepeatResultForm } from './repeatResult';
import type { RepeatResultSource } from './repeatResultSources';

export type RepeatResultFact = Readonly<{
    key: string;
    icon: React.ReactNode;
    /** In the closed line: "Nora's laptop". */
    short: string;
    title: string;
    body: string | null;
    /** Where the person changes it. */
    link?: Readonly<{ label: string; onPress: () => void }>;
}>;

/** Where the next one is made and what pays for it: the place chosen for it, else the chat's own as it is now. */
export function useRepeatResultFacts(serverId: string, sessionId: string, project: RepeatResultForm['project']): Readonly<{ facts: readonly RepeatResultFact[]; chatMachineName: string | null; machineName: string | null; machineWaits: boolean }> {
    const { theme } = useUnistyles();
    const session = useSession(sessionId, serverId);
    const { name: chatMachineName, waits: chatMachineWaits } = useSessionComputer(sessionId, serverId);
    const chosenLabel = useServerScopedMachineLabel(serverId, project?.machineId);
    const { machineName: chosenName } = useWorkflowPlace({ target: project, machineName: chosenLabel });
    const machineName = project ? chosenName : chatMachineName;
    // A computer somebody turns on is waited for; a cloud computer is woken for the work.
    const made = project !== null && (isWorkflowPoolProject(project) || project.sessionPlacement?.kind === 'preset');
    const chosenMachineWaits = useServerScopedMachine(serverId, made ? null : readWorkflowRunMachineId(project), isTurnedOnByHand);
    const machineWaits = project ? chosenMachineWaits : chatMachineWaits;
    const agent = session ? readSessionAgentLabel(session) : null;
    const agentId = session ? readSessionPresentationAgentId(session) : null;
    const facts = React.useMemo((): RepeatResultFact[] => describeRepeatResultFacts({ machineName, machineWaits, agent, agentId, color: theme.colors.text.secondary }),
        [agent, agentId, machineName, machineWaits, theme]);
    return { facts, chatMachineName, machineName, machineWaits };
}

const isTurnedOnByHand = (machine: Machine | null): boolean => machine !== null && !machine.managedMachineRef;

export function describeRepeatResultFacts(input: Readonly<{ machineName: string | null; machineWaits: boolean; agent: string | null; agentId: string | null; color: string }>): RepeatResultFact[] {
    const { machineName, agent } = input;
    return [
        ...(machineName ? [{ key: 'computer', icon: <Icon name="laptop" size={18} color={input.color} />, short: machineName,
            title: t('repeatResult.worksOn', { computer: machineName }), body: input.machineWaits ? t('repeatResult.worksOnBody') : null }] : []),
        ...(agent ? [{ key: 'account', icon: <AgentMarkGlyph agentId={input.agentId} size={18} />, short: t('repeatResult.account', { agent }),
            title: t('repeatResult.paidBy', { agent }), body: t('repeatResult.paidByBody') }] : []),
    ];
}

/** Rarely changed, so closed: where it works, what pays for it, and what else its window offers. */
export function RepeatResultOptions(props: Readonly<{
    testID: string;
    facts: readonly RepeatResultFact[];
    /** What the finished one was made from; its next ones are made from the same. */
    sources?: readonly RepeatResultSource[];
    more?: React.ReactNode;
    moreSummary?: string | null;
}>) {
    const { theme } = useUnistyles();
    const disclosure = useCoreDisclosureToggleBinding();
    const [open, setOpen] = React.useState(false);
    if (props.facts.length === 0 && !props.more) return null;
    const summary = [...props.facts.map(fact => fact.short), props.moreSummary].filter(Boolean).join(', ');
    return <View style={styles.options}>
        <HappierDisclosureToggle testID={`${props.testID}.options`} size="body" labelEmphasis="strong" label={t('repeatResult.options')} open={open} onPress={() => setOpen(value => !value)}
            caret={disclosure.renderCaret(open)} focusColor={disclosure.focusColor} {...(open || !summary ? {} : { summary })} />
        {open ? <View style={styles.facts}>
            {props.sources?.length ? <FactRow testID={`${props.testID}.fact-sources`} icon={<Icon name="file-text" size={18} color={theme.colors.text.secondary} />}
                title={t('repeatResult.readsSame')} body={joinList(props.sources.map(source => source.name))} /> : null}
            {props.facts.map(fact => <FactRow key={fact.key} testID={`${props.testID}.fact-${fact.key}`} icon={fact.icon} title={fact.title} body={fact.body} link={fact.link} />)}
            {props.more}
        </View> : null}
    </View>;
}

function FactRow(props: Readonly<{ testID: string; icon: React.ReactNode; title: string; body: string | null; link?: RepeatResultFact['link'] }>) {
    return <View testID={props.testID} style={styles.fact}>
        {props.icon}
        <View style={styles.words}>
            <Text variant="label">{props.title}</Text>
            {props.body ? <Text variant="body" style={styles.quiet}>{props.body}</Text> : null}
            {props.link ? <TextLinkButton testID={`${props.testID}-link`} tone="link" label={props.link.label} onPress={props.link.onPress} /> : null}
        </View>
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    options: { marginTop: theme.space.s12 },
    facts: { paddingLeft: theme.space.s20, paddingTop: theme.space.s20, gap: theme.space.s12 },
    fact: { flexDirection: 'row', gap: 11 },
    words: { flex: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary },
}));
