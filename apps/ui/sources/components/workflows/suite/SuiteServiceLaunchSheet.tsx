import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FlowSelectField } from '@/components/ui/forms/dropdown/FlowSelectField';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { readSuiteStartingState, trySetSuiteOutsideServices, type SuiteOutsideService } from '@/sync/domains/workflows/workflowSuiteStartingState';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import { SuiteAppStepField } from './SuiteAppStepField';
import { putSuiteService } from './SuiteAnswersSheet';
import { LONG_LIST } from './SuiteBranchSheet';
import { showSuiteSheet, SuiteSheetBody, type SuiteSheetProps, type SuiteSheetTarget } from './SuiteSheet';
import { launchRefusal, readEarlyServiceSteps } from './suiteStartingStatePresentation';
import type { SuiteSecretChoice, SuiteStartingStateSources } from './suiteStartingStateSources';
import { useSuiteRead, type SuiteReadState } from './useSuiteRead';

export type SuiteLaunch = NonNullable<SuiteOutsideService['launch']>;
export type SuiteLaunchMode = SuiteLaunch['mode'];
type Loaded<K extends 'readProjectVariables' | 'readSavedSecrets' | 'readProjectServices'> = SuiteReadState<Awaited<ReturnType<SuiteStartingStateSources[K]>>>;
export type SuiteLaunchChoices = Readonly<{ variables: Loaded<'readProjectVariables'>; secrets: Loaded<'readSavedSecrets'>; services: Loaded<'readProjectServices'> }>;

/** What the app could be given for a service, by name only. */
export function useSuiteLaunchChoices(sources: SuiteStartingStateSources | null): SuiteLaunchChoices {
    const variables = useSuiteRead(sources?.readProjectVariables ?? null);
    const secrets = useSuiteRead(sources?.readSavedSecrets ?? null);
    const services = useSuiteRead(sources?.readProjectServices ?? null);
    return React.useMemo(() => ({ variables, secrets, services }), [secrets.error, secrets.value, services.error, services.value, variables.error, variables.value]);
}

const isSecret = (ref: string) => (choice: SuiteSecretChoice) => choice.secret.ref === ref;

/** What a run does with the service, once its names are read: which Saved Secret the app gets, or which service takes its mail. */
export function describeLaunch(launch: SuiteLaunch, choices: SuiteLaunchChoices): React.ReactNode {
    if (launch.mode === 'caught') {
        const services = choices.services.value;
        const service = services?.find(entry => entry.id === launch.serviceId);
        return service ? t('workflowSuites.start.caughtLine', { service: service.name }) : t(services ? 'workflowSuites.start.caughtLineGone' : 'workflowSuites.start.caughtLineOnly');
    }
    const secrets = choices.secrets.value;
    const secret = secrets?.find(isSecret(launch.secret.ref));
    if (!secret) return t(secrets ? 'workflowSuites.start.testLineGone' : 'workflowSuites.start.testLineOnly');
    return <>{t('workflowSuites.start.testLine', { name: '' })}<Text variant="meta" style={Typography.mono()}>{secret.name}</Text></>;
}

/** The variables of the project that no other service of the suite fills. */
function freeVariables(target: Pick<SuiteSheetTarget, 'draftStore'>, serviceId: string, mode: SuiteLaunchMode, choices: SuiteLaunchChoices): readonly string[] | null {
    const known = choices.variables.value;
    if (known === null) return null;
    const taken = new Set(readSuiteStartingState(target.draftStore.get()).services.flatMap(({ id, launch }) => launch && id !== serviceId ? [launch.variable] : []));
    return (mode === 'test' ? known.secrets : known.config).filter(name => !taken.has(name));
}

