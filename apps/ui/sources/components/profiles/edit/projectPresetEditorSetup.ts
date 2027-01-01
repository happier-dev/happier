import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { projectPortableSessionSetupV1, type PortableStartOmissionV1 } from '@happier-dev/protocol/artifacts/portableStartArtifactsV1';
import type { SessionSetupBodyV1 } from '@happier-dev/protocol/sessions/creation/sessionSetupBodyV1';
import { projectLaunchProfileAuthoringPreferencesV1, type LaunchProfileEditorSetupV1 } from '@happier-dev/protocol/profiles/v2/schema';
import { areSessionCapabilitySelectionsEquivalentV1 } from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';
import { buildSessionConfigOptionOverridesFromServerStart } from '@happier-dev/protocol/sessions/metadata/metadataOverridesV1';
import { writeSetupConfiguration } from '@/components/sessions/authoring/customAgent/setupAuthoringSelection';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { NewSessionDraft } from '@/sync/domains/state/persistence';
import type { Session } from '@/sync/domains/state/storageTypes';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { parseSessionPermissionModeAlias } from '@happier-dev/protocol/sessions/metadata/sessionPermissionModes';

type PresetEngineOptions = Partial<Pick<NewSessionDraft, 'acpSessionModeId' | 'sessionConfigOptionOverrides'>>;

/** The Preset's own mode and effort, unless the draft names another. */
function projectPresetConfiguration(draft: PresetEngineOptions, current: LaunchProfileEditorSetupV1['configuration']) {
    const kept = current ? buildSessionConfigOptionOverridesFromServerStart(current) : null;
    const chosen = Object.entries(draft.sessionConfigOptionOverrides?.overrides ?? {})
        .filter(([id, option]) => option.value !== kept?.overrides[id]?.value);
    const modeId = draft.acpSessionModeId ?? current?.mode.value ?? null;
    if (chosen.length === 0 && modeId === (current?.mode.value ?? null)) return current;
    const overrides = { ...kept?.overrides, ...Object.fromEntries(chosen) };
    return writeSetupConfiguration(current, { acpSessionModeId: modeId,
        sessionConfigOptionOverrides: { v: 1, updatedAt: Date.now(), overrides } }, Date.now());
}

type AuthoredSetup = Readonly<Partial<Pick<NewSessionDraft, 'agentTarget' | 'modelSelection' | 'permissionMode' | 'permissionModeExplicit'
    | 'approvalProfileId' | 'capabilitySelection' | 'checkoutCreationDraft' | 'managedMachineSelection' | 'placementExplicit'
    | 'selectedMachineId' | 'selectedPath'>>> & PresetEngineOptions;

/** Everything authored in the draft came along when it was opened: nobody edited its Preset. */
export function isDraftSetupAsOpened(draft: AuthoredSetup, opened: NewSessionDraft['openedSetup']): boolean {
    if (!opened) return false;
    const agentKey = (target: NewSessionDraft['agentTarget']) => target ? buildBackendTargetKeyV2(target) : null;
    return (!draft.agentTarget || agentKey(draft.agentTarget) === agentKey(opened.agentTarget))
        && (draft.modelSelection === undefined || sameStrictJsonValue(draft.modelSelection, opened.modelSelection ?? null))
        && (!draft.permissionModeExplicit || draft.permissionMode === opened.permissionMode)
        && (draft.approvalProfileId === undefined || draft.approvalProfileId === (opened.approvalProfileId ?? null))
        && (draft.acpSessionModeId == null || draft.acpSessionModeId === opened.acpSessionModeId)
        && Object.entries(draft.sessionConfigOptionOverrides?.overrides ?? {})
            .every(([id, option]) => option.value === opened.sessionConfigOptionOverrides?.overrides[id]?.value)
        && (!draft.placementExplicit
            || (draft.selectedMachineId === opened.selectedMachineId && draft.selectedPath === opened.selectedPath))
        && draft.checkoutCreationDraft === undefined && !draft.managedMachineSelection
        && (!draft.capabilitySelection || areSessionCapabilitySelectionsEquivalentV1(draft.capabilitySelection, {}));
}

