import { BrowserRequestRulesV1Schema, type BrowserRequestServiceV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import { HappierField } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { randomUUID } from '@/platform/randomUUID';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ItemAddRow } from '@/components/ui/lists/ItemAddRow';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { readSuiteStartingState, setSuiteOutsideServices } from '@/sync/domains/workflows/workflowSuiteStartingState';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import { useWorkflowEditorSelector } from '../editor/workflowEditorDraftStore';
import { RecordingFileField, showSuiteAnswersSheet, useSuiteService, writeSuiteService } from './SuiteAnswersSheet';
import { showSuiteSheet, SuiteSheetBody, type SuiteSheetProps, type SuiteSheetTarget } from './SuiteSheet';
import { describeServiceRun } from './suiteStartingStatePresentation';

const MODES = ['passThrough', 'answers', 'block'] as const satisfies readonly BrowserRequestServiceV1['mode'][];
const modeWords = (mode: BrowserRequestServiceV1['mode']) => mode === 'passThrough' ? { title: t('workflowSuites.start.live'), subtitle: t('workflowSuites.start.liveNote') }
    : mode === 'answers' ? { title: t('workflowSuites.start.faked'), subtitle: t('workflowSuites.start.fakedNote') }
        : { title: t('workflowSuites.start.blocked'), subtitle: t('workflowSuites.start.blockedNote') };

