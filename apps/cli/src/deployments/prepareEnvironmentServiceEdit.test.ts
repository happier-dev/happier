import axios from 'axios';
import YAML from 'yaml';
import { x25519 } from '@noble/curves/ed25519';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import {
  DeploymentEnvironmentUpdateStorageInputV1Schema,
} from '@happier-dev/protocol/deployments/deploymentStorageInputsV1';
import {
  ExternalActionExecutionAuthorizationV1Schema,
  computeDeploymentEnvironmentUpdateMetadataDigestV1,
  createDeploymentEnvironmentContentArtifactIdV1,
  isDeploymentEnvironmentUpdateNativeAdmissionV1,
  projectDeploymentNativeAdmissionV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import { createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { ArtifactJsonCreateHttpInputV1Schema } from '@happier-dev/protocol/artifacts/artifactMutationHttpV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { normalizeStoredComposeDefinitionInput } from '@/workspaces/projectSetup/nativeComposeSource';
import { createCliDeploymentActionDeps } from './createCliDeploymentActionDeps';
import { createPrepareEnvironmentContentForHost } from './prepareEnvironmentContentForHost';

function parseInlineBody(document: Readonly<{ body?: unknown }> | null | undefined): any {
  if (typeof document?.body !== 'string') throw new Error('Expected an inline Artifact body');
  return JSON.parse(document.body);
}

afterEach(() => { vi.restoreAllMocks(); });

async function createServiceEditHarness(mode: 'plain' | 'e2ee', currentRevision = 4, document?: string, services = document ? ['database'] : ['database', 'web']) {
  const detail = createDeploymentEnvironmentDetailV1();
  detail.environment = { ...detail.environment, revision: currentRevision };
  detail.content.definition = {
    ...await normalizeStoredComposeDefinitionInput({
      from: 'compose',
      document: document ?? 'services:\n  database:\n    image: postgres:17\n  web:\n    image: nginx:1\n',
      profiles: [],
      services,
      ...(document ? { primaryService: services[0] } : {}),
    }),
    contentRevision: currentRevision,
  };
  const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
  const machineKey = new Uint8Array(32).fill(7);
  const credentials = {
    token,
    encryption: mode === 'plain' ? null : {
      type: 'dataKey' as const,
      machineKey,
      publicKey: x25519.getPublicKey(machineKey),
      contentRoot: deriveAccountContentRootV2(machineKey),
    },
  };
  const serverIdentityId = 'srv_service_edit';
  const sealCurrentness = await createAccountSealCurrentnessFixture(credentials, serverIdentityId);
  const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode });
  const encode = (value: unknown) => resource.mode === 'plain'
    ? encodePlainArtifactStoredContent(value)
    : encodeBase64(encryptWithDataKey(value, resource.dataKey));
  const created = new Map<string, ReturnType<typeof ArtifactJsonCreateHttpInputV1Schema.parse>>();
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: sealCurrentness };
    if (path.endsWith('/v1/account/encryption')) return { status: 200, data: { mode, updatedAt: 0 } };
    const id = path.split('/').at(-1)!;
    return {
      status: 200,
      data: {
        ...(created.get(id) ?? {
          id,
          header: encode({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: detail.content.name }),
          body: encode({ body: JSON.stringify(detail.content) }),
          dataEncryptionKey: resource.mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : resource.dataEncryptionKey,
        }),
        ownerAccountId: 'owner',
        access: 'owner',
        publicAudience: 'none',
        encryptionMode: mode,
        headerVersion: 1,
        bodyVersion: 1,
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
      },
    };
  });
  vi.spyOn(axios, 'post').mockImplementation(async (_url, raw) => {
    const parsed = ArtifactJsonCreateHttpInputV1Schema.parse(raw);
    created.set(parsed.id, parsed);
    return { status: 200, data: { id: parsed.id, headerVersion: 1, bodyVersion: 1 } };
  });
  const updates: unknown[] = [];
  vi.spyOn(axios, 'request').mockImplementation(async request => {
    if (request.method?.toUpperCase() === 'GET') {
      return {
        status: 200,
        data: { ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink) },
      };
    }
    updates.push(request.data);
    return { status: 200, data: { ok: true, environmentId: detail.environment.id, revision: detail.environment.revision + 1 } };
  });
  const artifacts = createCredentialedAccountArtifactStore(credentials, { serverIdentityId });
  const host = {
    credentials,
    accountArtifacts: artifacts,
    serverHttpBaseUrl: 'https://home.test',
    resolveRequestHeaders: () => ({ Authorization: `Bearer ${token}` }),
  };
  const deps = createCliDeploymentActionDeps({
    ...host,
    admitAccount: () => null,
    prepareEnvironment: createPrepareEnvironmentContentForHost(host),
    dispatchReceipt: async () => { throw new Error('Environment update cannot dispatch native work'); },
  });
  return { detail, created, updates, artifacts, host, deps };
}

