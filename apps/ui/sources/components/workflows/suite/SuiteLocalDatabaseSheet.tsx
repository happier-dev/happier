import { HappierField } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FlowSelectField } from '@/components/ui/forms/dropdown/FlowSelectField';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { readSuiteStartingState } from '@/sync/domains/workflows/workflowSuiteStartingState';
import { t } from '@/text';

import { LONG_LIST } from './SuiteBranchSheet';
import { SuiteNoPlace } from './SuitePickSheet';
import { SuiteScriptField } from './SuiteScriptField';
import { showSuiteSheet, SuiteSheetBody, type SuiteSheetProps, type SuiteSheetTarget } from './SuiteSheet';
import { localRefusal } from './suiteStartingStatePresentation';
import type { SuiteDatabaseServiceChoice } from './suiteStartingStateSources';
import { useSuiteFreshDatabase } from './useSuiteFreshDatabase';
import { useSuiteRead } from './useSuiteRead';

const serviceKey = (service: SuiteDatabaseServiceChoice['service']) => service.kind === 'manifest' ? service.name : `${service.source.file}|${service.source.target}`;

/** A database service of the project, started new for every run: which one, how the app finds it, and what prepares it. */
function LocalDatabaseSheet(props: SuiteSheetProps): React.ReactElement {
    const { theme } = useUnistyles();
    const fieldTheme = usePluginUiTheme(theme);
    const { draftStore, onClose, sources, testID } = props;
    const [saved] = React.useState(() => { const { data } = readSuiteStartingState(draftStore.get()); return data.kind === 'local' ? data : null; });
    const [serviceId, setServiceId] = React.useState<string | null>(saved && serviceKey(saved.service));
    const [variableName, setVariableName] = React.useState<string | null>(saved?.variable ?? null);
    const [setUp, setSetUp] = React.useState<string | null>(saved?.scripts[0] ?? null);
    const [then, setThen] = React.useState<string | null>(saved?.scripts[1] ?? null);
    const fresh = useSuiteFreshDatabase(props, draft => localRefusal(draft, sources?.context));
    const open = fresh.refusal === null ? sources : null;
    const services = useSuiteRead(open?.readDatabaseServices ?? null);
    const names = useSuiteRead(open?.readRunDatabaseVariables ?? null);
    const scripts = useSuiteRead(open?.readScripts ?? null);
    // The only one there is stands in the field already; it is still the person who takes it.
    const service = services.value?.find(entry => serviceKey(entry.service) === serviceId) ?? (serviceId === null && services.value?.length === 1 ? services.value[0]! : null);
    const variables = names.value && service ? names.value[service.id] ?? [] : null;
    const variable = variables?.find(name => name === variableName) ?? (variables?.length === 1 ? variables[0]! : null);
    const apply = () => {
        if (!service || !variable) return;
        // The scripts after the second stay as they were written in the steps.
        const chosen = setUp === null ? [] : [setUp, ...(then === null ? [] : [then]), ...(saved?.scripts.slice(2) ?? [])];
        fresh.apply({ kind: 'local', service: service.service, variable, scripts: chosen });
    };
    const footer = fresh.refusal !== null || sources === null ? undefined : (
        <ModalCardFooterActions cancel={{ onPress: onClose, testID: `${testID}-cancel` }} status={fresh.failure} note={t('workflowSuites.start.deletedAfter')}>
            <RoundButton testID={`${testID}-use`} title={t('workflowSuites.start.useLocal')} disabled={!service || !variable || !fresh.answered} onPress={apply} />
        </ModalCardFooterActions>
    );
    const label = t('workflowSuites.start.variable');
    const variableField = names.error !== null || variables?.length === 0 ? (
        <HappierField label={label} theme={fieldTheme}>
            {names.error !== null ? <SurfaceStateCard testID={`${testID}-variable-failed`} kind="error" size="line" title={names.error} action={{ label: t('common.retry'), onPress: names.retry }} />
                : <SurfaceStateCard testID={`${testID}-variable-none`} kind="empty" size="line" title={t('workflowSuites.start.needsDatabaseVariable')} reason={t('workflowSuites.start.needsDatabaseVariableNote')} />}
        </HappierField>
    ) : (
        <FlowSelectField testID={`${testID}-variable`} label={label} selectedId={variable} prompt={!variable} search={(variables?.length ?? 0) > LONG_LIST}
            value={variable ?? (variables === null ? t('common.loading') : t('workflowSuites.start.chooseVariable'))} onSelect={setVariableName}
            items={(variables ?? []).map(name => ({ id: name, title: name }))} />
    );
    return (
        <SuiteSheetBody width="question" setChrome={props.setChrome} title={t('workflowSuites.start.local')} subtitle={t('workflowSuites.start.branchLead')} testID={testID} footer={footer}>
            {sources === null ? <SuiteNoPlace testID={testID} />
                : fresh.refusal !== null ? fresh.refusal
                    : services.error !== null ? <SurfaceStateCard testID={`${testID}-failed`} kind="error" size="line" title={services.error} action={{ label: t('common.retry'), onPress: services.retry }} />
                        : services.value === null ? <SurfaceStateCard testID={`${testID}-loading`} kind="loading" size="line" title={t('common.loading')} />
                            : services.value.length === 0 ? <SurfaceStateCard testID={`${testID}-empty`} kind="empty" size="line" title={t('workflowSuites.start.noLocal')} reason={t('workflowSuites.start.noLocalNote')} />
                                : (
                                    <>
                                        <FlowSelectField testID={`${testID}-database`} label={t('workflowSuites.start.database')} selectedId={service && serviceKey(service.service)} prompt={!service}
                                            value={service?.name ?? t('workflowSuites.start.chooseDatabase')} fact={service?.command ?? null} onSelect={setServiceId} search={services.value.length > LONG_LIST}
                                            leading={service ? <Icon name="database" size={ICON_SIZE.xs} color={theme.colors.text.secondary} /> : undefined}
                                            items={services.value.map(entry => ({ id: serviceKey(entry.service), title: entry.name, ...(entry.command ? { subtitle: entry.command } : {}) }))} />
                                        {service ? variableField : null}
                                        {fresh.appField}
                                        <SuiteScriptField testID={`${testID}-set-up`} label={t('workflowSuites.start.setUpWith')} scripts={scripts.value ?? []} value={setUp} onChange={setSetUp} />
                                        {setUp === null ? null : <SuiteScriptField testID={`${testID}-then`} label={t('workflowSuites.start.thenRun')} scripts={scripts.value ?? []} value={then} onChange={setThen} />}
                                    </>
                                )}
        </SuiteSheetBody>
    );
}

export const showSuiteLocalDatabaseSheet = (target: SuiteSheetTarget): void =>
    showSuiteSheet(LocalDatabaseSheet, { title: t('workflowSuites.start.local'), subtitle: t('workflowSuites.start.branchLead'), width: 'question' }, target);
