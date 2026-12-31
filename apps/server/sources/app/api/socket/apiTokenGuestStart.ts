import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { actionAutomationAdmissionUnavailableV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import type { ExternalActionExecutionAuthorizationBindingV1, ExternalActionServerPrincipalV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { isModelRefGrantedV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED, CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, openProviderConnectionsContentV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { selectProviderConnectionForActionV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import { readSessionModelSelectionProviderConnectionId } from '@happier-dev/protocol/providers/selection/projection';
import { readProviderMachineStartGrantErrorV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { failProviderActionV1 } from '@happier-dev/protocol/providers/refusalTextV1';
import { parseProviderContributionIdentityV1 } from '@happier-dev/protocol/providers/contribution-identity';
import { listRestrictedStartProviderSessionGrantsV1, projectRestrictedStartProviderV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { withoutBillingKeys } from '@happier-dev/protocol/workflows/workflowRunProvidersV1';
import { isSessionModelRefSourceBound, SessionModelSelectionSchema } from '@happier-dev/protocol/providers/selection/v2';
import { readRestrictedSpawnConnectedServiceSelectionV1, readSentStartSavedSecretSelectionV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import type { SessionSpawnNewActionAuthoringInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SessionTeamCredentialBindingIntentsV1Schema } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';

import { readAccountSelectedPluginDeclarationInTx } from '@/app/plugins/availability/currentDeclaration';
import { readProviderConnectionsRowInTx } from '@/app/account/providers/connectionRows';
import { admitHeadlessAction } from '@/app/api/routes/actions/headlessActionAdmission';
import { readAutomationActionIndex } from '@/app/automations/automationSharedWorkflowSummaries';
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from '@/app/encryption/accountEncryptionMode';
import { brokerUnavailable } from '@/app/deployments/privateBroker/runPrivateBrokerOperation';
import { openStartConnectedAccountInTx, openStartSavedSecretsInTx } from '@/app/session/secretGrants/apiTokenStartSecrets';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';

/** Choices the person's own device turns into an exact start. On somebody else's Machine nobody can open them. */
const CHOICES_PREPARED_BY_THE_PERSON = ['profileId', 'roleId', 'crewId', 'crewRowId', 'keepRunningAsBot', 'multiProviderPoolId',
    'useOwnAccountForPurpose', 'connectedServicesAuthIntent', 'modelSelectionInput', 'spokenModelName',
] as const satisfies readonly (keyof SessionSpawnNewActionAuthoringInputV2)[];

export type ApiTokenStartChoices = Pick<ExternalActionExecutionAuthorizationBindingV1, 'startSavedSecrets' | 'startConnectedAccounts' | 'startProvider'>;

const CONNECTED_START_UNAVAILABLE = 'This connected account can’t be used for a start with an API key on this computer. Start it in the Happier app, or use a Team account.';

function brokerStartUnavailable(): ActionExecuteFailure {
    return {
        ...brokerUnavailable(),
        effectAttempted: false,
        error: 'This API key can’t use the selected credential on this computer. Start the Session in the Happier app.',
    };
}

/**
 * A start by a person's own API key on somebody else's Machine is signed without the key, so that Machine never
 * learns the key's limits or the person's Action settings. Home answers here what it would read from them.
 */
export async function admitApiTokenGuestStart(input: Readonly<{
    principal: Extract<ExternalActionServerPrincipalV1, { grant: unknown }>;
    actionInput: unknown;
    machineId: string;
    requestId: string;
}>): Promise<ActionExecuteFailure | Readonly<{ ok: true; choices: ApiTokenStartChoices }>> {
    const { principal, actionInput, machineId, requestId } = input;
    const start = actionInput !== null && typeof actionInput === 'object' ? new Map<string, unknown>(Object.entries(actionInput)) : new Map<string, unknown>();
    const modelSelection = SessionModelSelectionSchema.safeParse(start.get('modelSelection')).data;
    const model = modelSelection?.ref;
    const providerId = modelSelection && readSessionModelSelectionProviderConnectionId(modelSelection);
    if (!isModelRefGrantedV1(principal.grant, model ?? 'automatic') || principal.grant.permissionModes !== null) {
        return { ok: false, errorCode: 'credential_scope_denied', effectAttempted: false,
            error: 'This API key can’t use the requested model or permission mode on someone else’s computer.' };
    }
    const account = await db.account.findUniqueOrThrow({ where: { id: principal.accountId }, select: { encryptionMode: true } });
    const mode = resolveEffectiveAccountEncryptionModeFromAccountRow(account);
    if (mode.status !== 'ready' || mode.mode !== 'plain') {
        return { ok: false, errorCode: 'requester_account_material_unavailable', effectAttempted: false,
            error: 'Your Account is encrypted, so only your own device can prepare a Session on this Machine. Start it from the Happier app.' };
    }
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
    const services = ConnectedServiceBindingsV2Schema.safeParse(start.get('connectedServices')).data;
    const teams = SessionTeamCredentialBindingIntentsV1Schema.safeParse(start.get('teamCredentialBindings')).data;
    if (teams?.some(({ resourceId }) => resourceId !== null) || (model && 'source' in model && model.source === 'team_resource')
        || Object.values(services?.bindingsByServiceId ?? {}).some(({ source }) => source === 'team_resource')) {
        return { ok: false, errorCode: 'present_user_required', effectAttempted: false,
            error: 'Start this Session in the Happier app to consent to its Team connection.' };
    }
    if (!providerId && model && isSessionModelRefSourceBound(model)) {
        return { ok: false, errorCode: 'connected_account_session_binding_unavailable', effectAttempted: false,
            error: CONNECTED_START_UNAVAILABLE };
    }
    const connected = readRestrictedSpawnConnectedServiceSelectionV1({ connectedServices: services });
    if (!connected) return { ok: false, errorCode: 'connected_account_session_binding_unavailable', effectAttempted: false,
        error: CONNECTED_START_UNAVAILABLE };
    const secrets = readSentStartSavedSecretSelectionV1(start.get('secretReferenceOverlay'));
    const savedSecretUnavailable = (name: string): ActionExecuteFailure => ({ ok: false, errorCode: 'invalid_parameters', effectAttempted: false,
        error: `The saved secret for ${name} isn’t available. Name one of your own saved secrets with the reference and revision that secrets.shared.list shows.` });
    if (secrets === null) return savedSecretUnavailable('secretReferenceOverlay');
    const choices = await inReadSnapshot(async tx => {
        let startProvider: ApiTokenStartChoices['startProvider'];
        const startSavedSecrets: NonNullable<ApiTokenStartChoices['startSavedSecrets']> = [];
        for (const { name, credential: { resourceId, resourceRevision } } of secrets ?? []) {
            if (startSavedSecrets.some(secret => secret.resourceId === resourceId)) continue;
            const selected = { resourceId, resourceRevision };
            const opened = await openStartSavedSecretsInTx(tx, principal.accountId, [selected]);
            if (!opened) return savedSecretUnavailable(name);
            if ('error' in opened) return brokerStartUnavailable();
            startSavedSecrets.push(selected);
        }
        if (providerId && model) {
            const row = await readProviderConnectionsRowInTx(tx, { accountId: principal.accountId });
            const opened = row.status === 'present' ? openProviderConnectionsContentV1({ mode: 'plain', material: null, content: row.content }) : undefined;
            const snapshot = opened?.status === 'opened' && row.status === 'present'
                ? { status: 'ready' as const, catalog: opened.catalog, revision: row.revision }
                : row.status === 'absent' || row.status === 'deleted'
                    ? { status: 'ready' as const, catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, revision: 'absent' as const }
                    : { status: 'unavailable' as const, reason: 'provider_settings_unavailable' };
            const picked = selectProviderConnectionForActionV1({ snapshot, connectionId: providerId, machineId });
            if (!picked.ok) return failProviderActionV1(picked.error);
            const selected = picked.selectedProviderConnection;
            const [connection] = selected.catalog.connections;
            const identity = connection!.source.kind === 'contribution'
                ? parseProviderContributionIdentityV1(connection!.source.contributionKey) : null;
            const declaration = identity && selected.catalog.machineGrants.length > 0
                ? await readAccountSelectedPluginDeclarationInTx(tx, principal.accountId, identity.identity.pluginId) : null;
            const definition = declaration?.manifest.contributes.providers?.find(({ id }) => id === identity?.identity.localId);
            const definitions = definition && identity
                ? [{ contributionKey: identity.canonicalKey, definition, provenance: 'external' as const }] : [];
            const error = readProviderMachineStartGrantErrorV1({ settings: selected.catalog, connection: connection!, definitions, machineId });
            if (error) return failProviderActionV1(error);

            startProvider = projectRestrictedStartProviderV1(withoutBillingKeys(selected, definitions), model.modelId);
            const providerSecretUnavailable = () => failProviderActionV1(createProviderErrorV1('provider_secret_unavailable',
                { connectionId: providerId, machineId }));
            const ids = new Set<string>();
            for (const { name, ref } of listRestrictedStartProviderSessionGrantsV1(startProvider)) {
                if (secrets?.some(secret => secret.name === name)) return providerSecretUnavailable();
                const parsed = parseSavedSecretRefV1(ref);
                if (parsed.kind !== 'shared_resource') return providerSecretUnavailable();
                if (!startSavedSecrets.some(secret => secret.resourceId === parsed.resourceId)) ids.add(parsed.resourceId);
            }
            if (ids.size) {
                const rows = await tx.savedSecretResource.findMany({ where: { ownerAccountId: principal.accountId, id: { in: [...ids] } },
                    select: { id: true, revision: true } });
                const named = rows.map(({ id, revision }) => ({ resourceId: id, resourceRevision: revision }));
                if (named.length !== ids.size) return providerSecretUnavailable();
                const opened = await openStartSavedSecretsInTx(tx, principal.accountId, named);
                if (!opened) return providerSecretUnavailable();
                if ('error' in opened) return brokerStartUnavailable();
                startSavedSecrets.push(...named);
            }
        }
        const startConnectedAccounts = [];
        for (const { credential: { service, accountId } } of connected) {
            const ref = { service, accountId };
            const selected = await openStartConnectedAccountInTx(tx, { accountId: principal.accountId, machineId, requestId, ref });
            if (!selected.ok && selected.error === 'broker_operation_unavailable') return brokerStartUnavailable();
            if (!selected.ok) return { ok: false as const, errorCode: selected.error, effectAttempted: false,
                error: selected.error === CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED ? CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE : CONNECTED_START_UNAVAILABLE };
            startConnectedAccounts.push({ ref, credentialRevision: selected.credentialRevision });
        }
        return { ok: true as const, choices: { ...(startSavedSecrets.length ? { startSavedSecrets } : {}),
            ...(startConnectedAccounts.length ? { startConnectedAccounts } : {}), ...(startProvider ? { startProvider } : {}) } };
    });
    if (!choices.ok) return choices;
    return await readApiTokenGuestRulesRefusal({ principal, actionInput, actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, surface: 'api',
        asksFirst: 'Starting a Session must be approved first, and an API key can’t ask for that on a Machine somebody else owns. Start it from the Happier app.' }) ?? choices;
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