/** What the service still needs before a run can use it this way, as one sentence; null when nothing is known to be missing. */
export function launchNeeds(target: Pick<SuiteSheetTarget, 'draftStore' | 'sources'>, service: SuiteOutsideService, mode: SuiteLaunchMode, choices: SuiteLaunchChoices): string | null {
    const name = { name: service.name };
    if (target.sources === null) return t('workflowSuites.start.noPlace');
    const variables = freeVariables(target, service.id, mode, choices);
    if (mode === 'test') {
        if (variables?.length === 0) return t('workflowSuites.start.needsKey', name);
        return choices.secrets.value?.length === 0 ? t('workflowSuites.start.needsSecret', name) : null;
    }
    // The app has one mail server, so only one service of a suite can be caught.
    if (readSuiteStartingState(target.draftStore.get()).services.some(({ id, launch }) => launch?.mode === 'caught' && id !== service.id)) return t('workflowSuites.start.caughtTaken');
    if (choices.services.value?.length === 0) return t('workflowSuites.start.needsInbox', name);
    return variables?.length === 0 ? t('workflowSuites.start.needsMailVariable') : null;
}

/** Whether the suite itself starts this service before anything else that could be its app. */
function startsBeforeApp(draft: WorkflowEditorDraft, serviceId: string, appStepId: string | null): boolean {
    const steps = readEarlyServiceSteps(draft);
    const at = steps.findIndex(({ input }) => input.targetId?.kind === 'literal' && input.targetId.value === serviceId);
    const app = steps.findIndex((step, index) => index !== at && (appStepId === null || step.id === appStepId));
    return at >= 0 && at < app;
}

type LaunchSheetProps = SuiteSheetProps & Readonly<{ service: SuiteOutsideService; mode: SuiteLaunchMode }>;
const launchHead = (mode: SuiteLaunchMode, name: string) => mode === 'test'
    ? { title: t('workflowSuites.start.testModeTitle', { name }), subtitle: t('workflowSuites.start.testModeLead') }
    : { title: t('workflowSuites.start.caughtTitle', { name }), subtitle: t('workflowSuites.start.caughtLead') };

