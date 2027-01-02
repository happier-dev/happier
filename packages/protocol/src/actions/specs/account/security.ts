import { projectSessionAllowedItems, sessionAllowedReceipt } from '../../executor/sessionAllowedOutcome.js';
import { ACCOUNT_API_TOKENS_REVOKE_ACTION_ID_V1, ACCOUNT_API_TOKENS_APPROVAL_PROFILE_BIND_ACTION_ID_V1, ACCOUNT_API_TOKENS_APPROVAL_PROFILE_RETRY_ACTION_ID_V1 } from '../../actionIds.js';
import {
  AccountIdentityConnectActionInputV1Schema,
  AccountIdentityConnectActionOutputV1Schema,
  ACCOUNT_IDENTITY_DISCONNECT_PATH_V1,
  AccountIdentityDisconnectActionInputV1Schema,
  AccountIdentityDisconnectActionOutputV1Schema,
} from '../../../auth/accountSecurity.js';
import { ACCOUNT_PASSWORD_REQUEST_ACTION_ID_V1, ACCOUNT_IDENTITY_CONNECT_ACTION_ID_V1, ACCOUNT_IDENTITY_DISCONNECT_ACTION_ID_V1, ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1, ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1, ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1 } from '../../actionIds.js';
import {
  ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1, ACCOUNT_SIGN_INS_REVOKE_LEGACY_HTTP_PATH_V1,
  AccountSignInsListInputSchema, AccountSignInsListOutputSchema,
  AccountSignInsRevokeInputSchema, AccountSignInsRevokeOutputSchema, RevokeLegacyAccountSignInsInputSchema,
} from '../../../auth/accountSignIns.js';
import { lazyActionSpecArray } from '../../lazyActionSpecValue.js';
import { z } from '../../../zodRuntimePolicy.js';
import { ACCOUNT_DEVICES_APPROVE_ACTION_ID_V1, ACCOUNT_HOSTED_WORKFLOWS_SET_ACTION_ID_V1 } from '../../actionIds.js';
import { AutomationV3HostedEscrowSettingSchema } from '../../../automations/automationApiV3.js';
import { ACCOUNT_TERMINALS_APPROVE_ACTION_ID_V1 } from '../../actionIds.js';
import { AccountHistoricalEncryptionKeyForgetInputV1Schema, AccountHistoricalEncryptionKeyForgetResultV1Schema, AccountEncryptionAutomationTemplatesRecoverInputV1Schema, AccountEncryptionAutomationTemplatesRecoverResultV1Schema } from '../../../auth/accountSecurity.js';
import { ACCOUNT_EMAIL_CHANGE_REQUEST_PATH_V1, ACCOUNT_PASSWORD_CHANGE_PATH_V1, ACCOUNT_PASSWORD_ENROLL_PATH_V1, ACCOUNT_PASSWORD_REMOVE_PATH_V1, ACCOUNT_SECURITY_PATH_V1 } from '../../../auth/accountSecurity.js';
import { PluginAccountDataEraseActionInputV1Schema, PluginAccountDataEraseActionOutputV1Schema } from '../../../plugins/data/accountEraseV1.js';
import { ACCOUNT_SESSIONS_SIGN_OUT_EVERYWHERE_HTTP_PATH_V1, AccountSessionsSignOutEverywhereActionInputV1Schema, AccountSessionsSignOutEverywhereActionOutputV1Schema } from '../../../auth/accountSessions.js';
import { AccountEmailChangeRequestResponseV1Schema, AccountEmailChangeRequestV1Schema, AccountPasswordChangeRequestV1Schema, AccountPasswordEnrollRequestV1Schema, AccountPasswordMutationResponseV1Schema, AccountPasswordRemoveRequestV1Schema, AccountSecurityGetRequestV1Schema, AccountSecurityGetResponseV1Schema } from '../../../auth/accountSecurity.js';
import { ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, ACCOUNT_API_TOKENS_REVOKE_ALL_HTTP_PATH_V1, ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, AccountApiTokensCreateHttpInputV1Schema, AccountApiTokensUpdateEffectHttpInputV1Schema, AccountApiTokensUpdateActionInputV1Schema, AccountApiTokensUpdateActionOutputV1Schema, AccountApiTokensCreateActionInputV1Schema, AccountApiTokensCreateActionOutputV1Schema, projectAccountApiTokenCreationObservation, AccountApiTokensListActionInputV1Schema, AccountApiTokensListActionOutputV1Schema, AccountApiTokensRevokeActionInputV1Schema, AccountApiTokensRevokeActionOutputV1Schema, AccountApiTokensRevokeAllActionInputV1Schema, AccountApiTokensRevokeAllActionOutputV1Schema, AccountApiTokenApprovalProfileActionInputV1Schema, accountApiTokenApprovalProfileHttpInputSchemaV1 } from '../../../auth/accountApiTokens.js';
import type { ApprovalPresentationContext, PreNormalizedActionSpec } from '../definition.js';
import { phrase } from '../approvalPhrase.js';


