import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1, type WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { WorkflowTriggerListRequestV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { SessionChooserModal } from '@/components/sessions/selection/SessionChooserModal';
import { createOpenSessionPageReader } from '@/components/sessions/selection/readSessionSelectionPage';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { PageRowDensityProvider } from '@/components/ui/lists/useResolvedItemDensity';
import { OnlyYou } from '@/components/workflows/repeat/OnlyYou';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { readDeviceTimeZone, readScheduleWhen } from '@/components/workflows/triggers/sessionTriggerForm';
import { ScheduleRows } from '@/components/workflows/triggers/TriggerPopover';
import { TriggerRunsOnRow } from '@/components/workflows/triggers/TriggerRunsOnRow';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { addWorkflowTrigger, updateWorkflowTrigger, writeAccountTriggerEnabled } from '@/sync/domains/workflows/workflowTriggerActions';
import { useActiveServerAccountScopeLifetime, useSessionDisplayNameSource } from '@/sync/store/hooks';
import { t } from '@/text';
import { buildMorningBriefWrite, createMorningBriefWhen, findMorningBrief, isMorningBriefOn, type MorningBriefWhen } from './morningBrief';
import { LeadMark, useLeadName } from './MorningBriefRows';

const TEST_ID = 'morning-brief';
const ACCOUNT_ALL: WorkflowTriggerListRequestV1 = { scope: 'account_all' };

/** The person's brief as it is saved, from the Account's one shared trigger read. */
export function useMorningBriefSchedule() {
    const read = useWorkflowTriggerSets(ACCOUNT_ALL);
    return { ...read, schedule: React.useMemo(() => findMorningBrief(read.sets), [read.sets]) };
}

export function showMorningBriefSheet(): void {
    Modal.show({ component: MorningBriefSheet, webPlacement: 'top', props: {},
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md' }, testID: TEST_ID } });
}

function showLeadChooser(serverId: string, chosen: readonly string[], onChoose: (leads: readonly string[]) => void): void {
    Modal.show({ component: SessionChooserModal, props: {
        testID: `${TEST_ID}.leads`, serverIds: [serverId], readPage: createOpenSessionPageReader(serverId, { allowV1Fallback: false }), rowPresentation: 'inline', liveRowDetails: true,
        title: t('morningBrief.which'), searchPlaceholder: t('transcript.selection.sendTo.searchPlaceholder'),
        emptyStateLabel: t('morningBrief.noLeads'), onSelectSession: ({ sessionId }) => onChoose([sessionId]), onDismiss: () => {},
        multipleSelect: { subtitle: t('morningBrief.whichBody'), submitLabel: t('common.done'), submitIcon: 'check',
            initial: chosen.map(sessionId => ({ serverId, sessionId })), onSubmit: targets => onChoose(targets.map(target => target.sessionId)) },
    } });
}

/** "Which leads?", when, and on which computer: one private brief that comes by itself. */
function MorningBriefSheet({ setChrome, onClose }: CustomModalInjectedProps) {
    const gutter = useFlowSheetGutterPx();
    const lifetime = useActiveServerAccountScopeLifetime();
    const serverId = lifetime?.scope.serverId ?? '';
    const { schedule: existing, status, failure, acknowledge } = useMorningBriefSchedule();
    const on = existing !== null && isMorningBriefOn(existing);
    const [edited, setEdited] = React.useState<Readonly<{ leads?: readonly string[]; when?: MorningBriefWhen; project?: WorkflowRunsOnTargetV1 }>>({});
    const saved = React.useMemo(() => existing ? readScheduleWhen(existing.trigger.schedule) : createMorningBriefWhen(readDeviceTimeZone() ?? 'UTC'), [existing]);
    const leads = edited.leads ?? existing?.leads ?? [];
    const when = edited.when ?? saved;
    // The first lead's own computer is on when its work is; the person can say another.
    const first = useSessionDisplayNameSource(leads[0] ?? '', serverId);
    const machineId = first && resolveSessionMachineId(readSessionOwnerMetadataView(first));
    const project = edited.project ?? existing?.set.project ?? (machineId ? { machineId, directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 } : null);
    const [pending, setPending] = React.useState<'save' | 'off' | null>(null);
    const [refused, setRefused] = React.useState<string | null>(null);
    const change = (next: typeof edited) => { setRefused(null); setEdited(current => ({ ...current, ...next })); };
    const write = status === 'ready' && lifetime ? buildMorningBriefWrite({ name: t('morningBrief.name'), leads, homeId: resolvePortableServerIdentityForRoutingId(serverId) ?? serverId, when, project, existing }) : null;
    const act = async (kind: 'save' | 'off', run: () => Promise<void>) => {
        setPending(kind);
        setRefused(null);
        try { await run(); onClose(); } catch (error) { setRefused(resolveWorkflowProblemPresentation(error).message); } finally { setPending(null); }
    };
    const save = () => write && void act('save', async () => {
        const options = lifetime ? { accountLifetime: lifetime } : {};
        const { set } = write.kind === 'add' ? await addWorkflowTrigger(write.request, options) : await updateWorkflowTrigger(write.request, options);
        acknowledge(set.enabled ? set : (await writeAccountTriggerEnabled(set, null, true, lifetime)).set);
    });
    const turnOff = () => existing && void act('off', async () => { acknowledge((await writeAccountTriggerEnabled(existing.set, existing.trigger.id, false, lifetime)).set); });
    // The answers read the newest choice, so choosing a time doesn't draw the frame again.
    const answers = React.useRef({ save, turnOff });
    answers.current = { save, turnOff };
    const ready = write !== null;
    const problem = refused ?? (status === 'failed' ? resolveWorkflowProblemPresentation(failure).message : null);
    React.useEffect(() => {
        setChrome?.({ kind: 'card', header: 'question', title: t('morningBrief.name'), subtitle: t('morningBrief.setUpBody'),
            footer: <ModalCardFooterActions note={null} phoneCancel lead={problem ? undefined : <OnlyYou />} status={problem} statusTestID={`${TEST_ID}.status`} {...(problem ? { statusTone: 'danger' as const } : {})}
                cancel={on ? { testID: `${TEST_ID}.turn-off`, title: t('repeatResult.turnOff'), disabled: pending !== null, onPress: () => answers.current.turnOff() } : { onPress: onClose }}>
                <RoundButton testID={`${TEST_ID}.save`} title={on ? t('common.save') : t('repeatResult.turnOn')} loading={pending === 'save'} disabled={!ready || pending !== null} onPress={() => answers.current.save()} />
            </ModalCardFooterActions> });
    }, [on, onClose, pending, problem, ready, setChrome]);
    const choose = () => showLeadChooser(serverId, leads, next => change({ leads: next }));
    return <ListPresentationProvider value="page" pageInsets="contained" sectionRhythm="column">
        <View style={[styles.body, { paddingHorizontal: gutter }]}>
            <ItemGroup title={t('morningBrief.which')} action={leads.length ? <SectionActionButton testID={`${TEST_ID}.choose`} title={t('morningBrief.choose')} onPress={choose} /> : undefined}>
                {leads.length ? leads.map(sessionId => <LeadRow key={sessionId} sessionId={sessionId} serverId={serverId} onRemove={() => change({ leads: leads.filter(id => id !== sessionId) })} />)
                    : <Item testID={`${TEST_ID}.choose`} title={t('morningBrief.choose')} subtitle={t('morningBrief.whichBody')} subtitleLines={0} onPress={choose} />}
            </ItemGroup>
            <PageRowDensityProvider value="compact"><ItemGroup surface="none" constrainToContentWidth={false}>
                <ScheduleRows testID={`${TEST_ID}.when`} when={when} recurringOnly fieldsBeside onChange={next => { if (next.kind === 'schedule') change({ when: next }); }} />
                {leads.length ? <TriggerRunsOnRow testID={`${TEST_ID}.runs-on`} accountLifetime={lifetime} target={project} onChange={next => change({ project: next })} scheduledRuns description={t('morningBrief.runsOn')} /> : null}
            </ItemGroup></PageRowDensityProvider>
        </View>
    </ListPresentationProvider>;
}

function LeadRow({ sessionId, serverId, onRemove }: Readonly<{ sessionId: string; serverId: string; onRemove: () => void }>) {
    const name = useLeadName({ sessionId }, serverId);
    return <Item testID={`${TEST_ID}.lead.${sessionId}`} title={name} leftElement={<LeadMark sessionId={sessionId} serverId={serverId} />} showChevron={false}
        rightElement={<IconButton testID={`${TEST_ID}.lead.${sessionId}.remove`} accessibilityLabel={t('morningBrief.remove', { lead: name })} onPress={onRemove}
            iconName="x" variant="plain" />} />;
}

const styles = StyleSheet.create((theme) => ({
    body: { paddingTop: theme.space.s4, paddingBottom: theme.space.s12, gap: theme.space.s16 },
}));