/** Only reusable authoring fields from the source draft enter the Settings form. */
export function projectPresetEditorSetup(draft: Readonly<Partial<Pick<NewSessionDraft,
    'agentTarget' | 'modelSelection' | 'permissionMode' | 'permissionModeExplicit' | 'approvalProfileId'
    | 'capabilitySelection' | 'executionTarget' | 'directoryKind' | 'selectedPath' | 'checkoutCreationDraft' | 'placementExplicit'
    | 'managedMachineSelection' | 'managedMachineAcquisition' | 'acpSessionModeId' | 'sessionConfigOptionOverrides'>>>, baseline?: LaunchProfileEditorSetupV1) {
    const targetKey = draft.agentTarget ? buildBackendTargetKeyV2(draft.agentTarget) : baseline?.preferredAgentTargetKey;
    // Mode and effort belong to an Agent: another Agent starts without the Preset's.
    const configuration = projectPresetConfiguration(draft,
        targetKey === baseline?.preferredAgentTargetKey ? baseline?.configuration : undefined);
    const authoredSetup: LaunchProfileEditorSetupV1 = {
        ...(configuration || baseline?.configuration ? { configuration } : {}),
        ...(draft.agentTarget && targetKey ? { preferredAgentTargetKey: targetKey } : {}),
        ...(draft.modelSelection !== undefined ? { preferredModelSelection: draft.modelSelection } : {}),
        ...(draft.permissionModeExplicit && draft.permissionMode !== undefined && targetKey ? { defaultPermissionModeByTargetKey: {
            ...baseline?.defaultPermissionModeByTargetKey, [targetKey]: draft.permissionMode,
        } } : {}),
        ...(draft.approvalProfileId !== undefined ? { approvalProfileId: draft.approvalProfileId } : {}),
        // The composer always holds a tools selection; an empty one is no choice of its own.
        ...(draft.capabilitySelection && !areSessionCapabilitySelectionsEquivalentV1(draft.capabilitySelection, {})
            ? { capabilitySelection: draft.capabilitySelection } : {}),
    };
    return projectLaunchProfileAuthoringPreferencesV1({
        executionTarget: draft.executionTarget,
        directoryIntent: draft.directoryKind ? { kind: draft.directoryKind }
            : draft.selectedPath ? { kind: 'path', path: draft.selectedPath } : undefined,
        checkoutCreationDraft: draft.checkoutCreationDraft,
        managedCreationSelection: draft.managedMachineSelection?.selection ?? draft.managedMachineAcquisition?.selection,
        editor: { baseline, authoredSetup, authoredPlacement: draft.placementExplicit, authoredCheckout: Boolean(draft.checkoutCreationDraft)
            || draft.checkoutCreationDraft === null && baseline?.checkout === 'create_worktree' },
    });
}

/** A start as an unsaved Preset: what belongs to its computer, folder and keys stays with it. */
export function projectStartPresetEditorSetup(start: Readonly<{
    agentTarget: Parameters<typeof buildBackendTargetKeyV2>[0];
    modelSelection: SessionSetupBodyV1['preferredModelSelection'];
    configuration: SessionSetupBodyV1['configuration'];
    placement: SessionSetupBodyV1['placement'];
    permissionMode?: NonNullable<LaunchProfileEditorSetupV1['defaultPermissionModeByTargetKey']>[string];
    approvalProfileId?: LaunchProfileEditorSetupV1['approvalProfileId'];
    newWorktree: boolean;
}>): Readonly<{ setup: LaunchProfileEditorSetupV1; removed: readonly PortableStartOmissionV1[] }> {
    const key = buildBackendTargetKeyV2(start.agentTarget);
    const { setup, removed } = projectPortableSessionSetupV1<SessionSetupBodyV1>({
        preferredModelSelection: start.modelSelection,
        configuration: start.configuration,
        placement: start.placement,
        defaultPermissionModeByTargetKey: {},
        defaultPersistenceModeByTargetKey: {},
    });
    return { removed, setup: {
        ...setup,
        preferredAgentTargetKey: key,
        ...(start.permissionMode ? { defaultPermissionModeByTargetKey: { [key]: start.permissionMode } } : {}),
        ...(start.approvalProfileId === undefined ? {} : { approvalProfileId: start.approvalProfileId }),
        ...(start.newWorktree ? { checkout: 'create_worktree' } : {}),
    } };
}

export type SessionStartPresetEditorSetup =
    | Readonly<{ status: 'ready'; setup: LaunchProfileEditorSetupV1; removed: readonly PortableStartOmissionV1[] }>
    | Readonly<{ status: 'unavailable'; reason: 'session-start-unavailable' }>;

/** The Account editor receives reusable birth choices. Mutable Session state and conversation stay with the Session. */
export function projectSessionStartPresetEditorSetup(session: Session | null, serverId: string): SessionStartPresetEditorSetup {
    const metadata = session && isSessionAccessOwner(session.access, session.accessLevel) ? readSessionOwnerMetadataView(session) : null;
    const recipe = readSessionCreationCorrespondence(metadata)?.recipe;
    if (!recipe) return { status: 'unavailable', reason: 'session-start-unavailable' };

    const permissionMode = recipe.requestedPermissionMode && parseSessionPermissionModeAlias(recipe.requestedPermissionMode);
    const { directory, machineId } = recipe.execution;
    return { status: 'ready', ...projectStartPresetEditorSetup({
        agentTarget: recipe.agentTarget,
        modelSelection: recipe.modelSelection,
        configuration: recipe.configuration,
        placement: { fixed: { serverId, machineId }, directoryIntent: directory },
        permissionMode: permissionMode || undefined,
        approvalProfileId: recipe.approvalProfileTeamOrGroupDerived ? undefined : recipe.approvalProfileId,
        newWorktree: Boolean(recipe.checkout),
    }) };
}
