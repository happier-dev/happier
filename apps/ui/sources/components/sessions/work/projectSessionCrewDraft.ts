import { readAuthoredCrewRowV1, type CrewArtifactV1, type CrewRowV1 } from '@happier-dev/protocol/sessions';
import type { SessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { projectCrewBranchDraft } from '@/components/settings/crews/crewRows';

/** A reusable draft carries the authored roster and portable setup only. */
export function projectSessionCrewDraft({ title, roles, setup }: Readonly<{
    title: string;
    roles: SessionRolesV1 | null;
    setup?: CrewRowV1['setup'];
}>): CrewArtifactV1 {
    const roster = roles?.crew;
    const members = roster?.rows.map(readAuthoredCrewRowV1) ?? [];
    const lead: CrewRowV1 = {
        rowId: roles?.startedCrewRow?.rowId ?? 'lead',
        label: roles?.startedCrewRow?.title ?? title,
        as: 'session',
        job: roles?.startedCrewRow?.job ?? '',
        ...(roles?.roleId ? { roleId: roles.roleId } : {}),
        ...(roles?.startedCrewRow?.instructions ? { instructions: roles.startedCrewRow.instructions } : {}),
        ...(setup ? { setup } : {}),
    };
    const draft = { name: title, members };
    if (roster?.branchRowId) {
        const branch = projectCrewBranchDraft(draft, roster.branchRowId, title);
        if (branch) return branch;
    }
    // The automatic ID never collides with existing row IDs in the draft.
    let leadId = lead.rowId;
    const ids = new Set(members.map(row => row.rowId));
    while (ids.has(leadId)) leadId += '-lead';
    return { ...draft, lead: leadId === lead.rowId ? lead : { ...lead, rowId: leadId } };
}
