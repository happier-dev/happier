import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierChoiceField, HappierField, HappierForm, HappierRadioChoiceList } from '@happier-dev/plugin-ui/presentation';

import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import type { ExternalSessionNativeImportTarget } from '@/agents/backendCatalog/currentAgentCapabilities';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import type { NativeImportMissingCliPresentation } from '@/components/sessions/external/progress/externalSessionOperationActionErrorPresentation';
import { NewSessionPathSelectionContent } from '@/components/sessions/new/components/NewSessionPathSelectionContent';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { createDeferredOnce } from '@/modal/async/createDeferredOnce';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { resolveExternalSessionTakeoverTargetDirectory } from './resolveExternalSessionTakeoverTargetDirectory';

export type ExternalSessionTakeoverDialogAction =
    | 'direct'
    | 'persisted'
    | 'import'
    | 'recheck';

export type ExternalSessionTakeoverDialogResult = Readonly<{
    action: ExternalSessionTakeoverDialogAction | null;
    targetDirectory?: string;
}> | Readonly<{ action: 'nativeImport'; sessionId: string }>;

type NativeImportOutcome = Readonly<{ sessionId: string }> | NativeImportMissingCliPresentation | null;

export type ExternalSessionTakeoverNativeImport = Readonly<{
    targets: readonly ExternalSessionNativeImportTarget[];
    execute(target: ExternalSessionNativeImportTarget): Promise<NativeImportOutcome>;
}>;

type ExternalSessionTakeoverTarget = Readonly<{
    machineId: string;
    machineHomeDir: string;
    initialDirectory: string;
    machinePlatform?: string | null;
    serverId?: string | null;
}>;

export type ExternalSessionTakeoverSourceIdentity = Readonly<{
    sessionTitle: string | null;
    agentLabel: string | null;
    machineLabel: string | null;
    checkout?: string | null;
}>;

type ExternalSessionTakeoverDialogProps = CustomModalInjectedProps & Readonly<{
    canTakeOverDirect: boolean;
    directUnavailableReason?: string;
    canTakeOverPersist: boolean;
    /** The session offers "Import only" (the existing Import into Happier); absent, the sheet does not list it. */
    canImportOnly?: boolean;
    initialChoice?: TakeoverChoice;
    /** The import is the first step of "Continue in a new session": the sheet says that instead of a choice. */
    continuesInNewSession?: boolean;
    nativeImport?: ExternalSessionTakeoverNativeImport;
    sourceIdentity?: ExternalSessionTakeoverSourceIdentity;
    runningProcessPid?: number | null;
    target?: ExternalSessionTakeoverTarget;
    onResolve: (result: ExternalSessionTakeoverDialogResult) => void;
    onRequestClose?: () => void;
}>;

type TakeoverChoice = Extract<ExternalSessionTakeoverDialogAction, 'direct' | 'persisted' | 'import'>;
type TakeoverConsequence = TakeoverChoice | 'native';

function sheetTitle(continuesInNewSession: boolean | undefined): string {
    return continuesInNewSession
        ? t('externalSessions.operationTitleContinueInNewSession')
        : t('chatFooter.takeoverSheetTitle');
}
type FactGlyph = 'terminal' | 'link' | 'cloud-slash' | 'copy' | 'users' | 'check-circle' | 'eye' | 'x';

/** What each choice means against the others: shown only under the selected one (providers-gaps r3 to-a/to-b/to-c). */
function takeoverFacts(choice: TakeoverConsequence, machine: string): readonly (readonly [FactGlyph, string])[] {
    switch (choice) {
        case 'direct': return [
            ['link', t('chatFooter.takeoverFactHistoryStaysWithAgent')],
            ['cloud-slash', t('chatFooter.takeoverFactNeedsMachineOnline', { machine })],
            ['x', t('externalSessions.takeoverCloseElsewhereFirst')],
        ];
        case 'persisted': return [
            ['copy', t('chatFooter.takeoverFactFullCopy')],
            ['users', t('chatFooter.takeoverFactShareAndReadOffline')],
            ['check-circle', t('chatFooter.takeoverFactOriginalUntouched')],
            ['x', t('externalSessions.takeoverCloseElsewhereFirst')],
        ];
        case 'native': return [
            ['link', t('chatFooter.takeoverFactHistoryStaysWithAgent')],
            ['cloud-slash', t('chatFooter.takeoverFactNeedsMachineOnline', { machine })],
            ['check-circle', t('chatFooter.takeoverFactOriginalUntouched')],
        ];
        case 'import': return [
            ['eye', t('chatFooter.takeoverFactReadAndShare')],
            ['terminal', t('chatFooter.takeoverFactAgentKeepsRunning')],
            ['x', t('chatFooter.takeoverFactNoAgentStarts')],
        ];
    }
}

