import * as React from 'react';
import type { ViewStyle } from 'react-native';
import type { LaunchProfileV2 } from '@happier-dev/protocol/profiles/v2/schema';
import type { AiLaunchProfileSourceV1 } from '@happier-dev/protocol/profiles/read';
import type { ProfileRecordV1, ProfileLegacyCloneSourceV1 } from '@happier-dev/protocol/profiles/profileRecordSchemaV1';

import { EnvironmentVariablesList, type EnvironmentVariableAddition } from '@/components/profiles/environmentVariables/EnvironmentVariablesList';
import { useRoleRailCatalog } from '@/components/roles/rail/useRoleRailItems';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { transcriptToolCallsOptionsWithDefault } from '@/components/sessions/transcript/toolCalls/transcriptToolCallsOptions';
import { Modal } from '@/modal';
import { t } from '@/text';
import { ReusableAutomationsSection } from '@/components/workflows/triggers/ReusableAutomationsSection';

import { buildSlimProfileSave } from './slimProfileDraft';
import { getAllAgentProviderOwnedEnvironmentKeys } from '@/agents/catalog/catalog';
import { SlimProfilePlacementFields } from './SlimProfilePlacementFields';
import { SlimProfilePromptBehaviorFields } from './SlimProfilePromptBehaviorFields';
import { SlimProfileRoutingFields } from './SlimProfileRoutingFields';
import { useSlimProfileAgentEntries } from './useSlimProfileAgentEntries';
import { ProfileSkillSeedsSection } from './ProfileSkillSeedsSection';
import { useSkillsLibrary } from '@/sync/domains/skills/useSkillsLibrary';
import { ProfileEditActions } from './ProfileEditActions';
import { ProfileNameSection } from './ProfileNameSection';
import { useLegacyProfileSecretRequirements } from './legacy/useLegacyProfileSecretRequirements';

export type SlimProfileEditFormProps = Readonly<{
    profile: LaunchProfileV2 & AiLaunchProfileSourceV1;
    machineId: string | null;
    serverId?: string | null;
    onSave: (profile: LaunchProfileV2, secretBindings: ProfileRecordV1['secretBindings']) => boolean | Promise<boolean>;
    draftSecretBindings?: ProfileRecordV1['secretBindings'];
    legacyCloneSource?: ProfileLegacyCloneSourceV1;
    onCancel: () => void;
    onDirtyChange?: (isDirty: boolean) => void;
    containerStyle?: ViewStyle;
    saveRef?: React.MutableRefObject<(() => boolean | Promise<boolean>) | null>;
    /**
     * The host's page header (entity header with Save). When present the host owns saving and
     * leaving, so the editor renders no action row of its own.
     */
    header?: React.ReactNode;
    /** The name as it is typed, for a host that shows it (a collection's draft row). */
    onNameChange?: (name: string) => void;
}>;

