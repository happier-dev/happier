import type * as React from 'react';
import type { RoleRunsAsV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import type { RoleWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';

/**
 * One role as a picker shows it. Display-ready: the connected catalog owner resolves the role
 * (through `resolveRoleSelectionV1`) and its engine identity before a row ever renders, so the
 * rail itself makes no role decision.
 */
export type RoleRailItem = Readonly<{
    roleId: string;
    name: string;
    /** Where it comes from ("Yours"), only while another role has the same name. */
    origin?: string;
    /** The first line of the role's instructions: what it is for. */
    purpose: string;
    /** Everything the agent is told, as written; absent while the role cannot be resolved. */
    instructions?: string;
    /** "Opus 5.5 · High"; absent when the role follows the default agent. */
    engineLabel?: string;
    engineIcon?: React.ReactNode;
    /** The Agent the role's engine names; a caller compares it with the running one. */
    agentTargetKey?: string;
    runsAs?: RoleRunsAsV1;
    /** `deny`: it may not change files, so only an Agent that can be held to that may take it. `ask`: only after asking. */
    workspaceWrites?: Exclude<RoleWorkspaceWritesV1, 'allow'>;
    /**
     * Why the role cannot be chosen as it stands: its engine names an Agent this Account has not
     * enabled (`engine`: choose an engine), or no layer resolves it any more (`role`: removed, or no
     * longer shared). The rail keeps such a role in its place and says so instead of dropping it.
     */
    unavailable?: 'engine' | 'role';
}>;
