import { SharedSavedSecretMutationOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { prepareSavedSecretResourceCreateForOperation } from '../../../../apps/cli/src/settings/secrets/hydrateSavedSecretCatalog';
import type { ProjectDaemonFixture } from './daemon/projectDaemon';

/** Every credential these journeys create starts with this; any other value is reported by kind only. */
export const SYNTHETIC_CREDENTIAL_MARKER = 'scoped-start-marker-';

/** The person saves an Agent key in their own Account and selects it for one start. */
export async function selectOwnAgentKey(person: Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>, value: string, environmentName = 'ANTHROPIC_API_KEY') {
  const accountId = readAccountIdFromToken(person.credentials.token);
  if (!accountId) throw new Error('Agent key fixture requires an Account ID');
  const input = await prepareSavedSecretResourceCreateForOperation({
    credentials: person.credentials, accountId, accountMode: person.accountEncryptionMode,
    displayName: 'Own Agent key', kind: 'apiKey', value, serverHttpBaseUrl: person.serverHttpBaseUrl,
  });
  const settled = await person.execute('secrets.shared.create', input,
    { presentUserConfirmation: { actionId: 'secrets.shared.create' } });
  if (!settled.ok) throw new Error(`Agent key creation refused (${settled.errorCode})`);
  // The write acknowledges the revision that the Session start selects.
  const { resourceId, revision } = SharedSavedSecretMutationOutputV1Schema.parse(settled.result);
  return { secretReferenceOverlay: { v: 1 as const, bindings: {
    [environmentName]: { ref: formatSharedSavedSecretRefV1(resourceId), revision },
  } } };
}
