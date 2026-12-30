import { HappierField, HappierRadioChoiceList } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FlowSelectField } from '@/components/ui/forms/dropdown/FlowSelectField';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { readSuiteStartingState, trySetSuiteTestData, type SuiteTestData } from '@/sync/domains/workflows/workflowSuiteStartingState';
import { t } from '@/text';

import { SuiteAppStepField } from './SuiteAppStepField';
import { showSuiteServiceSheet, SuiteNoPlace } from './SuitePickSheet';
import { showSuiteSheet, SuiteSheetBody, type SuiteSheetProps, type SuiteSheetTarget } from './SuiteSheet';
import { asksForApp, branchRefusal, dataRefusal, readEarlyServiceSteps } from './suiteStartingStatePresentation';
import type { SuiteDatabaseChoice } from './suiteStartingStateSources';
import { useSuiteBranchParents } from './useSuiteBranchParents';
import { useSuiteRead } from './useSuiteRead';

const NO_SCRIPT = '';
/** From here on a list to choose from is searched rather than read. */
export const LONG_LIST = 8;
const databaseKey = (database: Pick<SuiteDatabaseChoice, 'environmentId' | 'targetLinkId'>) => `${database.environmentId}|${database.targetLinkId}`;

/** A database of its own for every run: which one it is branched from, and what fills it. */
function BranchSheet(props: SuiteSheetProps): React.ReactElement {
    const { theme } = useUnistyles();
    const fieldTheme = usePluginUiTheme(theme);
    const { draftStore, onChange, onClose, recording, sources, testID } = props;
    const [saved] = React.useState(() => { const { data } = readSuiteStartingState(draftStore.get()); return data.kind === 'branch' ? data : null; });
    const [databaseId, setDatabaseId] = React.useState<string | null>(saved && databaseKey(saved.link));
    const [parentId, setParentId] = React.useState<string | undefined>(saved?.link.parentBranchId);
    const [copy, setCopy] = React.useState<'schema' | 'data'>(saved?.link.copy ?? 'schema');
    const [script, setScript] = React.useState<string>(saved?.scripts[0] ?? NO_SCRIPT);
    const [failure, setFailure] = React.useState<string | null>(null);
    const [refused] = React.useState(() => branchRefusal(draftStore.get()));
    // Of several services only the person knows which one is the app.
    const [appSteps] = React.useState(() => asksForApp(refused) ? readEarlyServiceSteps(draftStore.get()).map(step => step.id) : null);
    const [appStepId, setAppStepId] = React.useState<string | null>(null);
    const refusal = appSteps === null ? dataRefusal(refused) : null;
    const databases = useSuiteRead(refusal === null ? sources?.readDatabases ?? null : null);
    const scripts = useSuiteRead(sources?.readScripts ?? null);
    const usable = databases.value;
    const database = usable?.find(entry => databaseKey(entry) === databaseId) ?? (databaseId === null && usable?.length === 1 ? usable[0]! : null);
    const parents = useSuiteBranchParents(sources?.readDatabaseParents ?? null, database, parentId);
    const branchOf = (chosen: SuiteDatabaseChoice): Extract<SuiteTestData, { kind: 'branch' }> => ({
        kind: 'branch', link: { environmentId: chosen.environmentId, targetLinkId: chosen.targetLinkId, copy, ...(parentId === undefined ? {} : { parentBranchId: parentId }) },
        // The scripts after the first stay as they were written in the steps.
        scripts: copy === 'data' || script === NO_SCRIPT ? [] : [script, ...(saved?.scripts.slice(1) ?? [])],
    });
    const title = t('workflowSuites.start.branch');
    const subtitle = t('workflowSuites.start.branchLead');
    const apply = () => {
        if (!database) return;
        const next = trySetSuiteTestData(draftStore.get(), branchOf(database), { ...sources?.context, ...(appStepId === null ? {} : { appStepId }) });
        setFailure(dataRefusal(next));
        if (next.kind !== 'updated') return;
        onChange(next.draft);
        onClose();
    };
    const footer = refusal !== null ? undefined : (
        <ModalCardFooterActions cancel={{ onPress: onClose, testID: `${testID}-cancel` }} status={failure} note={t('workflowSuites.start.deletedAfter')}>
            <RoundButton testID={`${testID}-use`} title={t('workflowSuites.start.useBranch')} disabled={!database || parents.gone || (appSteps !== null && appStepId === null)} onPress={apply} />
        </ModalCardFooterActions>
    );
    const addApp = () => { onClose(); showSuiteServiceSheet({ draftStore, onChange, sources, recording, testID: `${testID}-app` }, 'beforeAll'); };
    const glyph = (name: 'database' | 'terminal' | 'git-branch') => <Icon name={name} size={ICON_SIZE.xs} color={theme.colors.text.secondary} />;
    const scriptField = (
        <FlowSelectField testID={`${testID}-script`} label={t('workflowSuites.start.script')} selectedId={script} leading={script === NO_SCRIPT ? undefined : glyph('terminal')}
            value={script === NO_SCRIPT ? t('workflowSuites.start.noScript') : script} onSelect={id => setScript(id === 'none' ? NO_SCRIPT : id.slice('script:'.length))}
            items={[{ id: 'none', title: t('workflowSuites.start.noScript') },
                ...(scripts.value ?? []).map(entry => ({ id: `script:${entry.name}`, title: entry.name, ...(entry.command ? { subtitle: entry.command } : {}) }))]} />
    );
    return (
        <SuiteSheetBody width="question" setChrome={props.setChrome} title={title} subtitle={subtitle} testID={testID} footer={footer}>
            {refusal !== null ? <SurfaceStateCard testID={`${testID}-refused`} kind="empty" size="line" title={refusal}
                {...(refused.kind === 'unavailable' && refused.reason === 'missing_app_launch' ? { action: { label: t('workflowSuites.start.newService'), onPress: addApp } } : {})} />
                : sources === null ? <SuiteNoPlace testID={testID} />
                : databases.error !== null ? <SurfaceStateCard testID={`${testID}-failed`} kind="error" size="line" title={databases.error} action={{ label: t('common.retry'), onPress: databases.retry }} />
                    : usable === null ? <SurfaceStateCard testID={`${testID}-loading`} kind="loading" size="line" title={t('common.loading')} />
                        : usable.length === 0 ? <SurfaceStateCard testID={`${testID}-empty`} kind="empty" size="line" title={t('workflowSuites.start.noDatabase')} reason={t('workflowSuites.start.noDatabaseNote')} />
                            : (
                                <>
                                    <FlowSelectField testID={`${testID}-database`} label={t('workflowSuites.start.database')} selectedId={database && databaseKey(database)}
                                        value={database?.name ?? t('workflowSuites.start.chooseDatabase')} prompt={!database} fact={database?.platform ?? null}
                                        leading={database ? glyph('database') : undefined} onSelect={id => { if (database && databaseKey(database) !== id) setParentId(undefined); setDatabaseId(id); }}
                                        items={usable.map(entry => ({ id: databaseKey(entry), title: entry.name, subtitle: entry.platform }))} />
                                    {!database ? null : parents.error !== null ? (
                                        <SurfaceStateCard testID={`${testID}-parent-failed`} kind="error" size="line" title={parents.error} action={{ label: t('common.retry'), onPress: parents.retry }} />
                                    ) : (
                                        <FlowSelectField testID={`${testID}-parent`} label={t('workflowSuites.start.branchFrom')} selectedId={parents.gone ? null : parents.selectedId}
                                            value={parents.gone ? t('workflowSuites.start.branchGone') : parents.name ?? t('common.loading')} prompt={parents.name === null} leading={parents.gone ? undefined : glyph('git-branch')}
                                            onOpen={parents.readAll} search={parents.branches.length > LONG_LIST}
                                            // The linked branch is what a run takes anyway, so choosing it keeps following the link.
                                            onSelect={id => setParentId(id === parents.linkedId ? undefined : id)}
                                            items={parents.branches.map(branch => ({ id: branch.branchId, title: branch.name }))} />
                                    )}
                                    {appSteps === null ? null : <SuiteAppStepField testID={`${testID}-app-step`} draftStore={draftStore} stepIds={appSteps} selectedId={appStepId} onSelect={setAppStepId} />}
                                    <HappierField label={t('workflowSuites.start.fill')} theme={fieldTheme}>
                                        <HappierRadioChoiceList<'schema' | 'data'> presentation="rows" theme={fieldTheme} value={copy} onChange={setCopy} testIDPrefix={`${testID}-fill`}
                                            accessibilityLabel={t('workflowSuites.start.fill')} options={[
                                                { id: 'schema', title: t('workflowSuites.start.fillScript'), description: t('workflowSuites.start.fillScriptNote'),
                                                    ...(copy === 'schema' ? { detail: scriptField } : {}) },
                                                { id: 'data', title: t('workflowSuites.start.fillCopy'), description: parents.name === null ? t('workflowSuites.start.fillCopyNote') : t('workflowSuites.start.fillCopyFrom', { branch: parents.name }),
                                                    ...(copy === 'data' ? { detail: <Text testID={`${testID}-privacy`} variant="body" style={{ color: theme.colors.text.primary }}>{t('workflowSuites.start.fillCopyPrivacy')}</Text> } : {}) },
                                            ]} />
                                    </HappierField>
                                </>
                            )}
        </SuiteSheetBody>
    );
}

export const showSuiteBranchSheet = (target: SuiteSheetTarget): void =>
    showSuiteSheet(BranchSheet, { title: t('workflowSuites.start.branch'), subtitle: t('workflowSuites.start.branchLead'), width: 'question' }, target);
