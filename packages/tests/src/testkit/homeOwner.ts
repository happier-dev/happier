import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HomeOwnerClaimCommandOutputV1Schema, HOME_OWNER_CLAIM_COMMAND_ARGUMENT_V1,
  type HomeOwnerClaimCommandOutputV1 } from '@happier-dev/protocol/home/governance/claim';
import { createHomeClaimCode, HOME_CLAIM_CODE_CACHE_KEY } from '../../../../apps/server/sources/app/home/governance/homeClaimCodeRecord';
import { fetchJson } from './http';
import { createServerLightDatabaseClient } from './process/serverLightDatabase';
import { renderServerLightSqliteDatabaseUrl, resolveServerLightDatabaseUrlEnv, resolveServerStartLaunchSpec,
  type StartedServer, type TestDbProvider } from './process/serverLight';
import { runLoggedCommand } from './process/spawnProcess';
import type { EnvOverrides } from './env';

/**
 * Makes an Account the owner of this fixture's disposable Home. The running Home redeems a one-time code, as it does
 * for a person: the server command would load a whole second server first, 15 seconds for each Home. The command still
 * answers without a token, when the Home refuses (it says why), and for pglite, whose database only one process can open.
 */
export async function claimTestHomeOwner(input: Readonly<{
  server: StartedServer;
  accountId: string;
  /** The Account's own sign-in, for the quick way. */
  token?: string;
  dbProvider: TestDbProvider;
  env: EnvOverrides;
}>): Promise<Pick<HomeOwnerClaimCommandOutputV1, 'targetAccountId' | 'result'>> {
  const env: NodeJS.ProcessEnv = { ...process.env, ...input.env,
    HAPPIER_DB_PROVIDER: input.dbProvider, HAPPY_DB_PROVIDER: input.dbProvider,
    HAPPIER_SERVER_LIGHT_DATA_DIR: input.server.dataDir, HAPPY_SERVER_LIGHT_DATA_DIR: input.server.dataDir,
    HAPPIER_SERVER_LIGHT_DB_DIR: join(input.server.dataDir, 'pglite'),
    HAPPY_SERVER_LIGHT_DB_DIR: join(input.server.dataDir, 'pglite'),
    PUBLIC_URL: input.server.baseUrl, HAPPIER_CANONICAL_SERVER_URL: input.server.baseUrl,
    ...resolveServerLightDatabaseUrlEnv({ dbProvider: input.dbProvider,
      generatedSqliteUrl: renderServerLightSqliteDatabaseUrl({ dbPath: join(input.server.dataDir, 'happier-server-light.sqlite') }),
      explicitDatabaseUrl: input.server.databaseUrl ?? (input.dbProvider === 'sqlite' ? input.env.DATABASE_URL
        : input.env.DATABASE_URL ?? process.env.DATABASE_URL) }),
  };
  if (input.token && input.dbProvider !== 'pglite' && env.DATABASE_URL) {
    const { code, value } = createHomeClaimCode(Date.now());
    const database = await createServerLightDatabaseClient(input.dbProvider, env.DATABASE_URL);
    try {
      await database.simpleCache.upsert({ where: { key: HOME_CLAIM_CODE_CACHE_KEY },
        update: { value }, create: { key: HOME_CLAIM_CODE_CACHE_KEY, value } });
    } finally { await database.$disconnect(); }
    const answer = await fetchJson(`${input.server.baseUrl}/v1/home/governance/claim`, { method: 'POST', timeoutMs: 60_000,
      headers: { authorization: `Bearer ${input.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
    if (answer.status === 200) return { targetAccountId: input.accountId, result: { status: 'claimed', ownerAccountId: input.accountId } };
  }
  const launch = resolveServerStartLaunchSpec({ provider: input.dbProvider, env });
  const stdoutPath = join(input.server.dataDir, 'claim-owner.stdout.log');
  let commandError: unknown;
  try {
    await runLoggedCommand({ command: launch.command,
      args: [...launch.args, `${HOME_OWNER_CLAIM_COMMAND_ARGUMENT_V1}=${input.accountId}`], cwd: launch.cwd,
      env: { ...env, ...launch.env }, stdoutPath,
      stderrPath: join(input.server.dataDir, 'claim-owner.stderr.log'), timeoutMs: null });
  } catch (error) { commandError = error; }
  const lines = (await readFile(stdoutPath, 'utf8')).split(/\r?\n/);
  for (const line of lines.reverse()) {
    try {
      const parsed = HomeOwnerClaimCommandOutputV1Schema.safeParse(JSON.parse(line));
      if (parsed.success) return parsed.data;
    } catch { /* Server diagnostics are interleaved with the structured command result. */ }
  }
  if (commandError) throw commandError;
  throw new Error(`Home owner claim returned no structured result (${stdoutPath})`);
}
