import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { EntityFlatReorderList } from '@/components/ui/treeDragDrop/ui/EntityFlatReorder';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { workflowBlockCardName } from '@/sync/domains/workflows/workflowBlockLabel';
import { addSuiteCommand, readSuiteStartingState, type SuiteMoment, type SuiteOutsideServices } from '@/sync/domains/workflows/workflowSuiteStartingState';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { t } from '@/text';
import { useHoverCapablePrimaryPointer } from '@/utils/platform/webMobileHeuristics';

import { useWorkflowEditorSelector, type WorkflowEditorDraftStore } from '../editor/workflowEditorDraftStore';
import { useCalledWorkflowNames } from '../presentation/useCalledWorkflowNames';
import { nameWorkflowTests } from '../run/workflowTestChoice';
import { SuiteMomentEntries } from './SuiteMomentEntries';
import { showSuiteServicesSheet } from './SuiteServicesSheet';
import type { SuiteSheetTarget } from './SuiteSheet';
import { SuiteStartingStateLine, SuiteStartingStateValue } from './SuiteStartingStateLine';
import { SuiteAddMenu, SuiteDataMenu, SuiteSignInMenu, useSuiteSignIns } from './SuiteStartingStateMenus';
import { asksForApp, describeServices, describeTestData, momentLabel, branchRefusal, readSuiteOffers } from './suiteStartingStatePresentation';
import type { SuitePlace, SuiteStartingStateSources } from './suiteStartingStateSources';
import { useSuiteStartingStateSources } from './useSuiteStartingStateSources';
import { useSuiteAnswerRecording, type SuiteAnswerRecording, type SuiteAnswerRuns } from './useSuiteAnswerRecording';
import { useSuiteAnswerRuns } from './useSuiteAnswerRuns';
import { useSuiteSignInImport } from './useSuiteSignInImport';
import { useSuiteStepFacts, useSuiteTestStepCounts } from './useSuiteStepFacts';
import { useSuiteStepReorder } from './useSuiteStepReorder';

const readWholeDraft = (draft: WorkflowEditorDraft) => draft;
const readServicesJson = (draft: WorkflowEditorDraft) => JSON.stringify(readSuiteStartingState(draft).services);
const readActive = (recording: SuiteAnswerRecording) => recording.active;

export type WorkflowSuiteStartingStateProps = Readonly<{
    draftStore: WorkflowEditorDraftStore;
    onChange: (next: WorkflowEditorDraft) => void;
    editable: boolean;
    testIDPrefix: string;
    /** Where the suite runs; without it the pickers ask for that first. */
    place?: SuitePlace | null;
    accountLifetime?: ServerAccountScopeLifetime | null;
    /** The suite as it is saved on the Home; without it no run can record answers. */
    suiteId?: string | null;
    issues?: ReadonlyMap<string, string>;
    /** `false` offers no sign-in; one the suite already carries still shows, and can be taken out. */
    signIn?: boolean;
    onOpenStep?: (blockId: string, anchorRef: React.RefObject<View | null>) => void;
}>;

/** What every run of a suite starts from, in its own live reads of the place it runs in. */
export function WorkflowSuiteStartingState(props: WorkflowSuiteStartingStateProps): React.ReactElement {
    const databases = useWorkflowEditorSelector(props.draftStore, draft => { const branch = branchRefusal(draft); return branch.kind === 'updated' || asksForApp(branch); });
    const sources = useSuiteStartingStateSources(props.place ?? null, props.accountLifetime, databases && props.editable);
    const testStepCounts = useSuiteTestStepCounts(props.draftStore, props.accountLifetime);
    const servicesJson = useWorkflowEditorSelector(props.draftStore, readServicesJson);
    const services = React.useMemo(() => JSON.parse(servicesJson) as SuiteOutsideServices, [servicesJson]);
    const answerRuns = useSuiteAnswerRuns(props.suiteId ?? null, props.place ?? null, props.accountLifetime, services);
    return <SuiteStartingStateSection {...props} sources={sources} testStepCounts={testStepCounts} answerRuns={answerRuns} />;
}

