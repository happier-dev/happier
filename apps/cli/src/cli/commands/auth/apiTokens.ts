import { USAGE } from './apiTokensHelp';
import { randomBytes, randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { AccountApiTokenLabelV1Schema, AccountApiTokensCreateActionInputV1Schema, AccountApiTokensCreateActionOutputV1Schema, AccountApiTokensListActionOutputV1Schema, AccountApiTokensRevokeActionInputV1Schema, AccountApiTokensServerErrorV1Schema, formatAccountApiTokenCredentialV1, parseAccountApiTokenBearerV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { openApiTokenEncryptionAccessV1, wrapApiTokenEncryptionAccessV1 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { isApiTokenGrantRestrictedV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { ActionExecuteResult, AccountApiTokenSummaryV1 } from '@happier-dev/protocol';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { readCliAccountRecoveryContentHistory } from '@/auth/readCliAccountRecoveryContentHistory';
import { fetchAccountProfile } from '@/api/accountProfile';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { CliPrivateLabelError, deriveCliPrivateLabelAccountKey, openCliPrivateLabel, prepareCliPrivateLabel } from '@/api/privateLabels';
import { fetchAccountEncryptionCurrentness } from '@/api/client/connectedServiceCredentialApi';
import { CliAccountModeDowngradeUnverifiedError } from '@/api/client/accountModeAdmission';
import { isAuthenticationError } from '@/api/client/httpStatusError';
import axios from '@/api/client/credentialAxios';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { fetchServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { hasStoredSessionCredentialProvenance, readStoredCredentials, type StoredCredentials } from '@/persistence';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { assertCommandArguments, readCommandPositionals, readFlagValue } from '@/cli/commands/shared/argvFlags';
import { printJsonEnvelope, wantsJson, writeJsonStdout } from '@/cli/output/jsonEnvelope';
import { applyServerSelectionFromArgs } from '@/server/serverSelection';

const ACCOUNT_PRIVATE_LABEL_RECIPIENT_CENSUS_PATH = '/v1/account/private-labels/recipient-census';

class ApiTokenCommandError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    const messages: Readonly<Record<string, string>> = {
      unsupported: 'This Home does not support this operation. Update it or create an ordinary API token.',
      api_token_encryption_not_ready: 'Recover the selected Home’s current Account encryption material before creating an encryption-capable token.',
      api_token_encryption_stale: 'The local encryption material is stale. Recover the selected Home’s current Account material first.',
      api_token_id_conflict: 'The generated token ID already exists. Retry creation to generate a new ID.',
      credential_authentication_evidence_limit: 'This credential has too many authentication facts to copy safely. Re-authenticate with only the required method, then create the token again.',
      credential_authentication_evidence_unavailable: 'This signed-in credential has no current authentication evidence to authorize for unattended Team access. Re-authenticate with the required method, then create the token again.',
      not_authenticated: 'Run happier auth login for the selected Home first.',
      cancelled: 'The API-token operation was cancelled before creation began.',
      confirmation_declined: 'Confirmation declined. No API-token change was made.',
      private_label_unavailable: 'The Account label cannot be opened or sealed with the available Account encryption material.',
    };
    super(message ?? messages[code] ?? code);
  }
}

async function confirmDangerousApiTokenAction(message: string, args: readonly string[]): Promise<void> {
  if (args.includes('--yes')) return;
  if (args.includes('--json')) {
    throw new ApiTokenCommandError(
      'confirmation_declined',
      'Refusing an API-token change without confirmation. Re-run with --yes after reviewing the consequences.',
    );
  }
  const { promptConfirmYesNo } = await import('@/terminal/prompts/promptConfirmYesNo');
  const confirmed = await promptConfirmYesNo(message, { default: 'no' });
  if (!confirmed) throw new ApiTokenCommandError('confirmation_declined');
}

function unwrap(result: ActionExecuteResult): unknown {
  if (!result.ok) {
    const known = AccountApiTokensServerErrorV1Schema.shape.error.safeParse(result.errorCode);
    // Never propagate arbitrary Action/transport error text into auth DEBUG output.
    const code = known.success ? known.data : [
      'unsupported', 'unsupported_action', 'not_authenticated', 'action_disabled',
      'invalid_arguments', 'invalid_parameters', 'present_user_required',
      'approval_rejected', 'approval_canceled', 'cancelled', 'rate_limited',
      'server_target_mismatch', 'server_unreachable', 'outcome_unknown',
    ].includes(result.errorCode ?? '')
      ? result.errorCode! : 'api_token_operation_failed';
    throw new ApiTokenCommandError(code);
  }
  return result.result;
}

type OpenedAccountApiTokenSummaryV1 = Omit<AccountApiTokenSummaryV1, 'label'> & Readonly<{
  label: string;
}>;

function accountContentPrivateKey(credentials: StoredCredentials): Uint8Array | null {
  return deriveCliPrivateLabelAccountKey(credentials.encryption);
}

function openTokenLabels(
  tokens: readonly AccountApiTokenSummaryV1[],
  credentials: StoredCredentials,
  accountContentEncryptionMode: AccountEncryptionCurrentnessResponse['mode'],
  recoveredAccountKey?: Uint8Array,
): readonly OpenedAccountApiTokenSummaryV1[] {
  const requiresAccountKey = tokens.some((token) => token.label.content.t === 'encrypted');
  const localAccountKey = requiresAccountKey && !recoveredAccountKey ? accountContentPrivateKey(credentials) : null;
  const accountKey = recoveredAccountKey ?? localAccountKey;
  if (requiresAccountKey && !accountKey) throw new ApiTokenCommandError('private_label_unavailable');
  try {
    return tokens.map((token) => {
      const label = openCliPrivateLabel({
        binding: { entity: 'account_api_token', field: 'label', id: token.tokenId },
        label: token.label,
        readPolicy: { kind: 'account-owned', contentEncryptionMode: accountContentEncryptionMode },
        ...(accountKey ? { accountKey } : {}),
      });
      if (!label) throw new ApiTokenCommandError('private_label_unavailable');
      return { ...token, label };
    });
  } finally {
    localAccountKey?.fill(0);
  }
}

function formatTokenAccess(token: OpenedAccountApiTokenSummaryV1): string {
  const grant = token.grant;
  const parts = [isApiTokenGrantRestrictedV1(grant) ? 'Limited' : 'Full access'];
  if (grant.actions) parts.push(`${grant.actions.ids.length} Actions, ${grant.actions.families.length} families`);
  if (grant.targets) parts.push(`${grant.targets.sessions.length} sessions, ${grant.targets.machines.length} computers`);
  if (grant.models) parts.push(`${grant.models.length} models`);
  if (grant.permissionModes) parts.push(`${grant.permissionModes.length} permission modes`);
  if (grant.create) parts.push('managed creation');
  parts.push(grant.approve ? 'approvals on' : 'approvals off');
  if (grant.origins.length) parts.push(`${grant.origins.length} websites`);
  if (token.hasEncryptionAccess) parts.push('content access');
  return parts.join('; ');
}

function printTokenList(tokens: readonly OpenedAccountApiTokenSummaryV1[]): void {
  const rows = [
    ['Label', 'Token', 'Access', 'Expires'],
    ...tokens.map((token) => [token.label.replace(/\s+/gu, ' '), token.tokenId,
      formatTokenAccess(token), token.expiresAt ?? 'Never']),
  ];
  const widths = rows[0]!.map((_, index) => rows.reduce((width, row) => Math.max(width, row[index]!.length), 0));
  console.log(rows.map((row) => row.map((cell, index) => cell.padEnd(widths[index]!)).join('  ').trimEnd()).join('\n'));
}

async function readInitialEnrollmentRecipient(
  credentials: StoredCredentials,
  serverUrl: string,
  homeId: string,
  accountId: string,
  signingKeyFingerprint: AccountEncryptionCurrentnessResponse['signingKeyFingerprint'],
  signal?: AbortSignal,
): Promise<string> {
  const { AccountPqEnrollmentMutationResponseV1Schema, verifyAccountPqEnrollmentV1 } =
    await import('@happier-dev/protocol/crypto/accountPqEnrollment');
  const { data } = await axios.patch<unknown>(serverUrl.replace(/\/$/u, '') + '/v1/account/encryption',
    { operation: 'prepare_pq_enrollment' }, {
      headers: { Authorization: `Bearer ${credentials.token}` },
      ...(signal ? { signal } : {}),
    });
  const response = AccountPqEnrollmentMutationResponseV1Schema.safeParse(data);
  if (!response.success || response.data.status !== 'enrolled') {
    throw new ApiTokenCommandError('api_token_encryption_not_ready');
  }
  const { enrollment } = response.data;
  const { ed25519Pk, xWingDraft11Pk } = enrollment.binding;
  if (computeAccountEncryptionMigrateKeyFingerprintV1(decodeBase64(ed25519Pk, 'base64url')) !== signingKeyFingerprint
    || !await verifyAccountPqEnrollmentV1(enrollment, { homeId, accountId, ed25519Pk })) {
    throw new ApiTokenCommandError('api_token_encryption_stale');
  }
  return xWingDraft11Pk;
}

async function prepareEncryption(
  credentials: StoredCredentials,
  serverUrl: string,
  accountId: string,
  tokenId: string,
  currentness: AccountEncryptionCurrentnessResponse,
  signal?: AbortSignal,
) {
  const material = credentials.encryption;
  if (!material || material.type === 'rotatedContent' || currentness.mode !== 'e2ee' || !currentness.contentKeyFingerprint
    || (material.type === 'legacy' ? material.secret : material.machineKey).length !== 32) {
    throw new ApiTokenCommandError('api_token_encryption_not_ready');
  }
  const features = await fetchServerFeaturesSnapshot({ serverUrl, signal });
  const serverIdentityId = features.status === 'ready' ? features.features.capabilities.serverIdentity.serverIdentityId : null;
  if (!serverIdentityId) throw new ApiTokenCommandError('unsupported');
  const writeV2 = currentness.accountScopedWriteV2At != null;
  const locator = material.type === 'legacy' ? material.recoveryLocator : undefined;
  const contentRoot = writeV2
    ? material.type === 'legacy' ? deriveAccountContentRootV2(material.secret) : material.contentRoot?.slice()
    : undefined;
  let contentPrivateKey: Uint8Array | undefined;
  let recoveredRecipient: string | undefined;
  let recoveredAccountKey: Uint8Array | undefined;
  let wrappingSecret: Uint8Array | undefined;
  let wrappingSecretTransferred = false;
  try {
    if (locator) {
      if (!contentRoot || !currentness.rotatedContentKeyFingerprint) {
        throw new ApiTokenCommandError('api_token_encryption_not_ready');
      }
      if (computeAccountEncryptionMigrateKeyFingerprintV1(locator) !== currentness.signingKeyFingerprint) {
        throw new ApiTokenCommandError('api_token_encryption_stale');
      }
      const history = await readCliAccountRecoveryContentHistory({
        homeId: serverIdentityId, accountId, locator, contentRoot,
        read: async (path, body) => (await axios.post<unknown>(serverUrl.replace(/\/$/u, '') + path, body, {
          headers: { Authorization: `Bearer ${credentials.token}` },
          ...(signal ? { signal } : {}),
        })).data,
      });
      if (!history) throw new ApiTokenCommandError('api_token_encryption_stale');
      contentPrivateKey = history.legacyContentKey;
      recoveredRecipient = history.accountXWingPublicKey;
      if (computeAccountEncryptionMigrateKeyFingerprintV1(decodeBase64(recoveredRecipient, 'base64url'))
        !== currentness.rotatedContentKeyFingerprint) {
        throw new ApiTokenCommandError('api_token_encryption_stale');
      }
    } else {
      contentPrivateKey = resolveAccountContentSecretKey(material);
    }

    const publicKey = tweetnacl.box.keyPair.fromSecretKey(contentPrivateKey).publicKey;
    if ((material.type === 'dataKey' && !tweetnacl.verify(material.publicKey, publicKey))
      || computeAccountEncryptionMigrateKeyFingerprintV1(publicKey) !== currentness.contentKeyFingerprint) {
      throw new ApiTokenCommandError('api_token_encryption_stale');
    }
    const context = { serverIdentityId, accountId, tokenId, contentPublicKey: encodeBase64(publicKey) };
    wrappingSecret = randomBytes(32);
    if (writeV2) {
      if (!contentRoot) throw new ApiTokenCommandError('api_token_encryption_not_ready');
      const accountXWingPublicKey = recoveredRecipient ?? await readInitialEnrollmentRecipient(
        credentials, serverUrl, serverIdentityId, accountId, currentness.signingKeyFingerprint, signal,
      );
      const { openApiTokenEncryptionAccessV2, wrapApiTokenEncryptionAccessV2 } =
        await import('@happier-dev/protocol/crypto/apiTokenEncryptionAccess');
      const reissueContext = { ...context, accountXWingPublicKey };
      const encryptionAccess = await wrapApiTokenEncryptionAccessV2({
        context: reissueContext, wrappingSecret, contentPrivateKey, contentRoot, randomBytes,
      }).catch(() => { throw new ApiTokenCommandError('api_token_encryption_stale'); });
      const opened = await openApiTokenEncryptionAccessV2({ context: reissueContext, wrappingSecret, encryptionAccess });
      if (!opened) throw new ApiTokenCommandError('api_token_encryption_not_ready');
      try {
        if (!tweetnacl.verify(opened.contentPrivateKey, contentPrivateKey) || !tweetnacl.verify(opened.contentRoot, contentRoot)) {
          throw new ApiTokenCommandError('api_token_encryption_not_ready');
        }
      } finally {
        opened.contentPrivateKey.fill(0);
        opened.contentRoot.fill(0);
      }
      if (recoveredRecipient) recoveredAccountKey = contentPrivateKey;
      wrappingSecretTransferred = true;
      return { context, accountXWingPublicKey, wrappingSecret, encryptionAccess, recoveredAccountKey };
    }

    const encryptionAccess = wrapApiTokenEncryptionAccessV1({ context, wrappingSecret, contentPrivateKey, randomBytes });
    const opened = openApiTokenEncryptionAccessV1({ context, wrappingSecret, encryptionAccess });
    if (!opened) throw new ApiTokenCommandError('api_token_encryption_not_ready');
    try {
      if (!tweetnacl.verify(opened, contentPrivateKey)) throw new ApiTokenCommandError('api_token_encryption_not_ready');
    } finally { opened.fill(0); }
    wrappingSecretTransferred = true;
    return { context, wrappingSecret, encryptionAccess };
  } finally {
    if (!wrappingSecretTransferred) wrappingSecret?.fill(0);
    if (!recoveredAccountKey) contentPrivateKey?.fill(0);
    contentRoot?.fill(0);
  }
}

/** Reads the canonical current Account mode before any label representation is chosen. */
async function readApiTokenAuthorMode(
  credentials: StoredCredentials,
  serverUrl: string,
  signal?: AbortSignal,
): Promise<AccountEncryptionCurrentnessResponse> {
  try {
    return await fetchAccountEncryptionCurrentness({
      credentials,
      token: credentials.token,
      serverBaseUrl: serverUrl,
      signal,
    });
  } catch (error) {
    // The Account-mode owner refuses active E2EE material for a persisted
    // Plain Account. A token writer has no alternate plaintext path.
    if (error instanceof CliAccountModeDowngradeUnverifiedError) {
      throw new ApiTokenCommandError('api_token_encryption_not_ready');
    }
    throw error;
  }
}

export async function handleAuthApiTokens(args: string[], signal?: AbortSignal): Promise<void> {
  const kind = `auth_api_tokens_${args[0] ?? 'help'}`;
  let requestedTokenId: string | undefined;
  let outcomeUnknown = false;
  let createRequestStarted = false;
  try {
    args = await applyServerSelectionFromArgs(args);
    if (signal?.aborted) throw new ApiTokenCommandError('cancelled');
    const command = args[0];
    if (!command || args.includes('--help') || command === 'help') { console.log(USAGE); return; }
    if (!['create', 'list', 'revoke', 'revoke-all'].includes(command)) throw new ApiTokenCommandError('invalid_arguments', USAGE);
    assertCommandArguments(args, {
      usage: USAGE, startIndex: 1,
      booleanFlags: command === 'create'
        ? ['--json', '--encryption', '--authorize-unattended-team-access', '--yes']
        : command === 'list'
          ? ['--json']
          : ['--json', '--yes'],
      valueFlags: command === 'create' ? ['--label', '--expires-at'] : [],
      maxPositionals: command === 'revoke' ? 1 : 0,
    });
    const credentials = await readStoredCredentials();
    if (!credentials) throw new ApiTokenCommandError('not_authenticated', 'Run happier auth login first.');
    if (!hasStoredSessionCredentialProvenance(credentials)
      || credentials.token.startsWith('hapc_') || parseAccountApiTokenBearerV1(credentials.token)) {
      throw new ApiTokenCommandError('present_user_required', 'Use the selected Home’s stored interactive login to manage API tokens.');
    }
    if (command === 'create') {
      const prompt = args.includes('--encryption')
        ? 'Create a new API token with access to encrypted Account content on the selected Home?'
        : 'Create an API token for the selected Home?';
      await confirmDangerousApiTokenAction(prompt, args);
    } else if (command === 'revoke') {
      await confirmDangerousApiTokenAction('Revoke this API token on the selected Home?', args);
    } else if (command === 'revoke-all') {
      await confirmDangerousApiTokenAction('Revoke every API token on the selected Home?', args);
    }
    if (signal?.aborted) throw new ApiTokenCommandError('cancelled');
    const serverId = configuration.activeServerId;
    const serverUrl = resolveServerHttpBaseUrl();
    const executor = createCliActionExecutorFromCredentials({
      credentials,
      serverId,
      serverApiUrl: serverUrl,
      onAccountServerRequestIssued: () => { createRequestStarted = true; },
    });
    const context = {
      surface: 'cli' as const,
      actionCaller: { kind: 'host' as const },
      serverId,
      ...(command === 'create'
        ? { presentUserConfirmation: { actionId: 'account.apiTokens.create' as const } }
        : command === 'revoke'
          ? { presentUserConfirmation: { actionId: 'account.apiTokens.revoke' as const } }
          : command === 'revoke-all'
            ? { presentUserConfirmation: { actionId: 'account.apiTokens.revokeAll' as const } }
            : {}),
      ...(signal ? { signal } : {}),
    };
    let data: unknown;
    let openedListedTokens: readonly OpenedAccountApiTokenSummaryV1[] | null = null;
    if (command === 'create') {
      const tokenId = randomUUID();
      const expiresAt = readFlagValue(args, '--expires-at');
      const requestedLabel = AccountApiTokenLabelV1Schema.safeParse(readFlagValue(args, '--label'));
      if (!requestedLabel.success) throw new ApiTokenCommandError('invalid_arguments', USAGE);
      if (args.includes('--encryption') && !credentials.encryption) {
        throw new ApiTokenCommandError('api_token_encryption_not_ready');
      }
      const author = await runWithServerHttpBaseUrl(serverUrl, async () => {
        const [profile, currentness] = await Promise.all([
          fetchAccountProfile({ token: credentials.token, projection: 'self', signal }),
          readApiTokenAuthorMode(credentials, serverUrl, signal),
        ]);
        const label = await prepareCliPrivateLabel({
          endpoint: serverUrl,
          token: credentials.token,
          accountId: profile.id,
          accountMode: currentness.mode,
          recipientCensusPath: ACCOUNT_PRIVATE_LABEL_RECIPIENT_CENSUS_PATH,
          binding: { entity: 'account_api_token', field: 'label', id: tokenId },
          value: requestedLabel.data,
          ...(signal ? { signal } : {}),
        });
        return { accountId: profile.id, currentness, label };
      }).catch((error: unknown) => {
        if (error instanceof CliPrivateLabelError) throw new ApiTokenCommandError('private_label_unavailable');
        throw error;
      });
      if (author.label.content.t === 'encrypted' && !args.includes('--encryption')) {
        const accountKey = accountContentPrivateKey(credentials);
        try {
          if (!accountKey) throw new ApiTokenCommandError('private_label_unavailable');
        } finally {
          accountKey?.fill(0);
        }
      }
      const parsed = AccountApiTokensCreateActionInputV1Schema.safeParse({
        tokenId,
        label: author.label,
        ...(expiresAt ? { expiresAt } : {}),
        ...(args.includes('--authorize-unattended-team-access') ? { authorizeUnattendedTeamAccess: true } : {}),
      });
      if (!parsed.success) throw new ApiTokenCommandError('invalid_arguments', USAGE);
      requestedTokenId = tokenId;
      const prepared = args.includes('--encryption')
        ? await runWithServerHttpBaseUrl(
            serverUrl,
            () => prepareEncryption(credentials, serverUrl, author.accountId, tokenId, author.currentness, signal),
          )
        : null;
      try {
        if (signal?.aborted) throw new ApiTokenCommandError('cancelled');
        const result = prepared?.encryptionAccess.v === 2
          ? await createAccountServerActionDeps({
            token: credentials.token,
            serverId,
            serverHttpBaseUrl: serverUrl,
            onRequestIssued: () => { createRequestStarted = true; },
          }).reissueDirectAccountApiToken({
            ...parsed.data,
            label: author.label,
            encryption: { access: prepared.encryptionAccess },
          }, signal)
          : await executor.execute('account.apiTokens.create', {
            ...parsed.data,
            ...(prepared ? { encryption: { access: prepared.encryptionAccess } } : {}),
          }, context);
        const created = AccountApiTokensCreateActionOutputV1Schema.parse('ok' in result ? unwrap(result) : result);
        if (
          created.apiToken.tokenId !== tokenId
          || parseAccountApiTokenBearerV1(created.token)?.tokenId !== tokenId
        ) {
          throw new ApiTokenCommandError('api_token_response_mismatch');
        }
        const openedCreated = {
          ...created,
          apiToken: openTokenLabels([created.apiToken], credentials, author.currentness.mode, prepared?.recoveredAccountKey)[0]!,
        };
        if (prepared) {
          data = { ...openedCreated, token: formatAccountApiTokenCredentialV1({
            bearer: created.token, wrappingSecret: encodeBase64(prepared.wrappingSecret, 'base64url'),
            serverIdentityId: prepared.context.serverIdentityId, accountId: prepared.context.accountId,
            contentPublicKey: prepared.context.contentPublicKey,
            ...(prepared.accountXWingPublicKey ? { accountXWingPublicKey: prepared.accountXWingPublicKey } : {}),
          }) };
        } else data = openedCreated;
        signal?.throwIfAborted();
      } catch (error) {
        // Known Action settlements are pre-effect or otherwise explicit. Only
        // canonical transport uncertainty or a mismatched post-effect success
        // acknowledgement makes creation unknowable to this process.
        outcomeUnknown = createRequestStarted && (!(error instanceof ApiTokenCommandError)
          || error.code === 'outcome_unknown'
          || error.code === 'api_token_response_mismatch');
        throw error;
      } finally {
        prepared?.wrappingSecret.fill(0);
        prepared?.recoveredAccountKey?.fill(0);
      }
    } else if (command === 'list') {
      const [listed, currentness] = await Promise.all([
        executor.execute('account.apiTokens.list', {}, context)
          .then((result) => AccountApiTokensListActionOutputV1Schema.parse(unwrap(result))),
        runWithServerHttpBaseUrl(serverUrl, () => readApiTokenAuthorMode(credentials, serverUrl, signal)),
      ]);
      openedListedTokens = openTokenLabels(listed.tokens, credentials, currentness.mode);
      data = { ...listed, tokens: openedListedTokens };
    } else if (command === 'revoke') {
      const input = AccountApiTokensRevokeActionInputV1Schema.safeParse({ tokenId: readCommandPositionals(args, { startIndex: 1 })[0] });
      if (!input.success) throw new ApiTokenCommandError('invalid_arguments', USAGE);
      data = unwrap(await executor.execute('account.apiTokens.revoke', input.data, context));
    } else data = unwrap(await executor.execute('account.apiTokens.revokeAll', {}, context));
    if (wantsJson(args)) await printJsonEnvelope({ ok: true, kind, data });
    else if (command === 'list') printTokenList(openedListedTokens ?? []);
    else await writeJsonStdout(data, { pretty: true });
  } catch (error) {
    const code = outcomeUnknown ? 'api_token_creation_outcome_unknown' : error instanceof ApiTokenCommandError ? error.code : isAuthenticationError(error) ? 'not_authenticated' : 'api_token_operation_failed';
    const recoveryTokenId = requestedTokenId && (outcomeUnknown || code === 'api_token_response_mismatch')
      ? requestedTokenId
      : undefined;
    const message = outcomeUnknown ? requestedTokenId
      ? 'Creation may have committed. List tokens and revoke the requested token before deliberately creating a replacement.'
      : 'Creation may have committed. The one-time secret cannot be recovered. Review the token list before deliberately creating a replacement.'
      : error instanceof ApiTokenCommandError ? error.message : 'The API-token operation failed.';
    const failure = { code, message, ...(recoveryTokenId ? { tokenId: recoveryTokenId } : {}) };
    if (wantsJson(args)) await printJsonEnvelope({ ok: false, kind, error: failure });
    else { console.error(`${message}${recoveryTokenId ? ` Requested token: ${recoveryTokenId}` : ''}`); process.exitCode = 1; }
  }
}
