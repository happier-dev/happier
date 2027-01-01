import type { SavedSecretCatalogEntryV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionIdsV1';
import { SharedHostedCredentialListOutputV1AnswerSchema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';

import { requestHostedTermsAcceptance } from '@/components/account/auth/requestHostedTermsAcceptance';
import { readHomeSentenceName } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import { Modal } from '@/modal';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { updateSavedSecretResource } from '@/sync/ops/settings/savedSecretResourceOperations';
import { runTeamAction } from '@/sync/ops/teams/teamActionClient';
import { t, tLoose } from '@/text';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';

const HOME_USE = { service: 'always_on', purpose: 'cloud_session' } as const;

/** Only an own encrypted key can be allowed: one linked to a vault holds no key here. */
export function readHomeUsableKeyId(entry: SavedSecretCatalogEntryV1 | null | undefined): string | null {
    if (entry?.relationship !== 'owner' || entry.encryptionMode !== 'e2ee' || entry.storage?.kind === 'external' || entry.storage?.kind === 'passkey') return null;
    const ref = parseSavedSecretRefV1(entry.ref);
    return ref.kind === 'shared_resource' ? ref.resourceId : null;
}

/** Whether the Home may read this key for scheduled and cloud starts. `null`: it couldn't say. */
export async function readHomeKeyUse(scope: ServerAccountScope, resourceId: string, signal?: AbortSignal): Promise<boolean | null> {
    const read = await runTeamAction({ scope, actionId: SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1, input: { purpose: HOME_USE.purpose, resourceId }, signal,
        parse: value => SharedHostedCredentialListOutputV1AnswerSchema.parse(value) });
    return read.kind === 'succeeded' ? read.value.resources.length > 0 : read.failure.code === 'hosted_worker_use_not_allowed' ? false : null;
}

/** The person's own answer about one key. An Allow goes to the key as it is now; the Home gets its copy in that save. */
export async function changeHomeKeyUse(scope: ServerAccountScope, resourceId: string, change: 'allow' | 'withdraw', signal?: AbortSignal): Promise<boolean> {
    const save = (acceptedTerms = false) => updateSavedSecretResource({ scope, resourceId,
        ...(change === 'allow' ? { allowHomeUse: true } : { withdrawHostedWorkerConsent: HOME_USE }),
        ...(acceptedTerms ? { termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } } : {}) });
    let result = await save();
    if (!result.ok && result.failure?.code === 'terms_acceptance_required') {
        if (!await requestHostedTermsAcceptance(signal, tLoose('settingsAccount.nativePassword.cloudHostedSecretTermsConsent')) || signal?.aborted) return false;
        result = await save(true);
    }
    if (result.ok) return true;
    const code = result.failure?.code ?? result.reason;
    if (!isActionApprovalDeclinedErrorCode(code)) alertActionFailure({ code, reason: t('secrets.catalog.operationFailed'),
        requestId: result.failure?.actionFailure?.requestId, failureCause: result.failure?.actionFailure?.failureCause });
    return false;
}

/**
 * Every save of an allowed key ends its Allow, a new name too. So this looks before the save, and what it returns asks
 * the person right after it. Their answer decides: that the Home says there was an Allow never writes a copy by itself.
 */
export async function prepareHomeKeyUseQuestion(scope: ServerAccountScope, entry: SavedSecretCatalogEntryV1 | null | undefined, nextName?: string): Promise<(() => Promise<void>) | null> {
    const resourceId = readHomeUsableKeyId(entry);
    if (!resourceId || !await readHomeKeyUse(scope, resourceId).catch(() => null)) return null;
    return async () => {
        const name = nextName ?? entry?.name ?? t('secrets.catalog.unavailableName');
        if (await Modal.confirm(t('secretsSettings.homeUseAgainTitle', { name }), t('secretsSettings.homeUseAgainBody', { home: readHomeSentenceName(scope.serverId) }),
            { cancelText: t('secretsSettings.homeUseAgainSkip'), confirmText: t('secretsSettings.homeUseAgainAllow') })) await changeHomeKeyUse(scope, resourceId, 'allow');
    };
}
