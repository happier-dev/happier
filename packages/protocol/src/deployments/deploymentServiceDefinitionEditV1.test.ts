import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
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
  it('updates both Compose count spellings while preserving resources shared through a YAML anchor', async () => {
    const document = `services:
  web:
    image: nginx
    scale: 2
    deploy:
      replicas: 2
      resources: &limits
        limits:
          cpus: '1'
  worker:
    image: nginx
    deploy:
      replicas: 1
      resources: *limits
`;
    const edit = { service: 'web', change: { kind: 'copiesPerComputer', copies: 4 } } as const;
    const saved = await applyDeploymentServiceDefinitionEditV1(document, edit);
    expect(saved).toMatchObject({ ok: true, changed: true });
    if (!saved.ok) return;
    expect(YAML.parse(saved.document)).toEqual({ services: {
      web: { image: 'nginx', scale: 4, deploy: { replicas: 4, resources: { limits: { cpus: '1' } } } },
      worker: { image: 'nginx', deploy: { replicas: 1, resources: { limits: { cpus: '1' } } } },
    } });
    await expect(applyDeploymentServiceDefinitionEditV1(saved.document, edit))
      .resolves.toEqual({ ok: true, changed: false, document: saved.document });
  });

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

  it('preserves quoted shared_preload_libraries arguments with whitespace and refuses unsupported or unbalanced shell forms', async () => {
    const edit = DeploymentServiceDefinitionEditV1Schema.parse({
      service: 'database',
      change: { kind: 'postgresSharedPreloadLibraries', add: ['pg_stat_statements'] },
    });

    const singleQuoted = await applyDeploymentServiceDefinitionEditV1(
      "services:\n  database:\n    image: postgres:17\n    command: \"postgres -c 'shared_preload_libraries=pgaudit, auto_explain'\"\n",
      edit,
    );
    expect(singleQuoted.ok).toBe(true);
    if (singleQuoted.ok) {
      expect(singleQuoted.changed).toBe(true);
      const parsed = YAML.parse(singleQuoted.document) as { services: { database: { command: string } } };
      expect(parsed.services.database.command).toBe("postgres -c 'shared_preload_libraries=pgaudit,auto_explain,pg_stat_statements'");
    }

    const doubleQuoted = await applyDeploymentServiceDefinitionEditV1(
      'services:\n  database:\n    image: postgres:17\n    command: \'postgres -c "shared_preload_libraries=pgaudit, auto_explain"\'\n',
      edit,
    );
    expect(doubleQuoted.ok).toBe(true);
    if (doubleQuoted.ok) {
      expect(doubleQuoted.changed).toBe(true);
      const parsed = YAML.parse(doubleQuoted.document) as { services: { database: { command: string } } };
      expect(parsed.services.database.command).toBe('postgres -c "shared_preload_libraries=pgaudit,auto_explain,pg_stat_statements"');
    }

    const unbalancedQuote = await applyDeploymentServiceDefinitionEditV1(
      "services:\n  database:\n    image: postgres:17\n    command: \"postgres -c 'shared_preload_libraries=pgaudit, auto_explain\"\n",
      edit,
    );
    expect(unbalancedQuote).toEqual({ ok: false, error: 'deployment_invalid', reason: 'invalid_compose' });

    const unsupportedShellForm = await applyDeploymentServiceDefinitionEditV1(
      'services:\n  database:\n    image: postgres:17\n    command: postgres -c shared_preload_libraries=pgaudit && echo ready\n',
      edit,
    );
    expect(unsupportedShellForm).toEqual({ ok: false, error: 'deployment_invalid', reason: 'invalid_compose' });
  });

  it('keeps anchored and aliased environment edits confined to the named service without mutating sibling services', async () => {
    const edit = DeploymentServiceDefinitionEditV1Schema.parse({
      service: 'database',
      change: {
        kind: 'composeService',
        environment: { PG_EXTRA: 'enabled' },
      },
    });

    const anchoredSharedEnv = [
      'services:',
      '  database:',
      '    image: postgres:17',
      '    environment: &shared_env',
      '      POSTGRES_DB: app',
      '  replica:',
      '    image: postgres:17',
      '    environment: *shared_env',
      '  analytics:',
      '    image: postgres:17',
      '    environment:',
      '      <<: *shared_env',
      '      REPLICA_MODE: "1"',
      '',
    ].join('\n');

    const result = await applyDeploymentServiceDefinitionEditV1(anchoredSharedEnv, edit);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.changed).toBe(true);
      const parsed = YAML.parse(result.document, { merge: true }) as {
        services: Record<string, { environment: Record<string, string> }>;
      };
      expect(parsed.services.database.environment).toEqual({ POSTGRES_DB: 'app', PG_EXTRA: 'enabled' });
      expect(parsed.services.replica.environment).toEqual({ POSTGRES_DB: 'app' });
      expect(parsed.services.analytics.environment).toEqual({ POSTGRES_DB: 'app', REPLICA_MODE: '1' });
    }

    const aliasFromExtension = [
      'x-shared-env: &shared_env',
      '  POSTGRES_DB: app',
      'services:',
      '  database:',
      '    image: postgres:17',
      '    environment: *shared_env',
      '  replica:',
      '    image: postgres:17',
      '    environment: *shared_env',
      '',
    ].join('\n');

    const aliasResult = await applyDeploymentServiceDefinitionEditV1(aliasFromExtension, edit);
    expect(aliasResult.ok).toBe(true);
    if (aliasResult.ok) {
      expect(aliasResult.changed).toBe(true);
      const parsed = YAML.parse(aliasResult.document, { merge: true }) as {
        services: Record<string, { environment: Record<string, string> }>;
      };
      expect(parsed.services.database.environment).toEqual({ POSTGRES_DB: 'app', PG_EXTRA: 'enabled' });
      expect(parsed.services.replica.environment).toEqual({ POSTGRES_DB: 'app' });
    }

    const mergedAnchorAlias = [
      'x-base-env: &base_env',
      '  POSTGRES_USER: postgres',
      '  POSTGRES_DB: base',
      'x-shared-env: &shared_env',
      '  <<: *base_env',
      '  POSTGRES_DB: app',
      'services:',
      '  database:',
      '    image: postgres:17',
      '    environment: *shared_env',
      '  replica:',
      '    image: postgres:17',
      '    environment: *shared_env',
      '',
    ].join('\n');

    const mergedAliasPromise = applyDeploymentServiceDefinitionEditV1(mergedAnchorAlias, edit);
    await expect(mergedAliasPromise).resolves.toMatchObject({ ok: true, changed: true });
    const mergedAliasResult = await mergedAliasPromise;
    if (mergedAliasResult.ok) {
      const parsed = YAML.parse(mergedAliasResult.document, { merge: true }) as {
        services: Record<string, { environment: Record<string, string> }>;
      };
      expect(parsed.services.database.environment).toEqual({
        POSTGRES_USER: 'postgres',
        POSTGRES_DB: 'app',
        PG_EXTRA: 'enabled',
      });
      expect(parsed.services.replica.environment).toEqual({
        POSTGRES_USER: 'postgres',
        POSTGRES_DB: 'app',
      });
    }
  });

  it('relocates an anchored command to remaining sibling aliases when editing the target service command', async () => {
    const anchoredCommandDoc = [
      'services:',
      '  database:',
      '    image: postgres:17',
      '    command: &shared_cmd',
      '      - postgres',
      '      - -c',
      '      - max_connections=100',
      '  replica:',
      '    image: postgres:17',
      '    command: *shared_cmd',
      '  analytics:',
      '    image: postgres:17',
      '    command: *shared_cmd',
      '',
    ].join('\n');

    const preloadPromise = applyDeploymentServiceDefinitionEditV1(anchoredCommandDoc, {
      service: 'database',
      change: { kind: 'postgresSharedPreloadLibraries', add: ['pg_stat_statements'] },
    });
    await expect(preloadPromise).resolves.toMatchObject({ ok: true, changed: true });
    const preloadResult = await preloadPromise;
    if (preloadResult.ok) {
      const parsed = YAML.parse(preloadResult.document) as {
        services: Record<string, { command: string[] }>;
      };
      expect(parsed.services.database.command).toEqual([
        'postgres',
        '-c',
        'max_connections=100',
        '-c',
        'shared_preload_libraries=pg_stat_statements',
      ]);
      expect(parsed.services.replica.command).toEqual(['postgres', '-c', 'max_connections=100']);
      expect(parsed.services.analytics.command).toEqual(['postgres', '-c', 'max_connections=100']);
    }

    const replacePromise = applyDeploymentServiceDefinitionEditV1(anchoredCommandDoc, {
      service: 'database',
      change: { kind: 'composeService', command: ['postgres', '-c', 'max_connections=200'] },
    });
    await expect(replacePromise).resolves.toMatchObject({ ok: true, changed: true });
    const replaceResult = await replacePromise;
    if (replaceResult.ok) {
      const parsed = YAML.parse(replaceResult.document) as {
        services: Record<string, { command: string[] }>;
      };
      expect(parsed.services.database.command).toEqual(['postgres', '-c', 'max_connections=200']);
      expect(parsed.services.replica.command).toEqual(['postgres', '-c', 'max_connections=100']);
      expect(parsed.services.analytics.command).toEqual(['postgres', '-c', 'max_connections=100']);
    }

    const singleSiblingDoc = [
      'services:',
      '  database:',
      '    image: postgres:17',
      '    command: &shared_cmd',
      '      - postgres',
      '  replica:',
      '    image: postgres:17',
      '    command: *shared_cmd',
      '',
    ].join('\n');

    const appendPromise = applyDeploymentServiceDefinitionEditV1(singleSiblingDoc, {
      service: 'database',
      change: { kind: 'composeService', appendCommandArgs: ['-c', 'log_min_duration_statement=500'] },
    });
    await expect(appendPromise).resolves.toMatchObject({ ok: true, changed: true });
    const appendResult = await appendPromise;
    if (appendResult.ok) {
      const parsed = YAML.parse(appendResult.document) as {
        services: Record<string, { command: string[] }>;
      };
      expect(parsed.services.database.command).toEqual(['postgres', '-c', 'log_min_duration_statement=500']);
      expect(parsed.services.replica.command).toEqual(['postgres']);
    }
  });

  it('keeps sibling Scalar command aliases on the original command', async () => {
    const document = [
      'services:',
      '  database:',
      '    command: &shared_cmd postgres -c max_connections=100',
      '  replica:',
      '    command: *shared_cmd',
      '  analytics:',
      '    command: *shared_cmd',
      '',
    ].join('\n');

    const result = await applyDeploymentServiceDefinitionEditV1(document, {
      service: 'database',
      change: { kind: 'composeService', appendCommandArgs: ['-c', 'log_min_duration_statement=500'] },
    });

    expect(result).toMatchObject({ ok: true, changed: true });
    if (!result.ok) throw new Error('Expected the edited Compose document');
    expect(YAML.parse(result.document)).toEqual({ services: {
      database: { command: 'postgres -c max_connections=100 -c log_min_duration_statement=500' },
      replica: { command: 'postgres -c max_connections=100' },
      analytics: { command: 'postgres -c max_connections=100' },
    } });
  });

  it('keeps the command a service inherits through a merge key when adding a preload or arguments', async () => {
    const document = (local: string[] = []) => [
      'x-postgres: &postgres',
      '  image: postgres:17',
      '  command: [postgres, -c, max_connections=200]',
      'services:',
      '  database:',
      '    <<: *postgres',
      ...local,
      '  replica:',
      '    <<: *postgres',
      '',
    ].join('\n');
    const preload = { kind: 'postgresSharedPreloadLibraries' as const, add: ['pg_stat_statements' as const] };
    const append = { kind: 'composeService' as const, appendCommandArgs: ['-c', 'log_min_duration_statement=500'] };
    const inherited = ['postgres', '-c', 'max_connections=200'];
    const cases = [
      { change: preload, local: [], command: [...inherited, '-c', 'shared_preload_libraries=pg_stat_statements'] },
      { change: append, local: [], command: [...inherited, '-c', 'log_min_duration_statement=500'] },
      { change: append, local: ['    command: [postgres, -c, work_mem=8MB]'],
        command: ['postgres', '-c', 'work_mem=8MB', '-c', 'log_min_duration_statement=500'] },
    ];
    for (const { change, local, command } of cases) {
      const result = await applyDeploymentServiceDefinitionEditV1(document(local), { service: 'database', change });
      if (!result.ok) throw new Error('Expected the edited Compose document');
      expect(YAML.parse(result.document, { merge: true }).services).toEqual({
        database: { image: 'postgres:17', command }, replica: { image: 'postgres:17', command: inherited } });
    }
  });

  it('treats an empty YAML environment key (null scalar) as an empty environment map', async () => {
    const emptyEnvDoc = [
      'services:',
      '  database:',
      '    image: postgres:17',
      '    environment:',
      '',
    ].join('\n');

    const result = await applyDeploymentServiceDefinitionEditV1(emptyEnvDoc, {
      service: 'database',
      change: {
        kind: 'composeService',
        environment: { PG_EXTRA: 'enabled' },
      },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.changed).toBe(true);
      const parsed = YAML.parse(result.document) as {
        services: { database: { environment: Record<string, string> } };
      };
      expect(parsed.services.database.environment).toEqual({ PG_EXTRA: 'enabled' });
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

it.each([
  ['      DATABASE_URL: &old postgres://db/items', 'postgres://db/items'],
  ['      - &old DATABASE_URL=postgres://db/items', 'DATABASE_URL=postgres://db/items'],
])('replaces an environment entry without changing its scalar aliases (%s)', async (line, previous) => {
  const document = ['services:', '  app:', '    environment:', line, 'x-example: *old'].join('\n');
  const result = await applyDeploymentServiceDefinitionEditV1(document,
    { service: 'app', change: { kind: 'composeService', environment: { DATABASE_URL: 'postgres://dedicated/items' } } });
  if (!result.ok) throw new Error(result.reason);
  const updated = (await import('yaml')).parse(result.document);
  expect(updated['x-example']).toBe(previous);
  expect(updated.services.app.environment).toEqual(line.includes('- &old')
    ? ['DATABASE_URL=postgres://dedicated/items'] : { DATABASE_URL: 'postgres://dedicated/items' });
});
