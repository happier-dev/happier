import { describe, expect, it } from 'vitest';
import { DEPLOYMENT_MACHINE_REINSTALL_ACTION_IDS_V1, DEPLOYMENT_TARGET_LINK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { MACHINE_REMOVE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';
import { SESSION_ROLE_SET_ACTION_ID_V1 } from '@happier-dev/protocol/prompts/roles/roleActionIdsV1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ExternalActionHttpErrorSchema, projectExternalActionHttpError, projectExternalActionHttpFailureV1 } from '@happier-dev/protocol/actions/externalActionHttpError';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/invokeActionIdV1';
import { RESTRICTED_MACHINE_MESSAGE } from '@happier-dev/protocol/sessions/creation/requesterCustodyAccessV1';
import { readRestrictedRequesterAccountRefusalV1, refuseActionOnSessionWithoutRequesterSignInV1, SESSION_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { clientActionUnavailable } from '@happier-dev/protocol/actions/clientDispatchV1';
import { formatCliActionFailureText, normalizeActionExecuteResult, normalizeCliActionThrownError, projectCliActionFailure } from './normalizeActionExecuteResult';
import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { AccountSettingsContentInvalidError } from '@/settings/accountSettings/accountSettingsRefreshError';
import { LOCAL_SERVICES_PRESENTATION } from '@/cli/actions/localServicesPresentation';
import { HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1 } from '@happier-dev/protocol/home/governance/accounts';
import { HomeMtlsMappingReviewV1Schema } from '@happier-dev/protocol/home/governance/settings';
import { DEPLOYMENT_VERSION_ORIGIN_UNVERIFIED_REASON_V1 } from '@happier-dev/protocol/deployments/deploymentVersionRefusalsV1';

it('prints the automatic rollback refusal beside the original migration failure', () => {
  const errorCode = 'deployment_migration_failed';
  const rollbackFailureCode = 'action_forbidden';
  const failure = normalizeActionExecuteResult({ ok: false, errorCode, error: errorCode, details: {
    serverId: 'home', environmentId: 'environment', targetLinkId: 'target', deploymentId: 'deployment',
    failure: { code: errorCode, phase: 'activate' }, rollbackFailureCode,
  } });
  if (failure.ok) throw new Error('Expected a failed deployment');
  expect(projectCliActionFailure(failure)).toMatchObject({ code: errorCode, details: { rollbackFailureCode } });
  const text = formatCliActionFailureText(undefined, failure);
  expect(text).toContain(errorCode);
  expect(text).toContain(rollbackFailureCode);
});

it('carries the API token refusal from the Home to the terminal', () => {
  const refusal = {
    ok: false as const,
    errorCode: 'present_user_required',
    error: 'This API token can’t complete this request, so use the signed-in Happier app.',
  };
  const result = normalizeActionExecuteResult(refusal);
  expect(result).toMatchObject({
    ok: false,
    errorCode: 'present_user_required',
    errorMessage: refusal.error,
  });
});

it('renders the unchecked deployment address recovery for a terminal and an agent Action result', () => {
  const refusal = { ok: false as const, errorCode: 'deployment_access_denied', error: 'deployment_access_denied',
    details: { reason: DEPLOYMENT_VERSION_ORIGIN_UNVERIFIED_REASON_V1 } };
  const failure = normalizeActionExecuteResult(refusal);
  const sentence = "This address isn't checked yet. Only an address that everybody can open by https can be checked. Add it under Domains of this Environment and check it there.";
  expect(failure).toMatchObject({ ok: false, errorMessage: sentence });
  if (failure.ok) throw new Error('Expected a refusal');
  expect(formatCliActionFailureText(undefined, failure)).toContain(sentence);
  expect(projectCliActionFailure(failure)).toMatchObject({ code: 'deployment_access_denied', message: sentence,
    details: refusal.details });
});

it('renders a reviewed Duplicate’s exact database recovery and provider page', () => {
  const contribution = { pluginId: 'example.copy-data', localId: 'postgres' };
  const errorCode = 'action_forbidden';
  const details = {
    kind: 'partial', phase: 'target', errorCode, environmentId: 'copy', revision: 1, savedSecrets: [],
    remedy: 'Billing sandbox was created and is not connected. Run the provided Link action to connect it to the copy.',
    continuation: { actionId: DEPLOYMENT_TARGET_LINK_ACTION_ID_V1, input: {
      serverId: 'home', environmentId: 'copy', expectedRevision: 1, requestKey: 'link-billing', title: 'Billing sandbox',
      targetId: 'postgres', targetKind: 'database', role: 'data', machines: [],
      source: { kind: 'plugin', contribution },
      provider: { credentialPrincipal: { kind: 'account', accountId: 'alice',
        purpose: { consumer: contribution, purpose: 'manage' },
        target: { kind: 'account', account: { service: { pluginId: 'example.copy-data', localId: 'account' }, accountId: 'personal' } } },
        providerIdentity: { providerAccountId: 'account', providerResourceId: 'database-id', providerEnvironment: 'primary' },
        providerEnvironment: { kind: 'native', selection: { branchId: 'primary' } },
        data: { engine: 'postgres', providerConsole: { label: 'Open provider', url: 'https://provider.test/billing' } } },
    } },
  };
  const failure = normalizeActionExecuteResult({ ok: false, errorCode, error: errorCode, details });
  expect(failure).toMatchObject({ ok: false, details });
  if (failure.ok) throw new Error('Expected partial failure');
  const rendered = formatCliActionFailureText(undefined, failure);
  expect(rendered).toContain('Billing sandbox was created and is not connected.');
  expect(rendered).toContain(DEPLOYMENT_TARGET_LINK_ACTION_ID_V1);
  expect(rendered).toContain('https://provider.test/billing');
});

it('says in words that the person turned an Action off', () => {
  const details = { reason: 'disabled_by_settings', surface: 'cli' };
  const off = normalizeActionExecuteResult({ ok: false, errorCode: 'action_disabled', error: 'action_disabled', details,
    failureCause: { phase: 'action.policy', errorClass: 'Error', errorCode: 'action_disabled', httpStatus: null, nativeErrorReason: details.reason } });
  expect(off).toMatchObject({ ok: false, errorCode: 'action_disabled', errorMessage: expect.stringContaining('Settings → Actions') });
  // Another reason keeps its own words.
  expect(normalizeActionExecuteResult({ ok: false, errorCode: 'action_disabled', error: 'Disabled by policy' }))
    .toMatchObject({ errorMessage: 'Disabled by policy' });
});

it('tells a terminal on an unregistered computer to register it when the Account limits its computers', () => {
  const refusal = { ok: false as const, errorCode: 'machine_reach_denied', error: 'machine_reach_denied',
    details: { rule: { kind: 'machines' as const, machineIds: [] } } };
  expect(normalizeActionExecuteResult({ ...refusal, details: { ...refusal.details, unregisteredComputer: true } }))
    .toMatchObject({ ok: false, errorCode: 'machine_reach_denied', errorMessage: expect.stringContaining('happier daemon start') });
  // A registered computer under a limit gets no such advice.
  expect(normalizeActionExecuteResult(refusal)).not.toMatchObject({ errorMessage: expect.stringContaining('happier daemon start') });
});

it.each([
  ['session.pending.retry', /happier session pending send-now.*happier session pending requeue/],
  ['session.pending.edit', /^Open .*Happier/],
  ['session.pending.sendNow', /^Open .*Happier/],
  ['session.draft.delete', /^Open .*Happier/],
] as const)(
  'gives a recovery path when %s has no open app to answer it', (actionId, recovery) => {
    const refusal = clientActionUnavailable(actionId);
    if (refusal.ok) throw new Error('expected a refusal');
    const failure = normalizeActionExecuteResult(refusal);
    if (failure.ok) throw new Error('expected a refusal');
    const text = formatCliActionFailureText(undefined, failure, { actionId });
    expect(text).toMatch(recovery);
    expect(text).not.toMatch(/noClient|client_not_connected/);
    expect(projectCliActionFailure(failure)).toMatchObject({ code: failure.errorCode, details: { reason: 'client_unavailable' } });
  });

it('names the refused Crew row Preset and suggests choosing another setup', () => {
  const failure = { errorCode: 'target_unavailable', errorMessage: 'target_unavailable',
    details: { code: 'target_unavailable', reason: 'profile_unavailable', presetId: 'preset', presetName: 'Release checks' } };
  const rendered = formatCliActionFailureText(undefined, failure);
  expect(rendered).toContain('Release checks');
  expect(rendered).toContain('Choose another setup');
  expect(projectCliActionFailure(failure)).toMatchObject({ code: failure.errorCode, details: failure.details });
});

it('tells someone choosing a Role in a running Session how to use a later Role', () => {
  const errorCode = 'role_target_unavailable';
  const options = { actionId: SESSION_ROLE_SET_ACTION_ID_V1 };
  const failure = normalizeActionExecuteResult({ ok: false, errorCode, error: errorCode }, options);
  if (failure.ok) throw new Error('Expected a refusal');
  expect(projectCliActionFailure(failure, undefined, options)).toMatchObject({
    code: errorCode,
    message: expect.stringMatching(/saved.*after.*start a new Session/i),
  });
});

it.each([
  ['role_runs_as_mismatch', undefined, /runs as a Session/],
  ['workspace_unavailable', { reviewStart: true }, /Git repository/],
] as const)('says why %s stopped a Run instead of naming the code', (errorCode, options, text) => {
  const failure = normalizeActionExecuteResult({ ok: false, errorCode, error: errorCode });
  if (failure.ok) throw new Error('Expected a refusal');
  expect(projectCliActionFailure(failure, undefined, options)).toMatchObject({ code: errorCode, message: expect.stringMatching(text) });
});

it('guides only unfinished recipient enrollment to the existing recovery sign-in', () => {
  const project = (reason: 'encryption_setup_required' | 'encryption_inconsistent') =>
    projectCliActionFailure(normalizeCliActionThrownError(new AccountRecipientKeyUnavailableError(reason)).failure);
  expect(project('encryption_setup_required')).toMatchObject({ code: 'recipient_key_unavailable',
    details: { reason: 'encryption_setup_required' }, message: expect.stringContaining('happier auth recovery-key login') });
  expect(project('encryption_setup_required').message).toContain('signed-in device');
  expect(project('encryption_inconsistent')).toMatchObject({ code: 'recipient_key_unavailable', details: { reason: 'encryption_inconsistent' } });
  expect(project('encryption_inconsistent').message).not.toContain('happier auth recovery-key login');
});

it('preserves the concurrent computer refusal and tells the requester what to do', () => {
  const errorCode = 'concurrent_computer_limit_reached';
  const failure = normalizeActionExecuteResult({ ok: false, errorCode, error: errorCode });
  if (failure.ok) throw new Error('Expected a refusal');
  expect(projectCliActionFailure(failure)).toMatchObject({
    code: errorCode,
    message: expect.stringMatching(/running at the same time.*Stop one/),
  });
  expect(formatCliActionFailureText(undefined, failure)).toMatch(/running at the same time.*Stop one/);
});

describe('CLI Action failure presentation', () => {
  it.each([
    ['managed_start_failed', 'This machine couldn’t start.'],
    ['controller_unavailable', 'The computer that manages this machine needs to be online.'],
  ])('heads the settled managed wake refusal %s with recovery copy', (nativeErrorReason, heading) => {
    const errorCode = 'target_unavailable';
    const failureCause = { phase: 'machines.managed.wake', errorClass: 'Error', errorCode, httpStatus: null, nativeErrorReason };
    const refusal = projectExternalActionHttpFailureV1(ExternalActionHttpErrorSchema.parse({
      error: 'invalid_request', code: errorCode, failureCause,
    }));
    const failure = normalizeActionExecuteResult(refusal);
    if (failure.ok) throw new Error('Expected the Home to refuse');

    expect(formatCliActionFailureText(undefined, failure).split('\n')[0]).toBe(heading);
    expect(projectCliActionFailure(failure)).toMatchObject({ code: errorCode, failureCause });
  });

  it('carries a missing Home sign-in address through the Action refusal with Reach recovery', () => {
    const code = 'home_sign_in_address_missing';
    const failure = normalizeActionExecuteResult({ ok: false, errorCode: code, error: code });
    if (failure.ok) throw new Error('Expected the Home to refuse');
    expect(projectCliActionFailure(failure)).toMatchObject({ code });
    expect(formatCliActionFailureText(undefined, failure)).toMatch(/administrator.*Administration > Reach/);
  });

  it('reports the Setup exit consistently for Start and Move', () => {
    const actionId = 'localServices.launcher.start';
    const reasonCode = 'project_setup_step_failed';
    const establishmentFailure = { cause: 'process_exited', exitCode: 3 };
    const start = LOCAL_SERVICES_PRESENTATION.classifyResult?.({
      protocolVersion: 1, machineId: 'machine', targetId: 'web', status: 'failed', reasonCode, establishmentFailure,
      snapshot: { v: 1, machineId: 'machine', updatedAt: 1, targets: [] },
    }, { actionId });
    if (!start) throw new Error('Expected a failed Start');
    const failures: Array<[Parameters<typeof normalizeActionExecuteResult>[0], string]> = [
      [{ ...start, ok: false, error: start.errorCode }, actionId],
      [{ ok: false, error: reasonCode, errorCode: reasonCode, details: { establishmentFailure } }, 'projects.service.relocate'],
    ];
    for (const [result, id] of failures) {
      const failure = normalizeActionExecuteResult(result);
      if (failure.ok) throw new Error('Expected a failed Action');
      expect(projectCliActionFailure(failure)).toMatchObject({ code: reasonCode, details: { establishmentFailure } });
      expect(formatCliActionFailureText(undefined, failure, { actionId: id })).toContain('Exit code 3');
    }
  });

  it('shows the affected People and the next review page of a blocked certificate rule', () => {
    const details = HomeMtlsMappingReviewV1Schema.parse({ error: 'home_mtls_mapping_review', confirmation: null,
      impact: { counts: { automatic: 0, needsAttention: 0, blocked: 2 }, nextCursor: 'next-page',
        items: [{ accountId: 'account-1', displayName: 'Ada\u001b[31m\nLovelace', status: 'blocked', reason: 'last_login' }] },
    });
    const message = formatCliActionFailureText(undefined, { errorCode: details.error, details });
    expect(message).toContain('2 blocked');
    expect(message).toContain('Ada Lovelace');
    expect(message).toContain('--mtls-mapping-cursor next-page');
    expect(message).not.toContain('--mtls-mapping-confirmation');
    const ready = { ...details, confirmation: 'a'.repeat(64), impact: { ...details.impact, nextCursor: null } };
    expect(formatCliActionFailureText(undefined, { errorCode: details.error, details: ready }))
      .toContain(`--mtls-mapping-confirmation ${'a'.repeat(64)}`);
  });

  it('shows one page of a full certificate review in the terminal and keeps every row in JSON', () => {
    const pageSize = HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1;
    const items = Array.from({ length: pageSize + 1 }, (_, index) => ({
      accountId: `person-${index + 1}`, displayName: `Person ${index + 1}`, status: 'automatic', reason: null,
    }));
    const details = HomeMtlsMappingReviewV1Schema.parse({
      error: 'home_mtls_mapping_review', confirmation: null,
      impact: { counts: { automatic: items.length, needsAttention: 0, blocked: 0 }, items, nextCursor: null },
    });
    const failure = normalizeActionExecuteResult({ ok: false, errorCode: details.error, error: details.error, details });
    if (failure.ok) throw new Error('Expected a review');

    expect(projectCliActionFailure(failure).details).toEqual(details);
    const text = formatCliActionFailureText(undefined, failure);
    expect(text.split('\n').filter(line => /^  Person \d+:/.test(line))).toHaveLength(pageSize);
    expect(text).toContain(`  Person ${pageSize}: moves along`);
    expect(text).not.toContain(`  Person ${pageSize + 1}:`);
    expect(text).toContain(`--mtls-mapping-cursor person-${pageSize}`);

    const lastPage = { ...details, impact: { ...details.impact, items: items.slice(pageSize) } };
    const lastPageText = formatCliActionFailureText(undefined, { errorCode: details.error, details: lastPage });
    expect(lastPageText).toContain(`  Person ${pageSize + 1}: moves along`);
    expect(lastPageText).not.toContain('--mtls-mapping-cursor');
  });

  it('says how to pass the key on when a member change would lock encrypted Team items', () => {
    const items = [{ artifactId: 'artifact-1', teamId: 'team', kind: null }];
    const failure = normalizeActionExecuteResult({ ok: false, errorCode: 'artifact_key_handoff_required', error: 'artifact_key_handoff_required',
      details: { error: 'artifact_key_handoff_required', details: { items } } });
    if (failure.ok) throw new Error('Expected the refusal');
    expect(formatCliActionFailureText(undefined, failure)).toMatch(/1 encrypted item\. .*another manager is in the Team[\s\S]*artifact-1/);
  });

  it('tells a token Send to a stopped Session on someone else’s computer how to continue', () => {
    const failure = normalizeActionExecuteResult(refuseActionOnSessionWithoutRequesterSignInV1());
    if (failure.ok) throw new Error('Expected the refusal');
    expect(formatCliActionFailureText(undefined, failure)).toContain(SESSION_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1);
  });

  it.each(['local', 'Home'] as const)('explains a Restricted Machine Action refusal from %s in the terminal', source => {
    const refusal = readRestrictedRequesterAccountRefusalV1({
      actionId: ACTION_INVOKE_ACTION_ID_V1, contributedActionId: 'example.plugin/actions/inspect',
      restrictedTarget: true, machineId: 'shared', target: { kind: 'machine', machineId: 'shared' },
    }, 'account_credentials');
    if (!refusal) throw new Error('Expected the custody refusal');
    const outcome = source === 'local' ? refusal : projectExternalActionHttpFailureV1(
      projectExternalActionHttpError(refusal.errorCode, undefined, undefined, undefined, undefined, undefined, refusal.failureCause).payload,
    );
    const failure = normalizeActionExecuteResult(outcome);
    if (failure.ok) throw new Error('Expected the terminal refusal');
    expect(formatCliActionFailureText(undefined, failure)).toContain(RESTRICTED_MACHINE_MESSAGE);
  });

  it('keeps the sentence of a refusal that says something else about that computer', () => {
    const failure = normalizeActionExecuteResult({ ...refuseActionOnSessionWithoutRequesterSignInV1(), error: 'Not available there. Nothing was sent.' });
    if (failure.ok) throw new Error('Expected the refusal');
    const text = formatCliActionFailureText(undefined, failure);
    expect(text).toContain('Not available there. Nothing was sent.');
    expect(text).not.toContain(SESSION_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1);
  });

  it('shows the typed seal refusal in human output without displaying unrecognized reason text', () => {
    const { failure } = normalizeCliActionThrownError(new AccountRecipientKeyUnavailableError('encryption_inconsistent'));
    expect(formatCliActionFailureText(undefined, failure)).toContain('encryption_inconsistent');

    const unrecognized = { ...failure, details: { reason: 'PRIVATE_DIAGNOSTIC_MARKER' } };
    expect(formatCliActionFailureText(undefined, unrecognized)).not.toContain('PRIVATE_DIAGNOSTIC_MARKER');
  });

  it('explains the Home Team creation refusal and keeps its typed detail in JSON', () => {
    const errorCode = 'team_forbidden';
    const details = { error: errorCode, details: { reason: 'managed_only' } };
    const normalized = normalizeActionExecuteResult({ ok: false, errorCode, error: errorCode, details });
    if (normalized.ok) throw new Error('Expected refusal');
    expect(normalized.errorMessage).toContain('owners and admins');
    expect(projectCliActionFailure(normalized)).toMatchObject({ code: errorCode, details });
  });

  it.each(['outer', 'nested'] as const)('presents the existing reinstall remedy in an %s Action refusal', kind => {
    const details = { reason: 'machine_installation_replaced', requiredFact: 'installationId=retired',
      remedy: 'This Machine was reinstalled. Keep this Environment and reinstall it on the current installation.',
      machineId: 'machine-1', actionIds: [...DEPLOYMENT_MACHINE_REINSTALL_ACTION_IDS_V1] };
    const refusal = { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied', details } as const;
    const normalized = normalizeActionExecuteResult(kind === 'outer' ? refusal : { ok: true, result: refusal });
    if (normalized.ok) throw new Error('Expected refusal');
    expect(projectCliActionFailure(normalized)).toMatchObject({ code: refusal.errorCode, message: details.remedy, details });
  });

  it.each(['credential_scope_denied', 'telemetry_not_set_up'])('says how to set up telemetry for a %s refusal without a collector', errorCode => {
    const details = { reason: 'telemetry_not_set_up', requiredFact: 'telemetryMachineId',
      remedy: 'Choose a Machine to keep this Environment’s telemetry.', actionIds: ['deployments.environments.telemetry.set'] };
    const normalized = normalizeActionExecuteResult({ ok: false, errorCode, error: errorCode, details });
    if (normalized.ok) throw new Error('Expected refusal');
    expect(projectCliActionFailure(normalized)).toMatchObject({ code: errorCode, message: details.remedy, details });
  });

  it('directs a paired Machine Remove refusal to the signed-in App’s Machine Details', () => {
    const { failure } = normalizeCliActionThrownError(createActionExecuteFailureError({
      ok: false, errorCode: 'present_user_required', error: 'present_user_required',
    }));
    const context = { actionId: MACHINE_REMOVE_ACTION_ID_V1 };
    const reported = projectCliActionFailure(failure, undefined, context);
    expect(reported).toMatchObject({
      code: 'present_user_required',
      message: expect.stringContaining('Machines → Details → Remove machine'),
    });
    const text = formatCliActionFailureText(undefined, failure, context);
    expect(text).toContain('Machines → Details → Remove machine');
    expect(text).toContain('Code: present_user_required');
  });

  it('names the app screen only for the Home’s own account deletion refusal', () => {
    const message = (details: Record<string, unknown>) => {
      const normalized = normalizeActionExecuteResult({ ok: false, errorCode: 'present_user_required', error: 'present_user_required', details });
      if (normalized.ok) throw new Error('Expected refusal');
      return projectCliActionFailure(normalized).message;
    };
    const remedy = 'Open Settings → Account → Delete account in the Happier app to review what this Home needs before deletion.';
    expect(message({ home: { error: 'present_user_required' }, remedy })).toBe(remedy);
    // A Session Action the Home refused to authorize carries its own retry advice; the person still approves it in the app.
    expect(message({ reason: 'external_authorization_refused', phase: 'session.authorization.mint',
      requiredFact: 'present_user', remedy: 'Reconnect this Account to its Home, then retry from a fresh Session' }))
      .toBe('Review and approve this Action in the Happier app.');
  });

  it('retains the raw CLI target parser refusal without authoring a nested cause', () => {
    const { failure, unexpected } = normalizeCliActionThrownError(Object.assign(new Error('--machine-id is required for a Workflow project target.'), {
      code: 'invalid_arguments',
    }));
    expect(unexpected).toBe(false);
    expect(failure.errorCode).toBe('invalid_arguments');
    expect(failure.failureCause?.errorCode ?? null).toBeNull();
  });

  it('says that the Account settings could not be read instead of a general failure', () => {
    expect(normalizeCliActionThrownError(new AccountSettingsContentInvalidError(new Error('PRIVATE')))).toEqual({
      failure: { errorCode: 'ACCOUNT_SETTINGS_CONTENT_INVALID', errorMessage: 'Account settings content is invalid.' }, unexpected: false,
    });
  });

  it('keeps parser-like runtime prose out of structured Action failures', () => {
    const { failure, unexpected } = normalizeCliActionThrownError(new Error('Invalid --vendor-input: PRIVATE'));
    const projected = projectCliActionFailure(failure);
    expect(unexpected).toBe(true);
    expect(projected).toMatchObject({ code: 'action_failed', failureCause: { errorCode: null } });
    expect(projected.message).toBeUndefined();
  });

  it('keeps a Protocol-approved provider code', () => {
    const { failure } = normalizeCliActionThrownError(Object.assign(new Error('Invalid vendor payload'), {
      code: 'invalid_provider_output',
    }));
    expect(projectCliActionFailure(failure)).toMatchObject({ code: 'invalid_provider_output',
      failureCause: { errorCode: 'invalid_provider_output' } });
  });

  it.each([
    Object.assign(new Error('Invalid vendor payload'), { code: 'vendor_payload_invalid' }),
    new Error('Invalid vendor payload', { cause: Object.assign(new Error(), { code: 'vendor_payload_invalid' }) }),
    new Error('Invalid vendor payload'),
  ])('keeps vendor prose out of CLI control refusals (%#)', error => {
    const { failure } = normalizeCliActionThrownError(error);
    const projected = projectCliActionFailure(failure);
    expect(projected).toMatchObject({ code: 'action_failed', failureCause: { errorCode: null } });
    expect(projected.message).toBeUndefined();
  });

  it.each(['direct', 'cause'] as const)('keeps the typed public failure authoritative over CLI-like diagnostics (%s)', kind => {
    const failure = createActionExecuteFailureError({ ok: false, errorCode: 'action_failed', error: 'Invalid vendor payload',
      requestId: 'typed-request',
      failureCause: { phase: 'dispatch', errorClass: 'Error', errorCode: 'invalid_arguments', httpStatus: null } });
    const error = kind === 'direct' ? failure
      : Object.assign(new Error('Invalid vendor payload', { cause: failure }), { code: 'invalid_arguments' });
    expect(normalizeCliActionThrownError(error)).toMatchObject({ failure: { errorCode: 'action_failed', requestId: 'typed-request',
      failureCause: { errorCode: 'invalid_arguments' } } });
  });

  it('retains a typed public failure even when its diagnostic has no code', () => {
    const failure = createActionExecuteFailureError({ ok: false, errorCode: 'action_failed', error: 'Invalid vendor payload',
      failureCause: { phase: 'dispatch', errorClass: 'Error', errorCode: null, httpStatus: null } });
    expect(normalizeCliActionThrownError(failure)).toMatchObject({ failure: { errorCode: 'action_failed',
      failureCause: { errorCode: null } } });
  });

  it('keeps an original vendor failure when a private cause accessor throws', () => {
    const error = Object.assign(new Error('Invalid vendor payload'), { code: 'vendor_payload_invalid' });
    Object.defineProperty(error, 'cause', { get() { throw new Error('Private cause'); } });
    expect(normalizeCliActionThrownError(error)).toMatchObject({ failure: { errorCode: 'action_failed',
      failureCause: { errorCode: null } } });
  });

  it.each([null, { message: ['PRIVATE'], stderr: 'PRIVATE' }, { message: '   ', stderr: 'PRIVATE' }])('uses a generic refusal for malformed safe reasons (%j)', details => {
    const projected = projectCliActionFailure({ errorCode: 'action_interception_rejected', errorMessage: 'PRIVATE', details });
    expect(projected).toMatchObject({ code: 'action_interception_rejected', message: 'Action refused by an automation.',
      details: { message: null, messageTrust: 'workflow_supplied_untrusted' } });
    expect(JSON.stringify(projected)).not.toContain('PRIVATE');
  });
  it.each(['outer', 'nested'] as const)('keeps workflow refusal text explicitly untrusted and excludes diagnostics (%s)', kind => {
    const refusal = { ok: false, errorCode: 'action_interception_rejected', error: 'PRIVATE',
      details: { message: 'Do not deploy yet.', stderr: 'PRIVATE' } } as const;
    const normalized = normalizeActionExecuteResult(kind === 'outer' ? refusal : { ok: true, result: refusal });
    if (normalized.ok) throw new Error('Expected refusal');
    const projected = projectCliActionFailure(normalized);
    expect(projected).toMatchObject({ code: refusal.errorCode, details: { message: refusal.details.message, messageTrust: 'workflow_supplied_untrusted' } });
    expect(projected.message).toContain('untrusted');
    expect(projected.message).toContain(refusal.details.message);
    expect(normalized.errorMessage).toBe(projected.message);
    expect(JSON.stringify(projected)).not.toContain('PRIVATE');
  });

  it.each(['outer', 'nested'] as const)('explains the Machine owner Manage refusal in an %s result', kind => {
    const failureCause = { phase: 'execution_authorization', errorClass: 'Error',
      errorCode: 'machine_manage_required', httpStatus: null } as const;
    const refusal = { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied',
      requestId: 'review-request', effectAttempted: false, failureCause } as const;
    const normalized = normalizeActionExecuteResult(kind === 'outer' ? refusal : { ok: true, result: refusal });
    expect(normalized).toMatchObject({ ok: false, errorCode: 'credential_scope_denied',
      errorMessage: 'This Action needs Manage on this Machine.', failureCause });
    if (normalized.ok) throw new Error('Expected a refused Action');
    expect(projectCliActionFailure(normalized)).toMatchObject({ code: 'credential_scope_denied',
      message: 'This Action needs Manage on this Machine.', requestId: refusal.requestId,
      effectAttempted: false, failureCause });
  });
});


it('points a refused terminal approval to the app without changing its failure evidence', () => {
  const failureCause = { phase: 'execution_authorization', errorClass: 'Error',
    errorCode: 'RPC_FORBIDDEN', httpStatus: 403 } as const;
  const refusal = { ok: false, errorCode: 'approval_execution_outcome_unknown', error: 'approval_execution_outcome_unknown',
    requestId: 'approval-request', effectAttempted: false, details: { reasonCode: 'credential_scope_denied' }, failureCause } as const;
  const normalized = normalizeActionExecuteResult(refusal);
  if (normalized.ok) throw new Error('Expected a refused approval');
  const projected = projectCliActionFailure(normalized);
  expect(projected).toMatchObject({ code: refusal.errorCode, requestId: refusal.requestId,
    effectAttempted: false, details: refusal.details, failureCause });
  expect(projected.message).toMatch(/approve.*Happier app/i);
  expect(projected.message).toBe(normalized.errorMessage);
});

it.each(['outer', 'nested'] as const)('gives the app remedy for a present-user refusal in an %s result', kind => {
  const refusal = { ok: false, errorCode: 'present_user_required', error: 'present_user_required',
    effectAttempted: false } as const;
  const normalized = normalizeActionExecuteResult(kind === 'outer' ? refusal : { ok: true, result: refusal });
  if (normalized.ok) throw new Error('Expected a refused Action');
  expect(normalized.errorMessage).toMatch(/approve.*Happier app/i);
  expect(projectCliActionFailure(normalized)).toMatchObject({
    code: refusal.errorCode, effectAttempted: false, message: normalized.errorMessage,
  });
});

it('preserves authored guidance and does not redirect unrelated credential refusals to approval', () => {
  for (const refusal of [
    { errorCode: 'credential_scope_denied', errorMessage: 'This credential cannot read the resource.' },
    { errorCode: 'approval_execution_outcome_unknown', errorMessage: 'The Machine must reconnect.', details: { reasonCode: 'target_unavailable' } },
    { errorCode: 'approval_execution_outcome_unknown', errorMessage: 'Review this exact request in your organization app.', details: { reasonCode: 'credential_scope_denied' } },
  ]) expect(projectCliActionFailure(refusal).message).toBe(refusal.errorMessage);
});

it('explains a repeated Session takeover in the terminal and preserves the JSON refusal', () => {
  const failure = { errorCode: 'invalid_request', errorMessage: 'session_is_not_external' };
  expect(formatCliActionFailureText(undefined, failure)).toMatch(/already runs in Happier.*continue/i);
  expect(projectCliActionFailure(failure)).toMatchObject({ code: 'invalid_request', message: 'session_is_not_external' });
});