export function SlimProfileEditForm(props: SlimProfileEditFormProps) {
    // The fields and their admitted revision share one baseline. A refreshed row
    // cannot authorize overwriting another editor's change with this draft.
    const initialProfile = React.useRef(props.profile).current;
    const [name, setName] = React.useState(props.profile.name);
    const { onNameChange } = props;
    React.useEffect(() => {
        onNameChange?.(name);
    }, [name, onNameChange]);
    const [description, setDescription] = React.useState(props.profile.description ?? '');
    const [extraEnvironmentVariables, setExtraEnvironmentVariables] = React.useState(
        [...props.profile.extraEnvironmentVariables],
    );
    const requirements = useLegacyProfileSecretRequirements({
        profile: props.profile, profileName: name, environmentVariables: extraEnvironmentVariables,
        draftSecretBindings: props.draftSecretBindings, legacyCloneSource: props.legacyCloneSource,
    });
    const initialRequirements = React.useRef(JSON.stringify({
        envVarRequirements: requirements.derivedEnvVarRequirements,
        secretBindings: requirements.profileSecretBindings,
    }));
    const [defaultPermissionModeByTargetKey, setDefaultPermissionModeByTargetKey] = React.useState({
        ...props.profile.defaultPermissionModeByTargetKey,
    });
    const [defaultPersistenceModeByTargetKey, setDefaultPersistenceModeByTargetKey] = React.useState({
        ...props.profile.defaultPersistenceModeByTargetKey,
    });
    const [preferredAgentTargetKey, setPreferredAgentTargetKey] = React.useState(props.profile.preferredAgentTargetKey);
    const [preferredModelSelection, setPreferredModelSelection] = React.useState(props.profile.preferredModelSelection);
    const [placement, setPlacement] = React.useState(props.profile.placement);
    const [checkout, setCheckout] = React.useState(props.profile.checkout);
    const [codingPromptBehaviorOverrides, setCodingPromptBehaviorOverrides] = React.useState(
        props.profile.codingPromptBehaviorOverrides,
    );
    const [automations, setAutomations] = React.useState(props.profile.automations);
    const [toolCalls, setToolCalls] = React.useState(props.profile.toolCalls);
    const [startsAs, setStartsAs] = React.useState(props.profile.startsAs ?? null);
    const [roleMenuOpen, setRoleMenuOpen] = React.useState(false);
    const [selectedSkillIds, setSelectedSkillIds] = React.useState<readonly string[]>(props.profile.capabilitySelection?.skills?.forceIncludeSkillIds ?? []);
    const skillsLibrary = useSkillsLibrary();
    const initialSnapshot = React.useRef(JSON.stringify({
        name: props.profile.name,
        description: props.profile.description ?? '',
        extraEnvironmentVariables: props.profile.extraEnvironmentVariables,
        defaultPermissionModeByTargetKey: props.profile.defaultPermissionModeByTargetKey,
        defaultPersistenceModeByTargetKey: props.profile.defaultPersistenceModeByTargetKey,
        preferredAgentTargetKey: props.profile.preferredAgentTargetKey,
        preferredModelSelection: props.profile.preferredModelSelection,
        placement: props.profile.placement,
        checkout: props.profile.checkout,
        codingPromptBehaviorOverrides: props.profile.codingPromptBehaviorOverrides,
        toolCalls: props.profile.toolCalls,
        automations: props.profile.automations,
        startsAs: props.profile.startsAs ?? null,
        selectedSkillIds: props.profile.capabilitySelection?.skills?.forceIncludeSkillIds ?? [],
    }));
    const { entries, projection: daemonProjection, serverId } = useSlimProfileAgentEntries(
        props.machineId,
        props.serverId,
    );
    const { items: roles, status: roleStatus } = useRoleRailCatalog(undefined, serverId);
    const startsAsRoleId = startsAs?.kind === 'role' ? startsAs.roleId : undefined;
    const currentRole = roles.find(role => role.roleId === startsAsRoleId);
    const reservedEnvironmentVariableNames = React.useMemo(
        () => getAllAgentProviderOwnedEnvironmentKeys(
            daemonProjection.inputs?.pluginProjectionV2?.agentsById ?? null,
        ),
        [daemonProjection.inputs?.pluginProjectionV2?.agentsById],
    );

    React.useEffect(() => {
        props.onDirtyChange?.(JSON.stringify({
            name,
            description,
            extraEnvironmentVariables,
            defaultPermissionModeByTargetKey,
            defaultPersistenceModeByTargetKey,
            preferredAgentTargetKey,
            preferredModelSelection,
            placement,
            checkout,
            codingPromptBehaviorOverrides,
            toolCalls,
            automations,
            startsAs,
            selectedSkillIds,
        }) !== initialSnapshot.current || JSON.stringify({
            envVarRequirements: requirements.derivedEnvVarRequirements,
            secretBindings: requirements.profileSecretBindings,
        }) !== initialRequirements.current);
    }, [
        checkout,
        codingPromptBehaviorOverrides,
        defaultPermissionModeByTargetKey,
        defaultPersistenceModeByTargetKey,
        description,
        extraEnvironmentVariables,
        name,
        placement,
        preferredAgentTargetKey,
        preferredModelSelection,
        props.onDirtyChange,
        requirements.derivedEnvVarRequirements,
        requirements.profileSecretBindings,
        toolCalls,
        automations,
        startsAs,
        selectedSkillIds,
    ]);

    const handleSave = React.useCallback(() => {
        const secretBindings = requirements.readPrivateSecretBindingsForSave();
        if (secretBindings === null) {
            requirements.notifySaveUnavailable();
            return false;
        }
        const result = buildSlimProfileSave(
            initialProfile,
            {
                name,
                description,
                extraEnvironmentVariables,
                envVarRequirements: requirements.derivedEnvVarRequirements,
                defaultPermissionModeByTargetKey,
                defaultPersistenceModeByTargetKey,
                preferredAgentTargetKey,
                preferredModelSelection,
                placement,
                checkout,
                codingPromptBehaviorOverrides,
                toolCalls,
                automations,
                startsAs,
                selectedSkillIds,
            },
            Date.now,
            reservedEnvironmentVariableNames,
        );
        if (result.status === 'error') {
            Modal.alert(
                t('common.error'),
                result.field === 'name'
                    ? t('profiles.nameRequired')
                    : result.message,
            );
            return false;
        }
        return props.onSave(result.profile, secretBindings);
    }, [
        checkout,
        codingPromptBehaviorOverrides,
        defaultPermissionModeByTargetKey,
        defaultPersistenceModeByTargetKey,
        description,
        extraEnvironmentVariables,
        name,
        placement,
        preferredAgentTargetKey,
        preferredModelSelection,
        props,
        initialProfile,
        reservedEnvironmentVariableNames,
        toolCalls,
        automations,
        startsAs,
        selectedSkillIds,
        requirements.derivedEnvVarRequirements,
        requirements.readPrivateSecretBindingsForSave,
        requirements.notifySaveUnavailable,
    ]);

    React.useEffect(() => {
        if (!props.saveRef) return;
        props.saveRef.current = handleSave;
        return () => { props.saveRef!.current = null; };
    }, [handleSave, props.saveRef]);

    const addEnvironmentVariable = React.useCallback(({ variable, requirement }: EnvironmentVariableAddition) => {
        setExtraEnvironmentVariables(existing => [...existing, variable]);
        if (requirement) requirements.updateSourceRequirement(requirement.name, requirement, requirement.secretId);
    }, [requirements.updateSourceRequirement]);

    return (
        <ItemList style={props.containerStyle} keyboardAware keyboardShouldPersistTaps="handled">
            {props.header}
            <ProfileNameSection
                testIDPrefix="profile-slim"
                name={name}
                onChangeName={setName}
                description={{ value: description, onChange: setDescription }}
            />

            <EnvironmentVariablesList
                environmentVariables={extraEnvironmentVariables}
                machineId={props.machineId}
                serverId={serverId}
                profileDocs={null}
                onChange={setExtraEnvironmentVariables}
                onAddVariable={addEnvironmentVariable}
                sourceRequirementsByName={requirements.sourceRequirementsByName}
                onUpdateSourceRequirement={requirements.updateSourceRequirement}
                getDefaultSecretNameForSourceVar={requirements.getDefaultSecretNameForSourceVar}
                onPickDefaultSecretForSourceVar={requirements.openDefaultSecretModalForSourceVar}
                allowSourceRequirements
            />

            <SlimProfileRoutingFields
                entries={entries}
                machineId={props.machineId}
                serverId={serverId}
                defaultPermissionModeByTargetKey={defaultPermissionModeByTargetKey}
                defaultPersistenceModeByTargetKey={defaultPersistenceModeByTargetKey}
                preferredAgentTargetKey={preferredAgentTargetKey}
                preferredModelSelection={preferredModelSelection}
                onPermissionDefaultsChange={setDefaultPermissionModeByTargetKey}
                onPersistenceDefaultsChange={setDefaultPersistenceModeByTargetKey}
                onPreferredAgentChange={setPreferredAgentTargetKey}
                onPreferredModelChange={setPreferredModelSelection}
            >
                <DropdownMenu
                    open={roleMenuOpen}
                    onOpenChange={setRoleMenuOpen}
                    variant="selectable"
                    rowKind="item"
                    showCategoryTitles={false}
                    selectedId={startsAsRoleId ?? ''}
                    itemTrigger={{
                        title: t('newSession.wizardSection.startAs'),
                        subtitle: currentRole?.name ?? (startsAs ? t(roleStatus === 'loading' ? 'common.loading' : 'common.unavailable') : t('common.default')),
                        showSelectedDetail: false,
                        showSelectedSubtitle: false,
                    }}
                    items={[
                        { id: '', title: t('common.default') },
                        ...roles.filter(role => role.unavailable !== 'role').map(role => ({ id: role.roleId, title: role.name, subtitle: role.purpose })),
                    ]}
                    onSelect={roleId => setStartsAs(roleId ? { kind: 'role', roleId } : null)}
                />
                <SlimProfilePlacementFields
                    machineId={props.machineId}
                    serverId={serverId}
                    placement={placement}
                    checkout={checkout}
                    onPlacementChange={setPlacement}
                    onCheckoutChange={setCheckout}
                />
            </SlimProfileRoutingFields>

            <SlimProfilePromptBehaviorFields
                value={codingPromptBehaviorOverrides}
                onChange={setCodingPromptBehaviorOverrides}
            />

            <SegmentedChoiceItem
                title={t('session.toolCallActions.title')}
                options={transcriptToolCallsOptionsWithDefault()}
                value={toolCalls ?? 'default'}
                onChange={(choice) => setToolCalls(choice === 'default' ? undefined : choice)}
            />

            <ProfileSkillSeedsSection seeds={selectedSkillIds} library={skillsLibrary} onChange={setSelectedSkillIds} />

            <ReusableAutomationsSection
                testID="settings.presets.detail.automations"
                automations={automations}
                onChange={setAutomations}
                machineId={props.machineId}
                serverId={serverId}
            />

            {props.header ? null : (
                <ProfileEditActions saveAs={false} onSave={handleSave} onCancel={props.onCancel} />
            )}
        </ItemList>
    );
}
