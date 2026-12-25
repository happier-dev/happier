import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import type { ProjectDaemonFixture } from './daemon/projectDaemon';

/** Every credential these journeys create starts with this; any other value is reported by kind only. */
export const SYNTHETIC_CREDENTIAL_MARKER = 'scoped-start-marker-';

/** The person saves an Agent key in their own Account and selects it for one start. */
export async function selectOwnAgentKey(person: Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>, value: string, environmentName = 'ANTHROPIC_API_KEY') {
  const run = async (actionId: 'secrets.create' | 'secrets.list', input: Record<string, unknown>) => {
    const settled = await person.executeAsPerson(actionId, input);
    if (!settled.ok) throw new Error(`${actionId} refused: ${settled.errorCode}`);
    return settled.result;
  };
  const { secretId, secretRef } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(
    await run('secrets.create', { name: 'Own Agent key', kind: 'apiKey', value }));
  const { secrets } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.list'].parse(await run('secrets.list', { secretId }));
  const selected = secrets.find(secret => secret.secretId === secretId);
  if (!selected) throw new Error('The created Saved Secret is absent from its catalog');
  return { secretReferenceOverlay: { v: 1 as const, bindings: { [environmentName]: { ref: secretRef, revision: selected.updatedAt } } } };
}