function TakeoverFacts(props: Readonly<{ choice: TakeoverConsequence; machine: string }>) {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    return (
        <View accessibilityRole="list" style={[stylesheet.facts, phone ? stylesheet.factsList : null]}
            testID="direct-session-takeover-dialog-facts">
            {takeoverFacts(props.choice, props.machine).map(([glyph, words]) => (
                <View key={words} accessibilityRole="text" style={stylesheet.fact}>
                    <View style={stylesheet.factGlyph}>
                        <Icon name={glyph} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                    </View>
                    <Text variant="meta" style={stylesheet.factText}>{words}</Text>
                </View>
            ))}
        </View>
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    body: {
        gap: theme.space.s16,
        paddingBottom: theme.space.s16,
    },
    facts: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        columnGap: theme.space.s20,
        rowGap: theme.space.s6,
        marginTop: theme.space.s8,
    },
    factsList: {
        flexDirection: 'column',
    },
    choiceDetail: {
        gap: theme.space.s12,
    },
    fact: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        columnGap: theme.space.s8,
        flexShrink: 1,
        minWidth: 0,
    },
    factGlyph: {
        height: Typography.variant('meta').lineHeight,
        justifyContent: 'center',
    },
    factText: {
        flexShrink: 1,
        color: theme.colors.text.primary,
    },
    folderBrowser: {
        marginTop: theme.space.s8,
    },
}));

/**
 * Link or take over an external session: one flow sheet (providers-gaps r1 to-a, r3 facts). The choices the session
 * offers as choice rows, the selected one opening what it means; the folder the session continues in; one primary
 * naming the result. While another writer holds the session the sheet says so and offers only Check again.
 */
