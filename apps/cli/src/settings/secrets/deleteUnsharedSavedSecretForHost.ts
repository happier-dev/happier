import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { parseSavedSecretRefV1, type SharedSavedSecretReferenceSelectionV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';

import { createAccountServerActionDeps, type AccountServerActionFixedHome } from '@/api/accountServerActionDeps';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { StoredCredentials } from '@/persistence';

import { createCliPersonalSavedSecretActionExecute } from './personalSavedSecretActionHost';
import type { SavedSecretOperationContextV1 } from './savedSecretOperationContext';

export async function deleteUnsharedSavedSecretForHost(input: Readonly<{
    selection: SharedSavedSecretReferenceSelectionV1;
    credentials: StoredCredentials;
    operation?: SavedSecretOperationContextV1;
    serverId?: string;
    serverHttpBaseUrl: string;
    signal?: AbortSignal;
}>): Promise<Readonly<{ errorCode: string; error: string }> | undefined> {
    const { selection, credentials, operation, signal } = input;
    const secret = parseSavedSecretRefV1(selection.ref);
    if (secret.kind !== 'shared_resource') return { errorCode: 'deployment_invalid', error: 'deployment_invalid' };
    const baseUrl = operation?.serverHttpBaseUrl ?? input.serverHttpBaseUrl;
    const fixedHome: AccountServerActionFixedHome = input.serverId ? { serverId: input.serverId, serverHttpBaseUrl: baseUrl } : {};
    return runWithServerHttpBaseUrl(baseUrl, async () => {
        const home = createAccountServerActionDeps({ credentials, token: credentials.token,
            ...fixedHome, serverIdentityId: input.serverId,
            ...(operation ? { isCredentialCurrent: () => operation.isCurrent(signal) } : {}),
        }).homeDomainAction;
        if (!home) return { errorCode: 'saved_secret_cleanup_unavailable', error: 'saved_secret_cleanup_unavailable' };
        const execute = createCliPersonalSavedSecretActionExecute({ credentials, operationContext: operation,
            serverHttpBaseUrl: baseUrl, home, onlyIfUnshared: true });
        const failure = parseActionExecuteFailure(await execute({ actionId: 'secrets.delete',
            input: { secretId: secret.resourceId, expectedUpdatedAt: selection.resourceRevision },
            context: { surface: 'cli', signal } }));
        return failure ? { errorCode: failure.errorCode, error: failure.error } : undefined;
    });
}
