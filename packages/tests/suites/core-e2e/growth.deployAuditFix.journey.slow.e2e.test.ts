import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { afterEach, beforeAll, expect, it } from 'vitest';
import { AutomationV3RunListResponseSchema, DeploymentReceiptListResultV1Schema,
  buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../../../plugins/seo/src/seoActionIds';
import type { Site } from '../../../plugins/seo/src/sites';
import { auditIssues, fixIssueIntent, type SeoAuditRead } from '../../../plugins/seo/src/ui/model';
import { startAutomationsEverywhereDeploymentFixture } from '../../src/testkit/automationsEverywhereDeployment';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { repoRootDir } from '../../src/testkit/paths';
import { withWorkspaceSourceRuntime } from '../../src/testkit/process/tsxImportHook';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const HOST = 'growth.example';
beforeAll(async () => {
  // The source CLI reads package-local Account graphs, which can be absent on a cold test worker.
  const { prepareSourceCliPluginUiArtifacts } = await import('../../../../apps/cli/scripts/prepareSourcePluginUiArtifacts.mjs');
  expect(await prepareSourceCliPluginUiArtifacts({ repoRoot: repoRootDir(), workspaceNames: ['plugins-seo'] }))
    .toMatchObject({ pluginFailures: [] });
});

const disposals: Array<() => Promise<unknown>> = [];
afterEach(async () => { while (disposals.length) await disposals.pop()!(); }, 0);

/** The site itself is outside Happier: a home page that starts out telling search engines not to index it. */
async function startSite() {
  const site = { noindex: true };
  const web = createServer((request, response) => {
    const origin = `http://${request.headers.host}`;
    if (request.url === '/sitemap.xml') return response.setHeader('content-type', 'application/xml')
      .end(`<urlset><url><loc>${origin}/</loc></url></urlset>`);
    if (request.url !== '/') return response.writeHead(404).end();
    response.setHeader('content-type', 'text/html').end(`<!doctype html><html><head><title>Growth</title>
      <meta name="description" content="Growth guides">${site.noindex ? '<meta name="robots" content="noindex">' : ''}
      </head><body><h1>Growth</h1></body></html>`);
  });
  web.listen(0, '127.0.0.1');
  await once(web, 'listening');
  disposals.push(() => new Promise(resolve => web.close(resolve)));
  const address = web.address();
  if (!address || typeof address === 'string') throw new Error('Site fixture has no port');
  return { site, baseUrl: `http://${HOST}:${address.port}/` };
}

it('audits each deploy of an added site, hands the fault to an agent and reopens the audit without it', async () => {
  const testDir = createRunDirs({ runLabel: 'growth-deploy-audit-fix' }).testDir('journey');
  const { site: page, baseUrl } = await startSite();
  const agent = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'agent'),
    captureEnvironmentKeys: [], logFullStdin: true });
  const { fixture, actor, cli, machine, deployInput } = await startAutomationsEverywhereDeploymentFixture(testDir, {
    dbProvider: 'sqlite',
    daemonEnv: { HAPPIER_E2E_PUBLIC_SITE_HOST: HOST, HAPPIER_CLAUDE_PATH: agent.executablePath,
      NODE_OPTIONS: `${withWorkspaceSourceRuntime(process.env).NODE_OPTIONS} --import ${
        new URL('../../src/testkit/publicSite.preload.mjs', import.meta.url).href}` },
  });
  disposals.push(() => fixture.stop());
  const { machineId } = machine.target;
  const seoAction = (localId: string) => ({ pluginId: SEO_PLUGIN_ID, localId });
  const seo = async <T>(localId: string, input: Record<string, unknown>) => {
    const result = await cli.executeReviewed('action.invoke', { action: seoAction(localId), input }, {
      presentUserConfirmation: { actionId: 'action.invoke' }, externalActionTarget: { kind: 'machine', machineId },
    });
    if (!result.ok) throw new Error(`${localId}: ${JSON.stringify(result)}`);
    return result.result as T;
  };

  // Pressed in the open Growth form: only that lets the crawl after each deploy run without asking.
  const { site } = await actor.pressInPluginPage('growth', {
    displayName: 'Growth', baseUrl, serverId: fixture.serverId, homeMachineId: machineId,
    environmentId: deployInput.environmentId, crawlAfterDeploy: true,
    workspaceTarget: { machineId, directory: machine.workspaceDir },
  }, { action: seoAction(SEO_ACTION_IDS.siteSave), machineId }) as { site: Site };
  const audit = () => seo<SeoAuditRead>(SEO_ACTION_IDS.audit, { siteId: site.id });
  expect((await audit()).crawl).toBeNull();

  const publish = async () => {
    const seen = new Set((await receipts()).map(({ id }) => id));
    const deployed = await cli.executeReviewed(DEPLOYMENT_DEPLOY_ACTION_ID_V1, deployInput,
      { externalActionTarget: { kind: 'machine', machineId },
        presentUserConfirmation: { actionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1 } });
    expect(deployed.ok, JSON.stringify(deployed)).toBe(true);
    const deployment = (await receipts()).find(({ id }) => !seen.has(id));
    if (!deployment) throw new Error('The deploy left no receipt');
    let opened: SeoAuditRead | undefined;
    await waitFor(async () => {
      opened = await audit();
      return opened.crawl?.deploymentId === deployment.id;
    }, { timeoutMs: 180_000, intervalMs: 1_000, context: 'the audit of the deploy' }).catch(async (cause: unknown) => {
      const [run] = await runs();
      const detail = run && await actor.execute('workflow.run.get', { runId: run.id });
      throw new Error(`No deploy audit; audit=${JSON.stringify(opened?.crawl)}; run=${JSON.stringify(detail)}`, { cause });
    });
    return opened!;
  };
  async function receipts() {
    const read = await actor.execute('deployments.receipts.list', {
      serverId: fixture.serverId, environmentId: deployInput.environmentId });
    if (!read.ok) throw new Error(read.errorCode);
    const page = DeploymentReceiptListResultV1Schema.parse(read.result);
    if (!page.ok) throw new Error(page.error);
    return page.items;
  }
  async function runs() {
    const response = await fetchJson<unknown>(
      `${fixture.server.baseUrl}/v3/automations/${encodeURIComponent(site.workflowTriggers!.deploy!.automationId)}/runs`, {
        headers: { Authorization: `Bearer ${actor.credentials.token}`,
          ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) } });
    return AutomationV3RunListResponseSchema.parse(response.data).runs;
  }

  const faulty = await publish();
  const noindex = auditIssues(faulty).find(({ code }) => code === 'noindex');
  expect(noindex).toMatchObject({ severity: 'Critical', pages: [baseUrl] });

  // "Fix with agent" opens a Session in the site's project with this prompt; that Agent reads the same audit.
  const { prompt } = fixIssueIntent({ id: site.id, name: site.displayName }, noindex!);
  const session = await fixture.assertKnownGoodSessionControl(actor, machine, { prompt, permissionMode: 'default' });
  const read = await fixture.executeSessionMcpAction(actor, { sessionId: session.sessionId, logPath: agent.logPath },
    'action.invoke', { action: { pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.audit }, input: { siteId: site.id } });
  if (!read.ok) throw new Error(JSON.stringify(read));
  expect((read.result as SeoAuditRead).crawl?.crawlId).toBe(faulty.crawl!.crawlId);

  page.noindex = false;
  const fixed = await publish();
  expect(fixed.crawl!.crawlId).not.toBe(faulty.crawl!.crawlId);
  expect(auditIssues(fixed).map(({ code }) => code)).not.toContain('noindex');
  // One crawl per deploy, and both stay in the site's history.
  const { items } = await seo<{ items: Array<{ crawlId: string }> }>(SEO_ACTION_IDS.crawlsList, { siteId: site.id });
  expect(items.map(({ crawlId }) => crawlId)).toEqual([fixed.crawl!.crawlId, faulty.crawl!.crawlId]);
});
