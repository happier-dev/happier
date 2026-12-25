import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { CORE_E2E_SLOW_TEST_SUFFIX } from '../../../scripts/testing/lib/testFileNames.mjs';
import { shouldUseCliSourceEntrypoint } from '../src/testkit/process/providerSourcePreparation.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '../../..');

function resolveServerAppWorkspaceName() {
  try {
    const pkgPath = resolve(REPO_ROOT, 'apps', 'server', 'package.json');
    const raw = readFileSync(pkgPath, 'utf8');
    const json = JSON.parse(raw);
    const name = typeof json?.name === 'string' ? json.name.trim() : '';
    return name || '@happier-dev/server';
  } catch {
    return '@happier-dev/server';
  }
}

function resolveCliAppWorkspaceName() {
  try {
    const pkgPath = resolve(REPO_ROOT, 'apps', 'cli', 'package.json');
    const raw = readFileSync(pkgPath, 'utf8');
    const json = JSON.parse(raw);
    const name = typeof json?.name === 'string' ? json.name.trim() : '';
    return name || '@happier-dev/cli';
  } catch {
    return '@happier-dev/cli';
  }
}

export function sanitizeDockerEnv(env) {
  const out = { ...(env ?? {}) };
  // Allow docker client to negotiate with the daemon. On some machines, DOCKER_API_VERSION is pinned
  // and can cause `docker run` to fail with “server supports a different API version”.
  delete out.DOCKER_API_VERSION;
  return out;
}

export function buildDbContainerPlan({ db, name }) {
  if (db !== 'postgres' && db !== 'mysql') {
    throw new Error(`Unsupported db: ${String(db)}`);
  }

  const baseName = name && String(name).trim() ? String(name).trim() : `happier-test-${db}-${randomUUID().slice(0, 8)}`;

  if (db === 'postgres') {
    return {
      db,
      name: baseName,
      image: 'postgres:17',
      env: {
        POSTGRES_DB: 'happier',
        POSTGRES_USER: 'happier',
        POSTGRES_PASSWORD: 'happier',
      },
      ports: { containerPort: 5432, publishSpec: '127.0.0.1::5432' },
      healthCmd: 'pg_isready -U happier -d happier',
    };
  }

  return {
    db,
    name: baseName,
    image: 'mysql:8.0',
    env: {
      MYSQL_ROOT_PASSWORD: 'happier',
      MYSQL_DATABASE: 'happier',
    },
    ports: { containerPort: 3306, publishSpec: '127.0.0.1::3306' },
    // Use CMD-SHELL so $MYSQL_ROOT_PASSWORD is expanded by the container shell.
    healthCmd: 'mysqladmin ping -h 127.0.0.1 -u root -p$MYSQL_ROOT_PASSWORD',
  };
}

export function parseDockerPortLine(line) {
  const raw = String(line ?? '').trim();
  const match = raw.match(/^(.+):(\d+)$/);
  if (!match) throw new Error(`Failed to parse docker port line: ${raw}`);
  return { host: match[1], port: Number(match[2]) };
}

function normalizeDockerHostForUrl(host) {
  const raw = String(host ?? '').trim();
  if (!raw) return '127.0.0.1';
  // `docker port` can return wildcard bindings; connecting to those is typically wrong.
  if (raw === '0.0.0.0' || raw === '::' || raw === '[::]') return '127.0.0.1';
  // URL hostnames with `:` must be wrapped in brackets.
  if (raw.includes(':') && !raw.startsWith('[')) return `[${raw}]`;
  return raw;
}

export function buildDatabaseUrlForContainer({ db, host, port }) {
  const h = normalizeDockerHostForUrl(host);
  const p = Number(port);
  if (db === 'postgres') {
    return `postgresql://happier:happier@${h}:${p}/happier?sslmode=disable`;
  }
  if (db === 'mysql') {
    return `mysql://root:happier@${h}:${p}/happier`;
  }
  throw new Error(`Unsupported db: ${String(db)}`);
}

