import { COMPOSER_CONTROL_MENU_GROUPS_V1 } from '@happier-dev/protocol/plugins/contributions/composerControls';
import type { AgentInputActionBarLayout } from '@/components/sessions/agentInput/layout/actionBarLogic';
import type { IconName } from '@/components/ui/icons/Icon';
import type { NavigationDefaultPlacement, NavigationPlacement } from '@/sync/domains/settings/navigationPlacement';

export type AgentInputPlacementContext = 'session' | 'newSession' | 'workflow' | 'discussion' | 'executionRun';

/** The + menu section a control's row sits in: `add` (put something into the message) leads, above a hairline. */
export const AGENT_INPUT_CONTROL_MENU_GROUPS = COMPOSER_CONTROL_MENU_GROUPS_V1;
export type AgentInputControlMenuGroup = typeof AGENT_INPUT_CONTROL_MENU_GROUPS[number];

export type AgentInputControlMenuMetadata = Readonly<{
    /** The admitted owner opens a detail picker/popover, rather than executing an operation. */
    disclosure?: boolean;
    /** The control's one + menu group; undeclared is `controls`. */
    group?: AgentInputControlMenuGroup;
    /** The row, including its current value, also appears while the chip is pinned. */
    showWhenPinned?: boolean;
}>;

export type AgentInputControlPlacement = Readonly<{
    id: string;
    title: string;
    icon?: IconName;
    menu?: AgentInputControlMenuMetadata;
    /** `auto` rides the row while the control holds something (`hasContent`), and waits in + otherwise. */
    defaultPlacement?: NavigationDefaultPlacement;
    hasContent?: boolean;
    pending?: boolean;
    /** Overrides the registry line: a multi-recipient To chip sits on the header line above the input. */
    line?: AgentInputControlLine;
}>;

export type AgentInputPlacementDescriptor = Readonly<{
    id: string;
    controlId: AgentInputControlId;
    title: string;
    icon?: IconName;
    menu?: AgentInputControlMenuMetadata;
    line: AgentInputControlLine;
    slot: 'chip' | 'fieldAccessory';
    defaultPlacement: NavigationDefaultPlacement;
    hasContent?: boolean;
    allowedPlacements?: readonly NavigationPlacement[];
    pending: boolean;
}>;

export type AgentInputHostControlId =
    | 'workflow'
    | 'workflowInputs'
    | 'workflowRoles'
    | 'workflowTargets'
    | 'engine'
    | 'mode'
    | 'goal'
    | 'permission'
    | 'actionMenu'
    | 'profile'
    | 'env'
    | 'server'
    | 'connectedServices'
    | 'options'
    | 'capabilities'
    | 'checkout'
    | 'organization'
    | 'tags'
    | 'automation'
    | 'stop'
    | 'sessionAccess'
    | 'recipient'
    | 'delivery'
    | 'attachments'
    | 'linkedFiles'
    | 'files'
    | 'reviewComments'
    | 'storage'
    | 'approvalProfile'
    | 'windowsRemoteSessionMode'
    | 'providerOption'
    | 'shortcuts'
    | 'machine'
    | 'path'
    | 'resume';

/**
 * Plugin controls enter the incumbent ordering/overflow owner only after the
 * contribution catalog has admitted and normalized their qualified ID. The
 * resolver preserves the producer's normalized order rather than becoming a
 * second plugin-control catalog.
 */
export type AgentInputPluginControlId = `plugin:${string}`;

export type AgentInputControlId = AgentInputHostControlId | AgentInputPluginControlId;

export function isAgentInputPluginControlId(controlId: AgentInputControlId | string): controlId is AgentInputPluginControlId {
    return controlId.startsWith('plugin:') && controlId.length > 'plugin:'.length;
}

/** `header` is the placement line above the input (owner 2026-11-17: every multi-recipient composer's To chip). */
export type AgentInputControlLine = 'header' | 'primary' | 'secondary';

export type AgentInputControlDescriptor = Readonly<{
    id: AgentInputControlId;
    line: AgentInputControlLine;
}>;

export type AgentInputResolvedControlLines = Readonly<{
    layout?: AgentInputActionBarLayout;
    controls: readonly AgentInputPlacementDescriptor[];
    header: readonly string[];
    primary: readonly string[];
    secondary: readonly string[];
    /** The + menu IDs in placement order, including pinned controls with a retained row. */
    collapsed: readonly string[];
    accessories: readonly string[];
    hidden: readonly string[];
    effectivePlacements: Readonly<Record<string, NavigationPlacement>>;
}>;