/** The host a person knows the service by; an unusual scheme stays in sight. */
const shownAddress = (origins: readonly string[]) => origins.map(origin => origin.replace(/^https:\/\//u, '')).join(', ');

function ServiceRow(props: SuiteSheetTarget & Readonly<{ serviceId: string; editable: boolean }>): React.ReactElement | null {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const service = useSuiteService(props.draftStore, props.serviceId);
    if (service === null) return null;
    const testID = `${props.testID}-service:${service.id}`;
    const withoutAnswers = service.mode === 'answers' && !service.recordingFile && !service.answers?.length;
    const choose = (id: string) => {
        if (id === 'remove') return writeSuiteService(props, service.id, null);
        const mode = MODES.find(known => known === id);
        if (!mode) return;
        const { unanswered: _previous, ...rest } = service;
        // The answers stay with the service, so choosing it back brings them back.
        writeSuiteService(props, service.id, mode === 'answers' ? { ...service, mode } : { ...rest, mode });
    };
    const beneath = service.mode !== 'answers' ? null : !withoutAnswers ? (
        <TextLinkButton testID={`${testID}-answers`} label={t('workflowSuites.start.seeAnswers')} size="meta"
            onPress={() => showSuiteAnswersSheet({ ...props, testID: `${testID}-saved` }, service)} />
    ) : props.editable ? <RecordingFileField {...props} testID={testID} service={service} /> : null;
    return (
        <View testID={testID}>
            <DropdownMenu testID={`${testID}-mode`} open={open} onOpenChange={setOpen} selectedId={service.mode} separateCategories matchTriggerWidth={false} minWidth={300} popoverAnchorAlign="end"
                items={[...MODES.map(mode => ({ id: mode, ...modeWords(mode), subtitleLines: 3, category: 'mode' })),
                    { id: 'remove', title: t('workflowSuites.start.removeService'), destructive: true, category: 'remove' }]}
                onSelect={choose}
                itemTrigger={{
                    title: service.name, showSelectedSubtitle: false, subtitle: describeServiceRun(service),
                    icon: <Icon name="globe" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
                    itemProps: { titleQualifier: shownAddress(service.origins), subtitleLines: 0, hoverFill: false, disabled: !props.editable,
                        ...(beneath ? { bottomElement: beneath, bottomElementInset: 'text', bottomElementOutsidePressable: true } : {}) },
                }} />
        </View>
    );
}

/** A name and an address; it joins the list as Live, which is what the app does today. */
function NewService(props: SuiteSheetTarget & Readonly<{ onDone: () => void }>): React.ReactElement {
    const { theme } = useUnistyles();
    const fieldTheme = usePluginUiTheme(theme);
    const [name, setName] = React.useState('');
    const [address, setAddress] = React.useState('');
    const [error, setError] = React.useState<string | null>(null);
    const testID = `${props.testID}-new`;
    const add = () => {
        const draft = props.draftStore.get();
        const typed = address.trim().replace(/\/+$/u, '');
        const service: BrowserRequestServiceV1 = { id: randomUUID(), name: name.trim(), origins: [/^https?:\/\//iu.test(typed) ? typed : `https://${typed}`], mode: 'passThrough' };
        const { services } = readSuiteStartingState(draft);
        if (typed === '' || !BrowserRequestRulesV1Schema.safeParse({ v: 1, services: [service] }).success) return setError(t('workflowSuites.start.addressInvalid'));
        if (!BrowserRequestRulesV1Schema.safeParse({ v: 1, services: [...services, service] }).success) return setError(t('workflowSuites.start.addressTaken'));
        props.onChange(setSuiteOutsideServices(draft, [...services, service]));
        props.onDone();
    };
    return (
        <View testID={testID} style={styles.form}>
            <View style={styles.pair}>
                <View style={styles.name}>
                    <HappierField label={t('common.name')} theme={fieldTheme}>
                        <FieldTextInput testID={`${testID}-name`} accessibilityLabel={t('common.name')} value={name} onChangeText={setName} autoFocus />
                    </HappierField>
                </View>
                <View style={styles.address}>
                    <HappierField label={t('workflowSuites.start.address')} theme={fieldTheme}>
                        <FieldTextInput testID={`${testID}-address`} accessibilityLabel={t('workflowSuites.start.address')} value={address} autoCapitalize="none" keyboardType="url"
                            placeholder="https://api.example.com" onChangeText={value => { setAddress(value); setError(null); }} error={error}
                            onSubmitEditing={() => { if (name.trim() !== '') add(); }} />
                    </HappierField>
                </View>
            </View>
            <View style={styles.actions}>
                <RoundButton testID={`${testID}-cancel`} display="ghost" size="small" title={t('common.cancel')} onPress={props.onDone} />
                <RoundButton testID={`${testID}-add`} display="secondary" size="small" title={t('common.add')} disabled={name.trim() === ''} onPress={add} />
            </View>
        </View>
    );
}

type ServicesSheetProps = SuiteSheetProps & Readonly<{ editable: boolean }>;
const readServiceIds = (draft: WorkflowEditorDraft) => JSON.stringify(readSuiteStartingState(draft).services.map(service => service.id));

/** Every service the app reaches beyond itself, and what a run does with it. Each choice is the suite's at once. */
function ServicesSheet(props: ServicesSheetProps): React.ReactElement {
    const { onClose, testID } = props;
    const idsJson = useWorkflowEditorSelector(props.draftStore, readServiceIds);
    const ids = React.useMemo(() => JSON.parse(idsJson) as readonly string[], [idsJson]);
    const [adding, setAdding] = React.useState(false);
    const target: SuiteSheetTarget = { draftStore: props.draftStore, onChange: props.onChange, sources: props.sources, testID };
    const footer = React.useMemo(() => (
        <ModalCardFooterActions><RoundButton testID={`${testID}-done`} title={t('common.done')} onPress={onClose} /></ModalCardFooterActions>
    ), [onClose, testID]);
    return (
        <SuiteSheetBody wide setChrome={props.setChrome} title={t('workflowSuites.start.services')} subtitle={t('workflowSuites.start.servicesLead')} testID={testID} footer={footer}>
            {ids.length > 0 || adding ? null : (
                <SurfaceStateCard testID={`${testID}-empty`} kind="empty" size="line" title={t('workflowSuites.start.noOutside')} reason={t('workflowSuites.start.noOutsideNote')} />
            )}
            <ItemGroup header="none" constrainToContentWidth={false}>
                {ids.map(id => <ServiceRow key={id} {...target} serviceId={id} editable={props.editable} />)}
                {!props.editable ? null : adding ? <NewService {...target} onDone={() => setAdding(false)} />
                    : <ItemAddRow testID={`${testID}-add`} title={t('workflowSuites.start.newService')} onPress={() => setAdding(true)} />}
            </ItemGroup>
        </SuiteSheetBody>
    );
}

export const showSuiteServicesSheet = (target: SuiteSheetTarget, editable: boolean): void =>
    showSuiteSheet<ServicesSheetProps>(ServicesSheet, { title: t('workflowSuites.start.services'), subtitle: t('workflowSuites.start.servicesLead'), wide: true }, { ...target, editable });

const styles = StyleSheet.create(theme => ({
    form: { gap: theme.space.s12, padding: theme.space.s14 },
    pair: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s12 },
    name: { flexGrow: 1, flexBasis: 160 },
    address: { flexGrow: 2, flexBasis: 240 },
    actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: theme.space.s8 },
}));