export function ExternalSessionTakeoverDialog(props: ExternalSessionTakeoverDialogProps) {
    const { theme } = useUnistyles();
    const fieldTheme = usePluginUiTheme(theme);
    const gutter = useFlowSheetGutterPx();
    const styles = stylesheet;
    const runningProcessActive = props.runningProcessPid !== undefined;
    const { nativeImport } = props;
    const nativeTargets = nativeImport?.targets ?? [];
    const choices: readonly TakeoverChoice[] = runningProcessActive ? [] : [
        ...(props.canTakeOverDirect ? ['direct' as const] : []),
        ...(props.canTakeOverPersist || nativeTargets.length > 0 ? ['persisted' as const] : []),
        ...(props.canImportOnly ? ['import' as const] : []),
    ];
    const [choice, setChoice] = React.useState<TakeoverChoice | null>(() =>
        props.initialChoice && choices.includes(props.initialChoice) ? props.initialChoice : choices[0] ?? null,
    );
    const destinationOptions = [
        ...(props.canTakeOverPersist ? [{ value: 'happier', label: t('capabilities.mcp.builtInHappier') }] : []),
        ...nativeTargets.map(({ agent, title }) => {
            const value = buildQualifiedPluginContributionKey(agent);
            return { value, label: title, testID: `external-session-import-target:${value}` };
        }),
    ];
    const [selectedDestination, setSelectedDestination] = React.useState<string>();
    const [nativeImportStatus, setNativeImportStatus] = React.useState<NativeImportMissingCliPresentation | 'pending' | null>(null);
    const nativeImportPending = nativeImportStatus === 'pending';
    const nativeImportRefusal = nativeImportPending ? null : nativeImportStatus;
    const destination = selectedDestination ?? destinationOptions[0]?.value;
    const selectedNativeDestination = nativeTargets.find(target => buildQualifiedPluginContributionKey(target.agent) === destination);
    const nativeImportTarget = choice === 'persisted' ? selectedNativeDestination : undefined;
    const [targetDirectory, setTargetDirectory] = React.useState(
        () => props.target?.initialDirectory ?? '',
    );
    const [browsing, setBrowsing] = React.useState(false);
    const [favoriteDirectories, setFavoriteDirectories] = React.useState<ReadonlyArray<string>>([]);
    const { onResolve, onClose, setChrome } = props;

    const resolve = React.useCallback((result: ExternalSessionTakeoverDialogResult) => {
        onResolve(result);
        onClose();
    }, [onClose, onResolve]);
    const normalizedTargetDirectory = React.useMemo(() => {
        return resolveExternalSessionTakeoverTargetDirectory(
            targetDirectory,
            props.target?.machineHomeDir,
        );
    }, [props.target?.machineHomeDir, targetDirectory]);
    const displayedTargetDirectory = normalizedTargetDirectory ?? targetDirectory;
    const targetMachineName = useServerScopedMachineLabel(props.target?.serverId, props.target?.machineId);
    const machineName = targetMachineName ?? props.sourceIdentity?.machineLabel;
    const machine = machineName ?? t('chatFooter.takeoverThisMachine');
    const agentLabel = props.sourceIdentity?.agentLabel;
    const sourceByline = agentLabel && machineName
        ? t('session.transcriptNavigation.agentOnMachine', { agent: agentLabel, machine: machineName })
        : agentLabel ?? (machineName ? t('chatFooter.takeoverSheetSubtitle', { machine: machineName }) : null);
    const subtitle = [props.sourceIdentity?.sessionTitle, sourceByline].filter(Boolean).join('\n') || undefined;
    // Native conversion uses the linked Session's checkout. Linked and persisted takeover take a selected folder.
    const needsFolder = choice === 'direct' || (choice === 'persisted' && !nativeImportTarget);
    const canConfirm = choice === 'import' || nativeImportTarget !== undefined || (needsFolder && normalizedTargetDirectory !== null);

    const confirm = React.useCallback(async () => {
        if (nativeImportTarget && nativeImport) {
            setNativeImportStatus('pending');
            let refusal: NativeImportMissingCliPresentation | null = null;
            try {
                const outcome = await nativeImport.execute(nativeImportTarget);
                if (outcome && 'sessionId' in outcome) {
                    resolve({ action: 'nativeImport', sessionId: outcome.sessionId });
                    return;
                }
                refusal = outcome;
                if (!refusal) resolve({ action: null });
            } finally {
                setNativeImportStatus(refusal);
            }
            return;
        }
        if (choice === 'import') {
            resolve({ action: 'import' });
            return;
        }
        if (!choice || !normalizedTargetDirectory) return;
        resolve({ action: choice, targetDirectory: normalizedTargetDirectory });
    }, [choice, nativeImport, nativeImportTarget, normalizedTargetDirectory, resolve]);

    const primaryTitle = runningProcessActive ? t('chatFooter.takeoverCheckAgain')
        : choice === 'direct' ? t('chatFooter.directTakeoverDialogDirectTitle')
            : choice === 'persisted' ? nativeTargets.length > 0
                ? t('chatFooter.takeoverNativeImportPrimary', {
                    agent: nativeImportTarget?.title ?? t('capabilities.mcp.builtInHappier'),
                })
                : t('chatFooter.directTakeoverDialogPersistTitle')
            : props.continuesInNewSession ? sheetTitle(true) : t('chatFooter.takeoverImportOnlyPrimary');
    const note = runningProcessActive || props.continuesInNewSession ? null
        : choice === 'import' ? t('chatFooter.takeoverNoteNothingChanges')
            : t('chatFooter.takeoverNoteContinuesOn', { machine });
    const footer = (
        <ModalCardFooterActions
            cancel={{ onPress: () => resolve({ action: null }), testID: 'direct-session-takeover-dialog-cancel' }}
            note={note}
            lead={nativeImportRefusal ? (
                <Text variant="meta" accessibilityRole="alert" accessibilityLiveRegion="polite"
                    testID="direct-session-takeover-dialog-refusal"
                    style={{ color: theme.colors.state.danger.textForeground }}>
                    {nativeImportRefusal.message}
                </Text>
            ) : null}
        >
            <RoundButton
                title={primaryTitle}
                testID={runningProcessActive ? 'direct-session-takeover-dialog-recheck' : 'direct-session-takeover-dialog-primary'}
                disabled={nativeImportPending || (!runningProcessActive && !canConfirm)}
                loading={nativeImportPending}
                onPress={runningProcessActive ? () => resolve({ action: 'recheck' }) : confirm}
            />
        </ModalCardFooterActions>
    );
    React.useEffect(() => {
        setChrome?.({
            kind: 'card',
            header: 'question',
            title: sheetTitle(props.continuesInNewSession),
            subtitle,
            footer,
        });
    });

    const fields = (needsFolder || (choice === 'persisted' && nativeTargets.length > 0)) ? (
        <HappierForm stacked style={{ gap: theme.space.s12 }} testID="direct-session-takeover-dialog-target">
            {choice === 'persisted' && nativeTargets.length > 0 ? (
                <HappierField label={t('newSession.wizardSection.agent')} theme={fieldTheme}>
                    <HappierChoiceField label={t('newSession.wizardSection.agent')} theme={fieldTheme}
                        triggerTestID="external-session-import-target-trigger"
                        options={destinationOptions} value={destination}
                        disabled={nativeImportPending}
                        onChange={value => {
                            if (typeof value !== 'string' || value === destination) return;
                            setSelectedDestination(value);
                            setNativeImportStatus(null);
                        }} />
                </HappierField>
            ) : null}
            {nativeImportTarget && props.sourceIdentity?.checkout ? (
                <HappierField label={t('chatFooter.takeoverRunsIn')} theme={fieldTheme}>
                    <Text variant="meta">{props.sourceIdentity.checkout}</Text>
                </HappierField>
            ) : null}
            {needsFolder && props.target ? (
                <HappierField label={t('chatFooter.takeoverRunsIn')} theme={fieldTheme} required
                    hint={t('chatFooter.takeoverRunsInHint', { machine })}>
                    <HappierChoiceField label={t('chatFooter.takeoverRunsIn')} theme={fieldTheme}
                        triggerTestID="direct-session-takeover-dialog-target-path"
                        options={[]} value={undefined} onChange={() => {}}
                        reading={displayedTargetDirectory || undefined}
                        leading={<Icon name="folder" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
                        onOpen={() => setBrowsing((open) => !open)} />
                </HappierField>
            ) : null}
            {needsFolder && browsing && props.target ? (
                <View style={styles.folderBrowser}>
                    <NewSessionPathSelectionContent
                        machineHomeDir={props.target.machineHomeDir}
                        selectedPath={targetDirectory}
                        initialSuggestionMode="browse"
                        onChangeSelectedPath={setTargetDirectory}
                        onChangeDraftSelectedPath={setTargetDirectory}
                        onSubmitSelectedPath={(path) => { setTargetDirectory(path); setBrowsing(false); }}
                        submitBehavior="showRow"
                        recentPaths={[]}
                        usePickerSearch={false}
                        searchQuery=""
                        onChangeSearchQuery={() => {}}
                        favoriteDirectories={favoriteDirectories}
                        onChangeFavoriteDirectories={setFavoriteDirectories}
                        machineBrowse={{
                            enabled: true,
                            machineId: props.target.machineId,
                            ...(props.target.serverId ? { serverId: props.target.serverId } : {}),
                        }}
                        machinePlatform={props.target.machinePlatform}
                        maxHeight={260}
                    />
                </View>
            ) : null}
        </HappierForm>
    ) : null;
    const orderedChoices: readonly TakeoverChoice[] = !props.canTakeOverDirect && props.directUnavailableReason
        ? ['direct', ...choices] : choices;
    return (
        <View style={[styles.body, { paddingHorizontal: gutter }]}>
            {runningProcessActive ? (
                <SurfaceStateCard
                    kind="warning"
                    size="line"
                    testID="direct-session-takeover-dialog-running"
                    title={t('chatFooter.externalSessionProcessRunning')}
                    reason={`${t('chatFooter.externalSessionTakeoverBlocked')}${props.runningProcessPid === null
                        ? '' : ` ${t('runs.detail.pid', { pid: props.runningProcessPid })}`}`}
                />
            ) : null}

            {props.continuesInNewSession ? (
                <Text variant="body">{t('externalSessions.continueInNewSessionExplanation')}</Text>
            ) : orderedChoices.length > 0 ? (
                <HappierRadioChoiceList<TakeoverChoice>
                    presentation="rows"
                    theme={fieldTheme}
                    accessibilityLabel={t('chatFooter.takeoverSheetTitle')}
                    testIDPrefix="direct-session-takeover-dialog-choice"
                    value={choice}
                    disabled={nativeImportPending}
                    onChange={next => {
                        if (next === choice) return;
                        setChoice(next);
                        setNativeImportStatus(null);
                    }}
                    options={orderedChoices.map((id) => ({
                        id,
                        title: id === 'direct' ? t('chatFooter.directTakeoverDialogDirectTitle')
                            : id === 'persisted' ? t('chatFooter.directTakeoverDialogPersistTitle')
                                : t('chatFooter.takeoverImportOnlyTitle'),
                        disabled: id === 'direct' && !props.canTakeOverDirect,
                        description: id === 'direct'
                            ? props.directUnavailableReason ?? t('chatFooter.takeoverLinkedDescription', { machine })
                            : id === 'persisted'
                                ? selectedNativeDestination ? t('chatFooter.takeoverLinkedDescription', { machine }) : t('chatFooter.takeoverImportDescription')
                                : t('chatFooter.takeoverImportOnlyDescription'),
                        ...(id === choice ? { detail: <View style={styles.choiceDetail}>
                            <TakeoverFacts choice={nativeImportTarget ? 'native' : id} machine={machine} />
                            {fields}
                        </View> } : {}),
                    }))}
                />
            ) : null}
            {/* A bare render (no card host) draws its own footer, so the sheet is whole wherever it mounts. */}
            {setChrome ? null : footer}
        </View>
    );
}

export async function showExternalSessionTakeoverDialog(params: Readonly<{
    canTakeOverDirect: boolean;
    directUnavailableReason?: string;
    canTakeOverPersist: boolean;
    canImportOnly?: boolean;
    initialChoice?: TakeoverChoice;
    continuesInNewSession?: boolean;
    nativeImport?: ExternalSessionTakeoverNativeImport;
    sourceIdentity?: ExternalSessionTakeoverSourceIdentity;
    runningProcessPid?: number | null;
    target?: ExternalSessionTakeoverTarget;
}>): Promise<ExternalSessionTakeoverDialogResult> {
    const deferred = createDeferredOnce<ExternalSessionTakeoverDialogResult>();
    Modal.show({
        component: ExternalSessionTakeoverDialog,
        props: {
            canTakeOverDirect: params.canTakeOverDirect,
            ...(params.directUnavailableReason ? { directUnavailableReason: params.directUnavailableReason } : {}),
            canTakeOverPersist: params.canTakeOverPersist,
            ...(params.canImportOnly ? { canImportOnly: true } : {}),
            ...(params.initialChoice ? { initialChoice: params.initialChoice } : {}),
            ...(params.continuesInNewSession ? { continuesInNewSession: true } : {}),
            ...(params.nativeImport ? { nativeImport: params.nativeImport } : {}),
            ...(params.runningProcessPid !== undefined
                ? { runningProcessPid: params.runningProcessPid }
                : {}),
            ...(params.target ? { target: params.target } : {}),
            ...(params.sourceIdentity ? { sourceIdentity: params.sourceIdentity } : {}),
            onResolve: deferred.resolve,
        },
        onRequestClose: () => deferred.resolve({ action: null }),
        chrome: {
            kind: 'card',
            header: 'question',
            title: sheetTitle(params.continuesInNewSession),
            testID: 'direct-session-takeover-dialog',
            phonePresentation: 'sheet',
            scrollHost: 'bounded',
            bodyScroll: 'auto',
            dimensions: { size: 'md' },
        },
        closeOnBackdrop: true,
    });
    return await deferred.promise;
}
