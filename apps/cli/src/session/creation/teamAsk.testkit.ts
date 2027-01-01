import { installationKeyPairFixture, installationRecipientFixture, installationXWingFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { projectExternalActionRequesterInvocationContextV1, sealExternalActionRequesterAccountContextV1, openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { ExternalActionExecutionAuthorizationV1Schema, projectExternalActionProjectSessionDefaultsAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { bindApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { buildAskMeApprovalProfileIdV1 } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { expect } from 'vitest';
import { createActionExecutor, getActionSpec } from '@happier-dev/protocol';
import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import { resolveSessionSpawnManagedDefaults } from './resolveSessionSpawnManagedDefaults';
import { createProfileOperations } from '@happier-dev/protocol/profiles/profileOperations';
import { createProfileActionExecuteV1 } from '@happier-dev/protocol/profiles/profileActionsV1';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { ProfileRecordV1Schema } from '@happier-dev/protocol/profiles/profileRecordSchemaV1';
import { type TeamSummaryV1, TeamSummaryV1Schema, resolveTeamAdmissionProjectionV1 } from '@happier-dev/protocol/teams/projections';
import { NO_TEAM_CAPABILITIES_V1 } from '@happier-dev/protocol/teams/capabilities';

export const teamWithDefaults = (defaults: Pick<TeamSummaryV1['policy'], 'managedDefaults' | 'homeDefaults'>) =>
  TeamSummaryV1Schema.parse({ id: 'team', name: 'Team', description: null, logo: null, archivedAt: null, recovery: null,
  policy: { v: 1, sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed', defaultSessionHistoryAccess: 'from_membership',
    admissionMode: 'invite_only', authenticationPolicy: null, ...defaults },
  managedDefaultsGroupIds: [], viewerRole: 'member', capabilities: { ...NO_TEAM_CAPABILITIES_V1, viewTeam: true },
  admission: resolveTeamAdmissionProjectionV1(), counts: null });

export function reviewPreset(preferredAgentTargetKey: string, approvalInvolvement?: 'ask' | 'imp') {
  const record = ProfileRecordV1Schema.parse({ v: 1, id: 'my-review', enabled: true, secretBindings: {},
    definition: { kind: 'inline', profile: {
      v: SESSION_PRESET_BODY_VERSION, id: 'my-review', name: 'Review', createdAt: 1, updatedAt: 1,
      preferredAgentTargetKey, ...(approvalInvolvement ? { settings: { approvalInvolvement } } : {}),
    } } });
  return createProfileActionExecuteV1({ operations: createProfileOperations({
    readCatalog: () => ({ status: 'ready', source: 'destination', authority: 'active', control: null, controlRevision: 'absent',
      records: [{ record, revision: 1 }], diagnostics: [], referenceGuardRevision: 1 }),
    writeRecord: async () => { throw new Error('Unexpected write'); }, deleteRecord: async () => { throw new Error('Unexpected delete'); },
  }) });
}

export function openSignedStart(context: ActionExecutorContext | undefined,
  authorization: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse>, token: string) {
  const keys = installationKeyPairFixture(new Uint8Array(32).fill(7));
  const invocation = context && projectExternalActionRequesterInvocationContextV1(context);
  if (!invocation) throw new Error('Missing prepared invocation');
  const purpose = { kind: 'external_action' } as const;
  const sealed = sealExternalActionRequesterAccountContextV1({ authorization, credentials: { token }, invocation,
    purpose, ...installationRecipientFixture(keys), randomBytes: size => crypto.getRandomValues(new Uint8Array(size)) });
  const opened = openExternalActionRequesterAccountContextV1({ authorization: sealed, purpose, machineId: 'machine',
    installationId: 'installation', serverIdentityId: 'home', installationXWing: installationXWingFixture(keys.secretKey), includeInvocation: true });
  if (!opened?.invocation) throw new Error('Cannot open prepared invocation');
  return opened.invocation;
}

/** The computer that opens the Session settles its defaults and writes them down. */
export async function commitReceivedStart(birth: Parameters<typeof resolveSessionSpawnManagedDefaults>[0]
  & Pick<Parameters<typeof resolveSessionSpawnManagedDefaults>[1], 'admittedInput'>, startContext: ActionExecutorContext) {
  const defaults = await resolveSessionSpawnManagedDefaults(birth, {
    agentId: 'codex', accountSettings: null, organizationPolicy: { status: 'absent' },
    admittedInput: birth.admittedInput, capturedContext: startContext.sessionCreationDefaults?.context,
    authoredChoices: startContext.sessionCreationDefaults?.authoredChoices, startContext,
    readTeam: async () => teamWithDefaults({ managedDefaults: { team: { approvalProfileId: 'team-policy' }, groups: {} }, homeDefaults: null }),
    readHome: async () => ({ homeDefaults: null }),
  });
  return buildCommittedLaunchMetadata({ options: {
    approvalProfileId: defaults.approvalProfileId, approvalProfileTeamOrGroupDerived: defaults.approvalProfileTeamOrGroupDerived,
    startProvenance: startContext.sessionCreationDefaults?.startProvenance,
  } });
}

export async function startWithTeamAsk() {
  const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
  const executionTarget = { serverId: 'home', machineId: 'machine' };
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-root-proof', binding: {
    accountId: 'requester', custodianAccountId: 'custodian', authentication: { kind: 'account', tokenEpoch: 0 },
    accountEncryptionMode: 'plain', serverIdentityId: 'home', machineId: 'machine', installationId: 'installation',
    projectSessionDefaultsAdmission: projectExternalActionProjectSessionDefaultsAdmissionV1('session.spawn_new', { primaryTeamId: 'team' }),
    admittedMachineRole: 'manage', actionId: 'session.spawn_new', requestId: 'team-ask',
    target: { kind: 'machine', machineId: 'machine' }, requestEnvelopeDigest: 'a'.repeat(43),
  } });
  const key = buildBackendTargetKeyV2(agentTarget);
  let metadata: ReturnType<typeof buildCommittedLaunchMetadata> | undefined;
  const sender = createActionExecutor({
    profileActionExecute: reviewPreset(key, 'ask'),
    readSessionStartAgentRouting: requested => requested === key ? { target: agentTarget, key } : undefined,
    sessionSpawnNew: async birth => {
      const { caller, ...context } = openSignedStart(birth.context, authorization, 'requester-token');
      metadata = await commitReceivedStart(birth, { ...context, actionCaller: caller, externalActionExecutionAuthorization: authorization });
      return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
    },
  });
  const result = await sender.execute('session.spawn_new', {
    creationKey: 'team-ask', executionTarget, primaryTeamId: 'team', profileId: 'my-review',
    directory: { kind: 'path', path: '/tmp' },
  }, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home' });
  if (!metadata) throw new Error(JSON.stringify(result));
  return metadata;
}

const teamAsk = buildAskMeApprovalProfileIdV1('team-policy');

export function expectTeamAsk(metadata: Record<string, unknown>) {
  expect(metadata).toMatchObject({ approvalProfileId: teamAsk, approvalProfileTeamOrGroupDerived: true });
  const actionId = 'session.status.set_reason';
  expect(resolveActionApprovalRouting({ actionId, spec: getActionSpec(actionId), settings: normalizeActionsSettingsV1(undefined),
    context: { ...metadata, surface: 'agent', authority: 'account_automation',
      approvalProfile: bindApprovalProfileV1([{ id: 'team-policy', profile: { id: 'team-policy', name: 'Team' } }], teamAsk) },
  }).required).toBe(true);
}
