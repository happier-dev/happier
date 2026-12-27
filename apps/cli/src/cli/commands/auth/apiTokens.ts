import { USAGE } from './apiTokensHelp';
import type { ActionExecuteResult, ActionExecutorDeps, AccountApiTokenSummaryV1 } from '@happier-dev/protocol';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import type { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import type { StoredCredentials } from '@/persistence';
import type { ResourceDataKeyHistory } from '@/api/encryption/resourceDataKey';
import { printJsonEnvelope, wantsJson, writeJsonStdout } from '@/cli/output/jsonEnvelope';

class ApiTokenCommandError extends Error {
  constructor(
    readonly code: string,
    message?: string,
    readonly reason?: AccountRecipientKeyUnavailableError['reason'],
  ) {
    const messages: Readonly<Record<string, string>> = {
      unsupported: 'This Home does not support this operation. Update it or create an ordinary API token.',
      api_token_encryption_not_ready: 'Recover the selected Home’s current Account encryption material before creating an encryption-capable token.',
      api_token_encryption_stale: 'The local encryption material is stale. Recover the selected Home’s current Account material first.',
      api_token_id_conflict: 'The generated token ID already exists. Retry creation to generate a new ID.',
      credential_authentication_evidence_limit: 'This credential has too many authentication facts to copy safely. Re-authenticate with only the required method, then create the token again.',
      credential_authentication_evidence_unavailable: 'This signed-in credential has no current authentication evidence to authorize for unattended Team access. Re-authenticate with the required method, then create the token again.',
      not_authenticated: 'Run happier auth login for the selected Home first.',
      present_user_required: 'Use a present-user Account sign-in for the selected Home to manage API tokens.',
      api_token_operation_failed: 'The API-token operation failed. Open API tokens in Account settings for the selected Home to review the token list before trying again.',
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

async function unwrap(result: ActionExecuteResult): Promise<unknown> {
  if (!result.ok) {
    const { AccountApiTokensServerErrorV1Schema } = await import('@happier-dev/protocol/auth/accountApiTokens');
    const known = AccountApiTokensServerErrorV1Schema.shape.error.safeParse(result.errorCode);
    // Never propagate arbitrary Action/transport error text into auth DEBUG output.
    const code = known.success ? known.data : [
      'unsupported', 'unsupported_action', 'not_authenticated', 'action_disabled',
      'invalid_arguments', 'invalid_parameters', 'present_user_required',
      'approval_rejected', 'approval_canceled', 'cancelled', 'rate_limited',
      'approval_origin_unavailable', 'approval_context_unavailable', 'approval_stale',
      'server_target_mismatch', 'server_unreachable', 'outcome_unknown',
    ].includes(result.errorCode ?? '')
      ? result.errorCode! : 'api_token_operation_failed';
    throw new ApiTokenCommandError(code, code === 'approval_origin_unavailable' ? result.error : undefined);
  }
  return result.result;
}

type OpenedAccountApiTokenSummaryV1 = Omit<AccountApiTokenSummaryV1, 'label'> & Readonly<{
  label: string | null;
}>;

async function accountContentPrivateKey(credentials: StoredCredentials): Promise<Uint8Array | null> {
  const { deriveCliPrivateLabelAccountKey } = await import('@/api/privateLabels');
  return deriveCliPrivateLabelAccountKey(credentials.encryption);
}

async function openTokenLabel(
  token: AccountApiTokenSummaryV1,
  credentials: StoredCredentials,
  accountContentEncryptionMode: AccountEncryptionCurrentnessResponse['mode'],
  options?: Readonly<{ recoveredAccountKey?: Uint8Array; history?: ResourceDataKeyHistory }>,
): Promise<string | null> {
  const { openCliPrivateLabelForAccount } = await import('@/api/privateLabels');
  return openCliPrivateLabelForAccount({
    binding: { entity: 'account_api_token', field: 'label', id: token.tokenId },
    label: token.label,
    readPolicy: { kind: 'account-owned', contentEncryptionMode: accountContentEncryptionMode },
    encryption: credentials.encryption,
    ...(options?.recoveredAccountKey ? { accountKey: options.recoveredAccountKey } : {}),
    ...(options?.history ? { history: options.history } : {}),
  });
}

function formatTokenAccess(
  token: OpenedAccountApiTokenSummaryV1,
  isApiTokenGrantRestrictedV1: (grant: OpenedAccountApiTokenSummaryV1['grant']) => boolean,
): string {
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

async function printTokenList(tokens: readonly OpenedAccountApiTokenSummaryV1[]): Promise<void> {
  const { isApiTokenGrantRestrictedV1 } = await import('@happier-dev/protocol/auth/apiTokenGrant');
  const rows = [
    ['Label', 'Token', 'Access', 'Expires'],
    ...tokens.map((token) => [token.label?.replace(/\s+/gu, ' ') ?? 'Label unavailable', token.tokenId,
      formatTokenAccess(token, isApiTokenGrantRestrictedV1), token.expiresAt ?? 'Never']),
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
  const [
    { AccountPqEnrollmentMutationResponseV1Schema, verifyAccountPqEnrollmentV1 },
    { computeAccountEncryptionMigrateKeyFingerprintV1 },
    { decodeBase64 },
    { default: axios },
    { createAuthenticationHttpStatusError },
  ] = await Promise.all([
    import('@happier-dev/protocol/crypto/accountPqEnrollment'),
    import('@happier-dev/protocol/account/encryptionKeyFingerprintV1'),
    import('@happier-dev/protocol/crypto/base64'),
    import('@/api/client/credentialAxios'),
    import('@/api/client/httpStatusError'),
  ]);
  const { status, data } = await axios.patch<unknown>(serverUrl.replace(/\/$/u, '') + '/v1/account/encryption',
    { operation: 'prepare_pq_enrollment' }, {
      headers: { Authorization: `Bearer ${credentials.token}` },
      validateStatus: (status) => (status >= 200 && status < 300) || status === 403,
      ...(signal ? { signal } : {}),
    });
  if (status === 403) {
    const refusal = createAuthenticationHttpStatusError(status, 'Account encryption preparation requires sign-in', data);
    if (refusal.code === 'present_user_required') throw new ApiTokenCommandError(refusal.code);
    throw refusal;
  }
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
  const [
    { randomBytes },
    { default: tweetnacl },
    { computeAccountEncryptionMigrateKeyFingerprintV1 },
    { resolveAccountContentSecretKey },
    { issuesApiTokenContentRoot, openApiTokenEncryptionAccessV1, wrapApiTokenEncryptionAccessV1 },
    { deriveAccountContentRootV2 },
    { decodeBase64, encodeBase64 },
    { fetchServerFeaturesSnapshot },
  ] = await Promise.all([
    import('node:crypto'),
    import('tweetnacl'),
    import('@happier-dev/protocol/account/encryptionKeyFingerprintV1'),
    import('@happier-dev/protocol/crypto/accountScopedCipher'),
    import('@happier-dev/protocol/crypto/apiTokenEncryptionAccess'),
    import('@happier-dev/protocol/crypto/keyDerivation'),
    import('@happier-dev/protocol/crypto/base64'),
    import('@/features/serverFeaturesClient'),
  ]);
  const material = credentials.encryption;
  if (!material || currentness.mode !== 'e2ee' || !currentness.contentKeyFingerprint
    || (material.type === 'legacy' ? material.secret : material.type === 'dataKey' ? material.machineKey : material.contentRoot).length !== 32) {
    throw new ApiTokenCommandError('api_token_encryption_not_ready');
  }
  const features = await fetchServerFeaturesSnapshot({ serverUrl, signal });
  const serverIdentityId = features.status === 'ready' ? features.features.capabilities.serverIdentity.serverIdentityId : null;
  if (!serverIdentityId) throw new ApiTokenCommandError('unsupported');
  const writeV2 = issuesApiTokenContentRoot({ currentness });
  const locator = material.type === 'dataKey' ? undefined : material.recoveryLocator;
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
      const [{ readCliAccountRecoveryContentHistory }, { default: axios }] = await Promise.all([
        import('@/auth/readCliAccountRecoveryContentHistory'),
        import('@/api/client/credentialAxios'),
      ]);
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
      if (material.type === 'rotatedContent') throw new ApiTokenCommandError('api_token_encryption_not_ready');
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
  const [{ fetchAccountEncryptionCurrentness }, { CliAccountModeDowngradeUnverifiedError }] = await Promise.all([
    import('@/api/client/connectedServiceCredentialApi'),
    import('@/api/client/accountModeAdmission'),
  ]);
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
    if (signal?.aborted) throw new ApiTokenCommandError('cancelled');
    if (args.length === 0 || args[0] === 'help' || args.includes('--help')) {
      console.log(USAGE);
      return;
    }
    const { applyServerSelectionFromArgs } = await import('@/server/serverSelection');
    args = await applyServerSelectionFromArgs(args);
    if (signal?.aborted) throw new ApiTokenCommandError('cancelled');
    const command = args[0];
    if (!command || args.includes('--help') || command === 'help') { console.log(USAGE); return; }
    if (!['create', 'list', 'revoke', 'revoke-all'].includes(command)) throw new ApiTokenCommandError('invalid_arguments', USAGE);
    const [
      { assertCommandArguments, readCommandPositionals, readFlagValue },
      { hasStoredSessionCredentialProvenance, readStoredCredentials },
      {
        AccountApiTokenLabelV1Schema,
        AccountApiTokensCreateActionInputV1Schema,
        AccountApiTokensCreateActionOutputV1Schema,
        AccountApiTokensListActionOutputV1Schema,
        AccountApiTokensRevokeActionInputV1Schema,
        formatAccountApiTokenCredentialV1,
        parseAccountApiTokenBearerV1,
      },
    ] = await Promise.all([
      import('@/cli/commands/shared/argvFlags'),
      import('@/persistence'),
      import('@happier-dev/protocol/auth/accountApiTokens'),
    ]);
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
    const stored = await readStoredCredentials();
    if (!stored) throw new ApiTokenCommandError('not_authenticated', 'Run happier auth login first.');
    if (!hasStoredSessionCredentialProvenance(stored)
      || stored.token.startsWith('hapc_') || parseAccountApiTokenBearerV1(stored.token)) {
      throw new ApiTokenCommandError('present_user_required', 'Use the selected Home’s stored interactive login to manage API tokens.');
    }
    if (command === 'revoke-all') {
      await confirmDangerousApiTokenAction('Revoke every API token on the selected Home?', args);
    }
    if (signal?.aborted) throw new ApiTokenCommandError('cancelled');
    const [
      { configuration },
      { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl },
      { createCliActionExecutorFromCredentials },
      { ACCOUNT_API_TOKENS_CREATE_ACTION_ID_V1 },
      { renewCredentialForActionInvocation },
    ] = await Promise.all([
      import('@/configuration'),
      import('@/api/client/serverHttpBaseUrl'),
      import('@/session/actions/createCliActionExecutorFromCredentials'),
      import('@happier-dev/protocol/actions/actionIds'),
      import('@/auth/refreshStoredCredentials'),
    ]);
    const serverId = configuration.activeServerId;
    const serverUrl = resolveServerHttpBaseUrl();
    const credentials = await renewCredentialForActionInvocation(serverId, stored, { serverHttpBaseUrl: serverUrl, signal });
    const approvalActionId = command === 'create' ? ACCOUNT_API_TOKENS_CREATE_ACTION_ID_V1
      : command === 'revoke' ? 'account.apiTokens.revoke' : null;
    const liveApproval = approvalActionId ? {
      actionId: approvalActionId, surface: 'cli', signal: signal ?? new AbortController().signal,
    } satisfies NonNullable<ActionExecutorDeps['hostActionApprovalLifetime']> : null;
    const requestSignal = liveApproval?.signal ?? signal;
    const executor = createCliActionExecutorFromCredentials({
      credentials,
      serverId,
      serverApiUrl: serverUrl,
      onAccountServerRequestIssued: () => { createRequestStarted = true; },
      ...(liveApproval ? {
        // The original command keeps the Account effect and its result while the Inbox settles the Ask.
        pluginActionExecutionOwner: 'current_process' as const,
        hostActionApprovalLifetime: liveApproval,
        onApprovalRequested: (await import('@/cli/actions/createCliActionApprovalPresenter')).createCliActionApprovalPresenter({
          actionId: liveApproval.actionId, json: wantsJson(args), envelopeKind: kind, appOnly: true,
        }),
      } : {}),
    });
    const context = {
      surface: 'cli' as const,
      actionCaller: { kind: 'host' as const },
      serverId,
      ...(command === 'revoke-all' ? { presentUserConfirmation: { actionId: 'account.apiTokens.revokeAll' as const } } : {}),
      ...(requestSignal ? { signal: requestSignal } : {}),
    };
    let data: unknown;
    let openedListedTokens: readonly OpenedAccountApiTokenSummaryV1[] | null = null;
    if (command === 'create') {
      const [
        { randomUUID },
        { fetchAccountProfile },
        { CliPrivateLabelError, prepareCliPrivateLabel },
        { AccountRecipientKeyUnavailableError },
        { PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH },
      ] = await Promise.all([
        import('node:crypto'),
        import('@/api/accountProfile'),
        import('@/api/privateLabels'),
        import('@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1'),
        import('@happier-dev/protocol/crypto/privateLabelRecipientCensusV1'),
      ]);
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
          readXWingPublicKey: async () => {
            const { readOwnAccountXWingPublicKey } = await import('@/api/encryption/resourceDataKey');
            return readOwnAccountXWingPublicKey(credentials);
          },
          accountMode: currentness.mode,
          recipientCensusPath: currentness.mode === 'e2ee' ? PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH : PRIVATE_LABEL_RECIPIENT_CENSUS_PATH,
          binding: { entity: 'account_api_token', field: 'label', id: tokenId },
          value: requestedLabel.data,
          ...(signal ? { signal } : {}),
        });
        return { accountId: profile.id, currentness, label };
      }).catch(async (error: unknown) => {
        if (error instanceof CliPrivateLabelError) throw new ApiTokenCommandError('private_label_unavailable');
        if (error instanceof AccountRecipientKeyUnavailableError) {
          const { resolveActionFailureMessage } = await import('../session/shared/projectCliActionFailure');
          const message = resolveActionFailureMessage(undefined, undefined, error.code, { reason: error.reason });
          throw new ApiTokenCommandError(error.code, message ?? `${error.code}: ${error.reason}`, error.reason);
        }
        throw error;
      });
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
        const result = await executor.execute(ACCOUNT_API_TOKENS_CREATE_ACTION_ID_V1, {
          ...parsed.data,
          ...(prepared ? { encryption: { access: prepared.encryptionAccess } } : {}),
        }, context);
        const created = AccountApiTokensCreateActionOutputV1Schema.parse(await unwrap(result));
        if (
          created.apiToken.tokenId !== tokenId
          || parseAccountApiTokenBearerV1(created.token)?.tokenId !== tokenId
        ) {
          throw new ApiTokenCommandError('api_token_response_mismatch');
        }
        const label = await openTokenLabel(created.apiToken, credentials, author.currentness.mode, {
          recoveredAccountKey: prepared?.recoveredAccountKey,
        });
        if (!label) throw new ApiTokenCommandError('private_label_unavailable');
        const openedCreated = { ...created, apiToken: { ...created.apiToken, label } };
        if (prepared) {
          const { encodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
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
          .then(async (result) => AccountApiTokensListActionOutputV1Schema.parse(await unwrap(result))),
        runWithServerHttpBaseUrl(serverUrl, () => readApiTokenAuthorMode(credentials, serverUrl, signal)),
      ]);
      const { withCliReadRecoveryHistory } = await import('@/api/client/accountKvJsonTransport');
      openedListedTokens = await withCliReadRecoveryHistory({
        credentials, serverBaseUrl: serverUrl, admittedCurrentness: currentness, allowUnavailableHistory: true, signal,
      }, history => Promise.all(listed.tokens.map(async (token) => ({
        ...token,
        label: await openTokenLabel(token, credentials, currentness.mode, { history }),
      }))));
      data = { ...listed, tokens: openedListedTokens };
    } else if (command === 'revoke') {
      const input = AccountApiTokensRevokeActionInputV1Schema.safeParse({ tokenId: readCommandPositionals(args, { startIndex: 1 })[0] });
      if (!input.success) throw new ApiTokenCommandError('invalid_arguments', USAGE);
      data = await unwrap(await executor.execute('account.apiTokens.revoke', input.data, context));
    } else data = await unwrap(await executor.execute('account.apiTokens.revokeAll', {}, context));
    if (wantsJson(args)) await printJsonEnvelope({ ok: true, kind, data });
    else if (command === 'list') await printTokenList(openedListedTokens ?? []);
    else await writeJsonStdout(data, { pretty: true });
  } catch (error) {
    const { CliReloginRequiredError } = await import('@/persistence');
    const commandError = error instanceof ApiTokenCommandError || error instanceof CliReloginRequiredError ? error : null;
    const isAuthErr = !commandError
      && (await import('@/api/client/httpStatusError')).isAuthenticationError(error);
    const code = outcomeUnknown ? 'api_token_creation_outcome_unknown'
      : commandError?.code ?? (isAuthErr ? 'not_authenticated' : 'api_token_operation_failed');
    const recoveryTokenId = requestedTokenId && (outcomeUnknown || code === 'api_token_response_mismatch')
      ? requestedTokenId
      : undefined;
    const message = outcomeUnknown ? requestedTokenId
      ? 'Creation may have committed. List tokens and revoke the requested token before deliberately creating a replacement.'
      : 'Creation may have committed. The one-time secret cannot be recovered. Review the token list before deliberately creating a replacement.'
      : (commandError ?? new ApiTokenCommandError(code)).message;
    const reason = error instanceof ApiTokenCommandError ? error.reason : undefined;
    const failure = { code, message, ...(reason ? { reason } : {}), ...(recoveryTokenId ? { tokenId: recoveryTokenId } : {}) };
    if (wantsJson(args)) await printJsonEnvelope({ ok: false, kind, error: failure });
    else { console.error(`${message}${recoveryTokenId ? ` Requested token: ${recoveryTokenId}` : ''}`); process.exitCode = 1; }
  }
}
