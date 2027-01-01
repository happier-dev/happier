import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { isExternalActionProjectSessionDefaultsReadAdmittedV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { ActionExecuteFailureSchema, createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ManagedSessionDefaultsContextLoaderV1 } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';
import { HomeSessionDefaultsProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { readObservedHomeSessionDefaults, type ReadHomeSessionDefaults } from '@/api/client/accountEncryptionCurrentnessObservation';
import type { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { normalizeServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { hasStoredSessionCredentialProvenance, type StoredCredentials } from '@/persistence';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { resolveExternalActionServerRequestHeaders } from '@/api/externalActionExecutionAuthorization';
import { requireExternalActionHeaders } from '@/api/externalActionHeaderRefusal';
import { createRequesterAccountContextRetiredError, readRequesterAccountActionContext, readRequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import { createCliProjectSourceActionDeps } from '@/session/actions/projectSourceActionDeps';
import { readProjectAccountRows, readProjectSessionDefaults, type ProjectAccountSessionCustody } from '@/workspaces/projectAccountRows';
import { projectProjectListV1 } from '@happier-dev/protocol/projects/projectListProjectionV1';
import { projectUsageOptionFacts, resolveUsageProjectTitles } from '@happier-dev/protocol/usage/usageFilterOptions';
import type { QualifiedProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { SessionSpawnNewActionAuthoringInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';

import type { AiLaunchProfile } from '@happier-dev/protocol/profiles/read';

import type { SessionCreationAgentTools } from './resolveSessionCreationAgentTarget';

/** CLI-private data travels with executor context, never with the admitted Action input. */
export const sessionCreationAccountSettingsContext = Symbol('sessionCreationAccountSettingsContext');
export const sessionCreationPoolAuthoring = Symbol('sessionCreationPoolAuthoring');
export const sessionCreationAgentTools = Symbol('sessionCreationAgentTools');
export const sessionCreationLaunchPreset = Symbol('sessionCreationLaunchPreset');
export type CliSessionCreationDefaults = NonNullable<ActionExecutorContext['sessionCreationDefaults']> & Readonly<{
  [sessionCreationAccountSettingsContext]?: ActiveAccountSettingsSnapshot;
  [sessionCreationPoolAuthoring]?: SessionSpawnNewActionAuthoringInputV2;
  [sessionCreationAgentTools]?: SessionCreationAgentTools;
  [sessionCreationLaunchPreset]?: AiLaunchProfile;
}>;

export function readSessionCreationLaunchPreset(defaults: ActionExecutorContext['sessionCreationDefaults']): AiLaunchProfile | undefined {
  return (defaults as CliSessionCreationDefaults | undefined)?.[sessionCreationLaunchPreset];
}

export function readSessionCreationAgentTools(defaults: ActionExecutorContext['sessionCreationDefaults']): SessionCreationAgentTools | undefined {
  return (defaults as CliSessionCreationDefaults | undefined)?.[sessionCreationAgentTools];
}

export function readSessionCreationPoolAuthoring(defaults: ActionExecutorContext['sessionCreationDefaults']) {
  return (defaults as CliSessionCreationDefaults | undefined)?.[sessionCreationPoolAuthoring];
}

export function readSessionCreationAccountSettingsContext(defaults: ActionExecutorContext['sessionCreationDefaults']): ActiveAccountSettingsSnapshot | undefined {
  return (defaults as CliSessionCreationDefaults | undefined)?.[sessionCreationAccountSettingsContext];
}

function governanceValue(value: unknown): unknown {
  const failure = ActionExecuteFailureSchema.safeParse(value);
  if (failure.success) throw createActionExecuteFailureError(failure.data);
  return value;
}

/** Private preferences require the creating Account's retained custody or ordinary stored login. */
export function canReadPrivateSessionDefaults(credentials: StoredCredentials, context?: ActionExecutorContext): boolean {
  return Boolean(readRequesterAccountActionContext(context?.externalActionExecutionAuthorization))
    || hasStoredSessionCredentialProvenance(credentials)
      && !context?.externalActionCredential && !context?.externalActionExecutionAuthorization;
}

/** Network ports bound to the creating Account, never the installed custodian. */
export function createCliManagedSessionDefaultsContextLoader(input: Readonly<{
  credentials: StoredCredentials; serverId: string; serverHttpBaseUrl: string; signal?: AbortSignal;
  context?: ActionExecutorContext;
  sessionCustody?: ProjectAccountSessionCustody;
  /** A kept Full schedule already opened the requester’s Home sign-in for this occurrence. */
  retainedWorkflowRequester?: true;
  /** A detached Run can already hold the creating Account via admitted machine bootstrap. */
  requesterHome?: Readonly<{ homeId: string; read: ReadHomeSessionDefaults; isCurrent(): Promise<boolean> }>;
}> & Pick<Parameters<typeof createAccountServerActionDeps>[0],
  'serverIdentityId' | 'externalActionMachineInstallationId' | 'externalActionMachineRequestPrivateKey' | 'homeReadOrigin'>
): ManagedSessionDefaultsContextLoaderV1 & Readonly<{
  /** A Project's name as its lists show it, for naming where a default came from; absent when it can't be read. */
  readProjectTitle?(project: QualifiedProjectKeyV1): Promise<string | undefined>;
}> {
  const context = { ...input.context, surface: input.context?.surface ?? 'cli' as const, serverId: input.serverId, ...(input.signal ? { signal: input.signal } : {}) };
  let home: ReturnType<typeof createAccountServerActionDeps> | undefined;
  const getHome = async () => {
    if (home) return home;
    const { createAccountServerActionDeps } = await import('@/api/accountServerActionDeps');
    home ??= createAccountServerActionDeps({ credentials: input.credentials, token: input.credentials.token,
      serverId: input.serverId, serverHttpBaseUrl: input.serverHttpBaseUrl,
      serverIdentityId: input.serverIdentityId, externalActionMachineInstallationId: input.externalActionMachineInstallationId,
      externalActionMachineRequestPrivateKey: input.externalActionMachineRequestPrivateKey,
      ...(input.homeReadOrigin ? { homeReadOrigin: input.homeReadOrigin } : {}) });
    return home;
  };
  let sources: ReturnType<typeof createCliProjectSourceActionDeps> | undefined;
  const getSources = () => {
    sources ??= createCliProjectSourceActionDeps({ serverHttpBaseUrl: input.serverHttpBaseUrl,
      admitAccount: async serverId => await isServerProfileHomeIdentity(input.serverId, serverId) ? null
        : { ok: false, errorCode: 'target_mismatch', error: 'target_mismatch' },
      resolveRequestHeaders: (context, actionId, request) => requireExternalActionHeaders(resolveExternalActionServerRequestHeaders({
        context, effectActionId: actionId, ...request, daemonToken: input.credentials.token, serverIdentityId: input.serverIdentityId,
        privateKey: input.externalActionMachineRequestPrivateKey, installationId: input.externalActionMachineInstallationId,
      })),
    });
    return sources;
  };
  const privateAccountAvailable = canReadPrivateSessionDefaults(input.credentials, context);
  const binding = context.externalActionExecutionAuthorization?.binding;
  const requesterAccount = readRequesterAccountActionContext(context.externalActionExecutionAuthorization);
  const requesterHome = input.requesterHome ?? (binding && requesterAccount?.readHomeSessionDefaults
    && binding.serverIdentityId === input.serverIdentityId
    && normalizeServerHttpBaseUrl(input.serverHttpBaseUrl) === normalizeServerHttpBaseUrl(requesterAccount.serverHttpBaseUrl)
    ? { homeId: binding.serverIdentityId, read: requesterAccount.readHomeSessionDefaults, isCurrent: requesterAccount.isCurrent }
    : undefined);
  const requester = privateAccountAvailable ? null : readRequesterAccountActionTransportContext(context.externalActionExecutionAuthorization);
  // A native Session already holds its creator's Account transport for an exact Project read.
  const personalRows = requester ? { credentials: requester.credentials, sessionCustody: {
    serverId: requester.authorization.binding.serverIdentityId,
    accountId: requester.authorization.binding.accountId,
    serverHttpBaseUrl: requester.serverHttpBaseUrl,
    isCurrent: () => requester.isCurrent(),
  } } : privateAccountAvailable || input.sessionCustody
    ? { credentials: input.credentials, sessionCustody: input.sessionCustody } : undefined;
  const teamAvailable = privateAccountAvailable || input.retainedWorkflowRequester === true
    || (binding !== undefined && isExternalActionProjectSessionDefaultsReadAdmittedV1(binding, 'teams.get'));
  const homeAvailable = input.requesterHome !== undefined || privateAccountAvailable || input.retainedWorkflowRequester === true
    || (binding !== undefined && isExternalActionProjectSessionDefaultsReadAdmittedV1(binding, 'home.governance.get'));
  return {
    ...(personalRows ? {
      readWorkspaceRefs: (serverId: string) => runWithServerHttpBaseUrl(input.serverHttpBaseUrl, async () =>
        (await readProjectAccountRows({ ...personalRows, serverId, selection: { kinds: ['workspace-ref'], serverId },
          ...(input.signal ? { signal: input.signal } : {}) })).workspaceRefs),
      readProjectTitle: ({ serverId, projectKey }: QualifiedProjectKeyV1) => runWithServerHttpBaseUrl(input.serverHttpBaseUrl, async () => {
        const { workspaceRefs, organizations } = await readProjectAccountRows({ ...personalRows, serverId,
          selection: { kinds: ['workspace-ref', 'project-organization'], serverId }, ...(input.signal ? { signal: input.signal } : {}) });
        const { projectGroups } = projectProjectListV1({ serverId, workspaceRefs, organizations, includeHidden: true });
        return resolveUsageProjectTitles(new Map(), { projectFacts: projectUsageOptionFacts(projectGroups, organizations) }).get(projectKey) ?? undefined;
      }).catch(() => undefined),
      readPersonalDefaults: (project: Parameters<NonNullable<ManagedSessionDefaultsContextLoaderV1['readPersonalDefaults']>>[0]) =>
        runWithServerHttpBaseUrl(input.serverHttpBaseUrl, () => readProjectSessionDefaults({ ...personalRows,
          ...project, ...(input.signal ? { signal: input.signal } : {}) })),
    } : {}),
    readSource: async source => {
      const raw = await getSources().projectSourcesRead!(source, context);
      const failure = ActionExecuteFailureSchema.safeParse(raw);
      return failure.success ? failure.data : ProjectSourcesReadOutputV1Schema.parse(raw);
    },
    ...(teamAvailable ? {
      readTeam: async (teamId: string) => {
        const { homeDomainAction } = await getHome();
        const raw = await homeDomainAction!({ actionId: 'teams.get', input: { v: 1, teamId, includeManagedDefaultsRevision: true }, context,
          ...(input.signal ? { signal: input.signal } : {}) });
        const failure = ActionExecuteFailureSchema.safeParse(raw);
        return failure.success ? failure.data : answerReader(TeamSummaryV1Schema).parse(raw);
      },
    } : {}),
    ...(homeAvailable ? {
      readHome: async () => {
        const readSigned = async (signal?: AbortSignal) => {
          const { homeDomainAction } = await getHome();
          const raw = await homeDomainAction!({
            actionId: 'home.governance.get', input: { projection: 'session_defaults' }, context,
            ...(signal ? { signal } : {}) });
          const failure = ActionExecuteFailureSchema.safeParse(raw);
          // An older Home has no such page, so nobody chose anything there.
          if (failure.success && failure.data.errorCode === 'unsupported_action') return { homeDefaults: null };
          return HomeSessionDefaultsProjectionV1Schema.parse(governanceValue(raw));
        };
        if (!requesterHome) {
          const observed = privateAccountAvailable ? readObservedHomeSessionDefaults({
            token: input.credentials.token, serverBaseUrl: input.serverHttpBaseUrl, signal: input.signal,
          }, input.serverIdentityId ?? input.serverId, readSigned) : null;
          return await (observed ?? readSigned(input.signal));
        }
        if (!await requesterHome.isCurrent()) throw createRequesterAccountContextRetiredError();
        const value = await requesterHome.read(requesterHome.homeId, readSigned, input.signal);
        if (!await requesterHome.isCurrent()) throw createRequesterAccountContextRetiredError();
        return value;
      },
    } : {}),
  };
}
