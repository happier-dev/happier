import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { actionAutomationAdmissionUnavailableV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import type { ExternalActionServerPrincipalV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { SessionSpawnNewActionAuthoringInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';

import { admitHeadlessAction } from '@/app/api/routes/actions/headlessActionAdmission';
import { readAutomationActionIndex } from '@/app/automations/automationSharedWorkflowSummaries';

/** Choices the person's own device turns into an exact start. On somebody else's Machine nobody can open them. */
const CHOICES_PREPARED_BY_THE_PERSON = ['profileId', 'roleId', 'crewId', 'crewRowId', 'keepRunningAsBot', 'multiProviderPoolId',
    'useOwnAccountForPurpose', 'connectedServicesAuthIntent', 'modelSelectionInput', 'spokenModelName',
] as const satisfies readonly (keyof SessionSpawnNewActionAuthoringInputV2)[];

/**
 * A start by a person's own API key on somebody else's Machine is signed without the key, so that Machine never
 * learns the key's limits or the person's Action settings. Home answers here what it would read from them.
 */
export async function readApiTokenGuestStartRefusal(input: Readonly<{
    principal: Extract<ExternalActionServerPrincipalV1, { grant: unknown }>;
    actionInput: unknown;
}>): Promise<ActionExecuteFailure | null> {
    const { principal, actionInput } = input;
    if (principal.grant.models !== null || principal.grant.permissionModes !== null) {
        return { ok: false, errorCode: 'credential_scope_denied', effectAttempted: false,
            error: 'This API key is limited to some models or permission modes, so it can’t start Sessions on a Machine somebody else owns.' };
    }
    const start = actionInput !== null && typeof actionInput === 'object' ? new Map<string, unknown>(Object.entries(actionInput)) : new Map<string, unknown>();
    const missing = (['agentTarget', 'directory'] as const).find(field => start.get(field) === undefined);
    const placement = start.get('sessionPlacement');
    const placedElsewhere = placement !== undefined
        && !(placement !== null && typeof placement === 'object' && 'kind' in placement && placement.kind === 'machine');
    const unusable = CHOICES_PREPARED_BY_THE_PERSON.find(field => start.get(field) !== undefined)
        ?? (placedElsewhere ? 'sessionPlacement' : undefined);
    if (missing || unusable) {
        return { ok: false, errorCode: 'invalid_parameters', effectAttempted: false, error: missing
            ? `An API key must name ${missing} to start a Session on a Machine somebody else owns.`
            : `An API key can’t use ${unusable} to start a Session on a Machine somebody else owns. Start it from the Happier app.` };
    }
    return readApiTokenGuestRulesRefusal({ principal, actionInput, actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, surface: 'api',
        asksFirst: 'Starting a Session must be approved first, and an API key can’t ask for that on a Machine somebody else owns. Start it from the Happier app.' });
}

/** What the person set for this Action, which the other person's Machine can't read: ask first, or a check of theirs before it. */
export async function readApiTokenGuestRulesRefusal(input: Readonly<{
    principal: ExternalActionServerPrincipalV1;
    actionId: Parameters<typeof admitHeadlessAction>[0]['actionId'];
    actionInput: unknown;
    surface: 'api' | 'mcp';
    asksFirst: string;
}>): Promise<ActionExecuteFailure | null> {
    const { principal, actionId, actionInput, surface } = input;
    const admission = await admitHeadlessAction({ actionId, actionInput, principal, surface });
    if (!admission.ok) {
        return { ok: false, errorCode: admission.errorCode, effectAttempted: false,
            error: admission.errorCode === 'approval_required' ? input.asksFirst : admission.errorCode };
    }
    const { rows } = await readAutomationActionIndex({ accountId: principal.accountId, actionId });
    // Nobody can run the person's check before this.
    return rows.some(row => 'phase' in row && row.phase === 'before') ? actionAutomationAdmissionUnavailableV1('selection_unavailable') : null;
}