/** The section itself: quiet lines of what is set, and "Add…" for the rest. While nothing is set it is one sentence beside its name. */
export function SuiteStartingStateSection(props: WorkflowSuiteStartingStateProps & Readonly<{
    sources: SuiteStartingStateSources | null;
    /** How many steps a saved test has, by its workflow. */
    testStepCounts?: ReadonlyMap<string, number>;
    /** The runs that record a service's answers; null while none can. */
    answerRuns?: SuiteAnswerRuns | null;
}>): React.ReactElement {
    const { draftStore, editable, onChange, signIn = true, sources, testIDPrefix } = props;
    const draft = useWorkflowEditorSelector(draftStore, readWholeDraft);
    const state = React.useMemo(() => readSuiteStartingState(draft), [draft]);
    const ownTests = React.useMemo(() => new Map(state.moments.flatMap(({ test }) => test ? [[test.id, test] as const] : [])), [state]);
    const calledNames = useCalledWorkflowNames(ownTests.size === 0 ? null : draft, props.accountLifetime);
    const testNames = React.useMemo(() => nameWorkflowTests(draft, calledNames), [calledNames, draft]);
    const recording = useSuiteAnswerRecording({ draftStore, onChange, sources }, props.answerRuns ?? null, editable);
    const recordingNow = useWorkflowEditorSelector(recording, readActive);
    const target = React.useMemo((): SuiteSheetTarget => ({ draftStore, onChange, sources, recording, testID: testIDPrefix }), [draftStore, onChange, recording, sources, testIDPrefix]);
    const anchorRef = React.useRef<View | null>(null);
    const [signInOpen, setSignInOpen] = React.useState(false);
    const addControl = React.useRef<Readonly<{ focus?: () => void }> | null>(null);
    const keepAddControl = React.useCallback((control: Readonly<{ focus?: () => void }> | null) => { addControl.current = control; }, []);
    const [typing, setTyping] = React.useState<SuiteMoment | null>(null);
    const { facts, readyUrl } = useSuiteStepFacts(state, sources, props.testStepCounts);
    const signIns = useSuiteSignIns(sources, state.signedInAs !== null || signInOpen);

    const signInImport = useSuiteSignInImport(target, readyUrl);

    const pointer = useHoverCapablePrimaryPointer();
    const activeScope = useActiveServerAccountScope();
    const reorder = useSuiteStepReorder(target, state, editable && pointer ? props.accountLifetime?.scope ?? activeScope : null);

    const data = describeTestData(state.data);
    const offersSignIn = React.useMemo(() => signIn && readSuiteOffers(draft).signIn, [draft, signIn]);
    const bare = data === null && state.services.length === 0 && state.moments.length === 0 && typing === null;
    const signedIn = state.signedInAs === null ? null : signIns.value === null ? t('workflowSuites.start.profile')
        : signIns.value.find(profile => profile.profileId === state.signedInAs)?.name ?? t('workflowSuites.start.profileGone');
    const signInMenu = signedIn === null && !offersSignIn ? null : (
        <SuiteSignInMenu offers={offersSignIn} target={target} state={state} signIns={signIns} signInImport={signInImport} open={signInOpen} onOpenChange={setSignInOpen} trigger={({ open, toggle }) => (
            <SuiteStartingStateValue testID={`${testIDPrefix}-sign-in`} label={t('workflowSuites.start.signedInAs')} inline={bare} editable={editable} expanded={open} onPress={toggle} busy={signInImport.running ? t('workflowSuites.start.importing') : null}
                value={{ detail: null, quiet: bare && signedIn === null, text: !bare ? signedIn ?? t('workflowSuites.start.nobody') : signedIn === null ? t('workflowSuites.start.nobodySignedIn') : t('workflowSuites.start.signedInWith', { name: signedIn }) }} />
        )} />
    );
    const lines: { key: string; label: string; content: React.ReactNode }[] = [
        ...(data === null ? [] : [{ key: 'data', label: t('workflowSuites.start.data'), content: (
            <SuiteDataMenu target={target} state={state} trigger={({ open, toggle }) => (
                <SuiteStartingStateValue testID={`${testIDPrefix}-data`} label={t('workflowSuites.start.data')} value={data} editable={editable} expanded={open} onPress={toggle} />
            )} />
        ) }]),
        ...(bare || signInMenu === null ? [] : [{ key: 'sign-in', label: t('workflowSuites.start.signedInAs'), content: signInMenu }]),
        ...(state.services.length === 0 ? [] : [{ key: 'services', label: t('workflowSuites.start.services'), content: (
            <SuiteStartingStateValue testID={`${testIDPrefix}-services`} label={t('workflowSuites.start.services')} value={{ text: describeServices(state.services, recordingNow), detail: null }}
                editable={editable} inspectable onPress={() => showSuiteServicesSheet({ ...target, testID: `${testIDPrefix}-services-sheet` }, editable)} />
        ) }]),
        ...state.availableMoments.flatMap(moment => [
            // What only one test has stands between what runs before and after all of them, test by test.
            ...(moment !== 'afterAll' ? [] : [...ownTests.values()].flatMap(test => (['beforeEach', 'afterEach'] as const).map(own => ({
                key: `${own}:${test.id}`, moment: own, testId: test.id, label: t(`workflowSuites.start.momentOf.${own}`, { test: testNames.get(test.id) ?? workflowBlockCardName(test) }),
            })))),
            { key: moment, moment, testId: undefined, label: momentLabel(moment) },
        ]).filter(line => (typing === line.moment && line.testId === undefined) || state.moments.some(step => step.moment === line.moment && step.test?.id === line.testId)).map(({ key, moment, testId, label }) => ({ key, label, content: (
            <SuiteMomentEntries target={target} state={state} moment={moment} testId={testId} editable={editable} issues={props.issues} facts={facts}
                {...(typing === moment && testId === undefined ? { typing: (command: string | null, byKey: boolean) => {
                    if (byKey) addControl.current?.focus?.();
                    setTyping(null);
                    if (command !== null) onChange(addSuiteCommand(draftStore.get(), moment, command));
                } } : {})}
                {...(props.onOpenStep ? { onOpenStep: (blockId: string) => props.onOpenStep?.(blockId, anchorRef) } : {})} />
        ) })),
    ];
    return (
        <View ref={anchorRef} collapsable={false} testID={testIDPrefix}>
            <ItemGroup title={t('workflowSuites.start.title')} constrainToContentWidth={false} surface={bare ? 'none' : 'sheet'}
                titleAccessory={!bare ? undefined : (
                    <View style={styles.sentence}>
                        <Text variant="body" style={styles.quiet}>{t('workflowSuites.start.asItIs')}</Text>
                        {signInMenu === null ? null : <Text variant="body" style={[styles.quiet, styles.dot]}>·</Text>}
                        {signInMenu}
                    </View>
                )}
                action={editable ? <SuiteAddMenu target={target} state={state} onTypeCommand={setTyping} controlRef={keepAddControl} /> : undefined}>
                {bare ? null : (
                    <EntityFlatReorderList binding={reorder} testID={`${testIDPrefix}-steps`}>
                        {lines.map((line, index) => (
                            <SuiteStartingStateLine key={line.key} label={line.label} first={index === 0} testID={`${testIDPrefix}-line:${line.key}`}>{line.content}</SuiteStartingStateLine>
                        ))}
                    </EntityFlatReorderList>
                )}
            </ItemGroup>
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    sentence: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s4 },
    quiet: { color: theme.colors.text.secondary },
    dot: { marginStart: theme.space.s4 },
}));
