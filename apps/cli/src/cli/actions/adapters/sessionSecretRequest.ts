import { stripVTControlCharacters } from 'node:util';
import { APPROVAL_REQUEST_GET_ACTION_ID_V1, SECRET_REQUEST_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { SecretRequestPublicInputV1Schema } from '@happier-dev/protocol/actions/specs/secretRequests';
import type { PrivateSecretChoiceV1 } from '@happier-dev/protocol/approvals/privateSecretContinuationV1';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { SharedSavedSecretListOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { formatSavedSecretCatalogFingerprintV1, parseSavedSecretCatalogReferenceV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { ActionCliFixedServerTarget } from '@/cli/actions/actionServerTarget';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readRegisteredMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { resolveLiveDaemonControlTargetForServer } from '@/daemon/multiDaemon';
import type { StoredCredentials } from '@/persistence';
import { isServerProfileHomeIdentity, resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { promptInput, promptSecretInput } from '@/terminal/prompts/promptInput';

type ReadAction = (actionId: ActionId, input: unknown) => Promise<ActionExecuteResult>;
type SavedChoice = Extract<PrivateSecretChoiceV1, { kind: 'saved' }>;
const terminal = (value: string) => stripVTControlCharacters(value).replace(/[\p{Cc}]/gu, ' ');

export async function readPendingSessionSecretApproval(artifactId: string, readAction: ReadAction) {
  const [read, { ApprovalRequestGetResultV1Schema }] = await Promise.all([
    readAction(APPROVAL_REQUEST_GET_ACTION_ID_V1, { artifactId }),
    import('@happier-dev/protocol/approvals/approvalRequestPublicRead'),
  ]);
  const approval = ApprovalRequestGetResultV1Schema.safeParse(read.ok ? read.result : null);
  const request = approval.data?.request;
  return request?.v === 2 && request.status === 'open' && request.actionId === SECRET_REQUEST_ACTION_ID_V1
    ? request : null;
}

async function chooseSavedSecret(readAction: ReadAction, signal?: AbortSignal): Promise<SavedChoice | null> {
  const [personal, shared] = await Promise.all([readAction('secrets.list', {}), readAction('secrets.shared.list', {})]);
  const personalList = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.list'].safeParse(personal.ok ? personal.result : null);
  const sharedList = SharedSavedSecretListOutputV1Schema.safeParse(shared.ok ? shared.result : null);
  const entries: { name: string; choice: SavedChoice }[] = [];
  for (const secret of personalList.data?.secrets ?? []) {
    const ref = secret.secretRef ?? secret.secretId;
    if (parseSavedSecretCatalogReferenceV1(ref)?.kind === 'shared_resource') continue;
    const fingerprint = formatSavedSecretCatalogFingerprintV1({ ref, source: 'personal', revision: secret.updatedAt });
    if (fingerprint) entries.push({ name: secret.name, choice: { kind: 'saved', ref, fingerprint, revision: null } });
  }
  for (const secret of sharedList.data?.resources ?? []) {
    if (!('ref' in secret) || secret.source !== 'shared_resource' || !secret.capabilities.use || secret.materialStatus !== 'ready') continue;
    const fingerprint = formatSavedSecretCatalogFingerprintV1(secret);
    if (fingerprint) entries.push({ name: secret.name ?? secret.ref,
      choice: { kind: 'saved', ref: secret.ref, fingerprint, revision: secret.revision } });
  }
  if (entries.length === 0) {
    console.error('No saved secrets are available.');
    return null;
  }
  entries.forEach((entry, index) => console.error(`${index + 1}. ${terminal(entry.name)}`));
  const pick = (await promptInput('Choose a saved secret by number, or press Enter to leave pending: ', { signal })).trim();
  return /^\d+$/u.test(pick) ? entries[Number(pick) - 1]?.choice ?? null : null;
}

/** Local target only. The existing private continuation owns validation and settlement. */
export async function tryAnswerLocalSessionSecretRequest(input: Readonly<{
  artifactId: string;
  approval?: NonNullable<Awaited<ReturnType<typeof readPendingSessionSecretApproval>>>;
  credentials: StoredCredentials;
  server: ActionCliFixedServerTarget;
  currentLifecycle?: boolean;
  readAction: ReadAction;
  signal?: AbortSignal;
}>): Promise<ActionExecuteResult | null> {
  if (!process.stdin.isTTY || !process.stdout.isTTY || input.signal?.aborted) return null;
  const { server } = input;
  const accountId = readAccountIdFromToken(input.credentials.token);
  if (!accountId) return null;
  const request = input.approval ?? await readPendingSessionSecretApproval(input.artifactId, input.readAction);
  if (!request) return null;
  const origin = request.executionOriginV1;
  const { machineId } = origin;
  if (!origin.serverId || origin.accountId !== accountId || !machineId) return null;
  const matchesHome = origin.serverIdentityId
    ? origin.serverIdentityId === (server.serverIdentityId ?? await resolveServerProfileHomeIdentityId(server.serverId))
    : await isServerProfileHomeIdentity(server.serverId, origin.serverId);
  if (!matchesHome) return null;
  const readControlTarget = async () => {
    const daemon = await resolveLiveDaemonControlTargetForServer(input.currentLifecycle ? null : server.serverId);
    if (!daemon?.controlToken || daemon.accountId !== accountId || daemon.machineId !== machineId
      || await readRegisteredMachineId(server.serverId, accountId) !== machineId) return null;
    return { pid: daemon.pid, httpPort: daemon.httpPort, controlToken: daemon.controlToken };
  };
  if (!await readControlTarget()) return null;
  const reviewed = SecretRequestPublicInputV1Schema.safeParse(request.actionArgs);
  if (!reviewed.success) return null;
  const [{ fetchAccountEncryptionCurrentness }, { continueDaemonPrivateActionInputs }] = await Promise.all([
    import('@/api/client/accountEncryptionCurrentness'),
    import('@/daemon/controlClient'),
  ]);
  const mode = await runWithServerHttpBaseUrl(server, () => fetchAccountEncryptionCurrentness({
    token: input.credentials.token, credentials: input.credentials, serverBaseUrl: server.serverApiUrl, signal: input.signal,
  }));
  console.error(terminal(reviewed.data.purpose));
  console.error(`The Session's Agent can read this secret for commands as ${reviewed.data.delivery.variable} until the Session ends.`);
  const option = (await promptInput('Type once [t], choose a saved secret [s], or leave pending [Enter]: ', { signal: input.signal })).toLowerCase().trim();
  const choice = option === 's' ? await chooseSavedSecret(input.readAction, input.signal)
    : option === 't' ? { kind: 'once' as const, value: await promptSecretInput('Secret value: ', { signal: input.signal }) } : null;
  if (!choice || choice.kind === 'once' && choice.value.length === 0) return null;
  try {
    const target = await readControlTarget();
    if (!target) return null;
    return await continueDaemonPrivateActionInputs({ v: 1, kind: 'action_inputs', actionId: SECRET_REQUEST_ACTION_ID_V1,
      artifactId: input.artifactId, requestId: origin.requestId, request: reviewed.data,
      serverId: origin.serverId, machineId, accountEncryptionMode: mode.mode, choices: [{ path: 'value', choice }] },
    { target, signal: input.signal });
  } finally {
    if (choice.kind === 'once') choice.value = '';
  }
}