describe('Environment update single-service definition edit', () => {
  it.each(['repository', 'stored'] as const)('saves copies in the %s definition through the ordinary update', async kind => {
    const { detail, created, updates, artifacts, host, deps } = await createServiceEditHarness('plain', 4,
      'services:\n  web:\n    image: nginx:1\n    deploy:\n      replicas: 2\n      resources:\n        limits:\n          cpus: "1"\n  worker:\n    image: nginx:1\n    scale: 2\n', ['web', 'worker']);
    if (kind === 'repository') detail.content.definition = { kind, ref: 'main', compose: {
      path: 'compose.yaml', services: ['web', 'worker'], profiles: ['live'],
      copiesPerComputer: [{ service: 'web', copies: 2 }, { service: 'worker', copies: 2 }],
    } };
    const previous = detail.content.definition;
    const result = await deps.deploymentAction!('deployments.environments.update', {
      serverId: 'home', environmentId: detail.environment.id, expectedRevision: detail.environment.revision,
      contentArtifactId: detail.environment.contentArtifactId,
      contentHeaderVersion: detail.environment.contentHeaderVersion,
      contentBodyVersion: detail.environment.contentBodyVersion,
      patch: { serviceEdit: { service: 'web', change: { kind: 'copiesPerComputer', copies: 4 } } },
    }, {});
    expect(result).toMatchObject({ ok: true, revision: 5 });
    expect(updates).toHaveLength(1);
    expect(created.size).toBe(1);
    const opened = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => artifacts.read([...created.keys()][0]!, {
      prepareRecipients: false, includeSharedAudience: false,
    }));
    const saved = parseInlineBody(opened).definition;
    if (previous.kind === 'repository') {
      expect(saved).toEqual({ ...previous, compose: { ...previous.compose, copiesPerComputer: [
        { service: 'web', copies: 4 }, { service: 'worker', copies: 2 },
      ] } });
    } else {
      expect(saved.contentRevision).toBe(5);
      expect(YAML.parse(saved.document)).toEqual({ services: {
        web: { image: 'nginx:1', deploy: { replicas: 4, resources: { limits: { cpus: '1' } } } },
        worker: { image: 'nginx:1', scale: 2 },
      } });
    }
  });

  it('refuses copies for an unconfigured repository without publishing a definition', async () => {
    const { detail, created, updates, deps } = await createServiceEditHarness('plain');
    detail.content.definition = { kind: 'repository', ref: 'main' };
    const result = await deps.deploymentAction!('deployments.environments.update', {
      serverId: 'home', environmentId: detail.environment.id, expectedRevision: detail.environment.revision,
      contentArtifactId: detail.environment.contentArtifactId,
      contentHeaderVersion: detail.environment.contentHeaderVersion,
      contentBodyVersion: detail.environment.contentBodyVersion,
      patch: { serviceEdit: { service: 'web', change: { kind: 'copiesPerComputer', copies: 4 } } },
    }, {});
    expect(result).toMatchObject({ ok: false, error: 'deployment_invalid' });
    expect(created.size).toBe(0);
    expect(updates).toHaveLength(0);
  });

  it.each(['plain', 'e2ee'] as const)('merges postgresSharedPreloadLibraries into the stored Compose service at matching expectedRevision (%s)', async mode => {
    const { detail, created, updates, artifacts, host, deps } = await createServiceEditHarness(mode, 4);
    const result = await deps.deploymentAction!('deployments.environments.update', {
      serverId: 'home',
      environmentId: detail.environment.id,
      expectedRevision: 4,
      contentArtifactId: detail.environment.contentArtifactId,
      contentHeaderVersion: detail.environment.contentHeaderVersion,
      contentBodyVersion: detail.environment.contentBodyVersion,
      patch: {
        serviceEdit: {
          service: 'database',
          change: { kind: 'postgresSharedPreloadLibraries', add: ['pg_stat_statements'] },
        },
      },
    }, {});
    expect(result).toMatchObject({ ok: true, environmentId: detail.environment.id, revision: 5 });
    expect(created.size).toBe(1);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ expectedRevision: 4, patch: {} });
    const opened = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => artifacts.read([...created.keys()][0]!, {
      prepareRecipients: false,
      includeSharedAudience: false,
    }));
    const body = parseInlineBody(opened);
    expect(body.definition.kind).toBe('stored');
    expect(body.definition.contentRevision).toBe(5);
    expect(body.definition.document).toContain('shared_preload_libraries=pg_stat_statements');
    expect(body.definition.document).toContain('image: nginx:1');
  });

  it('updates unencrypted Environment content on an encrypted Account for a person and not automatically', async () => {
    const { detail, created, updates, deps } = await createServiceEditHarness('e2ee', 4);
    const get = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, config) => {
      const response = await get(url, config) as { data: Record<string, unknown> };
      if (!String(url).endsWith(`/${detail.environment.contentArtifactId}`)) return response;
      return { ...response, data: { ...response.data, encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: detail.content.name }),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(detail.content) }) } };
    });
    const update = (authority: 'present_user' | 'account_automation') => deps.deploymentAction!('deployments.environments.update', {
      serverId: 'home',
      environmentId: detail.environment.id,
      expectedRevision: 4,
      contentArtifactId: detail.environment.contentArtifactId,
      contentHeaderVersion: detail.environment.contentHeaderVersion,
      contentBodyVersion: detail.environment.contentBodyVersion,
      patch: { serviceEdit: { service: 'database', change: { kind: 'postgresSharedPreloadLibraries', add: ['pg_stat_statements'] } } },
    }, { authority });
    expect(await update('account_automation')).toMatchObject({ ok: false, errorCode: 'artifact_account_mode_mismatch' });
    expect(created.size).toBe(0);
    expect(updates).toHaveLength(0);
    expect(await update('present_user')).toMatchObject({ ok: true });
  });

  it('refuses with deployment_conflict and writes nothing when expectedRevision does not match current revision', async () => {
    const { detail, created, updates, deps } = await createServiceEditHarness('plain', 5);
    const result = await deps.deploymentAction!('deployments.environments.update', {
      serverId: 'home',
      environmentId: detail.environment.id,
      expectedRevision: 4,
      contentArtifactId: detail.environment.contentArtifactId,
      contentHeaderVersion: detail.environment.contentHeaderVersion,
      contentBodyVersion: detail.environment.contentBodyVersion,
      patch: {
        serviceEdit: {
          service: 'database',
          change: { kind: 'postgresSharedPreloadLibraries', add: ['pg_stat_statements'] },
        },
      },
    }, {});
    expect(result).toMatchObject({ ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' });
    expect(created.size).toBe(0);
    expect(updates).toHaveLength(0);
  });

  it('refuses with deployment_invalid and writes nothing when the target service does not exist', async () => {
    const { detail, created, updates, deps } = await createServiceEditHarness('plain', 4);
    const result = await deps.deploymentAction!('deployments.environments.update', {
      serverId: 'home',
      environmentId: detail.environment.id,
      expectedRevision: 4,
      contentArtifactId: detail.environment.contentArtifactId,
      contentHeaderVersion: detail.environment.contentHeaderVersion,
      contentBodyVersion: detail.environment.contentBodyVersion,
      patch: {
        serviceEdit: {
          service: 'missing_db',
          change: { kind: 'postgresSharedPreloadLibraries', add: ['pg_stat_statements'] },
        },
      },
    }, {});
    expect(result).toMatchObject({ ok: false, errorCode: 'deployment_invalid', error: 'deployment_invalid' });
    expect(created.size).toBe(0);
    expect(updates).toHaveLength(0);
  });

  it('commits a signed Catalog PostgreSQL serviceEdit whose PATCH storage payload validates against DeploymentEnvironmentUpdateStorageInputV1Schema', async () => {
    const catalogPostgresDocument = JSON.stringify({
      services: {
        database: {
          image: 'postgres:17',
          environment: { POSTGRES_USER: '${DB_USER}', POSTGRES_PASSWORD: '${DB_PASSWORD}', POSTGRES_DB: '${DB_NAME}' },
          ports: [{ target: 5432, host_ip: '127.0.0.1', protocol: 'tcp' }],
          volumes: ['postgres-data:/var/lib/postgresql/data'],
          healthcheck: {
            test: ['CMD-SHELL', 'pg_isready -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"'],
            interval: '10s',
            timeout: '5s',
            retries: 5,
          },
        },
        pgbouncer: {
          image: 'edoburu/pgbouncer:v1.25.2-p0',
          environment: { DB_HOST: '${DB_HOST}', DB_PORT: '${DB_PORT}', DB_NAME: '${DB_NAME}', DB_USER: '${DB_USER}' },
          depends_on: { database: { condition: 'service_healthy' } },
        },
      },
      volumes: { 'postgres-data': {} },
    });
    const { detail, created, updates, artifacts, host, deps } = await createServiceEditHarness('e2ee', 5, catalogPostgresDocument);
    const authoredInput = {
      serverId: 'srv_service_edit',
      environmentId: detail.environment.id,
      expectedRevision: 5,
      contentArtifactId: detail.environment.contentArtifactId,
      contentHeaderVersion: detail.environment.contentHeaderVersion,
      contentBodyVersion: detail.environment.contentBodyVersion,
      patch: {
        serviceEdit: {
          service: 'database',
          change: { kind: 'postgresSharedPreloadLibraries' as const, add: ['pg_stat_statements'] },
        },
      },
    };
    const native = projectDeploymentNativeAdmissionV1('deployments.environments.update', authoredInput);
    expect(isDeploymentEnvironmentUpdateNativeAdmissionV1(native)).toBe(true);
    if (!isDeploymentEnvironmentUpdateNativeAdmissionV1(native)) {
      throw new Error('Expected update native admission');
    }
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1,
      token: 'signed-service-edit',
      binding: {
        accountId: 'owner',
        custodianAccountId: 'owner',
        authentication: { kind: 'account', tokenEpoch: 1 },
        serverIdentityId: 'srv_service_edit',
        machineId: 'controller',
        installationId: 'installed-controller',
        actionId: 'deployments.environments.update',
        environmentId: detail.environment.id,
        requestId: 'req-catalog-pg-service-edit',
        requestEnvelopeDigest: 'A'.repeat(43),
        target: { kind: 'machine', machineId: 'controller' },
        accountEncryptionMode: 'e2ee',
        deploymentNativeAdmission: native,
      },
    });
    const result = await deps.deploymentAction!('deployments.environments.update', authoredInput, {
      externalActionExecutionAuthorization: authorization,
    });
    expect(result).toMatchObject({ ok: true, environmentId: detail.environment.id, revision: 6 });
    expect(updates).toHaveLength(1);
    const parsedStorage = DeploymentEnvironmentUpdateStorageInputV1Schema.parse(updates[0]);
    const expectedCandidateId = createDeploymentEnvironmentContentArtifactIdV1({
      ...authorization.binding,
      environmentId: detail.environment.id,
    });
    expect(parsedStorage.contentArtifactId).toBe(expectedCandidateId);
    expect(parsedStorage.authoredInputDigest).toBe(native.inputDigest);
    expect(computeDeploymentEnvironmentUpdateMetadataDigestV1(parsedStorage)).toBe(native.authoredMetadataDigest);
    expect(created.has(expectedCandidateId)).toBe(true);
    const opened = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => artifacts.read(expectedCandidateId, {
      prepareRecipients: false,
      includeSharedAudience: false,
    }));
    const body = parseInlineBody(opened);
    expect(body.definition.contentRevision).toBe(6);
    expect(body.definition.document).toContain('shared_preload_libraries=pg_stat_statements');
    expect(body.definition.document).toContain('edoburu/pgbouncer:v1.25.2-p0');
  });

  it('preserves quoted shared_preload_libraries with whitespace and refuses unbalanced commands through host CAS apply', async () => {
    const quotedDoc = "services:\n  database:\n    image: postgres:17\n    command: \"postgres -c 'shared_preload_libraries=pgaudit, auto_explain'\"\n";
    const { detail, created, updates, artifacts, host, deps } = await createServiceEditHarness('plain', 4, quotedDoc);
    const result = await deps.deploymentAction!('deployments.environments.update', {
      serverId: 'home',
      environmentId: detail.environment.id,
      expectedRevision: 4,
      contentArtifactId: detail.environment.contentArtifactId,
      contentHeaderVersion: detail.environment.contentHeaderVersion,
      contentBodyVersion: detail.environment.contentBodyVersion,
      patch: {
        serviceEdit: {
          service: 'database',
          change: { kind: 'postgresSharedPreloadLibraries', add: ['pg_stat_statements'] },
        },
      },
    }, {});
    expect(result).toMatchObject({ ok: true, environmentId: detail.environment.id, revision: 5 });
    expect(created.size).toBe(1);
    expect(updates).toHaveLength(1);
    const opened = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => artifacts.read([...created.keys()][0]!, {
      prepareRecipients: false,
      includeSharedAudience: false,
    }));
    const body = parseInlineBody(opened);
    const parsed = YAML.parse(body.definition.document) as { services: { database: { command: string } } };
    expect(parsed.services.database.command).toBe("postgres -c 'shared_preload_libraries=pgaudit,auto_explain,pg_stat_statements'");

    const unbalancedDoc = "services:\n  database:\n    image: postgres:17\n    command: \"postgres -c 'shared_preload_libraries=pgaudit, auto_explain\"\n";
    const bad = await createServiceEditHarness('plain', 4, unbalancedDoc);
    const refused = await bad.deps.deploymentAction!('deployments.environments.update', {
      serverId: 'home',
      environmentId: bad.detail.environment.id,
      expectedRevision: 4,
      contentArtifactId: bad.detail.environment.contentArtifactId,
      contentHeaderVersion: bad.detail.environment.contentHeaderVersion,
      contentBodyVersion: bad.detail.environment.contentBodyVersion,
      patch: {
        serviceEdit: {
          service: 'database',
          change: { kind: 'postgresSharedPreloadLibraries', add: ['pg_stat_statements'] },
        },
      },
    }, {});
    expect(refused).toMatchObject({ ok: false, errorCode: 'deployment_invalid', error: 'deployment_invalid' });
    expect(bad.created.size).toBe(0);
    expect(bad.updates).toHaveLength(0);
  });

  it('does not mutate sibling services sharing an anchored environment during host CAS apply', async () => {
    const anchoredDoc = [
      'services:',
      '  database:',
      '    image: postgres:17',
      '    environment: &shared_env',
      '      POSTGRES_DB: app',
      '  replica:',
      '    image: postgres:17',
      '    environment: *shared_env',
      '',
    ].join('\n');
    const { detail, created, updates, artifacts, host, deps } = await createServiceEditHarness('plain', 4, anchoredDoc);
    const result = await deps.deploymentAction!('deployments.environments.update', {
      serverId: 'home',
      environmentId: detail.environment.id,
      expectedRevision: 4,
      contentArtifactId: detail.environment.contentArtifactId,
      contentHeaderVersion: detail.environment.contentHeaderVersion,
      contentBodyVersion: detail.environment.contentBodyVersion,
      patch: {
        serviceEdit: {
          service: 'database',
          change: { kind: 'composeService', environment: { PG_EXTRA: 'enabled' } },
        },
      },
    }, {});
    expect(result).toMatchObject({ ok: true, environmentId: detail.environment.id, revision: 5 });
    expect(created.size).toBe(1);
    expect(updates).toHaveLength(1);
    const opened = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => artifacts.read([...created.keys()][0]!, {
      prepareRecipients: false,
      includeSharedAudience: false,
    }));
    const body = parseInlineBody(opened);
    const parsed = YAML.parse(body.definition.document, { merge: true }) as {
      services: Record<string, { environment: Record<string, string> }>;
    };
    expect(parsed.services.database.environment).toEqual({ POSTGRES_DB: 'app', PG_EXTRA: 'enabled' });
    expect(parsed.services.replica.environment).toEqual({ POSTGRES_DB: 'app' });
  });

  it('includes the merge failure reason in details when a serviceEdit cannot be applied', async () => {
    const { detail, created, updates, deps } = await createServiceEditHarness('plain', 4);
    const refused = await deps.deploymentAction!('deployments.environments.update', {
      serverId: 'home',
      environmentId: detail.environment.id,
      expectedRevision: 4,
      contentArtifactId: detail.environment.contentArtifactId,
      contentHeaderVersion: detail.environment.contentHeaderVersion,
      contentBodyVersion: detail.environment.contentBodyVersion,
      patch: {
        serviceEdit: {
          service: 'missing_service',
          change: { kind: 'postgresSharedPreloadLibraries', add: ['pg_stat_statements'] },
        },
      },
    }, {});
    expect(refused).toMatchObject({
      ok: false,
      errorCode: 'deployment_invalid',
      error: 'deployment_invalid',
      details: { reason: 'service_not_found' },
    });
    expect(created.size).toBe(0);
    expect(updates).toHaveLength(0);
  });
});