export function buildExtendedDbCommandPlan({ db, mode, databaseUrl, contractFile = undefined, contractReport = undefined, contractWorkspace = undefined, e2eFile = undefined,
  uiFile = undefined, uiGrep = undefined, containerId = undefined, env = process.env }) {
  if (db !== 'postgres' && db !== 'mysql') {
    throw new Error(`Unsupported db: ${String(db)}`);
  }
  if (
    mode !== 'e2e'
    && mode !== 'ui'
    && mode !== 'contract'
    && mode !== 'extended'
    && mode !== 'session-system-record-upgrade'
  ) {
    throw new Error(`Unsupported mode: ${String(mode)}`);
  }
  if (!databaseUrl || !String(databaseUrl).trim()) {
    throw new Error('Missing databaseUrl');
  }
  const contractFiles = contractFile === undefined ? [] : Array.isArray(contractFile) ? contractFile : [contractFile];
  if (contractFile !== undefined && (mode === 'e2e' || mode === 'ui' || contractFiles.length === 0
    || contractFiles.some(file => typeof file !== 'string' || !file.trim() || file.startsWith('-')))) {
    throw new Error('A contract file filter requires contract or extended mode and a test file path');
  }
  if (contractWorkspace !== undefined && ((contractWorkspace !== 'server' && contractWorkspace !== 'cli')
    || (mode !== 'contract' && mode !== 'extended'))) {
    throw new Error('A contract workspace selector requires contract or extended mode and server or cli');
  }
  const e2eFiles = e2eFile === undefined ? [] : Array.isArray(e2eFile) ? e2eFile : [e2eFile];
  if (e2eFile !== undefined && (mode !== 'e2e' || e2eFiles.length === 0
    || e2eFiles.some(file => typeof file !== 'string' || !file.trim() || file.startsWith('-')))) {
    throw new Error('An e2e file filter requires e2e mode and a test file path');
  }
  if (uiFile !== undefined && (mode !== 'ui' || typeof uiFile !== 'string' || !uiFile.trim() || uiFile.startsWith('-'))) {
    throw new Error('A UI file filter requires ui mode and a test file path');
  }
  if (uiGrep !== undefined && (mode !== 'ui' || typeof uiGrep !== 'string' || !uiGrep.trim())) {
    throw new Error('A UI grep filter requires ui mode and a test name pattern');
  }

  /** @type {Array<{kind: string, command: string, args: string[], env: Record<string, string>}>} */
  const steps = [];

  const prebuildCliSharedStep = {
    kind: 'prebuild-cli-shared',
    command: 'pnpm',
    args: ['--silent', '--filter', resolveCliAppWorkspaceName(), 'run', 'build:shared'],
    env: { CI: '1' },
  };

  const prebuildCliStep = {
    kind: 'prebuild-cli',
    command: 'pnpm',
    args: ['--silent', '--filter', resolveCliAppWorkspaceName(), 'run', 'build:prepared'],
    env: { CI: '1' },
  };

  const usesSourceEntrypoint = shouldUseCliSourceEntrypoint(env);
  const e2eStep = {
    kind: 'e2e',
    command: 'pnpm',
    args: ['run', 'test:e2e'],
    env: {
      // Core fixtures launch the server with the workspace source loader too.
      // Apply their skip before global setup, which runs before fixture creation.
      ...(usesSourceEntrypoint ? {
        HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD:
          env.HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD
          ?? env.HAPPY_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD ?? '1',
      } : {}),
      HAPPIER_E2E_DB_PROVIDER: db,
      HAPPIER_DB_PROVIDER: db,
      DATABASE_URL: String(databaseUrl),
      ...(containerId === undefined ? {} : {
        HAPPIER_DB_CONTRACT_CONTAINER_ID: containerId,
        HAPPIER_DB_CONTRACT_TEMPLATE_URL: databaseUrl,
      }),
      ...(db === 'postgres'
        ? { HAPPIER_TEST_POSTGRES_DATABASE_URL: String(databaseUrl) }
        : { HAPPIER_TEST_MYSQL_DATABASE_URL: String(databaseUrl) }),
    },
  };
  const uiStep = {
    kind: 'ui',
    command: 'pnpm',
    args: ['--filter', '@happier-dev/tests', 'exec', 'node', 'scripts/run-playwright-with-heartbeat.mjs',
      '--config', 'playwright.ui.config.mjs', ...(uiFile === undefined ? [] : [uiFile]),
      ...(uiGrep === undefined ? [] : ['--grep', uiGrep])],
    env: { ...e2eStep.env, ...(usesSourceEntrypoint ? {
      // Playwright imports the suite before its fixtures run. Apply the same
      // workspace source loader used by the real CLI/server fixture processes.
      NODE_OPTIONS: [env.NODE_OPTIONS, '--import',
        pathToFileURL(resolve(REPO_ROOT, 'packages/cli-common/registerSourceRuntime.mjs')).href].filter(Boolean).join(' '),
    } : {}) },
  };

  const providerEnv = (url) => ({
    HAPPIER_DB_PROVIDER: db,
    DATABASE_URL: String(url),
    ...(db === 'postgres'
      ? { HAPPIER_TEST_POSTGRES_DATABASE_URL: String(url) }
      : { HAPPIER_TEST_MYSQL_DATABASE_URL: String(url) }),
  });

  const migrateStep =
    db === 'mysql'
      ? {
          kind: 'migrate',
          command: 'pnpm',
          args: ['--silent', '--filter', resolveServerAppWorkspaceName(), 'run', 'migrate:mysql:deploy'],
          env: providerEnv(databaseUrl),
        }
      : {
          kind: 'migrate',
          command: 'pnpm',
          args: ['--silent', '--filter', resolveServerAppWorkspaceName(), 'run', 'migrate:full:deploy'],
          env: providerEnv(databaseUrl),
        };

  const mysqlContractUrl = db === 'mysql' ? new URL(databaseUrl) : undefined;
  // The MySQL global lock contract runs 16 contenders on one client. Four
  // default Vitest workers with two pools each (admin and fixture) can prefill
  // 128 connections at that width, leaving room for migrations under MySQL's 151.
  mysqlContractUrl?.searchParams.set('connection_limit', '16');
  const contractDatabaseUrl = mysqlContractUrl?.href ?? databaseUrl;
  const contractStep = {
    kind: 'contract',
    command: 'pnpm',
    args: ['--filter', contractWorkspace === 'cli' ? resolveCliAppWorkspaceName() : resolveServerAppWorkspaceName(),
      'run', contractWorkspace === 'cli' ? 'test:integration' : 'test:db-contract', ...contractFiles,
      ...(contractReport === undefined ? [] : ['--reporter=default', '--reporter=json', `--outputFile.json=${contractReport}`])],
    env: {
      ...providerEnv(contractDatabaseUrl),
      ...(containerId === undefined ? {} : {
        HAPPIER_DB_CONTRACT_CONTAINER_ID: containerId,
        HAPPIER_DB_CONTRACT_TEMPLATE_URL: contractDatabaseUrl,
      }),
    },
  };

  const mysqlVoiceIdentityUpgradeContractStep = {
    kind: 'mysql-voice-identity-upgrade-contract',
    command: 'pnpm',
    args: ['--silent', '--filter', resolveServerAppWorkspaceName(), 'run', 'test:mysql-voice-identity-upgrade-contract'],
    env: {
      HAPPIER_DB_PROVIDER: 'mysql',
      DATABASE_URL: String(databaseUrl),
    },
  };

  if (mode === 'session-system-record-upgrade') {
    const fixtureStep = (operation) => ({
      kind: `session-system-record-upgrade-${operation}`,
      command: 'pnpm',
      args: [
        '--silent',
        '--filter',
        resolveServerAppWorkspaceName(),
        'run',
        'test:session-system-record-upgrade-fixture',
        operation,
      ],
      env: providerEnv(databaseUrl),
    });
    const canonicalMigration = {
      ...migrateStep,
      env: migrateStep.env,
    };
    return [
      fixtureStep('seed'),
      { ...canonicalMigration, kind: 'session-system-record-migrate-first' },
      { ...canonicalMigration, kind: 'session-system-record-migrate-second' },
      fixtureStep('verify'),
      {
        ...contractStep,
        kind: 'session-system-record-board-contract',
        args: [
          '--filter',
          resolveServerAppWorkspaceName(),
          'run',
          'test:db-contract',
          'sources/app/session/systemRecords/sessionSystemRecords.dbcontract.spec.ts',
        ],
      },
    ];
  }

  if (mode === 'e2e' || mode === 'ui') {
    const selectedE2eSteps = e2eFile === undefined ? [e2eStep] : [false, true].flatMap(slow => {
      const files = e2eFiles.filter(file => file.endsWith(CORE_E2E_SLOW_TEST_SUFFIX) === slow);
      if (files.length === 0) return [];
      return [{ ...e2eStep, args: [
        '--filter', '@happier-dev/tests', 'exec', 'node', 'scripts/run-vitest-with-heartbeat.mjs',
        '--config', slow ? 'vitest.core.slow.config.ts' : 'vitest.core.fast.config.ts', ...files,
      ] }];
    });
    const selectedSteps = mode === 'ui' ? [uiStep] : selectedE2eSteps;
    if ((mode === 'ui' || e2eFile !== undefined) && usesSourceEntrypoint) return selectedSteps;
    return [prebuildCliSharedStep, prebuildCliStep, ...selectedSteps];
  }
  if (mode === 'contract') {
    return db === 'mysql'
      ? [mysqlVoiceIdentityUpgradeContractStep, migrateStep, contractStep]
      : [migrateStep, contractStep];
  }
  return [prebuildCliSharedStep, prebuildCliStep, e2eStep, migrateStep, contractStep];
}
