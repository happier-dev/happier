import type { AgentInputControlDescriptor, AgentInputControlMenuMetadata, AgentInputControlPlacement, AgentInputHostControlId } from './agentInputControlTypes';
import type { NavigationDefaultPlacement, NavigationPlacement } from '@/sync/domains/settings/navigationPlacement';
import { t, type TranslationKeyNoParams } from '@/text';
import type { IconName } from '@/components/ui/icons/Icon';

type AgentInputCatalogControlDescriptor = AgentInputControlDescriptor & Readonly<{
    titleKey?: TranslationKeyNoParams;
    icon?: IconName;
    defaultPlacement?: NavigationDefaultPlacement;
    phoneDefaultPlacement?: NavigationPlacement;
    allowedPlacements?: readonly NavigationPlacement[];
    menu?: AgentInputControlMenuMetadata;
}>;

/**
 * Rail order (owner, 2026-10-12): rail 1 reads as setup — the small attachment controls (paperclip, @),
 * then engine/model, permission, mode, the route it runs through, launch profile/environment, then the
 * rest (sharing, shortcuts, ...). Rail 2 starts with machine, folder and Git checkout,
 * then lists the session's space, section and tags, followed by the automation and resume controls.
 */
export const WORKFLOW_CONTROL_ICON = 'tree-structure';

/** The mode control's mark, whichever mode is chosen: the composer's chip and its row in the + menu. */
export const SESSION_MODE_CONTROL_ICON = 'rocket-launch';

export const AGENT_INPUT_CONTROL_REGISTRY = [
    { id: 'attachments', line: 'primary', titleKey: 'settings.attachments', icon: 'paperclip', defaultPlacement: 'overflow', menu: { group: 'add' } },
    { id: 'files', line: 'primary', titleKey: 'agentInput.actionMenu.files', icon: 'files', defaultPlacement: 'overflow', allowedPlacements: ['overflow', 'hidden'] },
    { id: 'linkedFiles', line: 'primary', titleKey: 'navigationPlacement.linkedFiles', icon: 'at', defaultPlacement: 'overflow', menu: { group: 'add' } },
    { id: 'engine', line: 'primary', titleKey: 'newSession.composerAgentAndModel', icon: 'sparkle', defaultPlacement: 'pinned', menu: { disclosure: true } },
    { id: 'permission', line: 'primary', titleKey: 'newSession.wizardSection.permission', icon: 'shield-check', defaultPlacement: 'pinned', allowedPlacements: ['pinned', 'overflow'], menu: { disclosure: true } },
    { id: 'mode', line: 'primary', titleKey: 'agentInput.mode.sectionTitle', icon: SESSION_MODE_CONTROL_ICON, defaultPlacement: 'pinned', menu: { disclosure: true } },
    { id: 'connectedServices', line: 'primary', titleKey: 'connectedServices.authChip.popoverTitle', icon: 'path', defaultPlacement: 'overflow' },
    { id: 'options', line: 'primary', titleKey: 'leveledSettings.start.options', icon: 'gear', defaultPlacement: 'overflow', menu: { disclosure: true } },
    { id: 'profile', line: 'primary', titleKey: 'newSession.wizardSection.profile', icon: 'user-circle', defaultPlacement: 'overflow', menu: { disclosure: true } },
    { id: 'env', line: 'primary', titleKey: 'agentInput.envVars.title', icon: 'list', defaultPlacement: 'overflow', menu: { disclosure: true } },
    // Stop leads "the rest", so a running turn's stop never hides behind the rail's scroll.
    { id: 'stop', line: 'primary' },
    { id: 'goal', line: 'primary', titleKey: 'session.workState.goal.title', icon: 'target', defaultPlacement: 'overflow' },
    { id: 'workflow', line: 'primary', titleKey: 'workflows.start.workflow', icon: WORKFLOW_CONTROL_ICON, defaultPlacement: 'overflow', menu: { group: 'start' } },
    { id: 'workflowInputs', line: 'primary', titleKey: 'workflows.start.inputs', icon: 'sliders-horizontal', defaultPlacement: 'overflow' },
    { id: 'workflowRoles', line: 'primary', titleKey: 'workflows.start.rolesTitle', icon: 'users', defaultPlacement: 'overflow' },
    { id: 'workflowTargets', line: 'primary', titleKey: 'navigationPlacement.workflowStepTargets', icon: 'crosshair', defaultPlacement: 'overflow' },
    { id: 'server', line: 'primary', titleKey: 'settings.servers', icon: 'hard-drives', defaultPlacement: 'overflow' },
    { id: 'capabilities', line: 'primary', titleKey: 'settingsAgents.capabilities', icon: 'stack', defaultPlacement: 'overflow' },
    { id: 'sessionAccess', line: 'primary', titleKey: 'session.access.title', icon: 'users', defaultPlacement: 'overflow' },
    { id: 'recipient', line: 'primary', titleKey: 'session.participants.sendToTitle', icon: 'navigation-arrow', defaultPlacement: 'overflow' },
    { id: 'delivery', line: 'primary', defaultPlacement: 'overflow' },
    { id: 'reviewComments', line: 'primary', defaultPlacement: 'overflow' },
    // Approval profile before Session type (fPlus group 2: Runs through, Capabilities, Approval profile, Session type).
    { id: 'approvalProfile', line: 'primary', titleKey: 'workflows.triggers.guided.profile.title', icon: 'list-checks', defaultPlacement: 'auto' },
    { id: 'storage', line: 'primary', titleKey: 'newSession.composerSessionType', icon: 'floppy-disk', defaultPlacement: 'overflow' },
    { id: 'windowsRemoteSessionMode', line: 'primary', titleKey: 'machine.windows.remoteSessionModeTitle', icon: 'windows-logo', defaultPlacement: 'overflow' },
    { id: 'providerOption', line: 'primary', defaultPlacement: 'overflow' },
    { id: 'shortcuts', line: 'primary', defaultPlacement: 'overflow' },
    { id: 'actionMenu', line: 'primary' },
    { id: 'machine', line: 'secondary', titleKey: 'newSession.wizardSection.machine', icon: 'desktop', defaultPlacement: 'pinned', menu: { disclosure: true } },
    { id: 'path', line: 'secondary', titleKey: 'newSession.wizardSection.folder', icon: 'folder', defaultPlacement: 'pinned', menu: { disclosure: true } },
    { id: 'checkout', line: 'secondary', titleKey: 'newSession.sessionType.worktree', icon: 'git-branch', defaultPlacement: 'pinned', phoneDefaultPlacement: 'overflow' },
    { id: 'organization', line: 'secondary', titleKey: 'sessionsList.sectionTitle', icon: 'list', defaultPlacement: 'overflow' },
    { id: 'tags', line: 'primary', titleKey: 'settingsSession.sessionList.tagsTitle', icon: 'tag', defaultPlacement: 'hidden' },
    { id: 'automation', line: 'secondary', titleKey: 'navigation.automation', icon: 'lightning', defaultPlacement: 'overflow' },
    { id: 'resume', line: 'secondary', titleKey: 'newSession.resume.title', icon: 'arrow-arc-left', defaultPlacement: 'overflow', menu: { disclosure: true, group: 'start' } },
] as const satisfies ReadonlyArray<AgentInputCatalogControlDescriptor>;

