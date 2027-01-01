import * as React from 'react';
import { View, type ViewStyle } from 'react-native';
import { backendTargetKeysMatch, readPersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { LaunchProfileV2 } from '@happier-dev/protocol/profiles/v2/schema';
import type { AiLaunchProfileSourceV1 } from '@happier-dev/protocol/profiles/read';
import type { ProfileRecordV1, ProfileLegacyCloneSourceV1 } from '@happier-dev/protocol/profiles/profileRecordSchemaV1';
import type { WorkflowStepExecutionSelection } from '@happier-dev/protocol/workflows/workflowV1';

import { getAllAgentProviderOwnedEnvironmentKeys } from '@/agents/catalog/catalog';
import { EnvironmentVariablesList, type EnvironmentVariableAddition } from '@/components/profiles/environmentVariables/EnvironmentVariablesList';
import { SessionAuthoringCapabilitiesChoiceItem } from '@/components/sessions/authoring/controls/SessionAuthoringCapabilitiesField';
import { SessionAuthoringConnectedServicesField } from '@/components/sessions/authoring/controls/SessionAuthoringConnectedServicesField';
import { SessionAuthoringApprovalProfileField, SessionAuthoringControls, useSessionAuthoringChipRenderContext, type SessionAuthoringControlsProps } from '@/components/sessions/authoring/controls/SessionAuthoringControls';
import { usePreferredAuthoringPlacement } from '@/components/sessions/authoring/controls/usePreferredAuthoringPlacement';
import { useSessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/useSessionAuthoringControlFacts';
import { readSetupAuthoringSelection } from '@/components/sessions/authoring/customAgent/setupAuthoringSelection';
import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { transcriptToolCallsOptionsWithDefault } from '@/components/sessions/transcript/toolCalls/transcriptToolCallsOptions';
import { AuthoredLeveledSettings, type AuthoredSettingOffer } from '@/components/settings/levels/AuthoredLeveledSettings';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { ReusableAutomationsSection } from '@/components/workflows/triggers/ReusableAutomationsSection';
import { useLeveledSettingsPicker } from '@/hooks/settings/useLeveledSettingsPicker';
import { Modal } from '@/modal';
import { getPermissionModeLabel } from '@/sync/domains/permissions/permissionModeOptions';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';

import { useLegacyProfileSecretRequirements } from './legacy/useLegacyProfileSecretRequirements';
import { ProfileEditActions } from './ProfileEditActions';
import { ProfileNameSection } from './ProfileNameSection';
import { resolveProfileBackendTargetKeyForEntry } from './profileBackendEntryStorage';
import { applyPresetSetupSelection, buildSlimProfileSave, presetSetupDraft, readPresetSetup, rebaseSlimProfileDraft } from './slimProfileDraft';
import { SlimProfilePlacementFields } from './SlimProfilePlacementFields';
import { SlimProfilePromptBehaviorFields } from './SlimProfilePromptBehaviorFields';
import { SlimProfileAgentDefaultsFields } from './SlimProfileRoutingFields';
import { usePresetStartsAsMenu } from './usePresetStartsAsMenu';
import { useSlimProfileAgentEntries } from './useSlimProfileAgentEntries';

const ENGINE_FIELDS = ['agentTarget'] as const;
const PERMISSION_FIELDS = ['permissionMode'] as const;
const INHERITED_ENGINE = 'inherited-engine';
const NO_CHOICES = {};

/** What a Preset can set beside who starts and on what, in the page's order. Only what is set or added stands on the page. */
const PRESET_SETTINGS = ['permission', 'approvals', 'tools', 'accounts', 'machine', 'checkout', 'environment', 'toolCalls',
    'automations', 'promptBehavior', 'perAgent'] as const;
type PresetSetting = typeof PRESET_SETTINGS[number];
const isPresetSetting = (id: string): id is PresetSetting => PRESET_SETTINGS.some(setting => setting === id);

/** The name and description as they are typed, for the page head that edits them in place. */
export type PresetIdentityEditor = Readonly<{
    name: string;
    onChangeName: (name: string) => void;
    description: string;
    onChangeDescription: (description: string) => void;
}>;

export type AcknowledgePresetSave = (profile: LaunchProfileV2 & AiLaunchProfileSourceV1) => boolean;

export type SlimProfileEditFormProps = Readonly<{
    profile: LaunchProfileV2 & AiLaunchProfileSourceV1;
    /** The Account and Home whose Agents, Machines and Crews the choices come from. */
    scope: ServerAccountScope | null;
    addressed?: ServerAccountScopeLifetime;
    teamId?: string;
    createsTeamPreset?: boolean;
    folderChanged?: boolean;
    /** A Preset that isn't saved yet. One that sets nothing starts as two plain rows. */
    isDraft?: boolean;
    /** The Preset a composer draft came from: a value still as that Preset has it says so. */
    sourcePresetName?: string;
    onSave: (profile: LaunchProfileV2, secretBindings?: ProfileRecordV1['secretBindings'],
        acknowledge?: AcknowledgePresetSave) => boolean | Promise<boolean>;
    draftSecretBindings?: ProfileRecordV1['secretBindings'];
    legacyCloneSource?: ProfileLegacyCloneSourceV1;
    onCancel: () => void;
    onDirtyChange?: (isDirty: boolean) => void;
    containerStyle?: ViewStyle;
    /** `ontoCurrent` saves what the person changed on the version stored now, after it changed elsewhere. */
    saveRef?: React.MutableRefObject<((options?: Readonly<{ ontoCurrent?: boolean }>) => boolean | Promise<boolean>) | null>;
    /**
     * The host's page head, which edits the name and description in place and owns saving and leaving. Without one
     * the editor shows both as fields and its own action row.
     */
    renderHeader?: (identity: PresetIdentityEditor) => React.ReactNode;
    readOnlyContent?: React.ReactNode;
    /** The name as it is typed, for a host that shows it (a collection's draft row). */
    onNameChange?: (name: string) => void;
}>;

/** A Preset on one screen: what it starts as, then the same choices the composer and a Custom agent offer. */
export function SlimProfileEditForm(props: SlimProfileEditFormProps) {
    const { scope, createsTeamPreset, onNameChange, onDirtyChange, onSave } = props;
    const readOnly = props.readOnlyContent != null;
    const serverId = scope?.serverId ?? null;
    // The fields and their admitted revision share one baseline. A refreshed row
    // cannot authorize overwriting another editor's change with this draft.
    const initialProfile = React.useRef(props.profile).current;
    const [name, setName] = React.useState(initialProfile.name);
    React.useEffect(() => { onNameChange?.(name); }, [name, onNameChange]);
    const [description, setDescription] = React.useState(initialProfile.description ?? '');
    const [extraEnvironmentVariables, setExtraEnvironmentVariables] = React.useState([...initialProfile.extraEnvironmentVariables]);
    const [setup, setSetup] = React.useState(() => readPresetSetup(initialProfile));
    const [checkout, setCheckout] = React.useState(initialProfile.checkout);
    const [codingPromptBehaviorOverrides, setCodingPromptBehaviorOverrides] = React.useState(initialProfile.codingPromptBehaviorOverrides);
    const [automations, setAutomations] = React.useState(initialProfile.automations);
    const [toolCalls, setToolCalls] = React.useState(initialProfile.toolCalls);
    const [startsAs, setStartsAs] = React.useState(initialProfile.startsAs);
    const requirements = useLegacyProfileSecretRequirements({
        profile: props.profile, profileName: name, environmentVariables: extraEnvironmentVariables, addressed: props.addressed,
        draftSecretBindings: props.draftSecretBindings, legacyCloneSource: props.legacyCloneSource,
    });

    const draft = React.useMemo(() => ({
        name, description, extraEnvironmentVariables, envVarRequirements: requirements.derivedEnvVarRequirements,
        ...presetSetupDraft(setup), checkout, codingPromptBehaviorOverrides, toolCalls, automations, startsAs,
    }), [automations, checkout, codingPromptBehaviorOverrides, description, extraEnvironmentVariables, name,
        requirements.derivedEnvVarRequirements, setup, startsAs, toolCalls]);
    const edited = JSON.stringify([draft, requirements.profileSecretBindings]);
    const bindingSnapshot = JSON.stringify(requirements.profileSecretBindings);
    const baseline = React.useRef({ profile: initialProfile, edited, draft, bindings: bindingSnapshot });
    const latestEdit = React.useRef(edited);
    React.useLayoutEffect(() => { latestEdit.current = edited; }, [edited]);
    const [unfinishedVariable, setUnfinishedVariable] = React.useState(false);
    React.useEffect(() => {
        if (!readOnly) onDirtyChange?.(unfinishedVariable || edited !== baseline.current.edited);
    }, [edited, onDirtyChange, readOnly, unfinishedVariable]);

    const pin = setup.placement && typeof setup.placement === 'object' && 'fixed' in setup.placement ? setup.placement : null;
    const pinHere = pin && serverId && areServerProfileIdentifiersEquivalent(pin.fixed.serverId, serverId) ? pin : null;
    // A pinned Machine answers for its own Agents and models; otherwise the person's preferred online Machine does.
    const place = usePreferredAuthoringPlacement({ scope, ...(pinHere ? { machineId: pinHere.fixed.machineId } : {}) });
    const facts = useSessionAuthoringControlFacts({ machineId: place.machineId, serverId, directory: place.directory, profilesDemanded: false });
    const { entries, projection: daemonProjection } = useSlimProfileAgentEntries(place.machineId, serverId);
    const values = React.useMemo(() => readSetupAuthoringSelection(setup), [setup]);
    const agentTargetKey = setup.preferredAgentTargetKey;
    // Without the editor's own Home there is no Agent, so no Tools or Accounts of the focused Home either.
    // Read from the retained catalog: a pinned Machine that is offline still shows its Agent's Tools and Accounts.
    const agent = serverId !== null && agentTargetKey ? entries.find(entry => backendTargetKeysMatch(resolveProfileBackendTargetKeyForEntry(entry), agentTargetKey)) : undefined;
    const agentEntry = agent?.agentCatalogEntry;
    // Whose settings it can carry is known from the Preset itself, before any computer answers.
    const settingsAgent = React.useMemo(() => {
        const target = agentTargetKey ? readPersistedBackendTargetRefV2(agentTargetKey) : null;
        return target?.kind === 'agent' ? target.identity : null;
    }, [agentTargetKey]);
    const agentSettings = useLeveledSettingsPicker({ serverId, target: 'preset', agent: settingsAgent, choices: setup.settings ?? NO_CHOICES });
    const changeFields = React.useCallback((fields: Partial<WorkflowStepExecutionSelection>) =>
        setSetup(current => applyPresetSetupSelection(current, fields, Date.now())), []);
    const changeField = React.useCallback<SessionAuthoringControlsProps['onChangeField']>((field, value) =>
        changeFields({ [field]: value }), [changeFields]);
    const inheritedEngineLabel = startsAs ? t('crews.roleDefault') : t('roles.settings.engineYourPick');
    const inheritsEngine = agentTargetKey === undefined;
    const engineLeadingOptions = React.useMemo(() => [{
        option: {
            id: INHERITED_ENGINE, label: inheritedEngineLabel,
            onSelectImmediate: () => changeFields({ agentTarget: undefined }),
        },
        selected: inheritsEngine,
        quiet: true,
        valueLabel: inheritedEngineLabel,
    }], [changeFields, inheritedEngineLabel, inheritsEngine]);
    const sets: Readonly<Record<PresetSetting, boolean>> = {
        permission: values.permissionMode !== undefined,
        approvals: values.approvalProfileId !== undefined,
        tools: setup.capabilitySelection != null,
        accounts: (setup.connectedAccounts?.length ?? 0) > 0,
        machine: setup.placement != null,
        checkout: checkout !== undefined,
        environment: extraEnvironmentVariables.length > 0 || Object.keys(requirements.sourceRequirementsByName).length > 0,
        toolCalls: toolCalls !== undefined,
        automations: (automations?.length ?? 0) > 0,
        promptBehavior: codingPromptBehaviorOverrides !== undefined,
        perAgent: Object.keys(setup.defaultPersistenceModeByTargetKey).length > 0
            || Object.keys(setup.defaultPermissionModeByTargetKey).some(key => key !== agentTargetKey),
    };
    // What the Preset opened with and what was added stay on the page for this visit, also once their value is let go.
    const [kept, setKept] = React.useState<ReadonlySet<PresetSetting>>(() => new Set(PRESET_SETTINGS.filter(id => sets[id])));
    const shows = (id: PresetSetting) => sets[id] || kept.has(id);
    const [plain] = React.useState(props.isDraft === true && !startsAs && !agentTargetKey && kept.size === 0);
    const lead = (icon: React.ReactNode) => plain ? undefined : icon;
    const anchorRef = React.useRef<React.ComponentRef<typeof View> | null>(null);
    const chipRenderContext = useSessionAuthoringChipRenderContext(anchorRef);
    const startsAsMenu = usePresetStartsAsMenu({ serverId, scope, addressed: props.addressed, teamId: props.teamId, startsAs: startsAs ?? null, readOnly: false,
        onChange: next => setStartsAs(next ?? undefined) });

    const reservedEnvironmentVariableNames = React.useMemo(
        () => getAllAgentProviderOwnedEnvironmentKeys(daemonProjection.inputs?.pluginProjectionV2?.agentsById ?? null),
        [daemonProjection.inputs?.pluginProjectionV2?.agentsById],
    );
    const { readPrivateSecretBindingsForSave, notifySaveUnavailable, updateSourceRequirement } = requirements;
    const currentProfile = props.profile;
    const beforeProfileSaveRef = React.useRef<(() => boolean) | null>(null);
    const handleSave = React.useCallback((options?: Readonly<{ ontoCurrent?: boolean }>) => {
        if (beforeProfileSaveRef.current?.() === false) return false;
        const secretBindings = readPrivateSecretBindingsForSave();
        if (secretBindings === null) {
            notifySaveUnavailable();
            return false;
        }
        const opened = baseline.current;
        const base = options?.ontoCurrent ? currentProfile : opened.profile;
        const authoredDraft = options?.ontoCurrent ? rebaseSlimProfileDraft(opened.draft, draft, base) : draft;
        const result = buildSlimProfileSave(base, createsTeamPreset ? {
            ...authoredDraft,
            extraEnvironmentVariables: authoredDraft.extraEnvironmentVariables.filter(({ name, value }) =>
                value !== '' || !requirements.sourceRequirementsByName[name.trim().toUpperCase()]),
        } : authoredDraft, Date.now, reservedEnvironmentVariableNames);
        if (result.status === 'error') {
            Modal.alert(t('common.error'), result.field === 'name' ? t('profiles.nameRequired') : result.message);
            return false;
        }
        const keepsBindings = options?.ontoCurrent && bindingSnapshot === opened.bindings;
        return onSave(result.profile, createsTeamPreset || keepsBindings ? undefined : secretBindings, profile => {
            baseline.current = { profile, edited, draft, bindings: bindingSnapshot };
            return latestEdit.current !== edited;
        });
    }, [bindingSnapshot, createsTeamPreset, currentProfile, draft, edited, notifySaveUnavailable, onSave,
        readPrivateSecretBindingsForSave, requirements.sourceRequirementsByName, reservedEnvironmentVariableNames]);

    // The Agent's own mark leads its rows; until one is chosen, the glyph every Agent choice uses.
    const agentMark = (agentId: string) => <SessionAgentCatalogIdentityIcon agentId={agentId} machineId={place.machineId} serverId={serverId} size={ICON_SIZE.md} />;
    const engineRow = { agentTarget: { icon: lead(agent ? agentMark(agent.agentId) : <Icon name="sparkle" />) } };
    const permissionRow = { permissionMode: { icon: lead(<Icon name="shield" />), description: t('profilesPage.permissionDescription') } };

    React.useEffect(() => {
        if (readOnly || !props.saveRef) return;
        props.saveRef.current = handleSave;
        return () => { props.saveRef!.current = null; };
    }, [handleSave, props.saveRef, readOnly]);

    const usesSharedBody = Boolean(props.profile.artifactId || props.teamId);
    const addEnvironmentVariable = React.useCallback(({ variable, requirement }: EnvironmentVariableAddition) => {
        if (!(usesSharedBody && requirement && variable.value === '')) {
            setExtraEnvironmentVariables(existing => [...existing, variable]);
        }
        if (requirement) updateSourceRequirement(requirement.name, requirement, requirement.secretId);
    }, [updateSourceRequirement, usesSharedBody]);

    const header = props.renderHeader?.({ name, onChangeName: setName, description, onChangeDescription: setDescription });
    if (readOnly) return <ItemList style={props.containerStyle}>{header}{props.readOnlyContent}</ItemList>;

    const { permissionLimit } = facts;
    const permissionLimitText = permissionLimit
        ? t('profilesPage.permissionLimit', { organization: permissionLimit.organization, mode: getPermissionModeLabel(permissionLimit.ceiling) }) : undefined;
    const offersAccounts = Boolean(agent && agentTargetKey && agentEntry?.identity && agentEntry.connectedAccounts.length > 0);
    const chooseAgentFirst = agentTargetKey ? {} : { disabled: true, subtitle: t('newSession.chooseAgentFirst') };
    const offer: Readonly<Record<PresetSetting, Omit<AuthoredSettingOffer, 'id'> | null>> = {
        permission: { title: t('settingsSession.permissions.title'), subtitle: t('profilesPage.permissionDescription'), ...chooseAgentFirst },
        approvals: { title: t('workflows.triggers.guided.profile.title'), subtitle: t('workflows.triggers.guided.profile.description') },
        tools: { title: t('profilesPage.toolsTitle'), ...chooseAgentFirst },
        accounts: offersAccounts ? { title: t('profilesPage.accountsSection'), subtitle: t('profilesPage.accountsDescription') } : null,
        machine: { title: t('profilesPage.machineAndFolder') },
        checkout: { title: t('profiles.launchCheckout.title') },
        environment: { title: t('profiles.environmentVariables.title') },
        toolCalls: { title: t('session.toolCallActions.title') },
        automations: { title: t('workflows.triggers.section.title'), subtitle: t('profilesPage.automationsDescription') },
        promptBehavior: { title: t('settingsSession.promptPersonalization.title') },
        perAgent: { title: t('profilesPage.perAgentSection'), subtitle: t('profilesPage.perAgentDescription') },
    };
    const offers = PRESET_SETTINGS.flatMap(id => { const words = offer[id]; return words && !shows(id) ? [{ id, ...words }] : []; });
    const addSetting = (id: string) => { if (isPresetSetting(id)) setKept(current => new Set(current).add(id)); };
    const directory = pinHere?.directory ?? (pinHere?.directoryIntent?.kind === 'path' ? pinHere.directoryIntent.path : undefined);
    return (
        <ItemList style={props.containerStyle} keyboardAware keyboardShouldPersistTaps="handled">
            {header ?? <ProfileNameSection
                testIDPrefix="profile-slim"
                name={name}
                onChangeName={setName}
                description={{ value: description, onChange: setDescription }}
            />}

            <ItemGroup title={t('profilesPage.startsAsSection')}>
                <DropdownMenu {...startsAsMenu} {...(plain && startsAsMenu.itemTrigger ? { itemTrigger: { ...startsAsMenu.itemTrigger, icon: undefined } } : {})} />
            </ItemGroup>

            <ItemGroup title={t('profilesPage.agentSection')}>
                <SessionAuthoringControls presentation="fields" fields={ENGINE_FIELDS} values={values} facts={facts}
                    engineFieldTitle={t(startsAs?.kind === 'crew' ? 'profilesPage.runsOnForLead' : 'profilesPage.runsOn')}
                    engineFieldDescription={startsAs?.kind === 'crew' ? t('profilesPage.runsOnForLeadDescription') : undefined}
                    fieldRows={engineRow}
                    engineLeadingOptions={engineLeadingOptions} onChangeFields={changeFields} onChangeField={changeField}
                    testIDPrefix="profile-slim-engine" />
            </ItemGroup>

            {shows('permission') || shows('approvals') ? <ItemGroup title={t('profilesPage.rulesSection')} description={shows('permission') ? permissionLimitText : undefined}>
                {!shows('permission') ? null : agentTargetKey
                    ? <SessionAuthoringControls presentation="fields" fields={PERMISSION_FIELDS} values={values} facts={facts}
                        fieldRows={permissionRow} onChangeField={changeField} testIDPrefix="profile-slim-rules" />
                    : <Item icon={lead(<Icon name="shield" />)} title={t('settingsSession.permissions.title')} subtitle={t('newSession.chooseAgentFirst')} mode="info" showChevron={false} />}
                {shows('approvals') ? <SessionAuthoringApprovalProfileField mode="draft" presentation="fields" layout="adaptive" inherited
                    icon={lead(<Icon name="shield-question" />)}
                    serverId={serverId} machineId={place.machineId} value={values.approvalProfileId}
                    onChange={value => changeField('approvalProfileId', value)} testID="profile-slim-rules-approvalProfileId" /> : null}
            </ItemGroup> : null}

            {shows('tools') ? <ItemGroup title={t('profilesPage.toolsSection')}>
                {agent && serverId ? <SessionAuthoringCapabilitiesChoiceItem agentId={agent.agentId} testID="profile-slim-tools"
                    icon={lead(<Icon name="puzzle-piece" />)} title={t('profilesPage.toolsTitle')}
                    context={{ serverId, machineId: pinHere && directory ? pinHere.fixed.machineId : null, machineName: null, directory: directory ?? '' }}
                    portableOnly={!(pinHere && directory)}
                    value={setup.capabilitySelection}
                    onChange={capabilitySelection => setSetup(current => ({ ...current, capabilitySelection }))} />
                    : <Item icon={lead(<Icon name="puzzle-piece" />)} title={t('profilesPage.toolsTitle')} showChevron={false} mode="info"
                        subtitle={t('newSession.chooseAgentFirst')} />}
            </ItemGroup> : null}

            {/* The Accounts picker hangs from its own field; this is only its shared overlay anchor. */}
            <View ref={anchorRef} collapsable={false}>
                {agent && agentTargetKey && agentEntry?.identity && agentEntry.connectedAccounts.length > 0 && shows('accounts') ? (
                    <ItemGroup title={t('profilesPage.accountsSection')}>
                        <Item icon={lead(agentMark(agent.agentId))} title={agent.title} subtitle={t('profilesPage.accountsDescription')} showChevron={false} mode="info"
                            accessoryLayout="adaptive" fieldAccessory
                            rightElement={<SessionAuthoringConnectedServicesField agentId={agent.agentId} agentIdentity={agentEntry.identity}
                                connectedAccounts={agentEntry.connectedAccounts} context={facts.connectedServices}
                                setupAccounts={{
                                    value: setup.connectedAccounts,
                                    onChange: connectedAccounts => setSetup(current => ({ ...current, connectedAccounts })),
                                    agentTargetKey,
                                }}
                                testID="profile-slim-accounts" trigger="field" chipRenderContext={chipRenderContext} />} />
                    </ItemGroup>
                ) : null}
            </View>

            {shows('machine') || shows('checkout') ? <SlimProfilePlacementFields
                machineShown={shows('machine')}
                checkoutShown={shows('checkout')}
                onCheckoutTakeOut={() => {
                    setCheckout(undefined);
                    setKept(current => new Set([...current].filter(id => id !== 'checkout')));
                }}
                plain={plain}
                serverId={serverId}
                placement={setup.placement}
                folderChanged={props.folderChanged && JSON.stringify(setup.placement) === JSON.stringify(initialProfile.placement)}
                checkout={checkout}
                onPlacementChange={placement => setSetup(current => ({ ...current, placement }))}
                onCheckoutChange={setCheckout}
            /> : null}

            {shows('environment') ? <EnvironmentVariablesList
                environmentVariables={extraEnvironmentVariables}
                machineId={place.machineId}
                serverId={serverId}
                profileDocs={null}
                onChange={setExtraEnvironmentVariables}
                onAddVariable={addEnvironmentVariable}
                beforeProfileSaveRef={beforeProfileSaveRef}
                onUnfinishedVariableChange={setUnfinishedVariable}
                sourceRequirementsByName={requirements.sourceRequirementsByName}
                onUpdateSourceRequirement={updateSourceRequirement}
                getDefaultSecretNameForSourceVar={requirements.getDefaultSecretNameForSourceVar}
                onPickDefaultSecretForSourceVar={createsTeamPreset ? undefined : requirements.openDefaultSecretModalForSourceVar}
                allowSourceRequirements
            /> : null}

            {shows('toolCalls') ? <ItemGroup title={t('profilesPage.viewSection')}>
                <SegmentedChoiceItem
                    icon={lead(<Icon name="wrench" />)}
                    title={t('session.toolCallActions.title')}
                    subtitle={props.sourcePresetName && toolCalls && toolCalls === initialProfile.toolCalls
                        ? t('profilesPage.fromPreset', { name: props.sourcePresetName }) : undefined}
                    options={transcriptToolCallsOptionsWithDefault()}
                    value={toolCalls ?? 'default'}
                    onChange={(choice) => setToolCalls(choice === 'default' ? undefined : choice)}
                />
            </ItemGroup> : null}

            {shows('automations') ? <ReusableAutomationsSection
                testID="settings.presets.detail.automations"
                description={t('profilesPage.automationsDescription')}
                automations={automations}
                onChange={setAutomations}
                machineId={place.machineId}
                serverId={serverId}
            /> : null}

            {shows('promptBehavior') ? <SlimProfilePromptBehaviorFields
                scope={scope}
                value={codingPromptBehaviorOverrides}
                onChange={setCodingPromptBehaviorOverrides}
            /> : null}

            {shows('perAgent') ? <ItemGroup title={t('profilesPage.perAgentSection')}
                description={(shows('permission') ? undefined : permissionLimitText) ?? t('profilesPage.perAgentDescription')}>
                <SlimProfileAgentDefaultsFields
                    entries={entries}
                    chosenAgentTargetKey={agentTargetKey}
                    permissionCeiling={permissionLimit?.ceiling}
                    defaultPermissionModeByTargetKey={setup.defaultPermissionModeByTargetKey}
                    defaultPersistenceModeByTargetKey={setup.defaultPersistenceModeByTargetKey}
                    onPermissionDefaultsChange={defaultPermissionModeByTargetKey => setSetup(current => ({ ...current, defaultPermissionModeByTargetKey }))}
                    onPersistenceDefaultsChange={defaultPersistenceModeByTargetKey => setSetup(current => ({ ...current, defaultPersistenceModeByTargetKey }))}
                />
            </ItemGroup> : null}

            <AuthoredLeveledSettings
                testID="profile-slim-settings"
                title={t('leveledSettings.authored.title')}
                settings={setup.settings}
                declared={agentSettings}
                others={{ offers, onAdd: addSetting }}
                onChange={settings => setSetup(current => ({ ...current, settings }))}
            />

            {header ? null : (
                <ProfileEditActions saveAs={false} onSave={handleSave} onCancel={props.onCancel} />
            )}
        </ItemList>
    );
}
