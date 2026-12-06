import { afterEach, expect, it, vi } from 'vitest';
import axios from '@/api/client/credentialAxios';
import type { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createDaemonExternalActionExecution } from '@/daemon/externalActions/execution';
import { createRequesterBoundDeploymentActionDeps } from '@/daemon/externalActions/deploymentActionDeps';
import { createDaemonShutdownCancellationDomains } from '@/daemon/startup/shutdownCancellationDomains';
import { createDaemonApprovalExecutionOriginCurrentnessFromCredentials } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { ApiClient } from '@/api/api';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import {
  DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
  DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
} from '@happier-dev/deployment-protocol';
import {
  ARTIFACT_PLAIN_DATA_KEY_MARKER,
  encodePlainArtifactStoredContent,
} from '@happier-dev/protocol/storage/artifactStoredContent';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import * as requesterAccountActionContext from '@/daemon/sessionEncryption/requesterAccountActionContext';

const captured = vi.hoisted(() => ({
  params: [] as Parameters<typeof createCliActionExecutorFromCredentials>[0][],
}));

vi.mock(
  '@/session/actions/createCliActionExecutorFromCredentials',
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import('@/session/actions/createCliActionExecutorFromCredentials')
      >();
    return {
      ...original,
      createCliActionExecutorFromCredentials: ((
        params: Parameters<typeof createCliActionExecutorFromCredentials>[0],
      ) => {
        captured.params.push(params);
        return original.createCliActionExecutorFromCredentials(params);
      }) as typeof createCliActionExecutorFromCredentials,
    };
  },
);

function unmounted<T>(name: string): T {
  const unavailable = () => {
    throw new Error(`Unexpected daemon capability: ${name}`);
  };
  return new Proxy(unavailable, { get: unavailable }) as T;
}

function makeArtifact(
  artifactId: string,
  kind: string,
  title: string,
  content: unknown,
) {
  return {
    id: artifactId,
    header: encodePlainArtifactStoredContent({ kind, title }),
    body: encodePlainArtifactStoredContent({ body: JSON.stringify(content) }),
    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
    headerVersion: 1,
    bodyVersion: 1,
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
    ownerAccountId: 'owner',
    access: 'owner',
    publicAudience: 'none',
    encryptionMode: 'plain',
  };
}

afterEach(() => {
  captured.params.length = 0;
  vi.restoreAllMocks();
});

