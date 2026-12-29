import { readQualifiedConnectedAccountCredentialMaterial } from '@happier-dev/cli-common/connectedAccounts';
import type { HomeCloudSessionCredentialCopyV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import {
    projectConnectedAccountLendableMaterialV1, resolveConnectedAccountExportDeclarationV1,
} from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';

import { captureSavedSecretReferenceRevisionsInContext, readSavedSecretReferenceInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { getConnectedAccountAuthentication, getConnectedServiceRegistrySnapshot } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { isActionAccountScopeChangedError } from '@/sync/domains/scope/actionAccountScopeError';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { inspectUiDeploymentBrokerCustody } from './connectedAccountBroker';
import { createUiConnectedAccountCredentialPersistence } from './connectedAccountCredentialPersistence';

/** Open the consenting person's own static key from this App, for this opt-in only. */
export async function prepareHomeCloudConsentCredentialCopy(input: Readonly<{
    scope: ServerAccountScope;
    ref: QualifiedConnectedAccountRef;
    requireFieldSelection?: boolean;
    signal?: AbortSignal;
}>): Promise<Readonly<{ ok: true; credentialCopy: HomeCloudSessionCredentialCopyV1 }>
    | Readonly<{ ok: false; code: 'cloud_credential_missing' | 'secret_requires_home_managed_storage' | 'broker_operation_unavailable' }>> {
    const { scope, ref, signal } = input;
    const context = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    try {
        const profile = getServerProfileById(context.serverId);
        const custody = inspectUiDeploymentBrokerCustody({ homeId: context.serverIdentityId, endpointUrl: context.endpointUrl,
            configuredHomeUrls: [profile?.canonicalServerUrl, profile?.serverUrl] });
        if (custody.kind !== 'none' && custody.cloud) return { ok: false, code: 'broker_operation_unavailable' };
        if (await context.resolveAccountMode() !== 'e2ee') return { ok: false, code: 'cloud_credential_missing' };
        const persistence = createUiConnectedAccountCredentialPersistence(context, signal);
        const held = await readQualifiedConnectedAccountCredentialMaterial({
            account: ref,
            getAccountEncryptionMode: () => context.resolveAccountMode(),
            readCredential: ({ ref }) => persistence.readCredential(ref),
            openCredentialContent: (mode, content) => persistence.content.open('credential', mode, content),
            secrets: {
                async admit(references) {
                    const { savedSecretRevisions } = await captureSavedSecretReferenceRevisionsInContext(context, { references, signal });
                    return { async read(reference) {
                        const pin = savedSecretRevisions.find(pin => formatSharedSavedSecretRefV1(pin.resourceId) === reference);
                        if (!pin) return null;
                        const opened = await readSavedSecretReferenceInContext(context, reference, signal, {
                            expectedRevision: pin.expectedRevision, requireManage: true,
                        });
                        return opened.ok ? opened.value : null;
                    } };
                },
                async read() { return null; },
            },
            signal,
        });
        if (!held) return { ok: false, code: 'cloud_credential_missing' };
        const { snapshot, credential } = held;
        const mode = getConnectedAccountAuthentication(ref.service, getConnectedServiceRegistrySnapshot(scope))
            ?.modes.find(candidate => candidate.id === snapshot.authenticationModeId);
        const declaration = mode && resolveConnectedAccountExportDeclarationV1(mode, snapshot.metadata.kind);
        if (snapshot.metadata.kind !== 'token' || !declaration?.directExport) {
            return { ok: false, code: 'secret_requires_home_managed_storage' };
        }
        const material = projectConnectedAccountLendableMaterialV1({ ...declaration, credential, nowMs: Date.now() });
        context.assertCurrent();
        if (!material.ok) return { ok: false, code: 'cloud_credential_missing' };
        const { homeCloudCredentialFields } = declaration.directExport;
        const source = material.credential.values;
        if (!homeCloudCredentialFields) {
            if (input.requireFieldSelection) return { ok: false, code: 'cloud_credential_missing' };
            return { ok: true, credentialCopy: { credentialRevision: snapshot.credentialRevision, values: { ...source } } };
        }
        const values: Record<string, string> = {};
        for (const key of homeCloudCredentialFields) {
            const value = source[key];
            if (typeof value !== 'string' || value.trim() === '') return { ok: false, code: 'cloud_credential_missing' };
            values[key] = value;
        }
        return { ok: true, credentialCopy: { credentialRevision: snapshot.credentialRevision, values } };
    } catch (error) {
        if (signal?.aborted || isActionAccountScopeChangedError(error)) throw error;
        return { ok: false, code: 'cloud_credential_missing' };
    } finally {
        context.dispose();
    }
}
