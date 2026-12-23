import * as React from 'react';
import { readSessionRolesV1, type SessionCrewRowV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { crewRowSetupLabel, findCrewRowPreset, readCrewRowStartEngine } from '@/components/settings/crews/crewRowPresentation';
import { roleDisplayName } from '@/sync/domains/roles/roleCatalog';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useHomeAiLaunchProfileCatalog } from '@/sync/store/useAiLaunchProfiles';
import { t } from '@/text';

import { clearExecutionRunChildSelection } from './executionRunChildChoice';
import type { ExecutionRunIntent } from './executionRunLauncherModel';

/** The Subagent row of the Session's crew a delegated task starts as. */
export function readExecutionRunCrewRowId(intent: ExecutionRunIntent | null, actionInput: Readonly<Record<string, unknown>>): string | null {
    return intent === 'delegate' && typeof actionInput.crewRowId === 'string' && actionInput.crewRowId ? actionInput.crewRowId : null;
}

/** Leaves the Agent, model, account and profile out, so the row's own Setup decides them at admission. */
export function followExecutionRunCrewRowSetup(actionInput: Record<string, unknown>): Record<string, unknown> {
    const { backendTargetKeys: _targets, profileId: _profile, profileSourceCustody: _custody, ...rest } = clearExecutionRunChildSelection(actionInput);
    return rest;
}

export type ExecutionRunCrewRow = Readonly<{ row: SessionCrewRowV1; setupLabel: string; engineLabel: string | null }>;

/** What the row starts with, in words, from the Session's own roster. `null` when the row is no longer in it. */
export function useExecutionRunCrewRow(input: Readonly<{
    crewRowId: string | null;
    session: Session | null;
    serverId: string | null;
    scope: ServerAccountScope | null;
    /** A row that names no Agent runs on this Session's. */
    sessionAgentTitle: string | null;
}>): ExecutionRunCrewRow | null {
    const { crewRowId, session } = input;
    const presentEngine = useRoleEnginePresentation(input.serverId);
    const found = React.useMemo(() => {
        const roles = crewRowId && session ? readSessionRolesV1(readSessionOwnerMetadataView(session)) : null;
        const row = roles?.crew?.rows.find(candidate => candidate.rowId === crewRowId);
        return row ? { row, role: row.roleId ? roles?.sessionRoles[row.roleId] : undefined } : null;
    }, [crewRowId, session]);
    const setup = found?.row.setup;
    const presets = useHomeAiLaunchProfileCatalog(input.scope, null, setup?.kind === 'preset');
    return React.useMemo(() => {
        if (!found) return null;
        const { row, role } = found;
        const preset = findCrewRowPreset(row, presets.profiles);
        // A preset that is not read yet has no engine to name; it never reads as the Session's.
        const unread = setup?.kind === 'preset' && !preset;
        const engine = readCrewRowStartEngine(row, role?.engine, preset);
        return { row, setupLabel: crewRowSetupLabel(setup, role ? t('crews.roleOwn', { name: roleDisplayName(role) }) : t('common.default')),
            engineLabel: unread ? null : engine ? presentEngine(engine).label : input.sessionAgentTitle };
    }, [found, input.sessionAgentTitle, presentEngine, presets.profiles, setup]);
}
