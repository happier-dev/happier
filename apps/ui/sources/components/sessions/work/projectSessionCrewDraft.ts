import { readAuthoredCrewRowV1, type CrewArtifactV1, type CrewRowV1 } from '@happier-dev/protocol/sessions';
import type { SessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { applySetupAuthoringSelection, EMPTY_SESSION_SETUP } from '@/components/sessions/authoring/customAgent/setupAuthoringSelection';
import type { ExistingSessionAuthoringSnapshotSession } from '@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';
import { buildNewSessionTempDataFromSessionConfiguration } from '@/components/sessions/authoring/draft/sessionConfigurationSeed';
import { projectCrewBranchDraft } from '@/components/settings/crews/crewRows';
import { t } from '@/text';

/** The Agent, model, mode and effort this Session runs, as its lead's Setup. Permissions and accounts follow whoever starts the Crew. */
function projectSessionLeadSetup(session: ExistingSessionAuthoringSnapshotSession): CrewRowV1['setup'] {
    const { agentTarget, modelSelection, acpSessionModeId, sessionConfigOptionOverrides } =
        buildNewSessionTempDataFromSessionConfiguration({ session, machineId: null });
    if (!agentTarget) return undefined;
    return { kind: 'custom', setup: applySetupAuthoringSelection(EMPTY_SESSION_SETUP, {
        agentTarget, modelSelection, acpSessionModeId: acpSessionModeId ?? undefined,
        sessionConfigOptionOverrides: sessionConfigOptionOverrides ?? undefined,
    }, Date.now()) };
}

/**
 * A reusable draft carries the authored roster and what the lead runs on, never notes or captured titles. Only a title
 * the Session was given names it: without one the person names the Crew, so no message ends up in what they may share.
 */
export function projectSessionCrewDraft({ title, roles, session }: Readonly<{
    title: string | null;
    roles: SessionRolesV1 | null;
    session: ExistingSessionAuthoringSnapshotSession | null;
}>): CrewArtifactV1 {
    const roster = roles?.crew;
    const members = roster?.rows.map(readAuthoredCrewRowV1) ?? [];
    const setup = session ? projectSessionLeadSetup(session) : undefined;
    const lead: CrewRowV1 = {
        rowId: roles?.startedCrewRow?.rowId ?? 'lead',
        as: 'session',
        job: roles?.startedCrewRow?.job ?? '',
        ...(roles?.roleId ? { roleId: roles.roleId } : { label: title ?? t('crews.lead') }),
        ...(roles?.startedCrewRow ? { label: roles.startedCrewRow.title } : {}),
        ...(roles?.startedCrewRow?.instructions ? { instructions: roles.startedCrewRow.instructions } : {}),
        ...(setup ? { setup } : {}),
    };
    const draft = { name: title ?? '', members };
    if (roster?.branchRowId) {
        const branch = projectCrewBranchDraft(draft, roster.branchRowId, draft.name);
        if (branch) return branch;
    }
    // The automatic ID never collides with existing row IDs in the draft.
    let leadId = lead.rowId;
    const ids = new Set(members.map(row => row.rowId));
    while (ids.has(leadId)) leadId += '-lead';
    return { ...draft, lead: leadId === lead.rowId ? lead : { ...lead, rowId: leadId } };
}
