import type * as React from 'react';
import type { CrewArtifactV1 } from '@happier-dev/protocol/sessions';
import type { ApprovalInvolvementV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import type { ManagedDefaultDecision } from '@happier-dev/protocol/teams/managedDefaults';
import type { SessionStartProvenanceV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';

import type { resolveProjectRoutePathForSurface } from '@/components/workspaceCockpit/project/projectCockpitState';
import type { AgentInputChoiceMark } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import type { IconName } from '@/components/ui/icons/Icon';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { SessionStartAccount } from './sessionStartAccount';

/** What a new Session starts as: a Preset (Code and Work included), a Role, or a Crew. */
export type StartAsKind = 'preset' | 'role' | 'crew';

/** The glyph a Preset or Role draws in its row and on the composer's chip. A Crew draws its own mark. */
export const START_AS_ICONS = {
    role: 'person',
} as const satisfies Readonly<Record<string, IconName>>;

export type StartAsChoice = Readonly<{ kind: StartAsKind; id: string }>;

/** One fact in a details pane ("Model · Opus 5.5 · High"). `id` lets the composer's own facts step aside. */
export type StartAsFact = Readonly<{
    id: string;
    label: string;
    value: string;
    /** The whole value where the line shows its short name (a folder's path), as the value's help text. */
    full?: string;
    /** Where the value comes from, in words; absent when nothing recorded it. */
    source?: string;
    /** The person chose it for this start. */
    chosenHere?: boolean;
    glyph?: React.ReactNode;
    /** The account this line names; what is left of its plan follows it while this launch has read that. */
    usageOf?: Readonly<{ account: NonNullable<SessionStartAccount['usageRef']>; serverId: string | null | undefined; modelId: string | null }>;
}>;

/** The folder a start works in, as its owner holds it; the lines show its Project's name. */
export type StartAsFolder = Readonly<{ path: string; homeDir?: string; machineId: string | null }>;

/** What the composer starts with now and where each value comes from, as the start's own owner decides it. */
export type NewSessionStartSetup = Readonly<{
    agent: string | null;
    model: string | null;
    /** The Agent's own permission mode, where it says more than how much the Agent asks. */
    permission: string | null;
    /** How much the Agent asks, and who decided it. */
    involvement: Readonly<{ value: ApprovalInvolvementV1 | 'own_rules'; source?: ManagedDefaultDecision<unknown>['source'] }>;
    /** What the model runs through; null for the Agent's own sign-in. */
    account: SessionStartAccount | null;
    provenance: SessionStartProvenanceV1 | null;
}>;

/** What the details pane (phone: the details step) shows for one row, under the shared header. */
export type StartAsDetails = Readonly<{
    description?: string;
    /** Without a title the content brings its own. */
    sections: ReadonlyArray<Readonly<{ id: string; title?: string; content: React.ReactNode }>>;
    /** The facts this row sets itself; the composer's own facts with the same ids are not repeated under it. */
    setsFactIds?: ReadonlyArray<string>;
    /** A Preset of your own: what it sets leads one list, "It starts with", before the composer's other facts. */
    startsWith?: ReadonlyArray<StartAsFact>;
}>;

/**
 * One row of the Start as list, projected by the owner of its kind (Presets, Roles, Crews). The picker owns
 * the row's look, search, selection and details placement; the owner supplies the words and the mark.
 */
export type StartAsRow = Readonly<{
    kind: StartAsKind;
    id: string;
    title: string;
    /** A muted tag beside the title: "Default", "Project crew". */
    tag?: string;
    /** The one summary line under the title. */
    summary: string;
    mark: React.ReactNode;
    /** Listed, dimmed and not choosable; `reason` is the typed cause in words. `pending`: not known yet, so no warning. */
    unavailable?: Readonly<{
        reason: string;
        pending?: boolean;
        settingsLink?: Readonly<{ label: string; href: ReturnType<typeof resolveProjectRoutePathForSurface> }>;
    }>;
    /** Choosing leaves the picker open, because the choice brings its own option (a Crew's "Keep running as a Bot"). */
    keepsOpen?: boolean;
    details: StartAsDetails;
    /** The phone details step's "Edit …". */
    onEdit?: () => void;
    /** A Role that never changes the workspace: one to ask for an answer. */
    handsOff?: true;
    /** Extra words that should find this row ("Scout, Builder and Reviewer"). */
    searchText?: string;
}>;

/**
 * A way of working beside what a Session can start as: it only fills in the message, so it is no `StartAsKind`, is never
 * the chosen row, and the pickers for delegation, reviews and discussions never list it.
 */
export type WayOfWorkingRow = Omit<StartAsRow, 'kind'> & Readonly<{ kind: 'way'; useLabel: string }>;
export type StartAsListRow = StartAsRow | WayOfWorkingRow;

/** One owner's rows as it can give them now. A failing source keeps its own section with one line and Retry. */
export type StartAsSource =
    | Readonly<{ status: 'loading'; rows?: ReadonlyArray<StartAsRow> }>
    | Readonly<{ status: 'failed'; rows?: ReadonlyArray<StartAsRow>; message: string; retry: () => void }>
    | Readonly<{
        status: 'ready';
        rows: ReadonlyArray<StartAsRow>;
        /** None of yours yet: one inviting line in place of the rows. */
        empty?: Readonly<{ text: string; actionLabel: string; onAction: () => void }>;
    }>;

export type StartAsSection = Readonly<{
    id: string;
    title: string;
    description?: string;
    /** Leads the list, above Recent, and keeps its rows: they are not listed again below (a Project's own picks). */
    leads?: boolean;
    source: StartAsSource | Readonly<{ status: 'ready'; rows: ReadonlyArray<WayOfWorkingRow>; empty?: undefined }>;
}>;

export type NewSessionRoleSelection = Readonly<{
    value: string | null;
    onChange: (roleId: string) => void;
    accountLifetime?: ServerAccountScopeLifetime;
}>;

/** The composer's Crew choice and what the Project it starts in picked. */
export type NewSessionCrewSelection = Readonly<{
    value: string | null;
    onChange: (crewId: string) => void;
    keepRunningAsBot: boolean;
    onKeepRunningAsBotChange: (value: boolean) => void;
    selectedCrew: CrewArtifactV1 | null;
    /** The chosen Crew's own mark, as its row in the picker draws it. */
    selectedCrewMark: AgentInputChoiceMark | null;
    selectedCrewFailed: boolean;
    retrySelectedCrew: () => void;
    /** The Project's winning Start as default and attached Crews, from its one captured read. */
    project: Readonly<{ name: string | null; presetId: string | null; unlistedPreset?: Readonly<{ label: string; hint?: string; unavailable: boolean }>; crewIds: readonly string[];
        settingsHref?: ReturnType<typeof resolveProjectRoutePathForSurface> }> | null;
}>;

export function startAsChoiceKey(choice: Readonly<{ kind: StartAsListRow['kind']; id: string }>): string {
    return `${choice.kind}:${choice.id}`;
}