/** What the app is given for one service, and the variable it reads it from. */
function ServiceLaunchSheet(props: LaunchSheetProps): React.ReactElement {
    const { theme } = useUnistyles();
    const { draftStore, mode, onChange, onClose, service, sources, testID } = props;
    const saved = service.launch?.mode === mode ? service.launch : null;
    const test = mode === 'test';
    const [givenId, setGivenId] = React.useState<string | null>(saved === null ? null : saved.mode === 'test' ? saved.secret.ref : saved.serviceId);
    const [variableName, setVariableName] = React.useState<string | null>(saved?.variable ?? null);
    const [answeredId, setAnsweredId] = React.useState<string | null>(null);
    const [failure, setFailure] = React.useState<string | null>(null);
    const choices = useSuiteLaunchChoices(sources);
    const given = test ? choices.secrets : choices.services;
    const rows = test ? choices.secrets.value?.map(({ name, secret }) => ({ id: secret.ref, title: name, command: null }))
        : choices.services.value?.map(({ command, id, name }) => ({ id, title: name, command }));
    const variables = freeVariables(props, service.id, mode, choices);
    // The only one there is stands in the field already; it is still the person who takes it.
    const row = rows?.find(entry => entry.id === givenId) ?? (givenId === null && rows?.length === 1 ? rows[0]! : null);
    const variable = variables?.find(name => name === variableName) ?? (variableName === null && variables?.length === 1 ? variables[0]! : null);
    const secret = row && test ? choices.secrets.value?.find(isSecret(row.id))?.secret : undefined;
    const write = (launch: SuiteLaunch, answer?: string) => {
        const draft = draftStore.get();
        const { services } = readSuiteStartingState(draft);
        const { unanswered: _previous, ...rest } = services.find(({ id }) => id === service.id) ?? service;
        return trySetSuiteOutsideServices(draft, putSuiteService(services, { ...rest, mode: test ? 'passThrough' : 'block', launch }), answer);
    };
    // Which services could be the app is known before the rest is chosen: the one that takes the mail never is.
    const unanswered = test ? write({ mode: 'test', variable: 'APP', secret: { ref: 'app' } }) : row ? write({ mode: 'caught', variable: 'APP', serviceId: row.id }) : null;
    const appSteps = unanswered?.kind === 'unavailable' && unanswered.reason === 'ambiguous_app_launch' ? unanswered.appStepIds : null;
    const appStepId = appSteps?.find(id => id === answeredId) ?? null;
    const apply = () => {
        if (!row || !variable) return;
        const launch: SuiteLaunch | null = !test ? { mode: 'caught', variable, serviceId: row.id } : secret ? { mode: 'test', variable, secret } : null;
        if (launch === null) return;
        const next = write(launch, appStepId ?? undefined);
        setFailure(launchRefusal(next));
        if (next.kind !== 'updated') return;
        onChange(next.draft);
        onClose();
    };
    const head = launchHead(mode, service.name);
    const needs = launchNeeds(props, service, mode, choices);
    const failed = given.error !== null ? given : choices.variables.error !== null ? choices.variables : null;
    const ready = needs === null && failed === null && rows !== undefined && variables !== null;
    // The suite can start the mail service itself; only then nobody has to see to it.
    const foot = test ? t('workflowSuites.start.testModeFoot') : row && !startsBeforeApp(draftStore.get(), row.id, appStepId) ? t('workflowSuites.start.caughtFoot') : null;
    const footer = (
        <ModalCardFooterActions cancel={{ onPress: onClose, testID: `${testID}-cancel` }} status={failure} note={ready ? foot : null}>
            <RoundButton testID={`${testID}-use`} title={t(test ? 'workflowSuites.start.useTestMode' : 'workflowSuites.start.catchLocally')} disabled={!ready || !row || !variable || (appSteps !== null && appStepId === null)} onPress={apply} />
        </ModalCardFooterActions>
    );
    const glyph = (name: IconName) => <Icon name={name} size={ICON_SIZE.xs} color={theme.colors.text.secondary} />;
    return (
        <SuiteSheetBody width="question" setChrome={props.setChrome} title={head.title} subtitle={head.subtitle} testID={testID} footer={footer}>
            {failed ? <SurfaceStateCard testID={`${testID}-failed`} kind="error" size="line" title={failed.error ?? ''} action={{ label: t('common.retry'), onPress: failed.retry }} />
                : needs !== null ? <SurfaceStateCard testID={`${testID}-needs`} kind="empty" size="line" title={needs} />
                    : !ready ? <SurfaceStateCard testID={`${testID}-loading`} kind="loading" size="line" title={t('common.loading')} />
                        : (
                            <>
                                <FlowSelectField testID={`${testID}-given`} label={t(test ? 'workflowSuites.start.testKey' : 'workflowSuites.start.inbox')} selectedId={row?.id ?? null} prompt={!row}
                                    value={row?.title ?? t(test ? 'workflowSuites.start.chooseSecret' : 'workflowSuites.start.chooseInbox')} fact={row?.command ?? null}
                                    leading={row ? glyph(test ? 'key' : 'hard-drives') : undefined} onSelect={setGivenId} search={(rows ?? []).length > LONG_LIST}
                                    items={(rows ?? []).map(entry => ({ id: entry.id, title: entry.title, ...(entry.command ? { subtitle: entry.command } : {}) }))} />
                                <FlowSelectField testID={`${testID}-variable`} label={t('workflowSuites.start.variable')} selectedId={variable} prompt={!variable}
                                    value={variable ?? t('workflowSuites.start.chooseVariable')} onSelect={setVariableName} search={(variables ?? []).length > LONG_LIST}
                                    items={(variables ?? []).map(name => ({ id: name, title: name }))} />
                                {appSteps === null ? null : <SuiteAppStepField testID={`${testID}-app-step`} draftStore={draftStore} stepIds={appSteps} selectedId={appStepId} onSelect={setAnsweredId} />}
                            </>
                        )}
        </SuiteSheetBody>
    );
}

export const showSuiteServiceLaunchSheet = (target: SuiteSheetTarget, service: SuiteOutsideService, mode: SuiteLaunchMode): void =>
    showSuiteSheet<LaunchSheetProps>(ServiceLaunchSheet, { ...launchHead(mode, service.name), width: 'question' }, { ...target, service, mode });
