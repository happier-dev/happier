import * as React from 'react';
import { View } from 'react-native';

import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { workflowBlockCardName } from '@/sync/domains/workflows/workflowBlockLabel';
import { readSuiteStartingState } from '@/sync/domains/workflows/workflowSuiteStartingState';
import { t } from '@/text';

import { useWorkflowEditorSelector, type WorkflowEditorDraftStore } from '../editor/workflowEditorDraftStore';
import { useCalledWorkflowNames } from '../presentation/useCalledWorkflowNames';
import { nameWorkflowTests } from '../run/workflowTestChoice';
import { SuiteMomentEntries } from './SuiteMomentEntries';
import { showSuiteServicesSheet } from './SuiteServicesSheet';
import type { SuiteSheetTarget } from './SuiteSheet';
import { SuiteStartingStateLine, SuiteStartingStateValue } from './SuiteStartingStateLine';
import { SuiteAddMenu, SuiteDataMenu, SuiteSignInMenu, useSuiteSignIns } from './SuiteStartingStateMenus';
import { describeService, describeTestData, momentLabel, branchRefusal } from './suiteStartingStatePresentation';
import type { SuitePlace, SuiteStartingStateSources } from './suiteStartingStateSources';
import { useSuiteStartingStateSources } from './useSuiteStartingStateSources';

const readWholeDraft = (draft: WorkflowEditorDraft) => draft;

export type WorkflowSuiteStartingStateProps = Readonly<{
    draftStore: WorkflowEditorDraftStore;
    onChange: (next: WorkflowEditorDraft) => void;
    editable: boolean;
    testIDPrefix: string;
    /** Where the suite runs; without it the pickers ask for that first. */
    place?: SuitePlace | null;
    accountLifetime?: ServerAccountScopeLifetime | null;
    issues?: ReadonlyMap<string, string>;
    /** `false` offers no sign-in; one the suite already carries still shows, and can be taken out. */
    signIn?: boolean;
    onOpenStep?: (blockId: string, anchorRef: React.RefObject<View | null>) => void;
}>;

/** What every run of a suite starts from, in its own live reads of the place it runs in. */
export function WorkflowSuiteStartingState(props: WorkflowSuiteStartingStateProps): React.ReactElement {
    const databases = useWorkflowEditorSelector(props.draftStore, draft => branchRefusal(draft).kind === 'updated');
    const sources = useSuiteStartingStateSources(props.place ?? null, props.accountLifetime, databases && props.editable);
    return <SuiteStartingStateSection {...props} sources={sources} />;
}

/** The section itself: quiet lines of what is set, and "Add…" for the rest. A line that would say nothing isn't there. */
export function SuiteStartingStateSection(props: WorkflowSuiteStartingStateProps & Readonly<{ sources: SuiteStartingStateSources | null }>): React.ReactElement {
    const { draftStore, editable, onChange, signIn = true, sources, testIDPrefix } = props;
    const draft = useWorkflowEditorSelector(draftStore, readWholeDraft);
    const state = React.useMemo(() => readSuiteStartingState(draft), [draft]);
    const ownTests = React.useMemo(() => new Map(state.moments.flatMap(({ test }) => test ? [[test.id, test] as const] : [])), [state]);
    const calledNames = useCalledWorkflowNames(ownTests.size === 0 ? null : draft, props.accountLifetime);
    const testNames = React.useMemo(() => nameWorkflowTests(draft, calledNames), [calledNames, draft]);
    const target = React.useMemo((): SuiteSheetTarget => ({ draftStore, onChange, sources, testID: testIDPrefix }), [draftStore, onChange, sources, testIDPrefix]);
    const anchorRef = React.useRef<View | null>(null);
    const [signInOpen, setSignInOpen] = React.useState(false);
    const signIns = useSuiteSignIns(sources, state.signedInAs !== null || signInOpen);

    const data = describeTestData(state.data);
    const signedIn = state.signedInAs === null ? null : signIns.value === null ? t('workflowSuites.start.profile')
        : signIns.value.find(profile => profile.profileId === state.signedInAs)?.name ?? t('workflowSuites.start.profileGone');
    const lines: { key: string; label: string; content: React.ReactNode }[] = [
        ...(data === null ? [] : [{ key: 'data', label: t('workflowSuites.start.data'), content: (
            <SuiteDataMenu target={target} state={state} trigger={({ open, toggle }) => (
                <SuiteStartingStateValue testID={`${testIDPrefix}-data`} label={t('workflowSuites.start.data')} value={data} editable={editable} expanded={open} onPress={toggle} />
            )} />
        ) }]),
        // "Add… Sign-in" opens the line it is about to fill.
        ...(signedIn === null && !signInOpen ? [] : [{ key: 'sign-in', label: t('workflowSuites.start.signedInAs'), content: (
            <SuiteSignInMenu offers={signIn} target={target} state={state} signIns={signIns} open={signInOpen} onOpenChange={setSignInOpen} trigger={({ open, toggle }) => (
                <SuiteStartingStateValue testID={`${testIDPrefix}-sign-in`} label={t('workflowSuites.start.signedInAs')} value={{ name: signedIn ?? t('common.choose'), detail: null }}
                    editable={editable} expanded={open} onPress={toggle} />
            )} />
        ) }]),
        ...(state.services.length === 0 ? [] : [{ key: 'services', label: t('workflowSuites.start.services'), content: (
            <SuiteStartingStateValue testID={`${testIDPrefix}-services`} label={t('workflowSuites.start.services')} value={{ name: state.services.map(describeService).join(' · '), detail: null }}
                editable={editable} onPress={() => showSuiteServicesSheet({ ...target, testID: `${testIDPrefix}-services-sheet` }, editable)} />
        ) }]),
        ...state.availableMoments.flatMap(moment => [
            // What only one test has stands between what runs before and after all of them, test by test.
            ...(moment !== 'afterAll' ? [] : [...ownTests.values()].flatMap(test => (['beforeEach', 'afterEach'] as const).map(own => ({
                key: `${own}:${test.id}`, moment: own, testId: test.id, label: t(`workflowSuites.start.momentOf.${own}`, { test: testNames.get(test.id) ?? workflowBlockCardName(test) }),
            })))),
            { key: moment, moment, testId: undefined, label: momentLabel(moment) },
        ]).filter(line => state.moments.some(step => step.moment === line.moment && step.test?.id === line.testId)).map(({ key, moment, testId, label }) => ({ key, label, content: (
            <SuiteMomentEntries target={target} state={state} moment={moment} testId={testId} editable={editable} issues={props.issues}
                {...(props.onOpenStep ? { onOpenStep: (blockId: string) => props.onOpenStep?.(blockId, anchorRef) } : {})} />
        ) })),
    ];
    return (
        <View ref={anchorRef} collapsable={false} testID={testIDPrefix}>
            <ItemGroup title={t('workflowSuites.start.title')} constrainToContentWidth={false} surface={lines.length === 0 ? 'none' : undefined}
                {...(lines.length === 0 ? { description: t('workflowSuites.start.asItIs'), descriptionPlacement: 'inline' as const } : {})}
                action={editable ? <SuiteAddMenu target={target} state={state} {...(signIn ? { onAddSignIn: () => setSignInOpen(true) } : {})} /> : undefined}>
                {lines.length === 0 ? null : (
                    <View>
                        {lines.map((line, index) => (
                            <SuiteStartingStateLine key={line.key} label={line.label} first={index === 0} testID={`${testIDPrefix}-line:${line.key}`}>{line.content}</SuiteStartingStateLine>
                        ))}
                    </View>
                )}
            </ItemGroup>
        </View>
    );
}
