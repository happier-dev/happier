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
import { readSuiteStartingState, type SuiteTestData } from '@/sync/domains/workflows/workflowSuiteStartingState';
import { t } from '@/text';

import { SuiteNoPlace } from './SuitePickSheet';
import { SuiteScriptField } from './SuiteScriptField';
import { showSuiteSheet, SuiteSheetBody, type SuiteSheetProps, type SuiteSheetTarget } from './SuiteSheet';
import { branchRefusal } from './suiteStartingStatePresentation';
import type { SuiteDatabaseChoice } from './suiteStartingStateSources';
import { useSuiteFreshDatabase } from './useSuiteFreshDatabase';
import { useSuiteBranchParents } from './useSuiteBranchParents';
import { useSuiteRead } from './useSuiteRead';

/** From here on a list to choose from is searched rather than read. */
export const LONG_LIST = 8;
const databaseKey = (database: Pick<SuiteDatabaseChoice, 'environmentId' | 'targetLinkId'>) => `${database.environmentId}|${database.targetLinkId}`;

/** A database of its own for every run: which one it is branched from, and what fills it. */
function BranchSheet(props: SuiteSheetProps): React.ReactElement {
    const { theme } = useUnistyles();
    const fieldTheme = usePluginUiTheme(theme);
    const { draftStore, onClose, sources, testID } = props;
    const [saved] = React.useState(() => { const { data } = readSuiteStartingState(draftStore.get()); return data.kind === 'branch' ? data : null; });
    const [databaseId, setDatabaseId] = React.useState<string | null>(saved && databaseKey(saved.link));
    const [parentId, setParentId] = React.useState<string | undefined>(saved?.link.parentBranchId);
    const [copy, setCopy] = React.useState<'schema' | 'data'>(saved?.link.copy ?? 'schema');
    const [script, setScript] = React.useState<string | null>(saved?.scripts[0] ?? null);
    const fresh = useSuiteFreshDatabase(props, branchRefusal);
    const databases = useSuiteRead(fresh.refusal === null ? sources?.readDatabases ?? null : null);
    const scripts = useSuiteRead(sources?.readScripts ?? null);
    const usable = databases.value;
    const database = usable?.find(entry => databaseKey(entry) === databaseId) ?? (databaseId === null && usable?.length === 1 ? usable[0]! : null);
    const parents = useSuiteBranchParents(sources?.readDatabaseParents ?? null, database, parentId);
    const branchOf = (chosen: SuiteDatabaseChoice): Extract<SuiteTestData, { kind: 'branch' }> => ({
        kind: 'branch', link: { environmentId: chosen.environmentId, targetLinkId: chosen.targetLinkId, copy, ...(parentId === undefined ? {} : { parentBranchId: parentId }) },
        // The scripts after the first stay as they were written in the steps.
        scripts: copy === 'data' || script === null ? [] : [script, ...(saved?.scripts.slice(1) ?? [])],
    });
    const title = t('workflowSuites.start.branch');
    const subtitle = t('workflowSuites.start.branchLead');
    const footer = fresh.refusal !== null ? undefined : (
        <ModalCardFooterActions cancel={{ onPress: onClose, testID: `${testID}-cancel` }} status={fresh.failure} note={t('workflowSuites.start.deletedAfter')}>
            <RoundButton testID={`${testID}-use`} title={t('workflowSuites.start.useBranch')} disabled={!database || parents.gone || !fresh.answered} onPress={() => { if (database) fresh.apply(branchOf(database)); }} />
        </ModalCardFooterActions>
    );
    const glyph = (name: 'database' | 'git-branch') => <Icon name={name} size={ICON_SIZE.xs} color={theme.colors.text.secondary} />;
    const scriptField = <SuiteScriptField testID={`${testID}-script`} label={t('workflowSuites.start.script')} scripts={scripts.value ?? []} value={script} onChange={setScript} />;
    return (
        <SuiteSheetBody width="question" setChrome={props.setChrome} title={title} subtitle={subtitle} testID={testID} footer={footer}>
            {fresh.refusal !== null ? fresh.refusal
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
                                    {fresh.appField}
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
