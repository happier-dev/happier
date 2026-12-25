import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { actionAutomationAdmissionUnavailableV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import type { ExternalActionServerPrincipalV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { isSessionModelRefSourceBound, SessionModelSelectionSchema } from '@happier-dev/protocol/providers/selection/v2';
import { readSentStartSavedSecretSelectionV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import type { SessionSpawnNewActionAuthoringInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SessionTeamCredentialBindingIntentsV1Schema } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';

import { admitHeadlessAction } from '@/app/api/routes/actions/headlessActionAdmission';
import { readAutomationActionIndex } from '@/app/automations/automationSharedWorkflowSummaries';
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from '@/app/encryption/accountEncryptionMode';
import { openStartSavedSecretsInTx } from '@/app/session/secretGrants/apiTokenStartSecrets';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';

/** Choices the person's own device turns into an exact start. On somebody else's Machine nobody can open them. */
const CHOICES_PREPARED_BY_THE_PERSON = ['profileId', 'roleId', 'crewId', 'crewRowId', 'keepRunningAsBot', 'multiProviderPoolId',
    'useOwnAccountForPurpose', 'connectedServicesAuthIntent', 'modelSelectionInput', 'spokenModelName',
] as const satisfies readonly (keyof SessionSpawnNewActionAuthoringInputV2)[];

/** Accounts or a Provider the start would bring along. Only the person's own device seals these to that Machine so far. */
function readChoiceToBringAlong(start: ReadonlyMap<string, unknown>): 'connectedServices' | 'teamCredentialBindings' | 'modelSelection' | undefined {
    const services = ConnectedServiceBindingsV2Schema.safeParse(start.get('connectedServices'));
    if (services.success && Object.values(services.data.bindingsByServiceId).some(({ source }) => source !== 'native')) return 'connectedServices';
    const teams = SessionTeamCredentialBindingIntentsV1Schema.safeParse(start.get('teamCredentialBindings'));
    if (teams.success && teams.data.some(({ resourceId }) => resourceId !== null)) return 'teamCredentialBindings';
    const model = SessionModelSelectionSchema.safeParse(start.get('modelSelection'));
    return model.success && isSessionModelRefSourceBound(model.data.ref) ? 'modelSelection' : undefined;
}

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
    const account = await db.account.findUniqueOrThrow({ where: { id: principal.accountId }, select: { encryptionMode: true } });
    const mode = resolveEffectiveAccountEncryptionModeFromAccountRow(account);
    if (mode.status !== 'ready' || mode.mode !== 'plain') {
        return { ok: false, errorCode: 'requester_account_material_unavailable', effectAttempted: false,
            error: 'Your Account is encrypted, so only your own device can prepare a Session on this Machine. Start it from the Happier app.' };
    }
    const start = actionInput !== null && typeof actionInput === 'object' ? new Map<string, unknown>(Object.entries(actionInput)) : new Map<string, unknown>();
    const missing = (['agentTarget', 'directory'] as const).find(field => start.get(field) === undefined);
    const placement = start.get('sessionPlacement');
    const placedElsewhere = placement !== undefined
        && !(placement !== null && typeof placement === 'object' && 'kind' in placement && placement.kind === 'machine');
    const unusable = CHOICES_PREPARED_BY_THE_PERSON.find(field => start.get(field) !== undefined)
        ?? (placedElsewhere ? 'sessionPlacement' : undefined);
    const broughtAlong = readChoiceToBringAlong(start);
    if (missing || unusable) {
        return { ok: false, errorCode: 'invalid_parameters', effectAttempted: false, error: missing
            ? `An API key must name ${missing} to start a Session on a Machine somebody else owns.`
            : `An API key can’t use ${unusable} to start a Session on a Machine somebody else owns. Start it from the Happier app.` };
    }
    if (broughtAlong) {
        return { ok: false, errorCode: 'invalid_parameters', effectAttempted: false,
            error: `A start with an API key can’t bring ${broughtAlong} to this Machine yet. Choose it in the Happier app and start there.` };
    }
    const secrets = readSentStartSavedSecretSelectionV1(start.get('secretReferenceOverlay'));
    const unavailable = secrets === null ? 'secretReferenceOverlay' : secrets && await inReadSnapshot(async tx => {
        for (const { name, credential: { resourceId, resourceRevision } } of secrets) {
            if (!await openStartSavedSecretsInTx(tx, principal.accountId, [{ resourceId, resourceRevision }])) return name;
        }
        return undefined;
    });
    if (unavailable) {
        return { ok: false, errorCode: 'invalid_parameters', effectAttempted: false,
            error: `The saved secret for ${unavailable} isn’t available. Name one of your own saved secrets with the reference and revision that secrets.shared.list shows.` };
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