// The Inbox request carries an operation only. Account Security collects and
// sends credential material on the approving App's existing mutation path.
const accountPasswordRequestInput = z.strictObject({
  v: z.literal(1),
  operation: z.enum(['enroll', 'change', 'remove']),
});

// Only the person's App has their certificate and shows the password form. Callers without them reach it as a client.
const inThePersonsApp = (ownSurfaces: readonly string[]) => ({
  executionPlacements: ['account', 'client'] as const,
  executionPlacementForInput: (_input: unknown, _caller: unknown, surface: string) =>
    ownSurfaces.includes(surface) ? 'account' as const : 'client' as const,
});

function describeTokenStandingDeploys(value: Readonly<{ deployment?: Readonly<{ environmentId: string; deployApproval?: string }> | null;
  grant?: Readonly<{ deployApproval?: string }> | null }>, unnamed: 'automatic' | 'ask', context?: ApprovalPresentationContext): string | null {
  if ((value.deployment?.deployApproval ?? value.grant?.deployApproval ?? (value.deployment ? unnamed : 'ask')) !== 'automatic') return null;
  return value.deployment
    ? phrase(context, 'Deploys to Environment {environmentId} without asking again.', { environmentId: value.deployment.environmentId })
    : phrase(context, 'Deploys without asking again.');
}

