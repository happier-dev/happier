import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { ensureProductionIrohNodeAddon, stageProductionIrohNodeAddonForConsumer } from '../../src/testkit/iroh/productionIrohNodeAddon';
import { repoRootDir } from '../../src/testkit/paths';
import { createRunDirs } from '../../src/testkit/runDir';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { runAgentAskDeploymentRegression, runTeamDeploymentTemplateRegression } from '../../src/scenarios/deploymentRegressions.scenario';
import { startDeploymentProvidersHttp } from '../../src/testkit/deploymentProvidersHttp';
import { runBrokeredVercelDeploymentJourney } from '../../src/scenarios/deploymentProviders.scenario';
import { prepareFreshDeploymentProviderAccount, runDeploymentProviderJourney, runNeonDeploymentDataJourney,
  type PreparedDeploymentProviderAccount } from '../../src/scenarios/deploymentProviders.scenario';
import { prepareOwnServerDeploymentJourney, runOwnServerDeploymentJourney, runOwnServerEnvironmentDeleteArchiveJourney,
  type PreparedOwnServerDeploymentJourney } from '../../src/scenarios/deploymentOwnServer.scenario';
import { runFreshDeploymentSourceSmoke } from '../../src/scenarios/deployments.scenario';

const run = createRunDirs({ runLabel: 'deployment-journey' });
const providerJourneys = (['vercel', 'cloudflare'] as const).map(provider => ({
  provider,
  name: `${provider} Connect to deployment settlement, Domain Add/Verify and teardown proof`,
}));
const brokeredVercelJourney = 'Team Vercel broker serves a different requester from deployment to Delete with Domain';

describe('deployment journeys through CLI Actions, PostgreSQL Home and native daemon', () => {
  let postgres: Awaited<ReturnType<typeof startDatabaseWorkbenchPostgres>> | undefined;
  let fixture: TeamSetupFFixture | undefined;
  async function startFixture(testDir: string) {
    const postgresStartedAt = performance.now();
    console.info('[deployment fixture] Starting PostgreSQL');
    postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
    const homeStartedAt = performance.now();
    console.info(`[deployment fixture] PostgreSQL ready in ${Math.round(homeStartedAt - postgresStartedAt)} ms. Starting Home`);
    const measure = process.env.HAPPIER_P03_JOURNEY_COST === '1';
    fixture = await startTeamSetupFFixture({ testDir,
      dbProvider: 'postgres', observeActionRequests: measure, advertiseRequestObservationEndpoint: measure,
      serverEnv: { DATABASE_URL: postgres.homeDatabaseUrl } });
    console.info(`[deployment fixture] Home ready in ${Math.round(performance.now() - homeStartedAt)} ms`);
    return fixture;
  }
  beforeEach(async context => {
    if (context.task.name !== brokeredVercelJourney && !providerJourneys.some(({ name }) => name === context.task.name)) {
      await startFixture(run.testDir(context.task.name));
    }
  });
  afterEach(async () => { try { await fixture?.stop(); } finally { await postgres?.stop(); fixture = undefined; postgres = undefined; } });
  for (const { provider, name } of providerJourneys) {
    it(name, async context => {
      const providerFixture = await startFixture(run.testDir(context.task.name));
      const boundary = await startDeploymentProvidersHttp();
      try { await runDeploymentProviderJourney(providerFixture, provider, boundary); }
      finally { await boundary.stop(); }
    });
  }
  it(brokeredVercelJourney, async context => {
    const testDir = run.testDir(context.task.name);
    const { addonPath } = await ensureProductionIrohNodeAddon({ testDir });
    for (const app of ['cli', 'server']) {
      stageProductionIrohNodeAddonForConsumer({ sourceAddonPath: addonPath, consumerDir: join(repoRootDir(), 'apps', app) });
    }
    const brokerFixture = await startFixture(testDir);
    const boundary = await startDeploymentProvidersHttp();
    try { await runBrokeredVercelDeploymentJourney(brokerFixture, boundary, testDir); }
    finally { await boundary.stop(); }
  });
  describe('Neon', () => {
    let boundary: Awaited<ReturnType<typeof startDeploymentProvidersHttp>> | undefined;
    let freshAccount: PreparedDeploymentProviderAccount;
    beforeEach(async () => {
      if (!fixture) throw new Error('Deployment journey fixture did not start');
      boundary = await startDeploymentProvidersHttp();
      freshAccount = await prepareFreshDeploymentProviderAccount(fixture, 'neon', boundary);
    });
    afterEach(async () => { await boundary?.stop(); boundary = undefined; });
    it('Neon data project connects to an app and runs a database statement', async () => {
      if (!fixture || !boundary) throw new Error('Neon deployment journey fixture did not start');
      await runNeonDeploymentDataJourney(fixture, boundary, freshAccount);
    });
  });
  it('Agent Ask preserves the nested UI caller for shared secrets and Team actions', async () => {
    if (!fixture) throw new Error('Deployment journey fixture did not start');
    await runAgentAskDeploymentRegression(fixture);
  });
  it('Team template instantiate succeeds or returns its typed next Action', async () => {
    if (!fixture) throw new Error('Deployment journey fixture did not start');
    await runTeamDeploymentTemplateRegression(fixture);
  });
  describe('own-server', () => {
    let prepared: PreparedOwnServerDeploymentJourney;
    beforeEach(async () => {
      if (!fixture) throw new Error('Deployment journey fixture did not start');
      prepared = await prepareOwnServerDeploymentJourney(fixture);
    });
    it('own-server deploy settles and teardown retains verification proof', async () => {
      if (!fixture) throw new Error('Deployment journey fixture did not start');
      await runOwnServerDeploymentJourney(fixture, prepared);
    });
    it('own-server Environment Delete retires unreferenced holder archives and keeps a promoted origin', async () => {
      if (!fixture) throw new Error('Deployment journey fixture did not start');
      await runOwnServerEnvironmentDeleteArchiveJourney(fixture, prepared);
    });
  });
  it('fresh Account creates and reads its first Source and enrolls a working daemon', async () => {
    if (!fixture) throw new Error('Deployment journey fixture did not start');
    await runFreshDeploymentSourceSmoke(fixture);
  });
});
