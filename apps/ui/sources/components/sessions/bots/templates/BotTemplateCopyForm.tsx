import * as React from 'react';
import type { SessionBotFaceV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { StyleSheet } from 'react-native-unistyles';
import { BotTemplateInstantiateResultV1Schema, BotTemplateStartRefusalDetailsV1Schema, type BotTemplatePreviewResultV1,
    type BotTemplateSavedSetupV1, type BotTemplateSetupSelectionsV1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import { readSessionSpawnNewActionResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { projectSessionSpawnNewActionAuthoringInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { NewSessionEmbeddedHostProvider, mergeNewSessionHostParams, type NewSessionEmbeddedHost, type NewSessionHostParams } from '@/components/sessions/new/navigation/newSessionHost';
import type { SessionSpawnNewActionExecutor } from '@/sync/ops/actions/sessionSpawnNewAction';
import { useNewSessionScreenModel } from '@/components/sessions/new/hooks/useNewSessionScreenModel';
import type { NewSessionBotCreationModel } from '@/components/sessions/new/hooks/newSessionScreenModelTypes';
import { SessionDraftHydrationBoundary } from '@/components/sessions/drafts/SessionDraftHydrationBoundary';
import { NewSessionLaunchSurface } from '@/components/sessions/new/components/NewSessionLaunchSurface';
import { NewSessionComposerCard } from '@/components/sessions/new/components/NewSessionComposerCard';
import { useComposerTextValue } from '@/components/sessions/agentInput/composerTextStore';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { NewBotDraftFace } from '@/components/sessions/bots/NewBotDraftHeader';
import { PAGE_HEADER_MARK_SLOT_SIZE_PX } from '@/components/ui/layout/PageHeaderMarkSlot';
import { View } from 'react-native';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { Item } from '@/components/ui/lists/Item';
import { ITEM_ICON_GLYPH_SIZE } from '@/components/ui/lists/itemDensityMetrics';
import { useRoleMark } from '@/components/roles/catalog/useRoleMark';
import { Switch } from '@/components/ui/forms/Switch';
import { PortablePetFace } from '@/components/sessions/bots/face/PortablePetFace';
import { Modal } from '@/modal';
import { useFeatureDecisions } from '@/hooks/server/useFeatureDecision';
import { storage, useServerScopedMachine } from '@/sync/domains/state/storage';
import { BotTemplateHeader } from './BotTemplateHeader';
import { BotTemplatePreview } from './BotTemplatePreview';
import { BotTemplatePageLayout, BotTemplateWhatItDoes } from './BotTemplatePageLayout';
import { t } from '@/text';
import { BotTemplateSetup, EMPTY_BOT_TEMPLATE_SETUP, getBotTemplateSetupReadiness } from './BotTemplateSetup';
import { BotTemplateSetupDraftPatchSchema, useBotTemplateDraftCommands } from './useBotTemplateDraftCommands';

export type BotTemplateCopyContentProps = Readonly<{
    preview: BotTemplatePreviewResultV1;
    onCancel: () => void;
    onDownloadFile: (skillKey: string, path: string) => void;
    notice: React.ReactNode;
}>;

type CopyProps = BotTemplateCopyContentProps & Readonly<{
    execution: ReturnType<typeof useMountedActionExecution>;
    params: NewSessionHostParams;
    setParams: React.Dispatch<React.SetStateAction<NewSessionHostParams | null>>;
    onVersionChanged: () => Promise<void>;
    onHandedOff: () => void;
}>;

const COPY_PET_FEATURES = ['pets.companion', 'pets.sync'] as const;

export default function BotTemplateCopyForm(props: CopyProps) {
    const { execution, preview, setParams, onVersionChanged } = props;
    const setup = React.useRef<BotTemplateSetupSelectionsV1>(EMPTY_BOT_TEMPLATE_SETUP);
    const savedSetup = React.useRef<{ draft: string; value: BotTemplateSavedSetupV1 } | null>(null);
    // A refused start keeps the Role and preset it saved; Your copy says Create uses them again.
    const [setupSaved, setSetupSaved] = React.useState(false);
    const { serverId, accountId } = execution.binding?.scope ?? {};
    const draftId = typeof props.params.draftId === 'string' ? props.params.draftId : '';
    const releaseKey = JSON.stringify([preview.source, preview.release.version, preview.revision]);
    React.useLayoutEffect(() => { setup.current = EMPTY_BOT_TEMPLATE_SETUP; }, [releaseKey]);
    // A pet joins the library only where pets and their sync are on; elsewhere the copy keeps its own face, asked for nothing.
    const petDecisions = useFeatureDecisions(COPY_PET_FEATURES, { scopeKind: 'spawn', serverId });
    const petsAvailable = Boolean(serverId) && petDecisions['pets.companion']?.state === 'enabled'
        && petDecisions['pets.sync']?.state === 'enabled';
    const executeSpawnAction = React.useCallback<SessionSpawnNewActionExecutor>(async (creation, context) => {
        const draft = JSON.stringify([serverId, accountId, draftId, releaseKey, creation.title]);
        if (savedSetup.current?.draft !== draft) { savedSetup.current = null; setSetupSaved(false); }
        const result = await execution.execute('template.instantiate', { source: preview.source,
            expectedVersion: preview.release.version, ...(preview.revision ? { expectedRevision: preview.revision } : {}),
            creation: projectSessionSpawnNewActionAuthoringInputV2(creation),
            setup: petsAvailable ? setup.current : { ...setup.current, pet: false },
            ...(savedSetup.current ? { savedSetup: savedSetup.current.value } : {}),
            ...(creation.title ? { name: creation.title } : {}), ...(creation.identity?.botFace ? { face: creation.identity.botFace } : {}),
        }, { confirmed: true, actionRequestId: context.actionRequestId, signal: context.signal });
        if (!result.ok) {
            const partial = BotTemplateStartRefusalDetailsV1Schema.safeParse(result.details);
            if (partial.success) {
                if (execution.isCurrent()) { savedSetup.current = { draft, value: partial.data.savedSetup }; setSetupSaved(true); }
                const { details: _copyDetails, ...refused } = result;
                return { ...refused, effectAttempted: false,
                    ...(partial.data.refusal === undefined ? {} : { details: partial.data.refusal }) };
            }
            if (result.errorCode === 'version_mismatch') await onVersionChanged();
            return result;
        }
        savedSetup.current = null;
        setSetupSaved(false);
        const parsed = BotTemplateInstantiateResultV1Schema.parse(result.result);
        const { petOutcome, ...spawned } = parsed.type === 'success' ? parsed : { ...parsed, petOutcome: undefined };
        const pet = preview.release.content.pet;
        // The new Bot's face references the pet just added; the library holds it at once, so the face draws it on arrival.
        if (petOutcome?.kind === 'added') storage.getState().upsertAccountPet(petOutcome.pet);
        // Copy succeeds with the template's own face when its pet could not join the library, and says why once.
        if (pet && petOutcome && petOutcome.kind !== 'added') {
            const bot = creation.title || preview.release.content.identity.name;
            Modal.alert(petOutcome.kind === 'library_full' ? t('petShare.copyLibraryFull', { bot })
                : petOutcome.kind === 'pet_sync_off' ? t('petShare.copySyncOff', { bot })
                    : t('petShare.copyCouldNotAdd', { name: pet.name, bot }));
        }
        return { ok: true, result: readSessionSpawnNewActionResultV1(spawned) };
    }, [execution.execute, execution.isCurrent, preview, onVersionChanged, petsAvailable, serverId, accountId, draftId, releaseKey]);
    const host = React.useMemo<NewSessionEmbeddedHost>(() => ({
        params: props.params, targetServerId: execution.binding?.scope.serverId, demanded: true, executeSpawnAction,
        setParams: patch => setParams(current => current ? mergeNewSessionHostParams(current, patch) : current),
        openDraft: entry => setParams(current => ({ ...current, draftId: entry.draftId })),
        onHandedOff: props.onHandedOff,
    }), [props.params, execution.binding, executeSpawnAction, setParams, props.onHandedOff]);
    const addresses = React.useMemo(() => [{ kind: 'newSession' as const, draftId }], [draftId]);
    return <NewSessionEmbeddedHostProvider host={host}>
        <SessionDraftHydrationBoundary lifetime={execution.binding} addresses={addresses}>
            <CopyControls key={releaseKey} {...props} draftId={draftId} setup={setup} setupSaved={setupSaved} petsAvailable={petsAvailable} />
        </SessionDraftHydrationBoundary>
    </NewSessionEmbeddedHostProvider>;
}

function CopyControls(props: CopyProps & Readonly<{ draftId: string; setup: React.RefObject<BotTemplateSetupSelectionsV1>; setupSaved: boolean; petsAvailable: boolean }>) {
    const model = useNewSessionScreenModel({ draftId: props.draftId });
    const machineId = model.variant === 'simple' ? model.simpleProps.selectedMachineId ?? null : null;
    const serverId = (model.variant === 'simple' ? model.simpleProps.targetServerId : null) ?? props.execution.binding?.scope.serverId;
    const presence = useMachinePresenceSummary(serverId, machineId, props.execution.binding);
    const upkeepStartsOff = useServerScopedMachine(serverId, machineId, machine => machine?.access?.sessionStart === 'scoped');
    const [setup, setSetup] = React.useState(EMPTY_BOT_TEMPLATE_SETUP);
    const [softwareValid, setSoftwareValid] = React.useState(true);
    const [installSummary, setInstallSummary] = React.useState('');
    const changeSetup = React.useCallback((value: BotTemplateSetupSelectionsV1) => {
        props.setup.current = value;
        setSetup(value);
    }, [props.setup]);
    useBotTemplateDraftCommands({ kind: 'setup', isCurrent: props.execution.isCurrent,
        read: () => ({ source: props.preview.source, expectedVersion: props.preview.release.version,
            ...(props.preview.revision ? { expectedRevision: props.preview.revision } : {}), selections: props.setup.current }),
        patch: input => {
            const parsed = BotTemplateSetupDraftPatchSchema.safeParse(input);
            if (!parsed.success) return false;
            if (parsed.data.selections !== undefined) changeSetup(parsed.data.selections);
            return true;
        },
    });
    const readiness = getBotTemplateSetupReadiness(props.preview.release.content.needs, setup);
    const { petsAvailable } = props;
    // A Bot draft is the ordinary simple composer, including when the Account prefers the wizard.
    if (model.variant !== 'simple' || !model.botCreation || !serverId) return null;
    return <NewSessionLaunchSurface temporaryComputerLaunch={model.temporaryComputerLaunch} presentation="embedded">
        <BotTemplateCopyView {...props} upkeepStartsOff={upkeepStartsOff}
            footerNote={!readiness.ready || !softwareValid
                ? <Text variant="meta" style={styles.alert} accessibilityRole="alert">{t('botTemplateRecipient.setupIncomplete')}</Text>
                // A disabled Create says why: the composer's own blocker, or that it is still checking where it runs.
                : !model.simpleProps.canCreate && !model.simpleProps.isCreating
                    ? <Text variant="meta" style={styles.alert} accessibilityRole="alert" testID="bot-template-create-reason">
                        {model.simpleProps.connectionStatus?.text ?? t('botTemplates.checkingWhereItRuns')}</Text>
                    : <CopySummary botCreation={model.botCreation} software={installSummary} />}
            canCreate={readiness.ready && softwareValid && model.simpleProps.canCreate}
            isCreating={model.simpleProps.isCreating}
            onCreate={() => { void model.simpleProps.handleCreateSession(); }}
            identity={{ botCreation: model.botCreation, setupSaved: props.setupSaved, petsAvailable,
                petSelected: petsAvailable && setup.pet !== false, onPetSelectedChange: selected => {
                    const { pet: _pet, ...rest } = setup;
                    changeSetup(selected ? rest : { ...rest, pet: false });
                } }}
            composer={<NewSessionComposerCard panelProps={model.simpleProps} layout="embedded" inputPresentation="controlsOnly"
                attachments={false} voiceAffordance="none" />}
            setup={<BotTemplateSetup needs={props.preview.release.content.needs} value={setup} onChange={changeSetup}
                machineId={machineId} serverId={serverId}
                machineOnline={presence.reachability === 'unknown' ? null : presence.reachability === 'reachable'}
                execution={props.execution} onValidityChange={setSoftwareValid} onInstallSummaryChange={setInstallSummary} />} />
    </NewSessionLaunchSurface>;
}

export function BotTemplateCopyView(props: BotTemplateCopyContentProps & Readonly<{
    identity: Omit<React.ComponentProps<typeof CopyIdentity>, 'preview'>;
    composer: React.ReactNode;
    setup: React.ReactNode;
    footerNote?: React.ReactNode;
    upkeepStartsOff?: boolean;
    canCreate: boolean;
    isCreating?: boolean;
    onCreate?: () => void;
}>) {
    const { content, version } = props.preview.release;
    return <BotTemplatePageLayout testID="bot-template-copy" content={content}
        header={<BotTemplateHeader identity={content.identity} pet={content.pet} version={version}
            presentation={props.preview.presentation} descriptionPlacement="body" />}
        notice={props.notice} footerNote={props.footerNote}
        footer={<><RoundButton testID="bot-template-cancel" title={t('common.cancel')} display="secondary"
            disabled={props.isCreating} onPress={props.onCancel} />
            <RoundButton testID="bot-template-create" title={t('botTemplateRecipient.create')}
                disabled={!props.canCreate || props.isCreating} loading={props.isCreating} onPress={props.onCreate} /></>}>
        <CopyIdentity preview={props.preview} {...props.identity} />
        <ItemGroup title={t('botTemplates.whereItRuns')} description={t('botTemplateRecipient.copyIntro')} surface="none">
            {props.composer}
        </ItemGroup>
        {props.setup}
        <BotTemplateWhatItDoes description={content.identity.description} />
        <BotTemplatePreview content={content} onDownloadFile={props.onDownloadFile} showNeeds={false}
            upkeepStartsOff={props.upkeepStartsOff} />
    </BotTemplatePageLayout>;
}

function CopySummary({ botCreation, software }: Readonly<{ botCreation: NewSessionBotCreationModel; software: string }>) {
    const name = useComposerTextValue(botCreation.nameStore);
    return <Text variant="meta" style={styles.alert}>{software ? t('botTemplateRecipient.installThenStart', { software, name })
        : t('botTemplateRecipient.startOnly', { name })}</Text>;
}

const EMPTY_FACE: SessionBotFaceV1 = Object.freeze({});

/**
 * "Your copy" (lab r2 install-setup): the face and name the new Bot is born with, both the person's to change. A template
 * that carries a pet adds it as one item, on by default: while it is on the copy wears the pet, so the face shows it.
 */
function CopyIdentity({ preview, botCreation, setupSaved, petsAvailable, petSelected, onPetSelectedChange }: Readonly<{
    preview: BotTemplatePreviewResultV1; botCreation: NewSessionBotCreationModel; setupSaved: boolean;
    petsAvailable: boolean; petSelected: boolean; onPetSelectedChange: (selected: boolean) => void;
}>) {
    const name = useComposerTextValue(botCreation.nameStore);
    const face = botCreation.face ?? preview.release.content.identity.face ?? EMPTY_FACE;
    const seed = face.seed ?? preview.release.content.identity.name;
    const pet = preview.release.content.pet;
    const roleMark = useRoleMark()(preview.release.content.startsAs.role, ITEM_ICON_GLYPH_SIZE.cozy);
    return <ItemGroup title={t('botTemplates.yourCopy')} testID="bot-template-your-copy">
        <SectionContentRow>
            <View style={styles.copyRow}>
                {pet && petSelected
                    ? <PortablePetFace pet={pet} seed={seed} face={face} size={PAGE_HEADER_MARK_SLOT_SIZE_PX.row} testID="bot-template-copy-pet-face" />
                    : <NewBotDraftFace face={face} seed={seed} size="row" onFaceChange={botCreation.onFaceChange} />}
                <View style={styles.copyName}>
                    <FieldTextInput value={name} onChangeText={botCreation.onSessionNameChange}
                        placeholder={preview.release.content.identity.name} accessibilityLabel={t('bots.name.label')}
                        accessibilityHint={t('bots.name.hint')} testID="bot-template-copy-name" />
                </View>
            </View>
        </SectionContentRow>
        <Item testID="bot-template-copy-role" title={t('botTemplates.role')} icon={roleMark} mode="info" showChevron={false}
            subtitle={t(setupSaved ? 'botTemplates.roleSaved' : 'botTemplates.roleAdds', { name: preview.release.content.startsAs.role.name })} />
        {pet ? <Item testID="bot-template-copy-pet" title={t('petShare.copyRow', { name: pet.name })}
            subtitle={!petsAvailable ? t('petShare.copyRowUnavailable') : petSelected ? t('petShare.copyRowOn') : t('petShare.copyRowOff')}
            showChevron={false} rightElement={<Switch testID="bot-template-copy-pet-switch" value={petSelected}
                disabled={!petsAvailable} onValueChange={onPetSelectedChange} />} /> : null}
    </ItemGroup>;
}

const styles = StyleSheet.create(theme => ({
    alert: { color: theme.colors.text.secondary },
    copyRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    copyName: { flex: 1, minWidth: 0 },
}));
