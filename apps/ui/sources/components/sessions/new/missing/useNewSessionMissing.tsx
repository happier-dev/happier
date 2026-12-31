import * as React from 'react';
import type { SetupNeedsV1 } from '@happier-dev/protocol/sessions/creation/setupNeedsV1';

import { projectSetupReadinessLine } from '@/components/projects/projectSetup/projectSetupReadinessLine';
import type { NewSessionScreenModel } from '@/components/sessions/new/hooks/newSessionScreenModelTypes';
import type { ConnectedAccountSetupCompletion } from '@/components/settings/connectedServices/account/useConnectedAccountSetupCompletion';
import type { CrewSoftwareInstall } from '@/components/settings/crews/CrewSetupNeeds';
import { useCrewRecipientSetup } from '@/components/settings/crews/useCrewRecipientSetup';

import { MissingForThisJob } from './MissingForThisJob';

const NO_NEEDS: SetupNeedsV1 = { software: [], connectedAccounts: [], mcpServers: [] };
const KINDS = ['connectedAccounts', 'software', 'mcpServers'] as const;

export type MissingCrewNeed = Readonly<{ kind: (typeof KINDS)[number]; need: SetupNeedsV1[(typeof KINDS)[number]][number] }>;

export type NewSessionMissing = Readonly<{
    agent: NonNullable<NewSessionScreenModel['startNeeds']>['agent'];
    crew: Readonly<{
        crewId: string;
        machineId: string | null;
        scope: NonNullable<NonNullable<NewSessionScreenModel['startNeeds']>['scope']>;
        needs: readonly MissingCrewNeed[];
        retry: () => void;
        lifetime: CrewSoftwareInstall['lifetime'] | null;
        settled: ConnectedAccountSetupCompletion | null;
        setSettled: (completion: ConnectedAccountSetupCompletion | null) => void;
    }> | null;
    /** The chosen folder's own needs: every missing name, or the one line its setup has to say. */
    folder: NonNullable<NewSessionScreenModel['projectSetup']> | null;
    names: readonly string[];
    line: string | null;
    checkFailed: boolean;
}>;

/**
 * What this start still misses, on top of its message field (lab agents-at-work story 3): the Crew's needs first, then
 * the folder's. Whether something is missing is read by its owners; while that isn't known, nothing is said.
 */
export function useNewSessionMissing(model: Pick<NewSessionScreenModel, 'projectSetup' | 'startNeeds'>): React.ReactElement | undefined {
    const folder = model.projectSetup ?? null;
    const start = model.startNeeds ?? null;
    const crewId = start?.crew?.crewId ?? null;
    const scope = crewId ? start?.scope ?? null : null;
    const crewNeeds = start?.crew?.needs;
    const needs = React.useMemo(() => crewNeeds ? {
        software: crewNeeds.software.filter(need => need.requirement === 'required'),
        connectedAccounts: crewNeeds.connectedAccounts.filter(need => need.requirement === 'required'),
        mcpServers: crewNeeds.mcpServers.filter(need => need.requirement === 'required'),
    } : NO_NEEDS, [crewNeeds]);
    const machineId = start?.machineId ?? null;
    const setup = useCrewRecipientSetup({ crewId, needs, scope, machineId, machineOnline: start?.machineOnline ?? null });
    const { readiness, softwareChoices, retryAccounts } = setup;
    const lifetime = setup.execution.binding ?? null;
    const missingCrewNeeds = React.useMemo(() => KINDS.flatMap(kind => needs[kind]
        .filter(need => readiness[kind][need.key] === 'missing'
            && !(kind === 'software' && softwareChoices?.some(choice => choice.key === need.key && choice.action === 'skip')))
        .map(need => ({ kind, need }))), [needs, readiness, softwareChoices]);
    // What a sign-in is for is answered here, even once nothing else is missing.
    const [answer, setAnswer] = React.useState<Readonly<{ crewId: string; completion: ConnectedAccountSetupCompletion }> | null>(null);
    const settled = answer?.crewId === crewId ? answer?.completion ?? null : null;
    const agent = start?.agent ?? null;

    const missing = React.useMemo((): NewSessionMissing | null => {
        const state = folder?.readiness;
        const names = state?.kind === 'needsReview' ? state.requirementNames ?? [] : [];
        const line = names.length === 0 && (state?.kind === 'unprepared' || state?.kind === 'needsReview') ? projectSetupReadinessLine(state) : null;
        const checkFailed = Boolean(folder?.read && !('value' in folder.read));
        const crew = crewId && scope && (missingCrewNeeds.length > 0 || settled) ? {
            crewId, machineId, scope, needs: missingCrewNeeds, retry: retryAccounts, lifetime, settled,
            setSettled: (completion: ConnectedAccountSetupCompletion | null) => setAnswer(completion ? { crewId, completion } : null),
        } : null;
        if (!crew && names.length === 0 && !line && !checkFailed) return null;
        return { agent, crew, folder, names, line, checkFailed };
    }, [agent, crewId, folder, lifetime, machineId, missingCrewNeeds, retryAccounts, scope, settled]);
    return React.useMemo(() => missing ? <MissingForThisJob missing={missing} /> : undefined, [missing]);
}
