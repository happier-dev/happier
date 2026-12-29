import { randomBytes } from 'node:crypto';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED, readPersonalConnectedAccountSessionRefusalV1,
    resolveConnectedAccountExportDeclarationV1 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { projectConnectedServiceSessionGrantContentV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { machineSecretGrantSubjectKey, type MachineSessionSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { sealMachineSessionSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';

import { acquireHostedQualifiedCredential } from '@/app/account/connectedAccounts/hostedQualifiedConnectedAccount';
import { readAccountSelectedPluginDeclarationInTx } from '@/app/plugins/availability/currentDeclaration';
import { readOwnedHomeCloudCredentialSecretValuesInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { areSavedSecretRevisionsCurrentInTx } from '@/app/account/savedSecrets/savedSecretCurrentness';
import { readMachineInstallationRecipientInTx } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import type { Tx } from '@/storage/inTx';

import { accessSessionSecretGrantsInTx } from './sessionSecretGrants';

type StartSavedSecrets = NonNullable<ExternalActionExecutionAuthorizationBindingV1['startSavedSecrets']>;

/** The named secrets of the person's own plain Account at exactly these revisions, or `null` when one of them isn't there. */
export async function openStartSavedSecretsInTx(tx: Tx, accountId: string, named: StartSavedSecrets) {
    if (!await areSavedSecretRevisionsCurrentInTx(tx, named.map(secret => ({ ...secret, ownerAccountId: accountId })))) return null;
    const refs = named.map(({ resourceId }) => formatSharedSavedSecretRefV1(resourceId));
    const values = await readOwnedHomeCloudCredentialSecretValuesInTx(tx, { ownerAccountId: accountId, references: refs });
    if ('error' in values) return values;
    const opened = named.flatMap((secret, index) => {
        const value = values.get(refs[index]!);
        return value === undefined ? [] : [{ credential: { kind: 'savedSecret' as const, ...secret }, value }];
    });
    return opened.length === named.length ? opened : null;
}

/** Open the guest's exact account using Home's qualified credential and export owners. */
export async function openStartConnectedAccountInTx(tx: Tx, input: Readonly<{
    accountId: string; machineId: string; requestId: string; ref: QualifiedConnectedAccountRef;
}>) {
    const { accountId, machineId, requestId, ref } = input;
    const unavailable = 'connected_account_session_binding_unavailable';
    const result = await acquireHostedQualifiedCredential({
        tx, ownerAccountId: accountId, ref, jobId: requestId, refreshOwnerId: machineId,
        readReferencedSecrets: references => readOwnedHomeCloudCredentialSecretValuesInTx(tx, { ownerAccountId: accountId, references }),
        refresh: async () => { throw new Error('Home cannot refresh a credential used by an Agent on another computer.'); },
        materialize: async ({ authenticationModeId, credentialKind, credentialRevision, credentialValues, configuration }) => {
            const declaration = await readAccountSelectedPluginDeclarationInTx(tx, accountId, ref.service.pluginId);
            const mode = declaration?.manifest.contributes.connectedAccountDescriptors?.find(({ id }) => id === ref.service.localId)
                ?.authentication.modes.find(({ id }) => id === authenticationModeId);
            const exported = mode && resolveConnectedAccountExportDeclarationV1(mode, credentialKind ?? undefined);
            const placement = exported && readPersonalConnectedAccountSessionRefusalV1(exported, false);
            if (!mode || !exported || placement || credentialKind !== 'token') {
                throw new PluginError({ code: placement ?? unavailable, effectAttempted: false });
            }
            const values = Object.fromEntries(Object.entries(credentialValues).flatMap(([key, value]) => value === null ? [] : [[key, value]]));
            const secretValues: Record<string, string> = {};
            for (const field of mode.configuration?.fields ?? []) {
                if (!field.secret) continue;
                const value = await configuration.getSecret(field.id);
                if (value !== null) secretValues[field.id] = value;
            }
            const material = projectConnectedServiceSessionGrantContentV1({ ...exported, authenticationModeId,
                credentialRevision, credential: { v: 1, values },
                configuration: configuration.revision === 'unconfigured' ? null : { values: configuration.values, secretValues },
                nowMs: Date.now() });
            if (!material.ok) throw new PluginError({ code: material.code, effectAttempted: false });
            return material.content;
        },
    });
    if (result.ok) return result;
    return { ok: false as const, error: result.error === CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED
        || result.error === 'secret_requires_home_managed_storage' || result.error === 'broker_operation_unavailable' ? result.error : unavailable };
}

/** Seal only the picks Home admitted, on the started computer's first request for its Session grants. */
export async function publishApiTokenStartSecretsInTx(tx: Tx, input: Readonly<{
    binding: ExternalActionExecutionAuthorizationBindingV1; token: string; sessionId: string;
}>): Promise<void> {
    const { binding: { accountId, machineId, installationId, serverIdentityId: homeId, requestId,
        startSavedSecrets = [], startConnectedAccounts = [] }, sessionId } = input;
    if (startSavedSecrets.length === 0 && startConnectedAccounts.length === 0) return;
    const target = { sessionId, machineId, installationId };
    const saved = startSavedSecrets.map(secret => ({ kind: 'savedSecret' as const, ...secret }));
    const connected = startConnectedAccounts.map(({ ref }) => ({ kind: 'connectedService' as const, ...ref }));
    const pickedKeys = [...new Set([...saved, ...connected].map(credential =>
        machineSecretGrantSubjectKey({ v: 1, kind: 'session', ...target, credential })))];
    if (await tx.machineSecretGrant.count({ where: { kind: 'session', ...target, subjectKey: { in: pickedKeys } } }) === pickedKeys.length) return;
    const recipient = await readMachineInstallationRecipientInTx(tx, { machineId });
    if (recipient.status !== 'available' || recipient.recipient.installationId !== installationId || recipient.recipient.homeId !== homeId) return;
    const opened = saved.length ? await openStartSavedSecretsInTx(tx, accountId, startSavedSecrets) : [];
    if (!opened || 'error' in opened) return;

    const grants: MachineSessionSecretGrantV1[] = [];
    const seal = (credential: MachineSessionSecretGrantV1['credential'], content: Parameters<typeof sealMachineSessionSecretGrantV1>[0]['content']) =>
        sealMachineSessionSecretGrantV1({ issuer: { homeId, accountId }, subject: { v: 1, kind: 'session', ...target, credential },
            content, installationXWingPublicKey: recipient.installationXWingPublicKey, sessionCipher: null, randomBytes });
    for (const { credential, value } of opened) grants.push(await seal(credential, { kind: 'savedSecret', value }));
    for (const [index, picked] of startConnectedAccounts.entries()) {
        const selected = await openStartConnectedAccountInTx(tx, { accountId, machineId, requestId, ref: picked.ref });
        if (!selected.ok || selected.credentialRevision !== picked.credentialRevision) return;
        grants.push(await seal(connected[index]!, selected.value));
    }
    await accessSessionSecretGrantsInTx(tx, { accountId, presentUserIssuer: false, apiTokenStartIssuer: true, restrictedSpawnPublicationProof: input.token },
        { operation: 'set', ...target, grants });
}