export type AgentInputFieldAccessoryId = 'promptLibrary' | 'dictate' | 'expression';

type AgentInputFieldAccessoryDefinition = Readonly<{
    id: AgentInputFieldAccessoryId;
    titleKey: TranslationKeyNoParams;
    icon: IconName;
    defaultPlacement: 'pinned';
    allowedPlacements?: readonly NavigationPlacement[];
}>;

export const AGENT_INPUT_FIELD_ACCESSORY_REGISTRY: readonly AgentInputFieldAccessoryDefinition[] = [
    { id: 'expression', titleKey: 'agentInput.expressions.open', icon: 'smiley', defaultPlacement: 'pinned', allowedPlacements: ['pinned', 'hidden'] },
    { id: 'promptLibrary', titleKey: 'actionFamilies.prompt_library', icon: 'book-open', defaultPlacement: 'pinned' },
    { id: 'dictate', titleKey: 'voicePresence.dictate', icon: 'microphone', defaultPlacement: 'pinned' },
];

export function getAgentInputFieldAccessoryPlacement<Id extends AgentInputFieldAccessoryId>(
    id: Id,
    pending = false,
): AgentInputControlPlacement & Pick<AgentInputFieldAccessoryDefinition, 'icon' | 'defaultPlacement' | 'allowedPlacements'> & Readonly<{ id: Id }> {
    const definition = AGENT_INPUT_FIELD_ACCESSORY_REGISTRY.find(accessory => accessory.id === id)!;
    return {
        id, title: t(definition.titleKey), icon: definition.icon, defaultPlacement: definition.defaultPlacement, pending,
        ...(definition.allowedPlacements ? { allowedPlacements: definition.allowedPlacements } : {}),
    };
}

/**
 * The compact composer (an "Ask an agent" box on a page about one machine, lab `ra` A1): which model
 * answers, on one rail. The page already fixes where it runs, so it carries no Machine chip; everything
 * else keeps its default for the new session.
 */
export const AGENT_INPUT_COMPACT_CONTROL_IDS = ['engine'] as const satisfies readonly AgentInputHostControlId[];
const PAGE_OWNED_PHONE_CONTROL_IDS = [...AGENT_INPUT_COMPACT_CONTROL_IDS, 'permission', 'machine'] as const;
const PAGE_OWNED_DESKTOP_CONTROL_IDS = [...PAGE_OWNED_PHONE_CONTROL_IDS, 'path'] as const;
/** The place is the question here: its folder leads, then the computer it lies on. */
const PAGE_OWNED_OPEN_PLACE_CONTROL_IDS = [...AGENT_INPUT_COMPACT_CONTROL_IDS, 'permission', 'path', 'machine', 'checkout'] as const;

/** A headed field keeps to the phone's controls on every width: its folder waits behind +, unless it is still open where the work runs. */
export function getPageOwnedAgentInputPinnedControls(phone: boolean, headed: boolean, placeOpen: boolean): readonly AgentInputHostControlId[] {
    if (placeOpen) return PAGE_OWNED_OPEN_PLACE_CONTROL_IDS;
    return phone || headed ? PAGE_OWNED_PHONE_CONTROL_IDS : PAGE_OWNED_DESKTOP_CONTROL_IDS;
}

const NEW_SESSION_CONTROL_REGISTRY: readonly AgentInputCatalogControlDescriptor[] = [
    {
        ...AGENT_INPUT_CONTROL_REGISTRY.find(control => control.id === 'profile')!,
        titleKey: 'newSession.wizardSection.startAs',
        defaultPlacement: 'pinned',
    },
    ...AGENT_INPUT_CONTROL_REGISTRY.filter(control => control.id !== 'profile'),
];

export function getAgentInputControlRegistry(newSession?: boolean): readonly AgentInputCatalogControlDescriptor[] {
    return newSession ? NEW_SESSION_CONTROL_REGISTRY : AGENT_INPUT_CONTROL_REGISTRY;
}
