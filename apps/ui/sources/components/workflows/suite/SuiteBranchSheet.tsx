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

import { showSuiteServiceSheet, SuiteNoPlace } from './SuitePickSheet';
import { showSuiteSheet, SuiteSheetBody, type SuiteSheetProps, type SuiteSheetTarget } from './SuiteSheet';
import { branchRefusal, dataRefusal } from './suiteStartingStatePresentation';
import type { SuiteDatabaseChoice } from './suiteStartingStateSources';
import { useSuiteRead } from './useSuiteRead';

const NO_SCRIPT = '';
const databaseKey = (database: Pick<SuiteDatabaseChoice, 'environmentId' | 'targetLinkId'>) => `${database.environmentId}|${database.targetLinkId}`;

/** A database of its own for every run: which one it is branched from, and what fills it. */
function BranchSheet(props: SuiteSheetProps): React.ReactElement {
    const { theme } = useUnistyles();
    const fieldTheme = usePluginUiTheme(theme);
    const { draftStore, onChange, onClose, sources, testID } = props;
    const [saved] = React.useState(() => { const { data } = readSuiteStartingState(draftStore.get()); return data.kind === 'branch' ? data : null; });
    const [databaseId, setDatabaseId] = React.useState<string | null>(saved && databaseKey(saved.link));
    const [copy, setCopy] = React.useState<'schema' | 'data'>(saved?.link.copy ?? 'schema');
    const [script, setScript] = React.useState<string>(saved?.scripts[0] ?? NO_SCRIPT);
    const [failure, setFailure] = React.useState<string | null>(null);
    const [refused] = React.useState(() => branchRefusal(draftStore.get()));
    const refusal = dataRefusal(refused);
    const databases = useSuiteRead(refusal === null ? sources?.readDatabases ?? null : null);
    const scripts = useSuiteRead(sources?.readScripts ?? null);
    const branchOf = React.useCallback((database: SuiteDatabaseChoice): Extract<SuiteTestData, { kind: 'branch' }> => ({
        kind: 'branch', link: { environmentId: database.environmentId, targetLinkId: database.targetLinkId, copy },
        // The scripts after the first stay as they were written in the steps.
        scripts: copy === 'data' || script === NO_SCRIPT ? [] : [script, ...(saved?.scripts.slice(1) ?? [])],
    }), [copy, saved, script]);
    const usable = databases.value;
    const database = usable?.find(entry => databaseKey(entry) === databaseId) ?? (databaseId === null && usable?.length === 1 ? usable[0]! : null);
    const title = t('workflowSuites.start.branch');
    const subtitle = t('workflowSuites.start.branchLead');
    const apply = () => {
        if (!database) return;
        const next = trySetSuiteTestData(draftStore.get(), branchOf(database), sources?.context);
        setFailure(dataRefusal(next));
        if (next.kind !== 'updated') return;
        onChange(next.draft);
        onClose();
    };
    const footer = refusal !== null ? undefined : (
        <ModalCardFooterActions cancel={{ onPress: onClose, testID: `${testID}-cancel` }} status={failure} note={t('workflowSuites.start.deletedAfter')}>
            <RoundButton testID={`${testID}-use`} title={t('workflowSuites.start.useBranch')} disabled={!database} onPress={apply} />
        </ModalCardFooterActions>
    );
    const addApp = () => { onClose(); showSuiteServiceSheet({ draftStore, onChange, sources, testID: `${testID}-app` }, 'beforeAll'); };
    const glyph = (name: 'database' | 'terminal') => <Icon name={name} size={ICON_SIZE.xs} color={theme.colors.text.secondary} />;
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
                                        leading={database ? glyph('database') : undefined} onSelect={setDatabaseId}
                                        items={usable.map(entry => ({ id: databaseKey(entry), title: entry.name, subtitle: entry.platform }))} />
                                    <HappierField label={t('workflowSuites.start.fill')} theme={fieldTheme}>
                                        <HappierRadioChoiceList<'schema' | 'data'> presentation="rows" theme={fieldTheme} value={copy} onChange={setCopy} testIDPrefix={`${testID}-fill`}
                                            accessibilityLabel={t('workflowSuites.start.fill')} options={[
                                                { id: 'schema', title: t('workflowSuites.start.fillScript'), description: t('workflowSuites.start.fillScriptNote'),
                                                    ...(copy === 'schema' ? { detail: scriptField } : {}) },
                                                { id: 'data', title: t('workflowSuites.start.fillCopy'), description: t('workflowSuites.start.fillCopyNote'),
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