it('reuses daemon readMachine (0 ApiClient.create) on own-Account external-action telemetry reads and isolates distinct requesters', async () => {
  const ownerCredentials = {
    token: `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`,
    encryption: null,
  };
  const otherCredentials = {
    token: `header.${Buffer.from(JSON.stringify({ sub: 'other' })).toString('base64url')}.signature`,
    encryption: null,
  };
  const detail = createDeploymentEnvironmentDetailV1();
  detail.environment.telemetryMachineId = 'collector-machine';
  const link = detail.targetLinks[0]!;
  const domainArtifactId = 'domain-telemetry-artifact';
  const domainBody = {
    hostname: 'telemetry.example.com',
    target: { kind: 'telemetry' },
  };
  const envArtifact = makeArtifact(
    detail.environment.contentArtifactId,
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
    detail.content.name,
    detail.content,
  );
  const linkArtifact = makeArtifact(
    link.targetLink.contentArtifactId,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
    detail.content.name,
    link.content,
  );
  const domainArtifact = makeArtifact(
    domainArtifactId,
    'deployment-domain.v1',
    'Telemetry',
    domainBody,
  );

  vi.spyOn(axios, 'request').mockResolvedValue({
    status: 200,
    data: {
      ok: true,
      environment: detail.environment,
      secretScope: detail.secretScope,
      targetLinks: [link.targetLink],
    },
  });
  vi.spyOn(axios, 'get').mockImplementation(async (url) => {
    const path = new URL(url).pathname;
    if (path.startsWith('/v1/deployments/environments/')) {
      return {
        status: 200,
        data: {
          ok: true,
          environment: detail.environment,
          targetLinks: [link.targetLink],
        },
      };
    }
    if (path === `/v1/artifacts/${encodeURIComponent(envArtifact.id)}`) {
      return { status: 200, data: envArtifact };
    }
    if (path === `/v1/artifacts/${encodeURIComponent(linkArtifact.id)}`) {
      return { status: 200, data: linkArtifact };
    }
    if (path === `/v1/artifacts/${encodeURIComponent(domainArtifact.id)}`) {
      return { status: 200, data: domainArtifact };
    }
    if (path === '/v1/account/encryption/currentness') {
      return {
        status: 200,
        data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }),
      };
    }
    if (path === '/v1/account/encryption') {
      return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
    }
    if (path.startsWith('/v1/machines/')) {
      return { status: 404, data: {} };
    }
    if (path === '/v1/features') {
      return { status: 200, data: { features: {}, capabilities: {} } };
    }
    throw new Error(`Unexpected GET ${path}`);
  });

  const createSpy = vi.spyOn(ApiClient, 'create');
  const getRequesterSpy = vi
    .spyOn(ApiClient, 'getRequesterMachine')
    .mockResolvedValue(null);
  const readMachine = vi.fn(async () => null);
  const isCallerCurrent = async () => true;

  const createExternal = createDaemonExternalActionExecution({
    params: {
      machineId: detail.environment.controllerMachineId,
      serverId: 'home',
      serverBaseUrl: 'https://home.test',
      credentials: ownerCredentials,
      readMachine,
      getApiMachineForSessions: () => null,
      resolveServerFeaturesSnapshot: () => ({ status: 'unavailable' }) as never,
    } as Parameters<typeof createDaemonExternalActionExecution>[0]['params'],
    requiresPortableSessionSpawnServerIdentity: () => false,
    requesterAccountOperationContext: unmounted('requesterAccountOperationContext'),
    acquireDaemonPluginRuntimeRegistryLease: unmounted('pluginRegistry'),
    shutdownCancellationDomains: createDaemonShutdownCancellationDomains(),
    isSessionCallerCurrent: isCallerCurrent,
    externalActionApprovalExecutionOriginCurrentness:
      createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
        credentials: ownerCredentials,
        serverId: 'home',
        serverApiUrl: 'https://home.test',
        machineId: detail.environment.controllerMachineId,
        isSessionCallerCurrent: isCallerCurrent,
      }),
    externalActionIngressOwner: undefined,
    externalActionContributedApprovalReplay: null,
    observeContributedPluginExecution: unmounted('pluginExecution'),
    relayDiscussionAgentPublication: unmounted('discussion'),
    externalActionInstallationIdentity: null,
    ownerRemainder: unmounted('processRemainder'),
    isRuntimePublicationQuiescing: () => false,
    pluginRuntimeController: unmounted('plugins'),
    connectedAccountRequestAuthRegistry: unmounted('connectedAccounts'),
    requireConnectedAccountRequestAuthHttpPort: unmounted('connectedAccountHttp'),
    localServicesActionFeatureGate: unmounted('localServicesGate'),
    localServicesRuntimeActionRoutes: unmounted('localServicesRoutes'),
    localServicesRuntime: unmounted('localServices'),
    externalActionContributedInvoker: null,
    externalActionContributedDefinitionLister: null,
    externalActionTranscriptFollowLeaseRegistry: null,
  });

  const domainInput = {
    serverId: detail.environment.serverId,
    environmentId: detail.environment.id,
    expectedRevision: detail.environment.revision,
    domainId: 'dom-telemetry',
    requestKey: 'req-dom-telemetry',
    targetLinkId: link.targetLink.id,
    expectedTargetLinkRevision: link.targetLink.revision,
    contentArtifactId: domainArtifactId,
    contentHeaderVersion: 1,
    contentBodyVersion: 1,
  };

  // 1. Own-Account external action: reuses daemon readMachine -> 0 ApiClient.create calls.
  const ownExecutor = createExternal(
    ownerCredentials,
    () => 0,
    isCallerCurrent,
    undefined,
    null,
  );
  await Promise.resolve(
    ownExecutor.execute('deployments.domains.add', domainInput, {
      surface: 'ui',
      authority: 'present_user',
      serverIdentityId: detail.environment.serverId,
    }),
  ).catch(() => null);
  const ownDeps = captured.params.at(-1);
  expect(ownDeps?.prepareHostReviewedChildren).toBeTypeOf('function');
  await ownDeps!.prepareHostReviewedChildren!({
    actionId: 'deployments.domains.add',
    input: domainInput,
    context: {},
  });
  expect(readMachine).toHaveBeenCalledTimes(1);
  expect(readMachine).toHaveBeenCalledWith('collector-machine', {
    signal: undefined,
  });
  expect(
    createSpy,
    'own-Account external-action telemetry read must make 0 ApiClient.create calls',
  ).toHaveBeenCalledTimes(0);

  // 2. Distinct credentials passed to createExternal must NOT reuse daemon readMachine.
  readMachine.mockClear();
  createSpy.mockClear();
  const otherExecutor = createExternal(
    otherCredentials,
    () => 0,
    isCallerCurrent,
    undefined,
    null,
  );
  await Promise.resolve(
    otherExecutor.execute('deployments.domains.add', domainInput, {
      surface: 'ui',
      authority: 'present_user',
      serverIdentityId: detail.environment.serverId,
    }),
  ).catch(() => null);
  const otherDeps = captured.params.at(-1);
  await otherDeps!.prepareHostReviewedChildren!({
    actionId: 'deployments.domains.add',
    input: domainInput,
    context: {},
  });
  expect(
    readMachine,
    'distinct-Account credentials must not borrow the installed daemon readMachine',
  ).toHaveBeenCalledTimes(0);
  expect(createSpy).toHaveBeenCalledTimes(1);

  // 3. Distinct requester in externalActionExecutionAuthorization clears readMachine: undefined.
  readMachine.mockClear();
  createSpy.mockClear();
  const readRequesterSpy = vi
    .spyOn(requesterAccountActionContext, 'readRequesterAccountActionContext')
    .mockReturnValue({
      credentials: otherCredentials,
      savedSecretOperationContext: undefined,
      serverHttpBaseUrl: 'https://home.test',
    } as never);
  const requesterBound = createRequesterBoundDeploymentActionDeps({
    credentials: ownerCredentials,
    serverId: detail.environment.serverId,
    serverHttpBaseUrl: 'https://home.test',
    machineId: detail.environment.controllerMachineId,
    resolveRequesterIdentity: async () =>
      ({ kind: 'unknown', reason: 'requester_authority_unavailable' }) as const,
    runtime: {
      async acquire() {
        throw new Error('unused');
      },
    },
    readMachine,
  } as never);
  await requesterBound.prepareHostReviewedChildren({
    actionId: 'deployments.domains.add',
    input: domainInput,
    context: {},
  });
  expect(readRequesterSpy).toHaveBeenCalled();
  expect(
    readMachine,
    'requester-overridden deployment deps must clear host.readMachine',
  ).toHaveBeenCalledTimes(0);
  expect(createSpy).toHaveBeenCalledTimes(1);
  expect(getRequesterSpy).toHaveBeenCalledTimes(0);
});
