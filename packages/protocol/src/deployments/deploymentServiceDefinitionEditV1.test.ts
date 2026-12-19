import { describe, expect, it } from 'vitest';
import {
  DeploymentEnvironmentContentPatchV1Schema,
  DeploymentEnvironmentProposedServiceEditV1Schema,
  DeploymentServiceDefinitionEditV1Schema,
  applyDeploymentServiceDefinitionEditV1,
  hasDeploymentEnvironmentContentPatchV1,
  omitDeploymentEnvironmentPrivateContentPatchV1,
} from './deploymentEnvironmentContentPatchV1.js';
import { DeploymentEnvironmentUpdateInputV1Schema } from './deploymentActionsV1.js';
import { DeploymentEnvironmentUpdateStorageInputV1Schema } from './deploymentStorageInputsV1.js';
import {
  computeDeploymentEnvironmentUpdateMetadataDigestV1,
  isDeploymentEnvironmentUpdateNativeAdmissionV1,
  projectDeploymentNativeAdmissionV1,
} from './deploymentCandidatePublicationV1.js';
import { PluginUiOpenDeploymentRequestV1Schema } from '../plugins/ui/hostApiRequests.js';

describe('DeploymentServiceDefinitionEditV1', () => {
  it('merges postgresSharedPreloadLibraries into absent, array, existing-preload, and string Compose commands idempotently', async () => {
    const edit = DeploymentServiceDefinitionEditV1Schema.parse({
      service: 'database',
      change: { kind: 'postgresSharedPreloadLibraries', add: ['pg_stat_statements'] },
    });

    const absent = await applyDeploymentServiceDefinitionEditV1(
      'services:\n  database:\n    image: postgres:17\n  web:\n    image: nginx:1\n',
      edit,
    );
    expect(absent.ok).toBe(true);
    if (absent.ok) {
      expect(absent.changed).toBe(true);
      expect(absent.document).toContain('shared_preload_libraries=pg_stat_statements');
      expect(absent.document).toContain('image: nginx:1');
    }

    const withExistingArg = await applyDeploymentServiceDefinitionEditV1(
      'services:\n  database:\n    image: postgres:17\n    command:\n      - postgres\n      - -c\n      - max_connections=200\n',
      edit,
    );
    expect(withExistingArg.ok).toBe(true);
    if (withExistingArg.ok) {
      expect(withExistingArg.changed).toBe(true);
      expect(withExistingArg.document).toContain('max_connections=200');
      expect(withExistingArg.document).toContain('shared_preload_libraries=pg_stat_statements');
    }

    const withExistingPreload = await applyDeploymentServiceDefinitionEditV1(
      'services:\n  database:\n    image: postgres:17\n    command:\n      - postgres\n      - -c\n      - shared_preload_libraries=pgaudit\n',
      edit,
    );
    expect(withExistingPreload.ok).toBe(true);
    if (withExistingPreload.ok) {
      expect(withExistingPreload.changed).toBe(true);
      expect(withExistingPreload.document).toContain('shared_preload_libraries=pgaudit,pg_stat_statements');
    }

    const alreadyPresent = await applyDeploymentServiceDefinitionEditV1(
      'services:\n  database:\n    image: postgres:17\n    command:\n      - postgres\n      - -c\n      - shared_preload_libraries=pgaudit,pg_stat_statements\n',
      edit,
    );
    expect(alreadyPresent.ok).toBe(true);
    if (alreadyPresent.ok) {
      expect(alreadyPresent.changed).toBe(false);
    }

    const stringCommand = await applyDeploymentServiceDefinitionEditV1(
      'services:\n  database:\n    image: postgres:17\n    command: postgres -c max_connections=100\n',
      edit,
    );
    expect(stringCommand.ok).toBe(true);
    if (stringCommand.ok) {
      expect(stringCommand.changed).toBe(true);
      expect(stringCommand.document).toContain('max_connections=100');
      expect(stringCommand.document).toContain('shared_preload_libraries=pg_stat_statements');
    }
  });

  it('merges composeService appendCommandArgs and environment while preserving other services', async () => {
    const edit = DeploymentServiceDefinitionEditV1Schema.parse({
      service: 'database',
      change: {
        kind: 'composeService',
        appendCommandArgs: ['-c', 'log_min_duration_statement=500'],
        environment: { PG_EXTRA: 'enabled' },
      },
    });
    const merged = await applyDeploymentServiceDefinitionEditV1(
      'services:\n  database:\n    image: postgres:17\n    command:\n      - postgres\n    environment:\n      POSTGRES_DB: app\n',
      edit,
    );
    expect(merged.ok).toBe(true);
    if (merged.ok) {
      expect(merged.changed).toBe(true);
      expect(merged.document).toContain('log_min_duration_statement=500');
      expect(merged.document).toContain('POSTGRES_DB: app');
      expect(merged.document).toContain('PG_EXTRA: enabled');
    }
  });

  it('refuses an unknown Compose service with deployment_invalid', async () => {
    const result = await applyDeploymentServiceDefinitionEditV1(
      'services:\n  web:\n    image: nginx:1\n',
      { service: 'database', change: { kind: 'postgresSharedPreloadLibraries', add: ['pg_stat_statements'] } },
    );
    expect(result).toEqual({ ok: false, error: 'deployment_invalid', reason: 'service_not_found' });
  });

  it('treats serviceEdit as a private content patch mutually exclusive with definition and carries it in openDeployment', () => {
    const serviceEdit = {
      service: 'database',
      change: { kind: 'postgresSharedPreloadLibraries' as const, add: ['pg_stat_statements'] },
    };
    const patch = DeploymentEnvironmentContentPatchV1Schema.parse({ serviceEdit });
    expect(hasDeploymentEnvironmentContentPatchV1(patch)).toBe(true);
    expect(omitDeploymentEnvironmentPrivateContentPatchV1(patch)).toEqual({});

    const updateBase = {
      serverId: 'home',
      environmentId: 'env-1',
      expectedRevision: 3,
      contentArtifactId: 'art-1',
      contentHeaderVersion: 1,
      contentBodyVersion: 1,
    };
    expect(DeploymentEnvironmentUpdateInputV1Schema.safeParse({ ...updateBase, patch: { serviceEdit } }).success).toBe(true);
    expect(DeploymentEnvironmentUpdateInputV1Schema.safeParse({
      ...updateBase,
      patch: {
        serviceEdit,
        definition: { from: 'compose', document: 'services: { database: { image: postgres:17 } }', profiles: [], services: ['database'] },
      },
    }).success).toBe(false);

    const proposedServiceEdit = DeploymentEnvironmentProposedServiceEditV1Schema.parse({
      expectedRevision: 3,
      edit: serviceEdit,
      redeploy: true,
    });
    expect(PluginUiOpenDeploymentRequestV1Schema.parse({
      environmentId: 'env-1',
      proposedServiceEdit,
    }).proposedServiceEdit).toEqual(proposedServiceEdit);

    const authoredInput = { ...updateBase, patch: { serviceEdit } };
    const native = projectDeploymentNativeAdmissionV1('deployments.environments.update', authoredInput);
    expect(isDeploymentEnvironmentUpdateNativeAdmissionV1(native)).toBe(true);
    if (!isDeploymentEnvironmentUpdateNativeAdmissionV1(native)) {
      throw new Error('Expected update native admission');
    }
    const storageBody = {
      ...updateBase,
      contentArtifactId: 'art-prepared-1',
      contentHeaderVersion: 1,
      contentBodyVersion: 1,
      patch: {},
      authoredInputDigest: native.inputDigest,
    };
    expect(DeploymentEnvironmentUpdateStorageInputV1Schema.safeParse(storageBody).success).toBe(true);
    expect(computeDeploymentEnvironmentUpdateMetadataDigestV1(storageBody)).toBe(native.authoredMetadataDigest);
    expect(DeploymentEnvironmentUpdateStorageInputV1Schema.safeParse(authoredInput).success).toBe(false);
  });
});