function createAccountSecurityActionSpecs() {
  const deviceSignOutSummary = 'The device loses access to the Account. It keeps data already downloaded. Your recovery key stays the same. Work on another person’s computer runs under its own sign-in.';
  const legacySignOutSummary = 'Devices signed in before the update lose access. This device and other recorded sign-ins stay signed in.';
  return Object.freeze([
  {
    id: ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1,
    title: 'List signed-in devices',
    description: 'List devices signed in to the current Account, including when they were last seen.',
    executionPlacement: 'account',
    sideEffectClass: 'read',
    safety: 'safe',
    approval: { result: 'none' },
    bindings: { mcpToolName: 'account_sign_ins_list' },
    placements: [],
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false, api: false },
    serverTransport: { method: 'POST', path: ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1 },
    inputSchema: AccountSignInsListInputSchema,
    outputSchema: AccountSignInsListOutputSchema,
    inputHints: { title: 'List signed-in devices', fields: [] },
  } satisfies PreNormalizedActionSpec,
  {
    id: ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1,
    title: 'Sign out device',
    description: 'Sign out one device from the current Account.',
    executionPlacement: 'account',
    // Signing out the device that approves ends that device's own authority to record the result.
    accountAuthorityRetirementStatuses: ['signed_out'],
    requiredAuthority: 'present_user',
    sideEffectClass: 'danger', changesAccount: true,
    safety: 'danger',
    irreversible: true,
    confirmVerb: { key: 'settingsAccount.deviceSignIns.signOut', fallback: 'Sign out' },
    approval: { result: 'required' },
    approvalPresentation: { summary: () => deviceSignOutSummary },
    bindings: { mcpToolName: 'account_sign_ins_revoke' },
    placements: [],
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false, api: false },
    serverTransport: { method: 'POST', path: ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1 },
    inputSchema: AccountSignInsRevokeInputSchema,
    outputSchema: AccountSignInsRevokeOutputSchema,
    inputHints: {
      title: 'Sign out device',
      description: deviceSignOutSummary,
      fields: [{ path: 'signInId', title: 'Device sign-in id', widget: 'text', required: true }],
    },
  } satisfies PreNormalizedActionSpec,
  {
    id: ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1,
    titleKey: "settingsAccount.deviceSignIns.legacyConfirmTitle",
    title: 'Sign out devices from before this update',
    description: legacySignOutSummary,
    executionPlacement: 'account',
    requiredAuthority: 'present_user',
    sideEffectClass: 'danger', changesAccount: true,
    safety: 'danger',
    irreversible: true,
    confirmVerb: { key: 'settingsAccount.deviceSignIns.signOut', fallback: 'Sign out' },
    approval: { result: 'required' },
    approvalPresentation: { summary: () => legacySignOutSummary },
    bindings: { mcpToolName: 'account_sign_ins_revoke_legacy' },
    placements: [],
    surfaces: { ui: true, voice: false, agent: false, mcp: false, cli: true, rpc: false, api: false },
    serverTransport: { method: 'POST', path: ACCOUNT_SIGN_INS_REVOKE_LEGACY_HTTP_PATH_V1 },
    inputSchema: RevokeLegacyAccountSignInsInputSchema,
    outputSchema: AccountSignInsRevokeOutputSchema,
    inputHints: { title: 'Sign out devices from before this update', fields: [] },
  } satisfies PreNormalizedActionSpec,
  {
    id: ACCOUNT_TERMINALS_APPROVE_ACTION_ID_V1,
    executionPlacement: 'client',
    approval: { result: 'none' },
    title: 'Connect this terminal?',
    description: 'Connect a terminal to the current Account after the person approves its pairing request.',
    safety: 'danger',
    sideEffectClass: 'write',
    placements: [],
    surfaces: { ui: true, voice: false, agent: false, mcp: false, cli: false, rpc: false },
    // The confirmation owns the scoped request and retains its secret locally.
    inputSchema: z.strictObject({}),
    outputSchema: z.strictObject({ status: z.enum(['approved', 'already_authorized', 'not_found']) }),
  } satisfies PreNormalizedActionSpec,
  {
    id: ACCOUNT_DEVICES_APPROVE_ACTION_ID_V1,
    executionPlacement: 'client',
    approval: { result: 'none' },
    title: 'Approve new device',
    description: 'Add a new device to the current Account after the person confirms its pairing request.',
    safety: 'danger',
    sideEffectClass: 'write',
    placements: [],
    surfaces: { ui: true, voice: false, agent: false, mcp: false, cli: false, rpc: false },
    // The confirming client holds the invite and its secret in the local attempt.
    inputSchema: z.strictObject({}),
    outputSchema: z.strictObject({ approved: z.boolean() }),
  } satisfies PreNormalizedActionSpec,
  {
    id: 'account.plugins.data.erase', executionPlacement: 'account', approval: {result: 'required'},
    bindings: { mcpToolName: 'account_plugins_data_erase' },
    irreversible: true,
    title: 'Erase Account plugin data',
    description: 'Erase the current Account’s retained data for one plugin without uninstalling local plugin code.',
    safety: 'danger',
    placements: [],
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: false,
      rpc: false,
    },
    sideEffectClass: 'danger', changesAccount: true,
    outputSchema: PluginAccountDataEraseActionOutputV1Schema,
    inputSchema: PluginAccountDataEraseActionInputV1Schema,
    inputHints: {
      title: 'Erase Account plugin data',
      description: 'This permanently removes the current Account’s retained data for the selected plugin.',
      fields: [
        { path: 'pluginId', title: 'Plugin id', widget: 'text', required: true },
      ],
    },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'account.sessions.signOutEverywhere', executionPlacement: 'account', approval: {result: 'required'},
    accountAuthorityRetirementStatuses: ['signed_out'],
    bindings: { mcpToolName: 'account_sessions_sign_out_everywhere' },
    titleKey: "settingsApiTokens.signOutEverywhere.title",
    title: 'Sign out everywhere',
    description: 'Invalidate all signed sessions for the current Account and optionally revoke all its API tokens.',
    safety: 'danger',
    placements: [],
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: false,
      rpc: false,
    },
    sideEffectClass: 'danger', changesAccount: true,
    serverTransport: { method: 'POST', path: ACCOUNT_SESSIONS_SIGN_OUT_EVERYWHERE_HTTP_PATH_V1 },
    outputSchema: AccountSessionsSignOutEverywhereActionOutputV1Schema,
    inputSchema: AccountSessionsSignOutEverywhereActionInputV1Schema,
    approvalPresentation: { summary: (input: unknown) =>
      AccountSessionsSignOutEverywhereActionInputV1Schema.parse(input).revokeApiTokens === true
        ? 'This invalidates signed sessions for the current Account. All API tokens will be revoked, and scripts and integrations that use them will stop working.'
        : 'This invalidates signed sessions for the current Account. API tokens remain active.',
    },
    inputHints: {
      title: 'Sign out everywhere',
      description: 'End all signed sessions. API tokens stay active by default.',
      fields: [{ path: 'revokeApiTokens', title: 'Also revoke all API tokens', widget: 'boolean' }],
    },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'account.encryption.automationTemplates.recover', executionPlacement: 'client', approval: {result: 'required'},
    placements: [],
    bindings: { mcpToolName: 'account_encryption_automation_templates_recover' },
    title: 'Recover older automation templates',
    description: 'Recover encrypted predecessor templates on a plain Account using genuine historical material held by the invoking client. Each template uses version CAS; retained encrypted Session templates and historical keys remain unchanged.',
    safety: 'danger',
    sideEffectClass: 'write',
    requiredAuthority: 'present_user',
    surfaces: { ui: true, voice: false, mcp: true, cli: false, agent: true, rpc: false },
    inputSchema: AccountEncryptionAutomationTemplatesRecoverInputV1Schema,
    outputSchema: AccountEncryptionAutomationTemplatesRecoverResultV1Schema,
    sessionAllowedOutcome: sessionAllowedReceipt(AccountEncryptionAutomationTemplatesRecoverResultV1Schema, receipt =>
      projectSessionAllowedItems(receipt.templates, item => item.status === 'recovered' ? 'done' : undefined)),
    inputHints: { title: 'Recover older automation templates', fields: [] },
  } satisfies PreNormalizedActionSpec,
  {
    id: ACCOUNT_HOSTED_WORKFLOWS_SET_ACTION_ID_V1,
    executionPlacement: 'client',
    // The person answers the app's own question first; nobody else can ask for this.
    approval: { result: 'none' },
    titleKey: "workflows.triggers.custody.optIn.settingTitleHome",
    title: 'Let this Home run encrypted Workflows',
    description: 'Choose whether the Home may read and keep the encrypted Workflows it runs while the person is away. Turning it off deletes the copies it holds.',
    safety: 'danger',
    sideEffectClass: 'write',
    placements: [],
    surfaces: { ui: true, voice: false, agent: false, mcp: false, cli: false, rpc: false },
    inputSchema: AutomationV3HostedEscrowSettingSchema,
    outputSchema: AutomationV3HostedEscrowSettingSchema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'account.encryption.historicalKey.forget', executionPlacement: 'client', approval: {result: 'required'},
    confirmVerb: { key: 'common.remove', fallback: 'Remove' }, irreversible: true,
    placements: [],
    bindings: { mcpToolName: 'account_encryption_historical_key_forget' },
    titleKey: "settingsAccount.forgetEncryptionKey",
    title: 'Forget the old encryption key',
    description: 'Irreversibly discard historical encryption material on the invoking device after disclosing encrypted dependencies and obtaining human confirmation. Server content is not deleted.',
    safety: 'danger',
    sideEffectClass: 'danger',
    requiredAuthority: 'present_user',
    surfaces: { ui: true, voice: false, mcp: true, cli: false, agent: true, rpc: false },
    inputSchema: AccountHistoricalEncryptionKeyForgetInputV1Schema,
    outputSchema: AccountHistoricalEncryptionKeyForgetResultV1Schema,
    inputHints: { title: 'Forget the old encryption key', fields: [] },
  } satisfies PreNormalizedActionSpec,
  {
    id: ACCOUNT_IDENTITY_CONNECT_ACTION_ID_V1,
    title: 'Connect a certificate',
    description: 'Connect or replace the certificate linked to the current Account. For an Agent, the person’s open Happier app checks the certificate and opens the page to choose one.',
    executionPlacement: 'account', ...inThePersonsApp(['ui', 'cli']),
    sideEffectClass: 'danger', changesAccount: true,
    safety: 'danger',
    approval: { result: 'required' },
    bindings: { mcpToolName: 'account_identity_connect' },
    approvalPolicy: { uiConfirmation: 'direct', uiConfirmationForInput: () => true },
    placements: [],
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false, api: false },
    inputSchema: AccountIdentityConnectActionInputV1Schema,
    outputSchema: AccountIdentityConnectActionOutputV1Schema,
    inputHints: { title: 'Connect a certificate', fields: [
      { path: 'provider', title: 'Provider', widget: 'text', required: true },
      { path: 'intent', title: 'Connect or replace', widget: 'text', required: true },
    ] },
  } satisfies PreNormalizedActionSpec,
  {
    id: ACCOUNT_IDENTITY_DISCONNECT_ACTION_ID_V1,
    title: 'Disconnect the Account certificate',
    description: 'Remove the certificate link for this Account across devices.',
    executionPlacement: 'account',
    sideEffectClass: 'danger', changesAccount: true,
    safety: 'danger',
    approval: { result: 'required' },
    bindings: { mcpToolName: 'account_identity_disconnect' },
    approvalPolicy: { uiConfirmation: 'policy' },
    placements: [],
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false, api: false },
    serverTransport: { method: 'DELETE', path: ACCOUNT_IDENTITY_DISCONNECT_PATH_V1 },
    inputSchema: AccountIdentityDisconnectActionInputV1Schema,
    outputSchema: AccountIdentityDisconnectActionOutputV1Schema,
    approvalPresentation: { summary: () =>
      'This certificate will stop signing in to this Account on all devices. On a Home allowing certificate enrollment, using it again could create a new Account.' },
    inputHints: { title: 'Disconnect the Account certificate', fields: [
      { path: 'provider', title: 'Provider', widget: 'text', required: true },
    ] },
  } satisfies PreNormalizedActionSpec,
  {
    id: ACCOUNT_PASSWORD_REQUEST_ACTION_ID_V1,
    title: 'Manage Account password',
    description: 'Open the Account Security password form in the signed-in App. The person types the password there; never ask for it in the conversation.',
    executionPlacement: 'account', ...inThePersonsApp(['ui']),
    requiredAuthority: 'present_user',
    sideEffectClass: 'danger', changesAccount: true,
    safety: 'danger',
    approval: { flow: 'deferred', result: 'required' },
    approvalPolicy: { requiredSurfaces: ['cli'] },
    approvalPresentation: { summary: input => {
      const { operation } = accountPasswordRequestInput.parse(input);
      if (operation === 'enroll') return 'Set a password for this Account in the App.';
      if (operation === 'remove') return 'Remove the password for this Account in the App.';
      return 'Change the password for this Account in the App.';
    } },
    placements: [],
    surfaces: { ui: true, cli: true, voice: false, agent: false, mcp: false, rpc: false, api: false },
    inputSchema: accountPasswordRequestInput,
    outputSchema: z.strictObject({ status: z.enum(['updated', 'removed', 'enrolled', 'verification_sent']) }),
  } satisfies PreNormalizedActionSpec,
  ...(([
    {
      id: 'account.security.get', executionPlacement: 'account', approval: {result: 'required'},
      bindings: { mcpToolName: 'account_security_get' },
      title: 'View Account security',
      description: 'Read the current Account authentication summary without exposing credential material.',
      inputHints: { description: 'See how this Account signs in, without exposing credentials.', fields: [], },
      safety: 'safe',
      sideEffectClass: 'read',
      inputSchema: AccountSecurityGetRequestV1Schema,
      outputSchema: AccountSecurityGetResponseV1Schema,
      serverTransport: { method: 'GET', path: ACCOUNT_SECURITY_PATH_V1 },
    },
    {
      id: 'account.password.enroll', executionPlacement: 'account', approval: {result: 'required'},
      title: 'Add a password',
      description: 'Enroll email and password authentication for the current Account. An Agent uses account.password.request instead; the person types the password in Settings > Account > Security.',
      safety: 'danger',
      sideEffectClass: 'danger', changesAccount: true,
      inputSchema: AccountPasswordEnrollRequestV1Schema,
      outputSchema: AccountPasswordMutationResponseV1Schema,
      serverTransport: { method: 'POST', path: ACCOUNT_PASSWORD_ENROLL_PATH_V1 },
    },
    {
      id: 'account.password.change', executionPlacement: 'account', approval: {result: 'required'},
      titleKey: "settingsAccount.nativePassword.changePassword",
      title: 'Change password',
      description: 'Replace the current Account password credential. An Agent uses account.password.request instead; the person types the password in Settings > Account > Security.',
      safety: 'danger',
      sideEffectClass: 'danger', changesAccount: true,
      inputSchema: AccountPasswordChangeRequestV1Schema,
      outputSchema: AccountPasswordMutationResponseV1Schema,
      serverTransport: { method: 'POST', path: ACCOUNT_PASSWORD_CHANGE_PATH_V1 },
    },
    {
      id: 'account.password.remove', executionPlacement: 'account', approval: {result: 'required'},
      // The App's form names what goes and takes the proof: its button is the person's confirmation.
      irreversible: true, approvalPolicy: { uiConfirmation: 'direct' },
      titleKey: "settingsAccount.nativePassword.removePassword",
      title: 'Remove password',
      description: 'Remove email and password authentication after verifying another viable sign-in route. An Agent uses account.password.request instead; the person types the password in Settings > Account > Security.',
      safety: 'danger',
      sideEffectClass: 'danger', changesAccount: true,
      inputSchema: AccountPasswordRemoveRequestV1Schema,
      outputSchema: AccountPasswordMutationResponseV1Schema,
      serverTransport: { method: 'POST', path: ACCOUNT_PASSWORD_REMOVE_PATH_V1 },
    },
    {
      id: 'account.email.change.request', executionPlacement: 'account', approval: {result: 'required'},
      title: 'Change sign-in email',
      description: 'Send verification for a replacement sign-in email address.',
      safety: 'danger',
      sideEffectClass: 'danger', changesAccount: true,
      inputSchema: AccountEmailChangeRequestV1Schema,
      outputSchema: AccountEmailChangeRequestResponseV1Schema,
      serverTransport: { method: 'POST', path: ACCOUNT_EMAIL_CHANGE_REQUEST_PATH_V1 },
    },
  ] as const).map((spec): PreNormalizedActionSpec => ({
    ...spec,
    // Enrollment, change and removal carry credential material, one-time
    // verification bearers and reauthentication proofs. That input may never
    // become durable Approval Artifact custody: a required confirmation keeps
    // the admitted present-user invocation as the waiter, and the Artifact
    // carries only the observation projection below.
    ...(spec.id === 'account.password.enroll'
      || spec.id === 'account.password.change'
      || spec.id === 'account.password.remove'
      ? { approvalInputCustody: 'live_only' as const }
      : {}),
    placements: [],
    surfaces: {
      ui: true,
      voice: false,
      agent: false,
      mcp: false,
      // Trusted interactive CLI hosts are application-owned surfaces that prove
      // present_user, collect secrets locally, and use the canonical direct
      // confirmation host. Automated raw-input requests need an authenticated
      // decision continuation; an approval Artifact cannot confer that authority.
      cli: true,
      rpc: false,
    },
    inputHints: { title: spec.title, ...('inputHints' in spec ? spec.inputHints : { fields: [] }) },
    projectObservationInput: (input: unknown) => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
      const record = input as Readonly<Record<string, unknown>>;
      return {
        ...(record.v === 1 ? { v: 1 } : {}),
        ...(record.kind === 'plain' || record.kind === 'e2ee' ? { kind: record.kind } : {}),
        ...(typeof record.expectedCredentialRevision === 'number'
          ? { expectedCredentialRevision: record.expectedCredentialRevision }
          : {}),
      };
    },
  })) satisfies readonly PreNormalizedActionSpec[]),
  {
    id: 'account.apiTokens.create', executionPlacement: 'account', approval: { flow: 'blocking', result: 'required' },
    bindings: { mcpToolName: 'account_api_tokens_create' },
    titleKey: "settingsApiTokens.create.title",
    title: 'Create API token',
    description: 'Create a named API token for the current Account, optionally with trusted-device-prepared encryption access. The token secret is shown once.',
    safety: 'danger',
    placements: [],
    surfaces: {
      ui: true,
      voice: false,
      agent: false,
      mcp: false,
      cli: true,
      rpc: false,
    },
    sideEffectClass: 'danger', changesAccount: true,
    serverTransport: { method: 'POST', path: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, inputSchema: AccountApiTokensCreateHttpInputV1Schema },
    outputSchema: AccountApiTokensCreateActionOutputV1Schema,
    projectObservationOutput: projectAccountApiTokenCreationObservation,
    // The bearer is shown once and stored only as a digest (L02 PLAN "no ...
    // compound credential reaches ... approval history"); like the Team external
    // key, it stays on the admitted invocation and never in a durable Artifact.
    approvalResultCustody: 'live_only',
    inputSchema: AccountApiTokensCreateActionInputV1Schema,
    approvalPresentation: {
      technicalInputPaths: ['tokenId'],
      projectInput: input => {
        const { encryption: _encryption, ...review } = AccountApiTokensCreateActionInputV1Schema.parse(input);
        return review;
      },
      referenceForField: (path, _value, input) => {
        if (path !== 'label') return undefined;
        const { data } = AccountApiTokensCreateActionInputV1Schema.safeParse(input);
        return data && typeof data.label !== 'string'
          ? { kind: 'privateLabel', owner: 'accountApiToken', field: 'label', id: data.tokenId, stored: data.label }
          : undefined;
      },
      summary: (input: unknown, context) => {
        const value = AccountApiTokensCreateActionInputV1Schema.parse(input);
        return [
          value.grant === undefined ? phrase(context, 'Full API-eligible access.') : phrase(context, 'Access is defined by the reviewed grant.'),
          describeTokenStandingDeploys(value, 'automatic', context),
          value.expiresAt ? phrase(context, 'Expires {expiresAt}.', { expiresAt: value.expiresAt }) : phrase(context, 'No expiry.'),
          value.encryption ? phrase(context, 'Encryption access: yes.') : phrase(context, 'Encryption access: no.'),
          value.authorizeUnattendedTeamAccess === true
            ? phrase(context, 'Unattended Team access: yes.') : phrase(context, 'Unattended Team access: no.'),
        ].filter(line => line !== null).join(' ');
      },
    },
    inputHints: {
      title: 'Create API token',
      description: 'The full token is displayed once after creation.',
      fields: [
        { path: 'tokenId', title: 'Token id', widget: 'text', required: true },
        { path: 'label', title: 'Label', widget: 'text', required: true },
        { path: 'expiresAt', title: 'Expiry', widget: 'text' },
        { path: 'grant', title: 'Access grant (omitted means full access)', widget: 'json' },
        { path: 'encryption', title: 'Encryption access (omitted means none)', widget: 'json' },
        { path: 'authorizeUnattendedTeamAccess', title: 'Authorize unattended Team access', widget: 'boolean' },
        { path: 'embedConfig', title: 'Embed configuration', widget: 'json' },
      ],
    },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'account.apiTokens.list', executionPlacement: 'account', approval: {result: 'none'},
    bindings: { mcpToolName: 'account_api_tokens_list' },
    title: 'List API tokens',
    description: 'List non-secret API-token summaries for the current Account.',
    safety: 'safe',
    placements: [],
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
      // Signed Session roots can read summaries; PAT self-management stays on
      // the dedicated bearer-only native routes.
      api: false,
    },
    sideEffectClass: 'read',
    serverTransport: { method: 'POST', path: ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1 },
    outputSchema: AccountApiTokensListActionOutputV1Schema,
    inputSchema: AccountApiTokensListActionInputV1Schema,
    inputHints: {
      title: 'List API tokens',
      description: 'Returns labels, prefixes, timestamps, and whether encryption access is present; no token secret is returned.',
      fields: [{ path: 'includeChildren', title: 'Include tokens made by other tokens', widget: 'boolean' }],
    },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'account.apiTokens.update', executionPlacement: 'account', approval: {result: 'required'},
    permissionChanging: true,
    bindings: { mcpToolName: 'account_api_tokens_update' },
    title: 'Update API token access',
    description: 'Update the label, grant, or embed configuration of one API token for the current Account.',
    safety: 'danger',
    placements: [],
    surfaces: { ui: true, voice: false, agent: false, mcp: false, cli: true, rpc: false },
    sideEffectClass: 'danger', changesAccount: true,
    serverTransport: { method: 'POST', path: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, inputSchema: AccountApiTokensUpdateEffectHttpInputV1Schema },
    outputSchema: AccountApiTokensUpdateActionOutputV1Schema,
    inputSchema: AccountApiTokensUpdateActionInputV1Schema,
    approvalPresentation: { summary: (input: unknown, context) => {
      const sentence = describeTokenStandingDeploys(AccountApiTokensUpdateActionInputV1Schema.parse(input), 'ask', context);
      return sentence && `${phrase(context, 'Update API token access.')} ${sentence}`;
    } },
    inputHints: { title: 'Update API token access', fields: [
      { path: 'tokenId', title: 'Token id', widget: 'text', required: true },
      { path: 'label', title: 'Label', widget: 'text' },
      { path: 'grant', title: 'Access grant', widget: 'json' },
      { path: 'embedConfig', title: 'Embed configuration', widget: 'json' },
    ] },
  } satisfies PreNormalizedActionSpec,
  {
    id: ACCOUNT_API_TOKENS_APPROVAL_PROFILE_BIND_ACTION_ID_V1,
    requesterAccountContentDemandForInput: () => true,
    title: 'Choose a saved approval profile',
    description: 'Apply the rules of a saved approval profile to one API token for the current Account.',
    executionPlacement: 'account',
    requiredAuthority: 'present_user',
    approval: { result: 'required' },
    permissionChanging: true,
    safety: 'danger',
    sideEffectClass: 'danger', changesAccount: true,
    bindings: { mcpToolName: 'account_api_tokens_approval_profile_bind' },
    placements: [],
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    serverTransport: { method: 'POST', path: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, inputSchema: accountApiTokenApprovalProfileHttpInputSchemaV1('bind') },
    inputSchema: AccountApiTokenApprovalProfileActionInputV1Schema,
    outputSchema: AccountApiTokensUpdateActionOutputV1Schema,
    inputHints: { title: 'Choose a saved approval profile', fields: [
      { path: 'tokenId', title: 'Token id', widget: 'text', required: true },
      { path: 'profileId', title: 'Saved approval profile id', widget: 'text', required: true },
    ] },
  } satisfies PreNormalizedActionSpec,
  {
    id: ACCOUNT_API_TOKENS_APPROVAL_PROFILE_RETRY_ACTION_ID_V1,
    requesterAccountContentDemandForInput: () => true,
    title: 'Retry an approval profile update',
    description: 'Apply the current rules of the approval profile this API token already uses.',
    executionPlacement: 'account',
    requiredAuthority: 'present_user',
    approval: { result: 'required' },
    permissionChanging: true,
    safety: 'danger',
    sideEffectClass: 'danger', changesAccount: true,
    bindings: { mcpToolName: 'account_api_tokens_approval_profile_retry' },
    placements: [],
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    serverTransport: { method: 'POST', path: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, inputSchema: accountApiTokenApprovalProfileHttpInputSchemaV1('retry') },
    inputSchema: AccountApiTokenApprovalProfileActionInputV1Schema,
    outputSchema: AccountApiTokensUpdateActionOutputV1Schema,
    inputHints: { title: 'Retry an approval profile update', fields: [
      { path: 'tokenId', title: 'Token id', widget: 'text', required: true },
      { path: 'profileId', title: 'Current approval profile id', widget: 'text', required: true },
    ] },
  } satisfies PreNormalizedActionSpec,
  {
    id: ACCOUNT_API_TOKENS_REVOKE_ACTION_ID_V1, executionPlacement: 'account', approval: {result: 'required'},
    confirmVerb: { key: 'files.reviewComments.durable.directWriteGrant.revoke', fallback: 'Revoke' }, irreversible: true,
    bindings: { mcpToolName: 'account_api_tokens_revoke' },
    title: 'Revoke API token',
    description: 'Revoke one API token for the current Account.',
    safety: 'danger',
    placements: [],
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    sideEffectClass: 'danger', changesAccount: true,
    serverTransport: { method: 'POST', path: ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1 },
    outputSchema: AccountApiTokensRevokeActionOutputV1Schema,
    inputSchema: AccountApiTokensRevokeActionInputV1Schema,
    inputHints: {
      title: 'Revoke API token',
      description: 'The token stops working on the server’s next verification.',
      fields: [
        { path: 'tokenId', title: 'Token id', widget: 'text', required: true },
      ],
    },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'account.apiTokens.revokeAll', executionPlacement: 'account', approval: {result: 'required'},
    confirmVerb: { key: 'files.reviewComments.durable.directWriteGrant.revoke', fallback: 'Revoke' }, irreversible: true,
    bindings: { mcpToolName: 'account_api_tokens_revoke_all' },
    titleKey: "settingsApiTokens.revokeAll.title",
    title: 'Revoke all API tokens',
    description: 'Revoke every API token for the current Account. Signed sessions are unaffected.',
    safety: 'danger',
    placements: [],
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    sideEffectClass: 'danger', changesAccount: true,
    serverTransport: { method: 'POST', path: ACCOUNT_API_TOKENS_REVOKE_ALL_HTTP_PATH_V1 },
    outputSchema: AccountApiTokensRevokeAllActionOutputV1Schema,
    inputSchema: AccountApiTokensRevokeAllActionInputV1Schema,
    inputHints: {
      title: 'Revoke all API tokens',
      description: 'This permanently revokes every API token for the current Account.',
      fields: [],
    },
  } satisfies PreNormalizedActionSpec,
] as const);
}

export const ACCOUNT_SECURITY_ACTION_SPECS: ReturnType<typeof createAccountSecurityActionSpecs> = lazyActionSpecArray(createAccountSecurityActionSpecs);

