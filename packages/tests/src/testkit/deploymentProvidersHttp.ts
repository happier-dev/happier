import { routeDeploymentProviderHttp } from './deploymentProvidersHttpPreload.mjs';
import { startConnectedAccountTlsRecordingProxy } from './providers/connectedAccountTlsRecordingProxy';

export type DeploymentJourneyProvider = 'vercel' | 'cloudflare' | 'neon';

const providerHosts = new Set(['api.vercel.com', 'api.cloudflare.com', 'console.neon.tech', 'ep-journey.neon.tech',
  'api.supabase.com']);

type ManagedSupabaseRead = Readonly<{ branchRef: string; sql: string; parameters: readonly unknown[] }>;

/** Constructed official REST vectors. Only provider HTTPS crosses this boundary;
 * Home HTTP, Action admission, credential custody and plugin execution stay real.
 * Contracts: Vercel REST v2/v9/v11/v13, Cloudflare v4 Workers, Neon API v2,
 * as characterized by the bundled providers' HTTP contract tests. */
export async function startDeploymentProvidersHttp({ seedManagedProjects = false, readManagedSupabase, managedAddress }: {
  seedManagedProjects?: boolean;
  readManagedSupabase?: (statement: ManagedSupabaseRead) => Promise<readonly Record<string, unknown>[] | undefined>;
  /** Where the linked databases really run; the providers report it as their own database host. */
  managedAddress?: () => Readonly<{ hostname: string; port: string }>;
} = {}) {
  const vercel = { teamId: 'team_journey', projectId: 'prj_journey', deploymentId: 'dpl_journey', name: 'journey-vercel' };
  const cloudflare = { accountId: 'a'.repeat(32), tokenId: 'b'.repeat(32), projectId: 'c'.repeat(32), deploymentId: 'journey-build', name: 'journey-worker',
    triggerUuid: 'journey-trigger', versionId: 'journey-version', zoneId: 'e'.repeat(32),
    buildTokenUuid: '42c231bf-fa21-41e4-94e8-5de1b555ba20', gitConnectionUuid: '9af1436c-bc09-428c-9dfa-ac29d927431e',
    gitNamespaceId: '101', gitRepositoryId: '123' };
  const neon = { organizationId: 'org-journey', projectId: 'journey-neon', branchId: 'br-journey', endpointId: 'ep-journey' };
  const managedBranches = [
    { name: 'preview', neonId: 'br-preview', supabaseRef: 'journey-preview', marker: 'selected-preview' },
    { name: 'production', neonId: 'br-production', supabaseRef: 'journey-production', marker: 'selected-production' },
    { name: 'neighbor', neonId: 'br-neighbor', supabaseRef: 'journey-neighbor', marker: 'neighbor-database' },
  ] as const;
  const supabase = { organizationSlug: 'journey-organization', projectRef: 'journey-supabase' };
  let rejectNextManagedQuery = false;
  let rejectNextSupabasePooler = false;
  let vercelDeleted = false;
  let cloudflareWorkerExists = false;
  let cloudflareTriggerExists = false;
  let vercelDomainAttached = false;
  let vercelDomainVerified = false;
  const vercelDeployments = new Map<string, 'BUILDING' | 'READY' | 'CANCELED'>();
  let holdNextVercelDeployment = false;
  let cloudflareDomainAttached = false;
  let rejectNextVercelDeployment = false;
  let rejectNextCloudflareDeployment = false;
  const unexpectedRequests: string[] = [];
  const proxy = await startConnectedAccountTlsRecordingProxy({
    additionalDnsNames: [...providerHosts],
    async responseForRequest(request) {
      const url = new URL(request.path, `https://${request.connectTarget}`);
      const method = request.method;
      const path = url.pathname;
      const ok = (body: unknown, statusCode = 200) => ({ statusCode, body });
      const cf = (result: unknown) => ok({ success: true, errors: [], messages: [], result });
      if (url.hostname === 'api.vercel.com') {
        if (method === 'GET' && path === '/v2/teams') return ok({ teams: [{ id: vercel.teamId, name: 'Journey team' }], pagination: { next: null } });
        if (method === 'GET' && path === `/v2/teams/${vercel.teamId}`) return ok({ id: vercel.teamId, name: 'Journey team' });
        if (method === 'GET' && path === '/v10/projects') return ok({ projects: [], pagination: { next: null } });
        const project = { id: vercel.projectId, accountId: vercel.teamId, name: vercel.name,
          link: { type: 'github', org: 'journey', repo: 'app', repoId: '123', productionBranch: 'main' } };
        if (method === 'POST' && path === '/v11/projects') { vercelDeleted = false; return ok(project); }
        if (method === 'DELETE' && path === `/v9/projects/${vercel.projectId}`) { vercelDeleted = true; return ok(null, 204); }
        if (method === 'GET' && path === `/v9/projects/${vercel.projectId}`) {
          if (vercelDeleted) return ok({ error: { code: 'not_found' } }, 404);
          const serving = [...vercelDeployments].findLast(([, state]) => state === 'READY');
          if (!serving) return ok(project);
          return ok({ ...project, targets: { production: {
            id: serving[0], aliasAssigned: true, alias: [`${vercel.name}.vercel.app`],
          } } });
        }
        if (method === 'GET' && path === '/v1/integrations/search-repo') return ok({ repos: [{ id: '123', provider: 'github', namespace: 'journey', slug: 'app' }] });
        if (method === 'POST' && path === '/v13/deployments') {
          if (rejectNextVercelDeployment) {
            rejectNextVercelDeployment = false;
            return { statusCode: 403, headers: { 'x-vercel-id': 'journey-provider-refusal' }, body: { error: { code: 'forbidden', message: 'Fixture deployment refused' } } };
          }
          const id = `${vercel.deploymentId}_${vercelDeployments.size + 1}`;
          vercelDeployments.set(id, holdNextVercelDeployment ? 'BUILDING' : 'READY');
          holdNextVercelDeployment = false;
          return ok({ id, projectId: vercel.projectId, readyState: 'BUILDING' });
        }
        const observedDeployment = /^\/v13\/deployments\/([^/]+)$/.exec(path)?.[1];
        if (method === 'GET' && observedDeployment) {
          const readyState = vercelDeployments.get(observedDeployment);
          return readyState ? ok({ id: observedDeployment, projectId: vercel.projectId, readyState, url: 'journey-vercel.vercel.app' })
            : ok({ error: { code: 'not_found' } }, 404);
        }
        const cancelledDeployment = /^\/v12\/deployments\/([^/]+)\/cancel$/.exec(path)?.[1];
        if (method === 'PATCH' && cancelledDeployment && vercelDeployments.has(cancelledDeployment)) {
          vercelDeployments.set(cancelledDeployment, 'CANCELED');
          return ok({ id: cancelledDeployment, projectId: vercel.projectId, readyState: 'CANCELED' });
        }
        const loggedDeployment = /^\/v3\/deployments\/([^/]+)\/events$/.exec(path)?.[1];
        if (method === 'GET' && loggedDeployment && vercelDeployments.has(loggedDeployment)) {
          return ok([{ type: 'stdout', payload: { text: 'Journey build artifact published' } }]);
        }
        const domainPath = `/v9/projects/${vercel.projectId}/domains/journey.example.test`;
        const domain = () => ({ name: 'journey.example.test', projectId: vercel.projectId, verified: vercelDomainVerified });
        if (method === 'POST' && path === `/v10/projects/${vercel.projectId}/domains`) {
          vercelDomainAttached = true;
          vercelDomainVerified = false;
          return ok(domain());
        }
        if (method === 'DELETE' && path === domainPath) { vercelDomainAttached = false; return ok(null, 204); }
        if (method === 'GET' && path === domainPath) return vercelDomainAttached ? ok(domain()) : ok({ error: { code: 'not_found' } }, 404);
        if (path === '/v6/domains/journey.example.test/config') return ok({ misconfigured: false });
      }
      if (url.hostname === 'api.cloudflare.com') {
        if (method === 'GET' && path === '/client/v4/user/tokens/verify') return cf({ id: cloudflare.tokenId, status: 'active' });
        if (method === 'GET' && path === '/client/v4/accounts') return ok({ success: true, errors: [], messages: [],
          result: [{ id: cloudflare.accountId, name: 'Journey account' }],
          result_info: { count: 1, page: 1, per_page: 20, total_count: 1 } });
        const base = `/client/v4/accounts/${cloudflare.accountId}`;
        if (method === 'GET' && path === base) return cf({ id: cloudflare.accountId, name: 'Journey account' });
        if (method === 'GET' && path === `${base}/subscriptions`) return cf([]);
        const workers = `${base}/workers/workers`;
        const worker = { id: cloudflare.projectId, name: cloudflare.name };
        const notFound = () => ok({ success: false, errors: [{ code: 10007, message: 'Script not found' }] }, 404);
        if (method === 'POST' && path === workers) { cloudflareWorkerExists = true; return cf(worker); }
        if (path === `${workers}/${worker.id}` || path === `${workers}/${worker.name}`) {
          if (method === 'GET') return cloudflareWorkerExists ? cf(worker) : notFound();
          if (method === 'DELETE') {
            if (!cloudflareWorkerExists) return notFound();
            cloudflareWorkerExists = false;
            return cf(null);
          }
        }
        if (method === 'GET' && path === `${base}/workers/scripts`) {
          return cf(cloudflareWorkerExists ? [{ id: worker.name, tag: worker.id }] : []);
        }
        if (method === 'GET' && path === `${workers}/${worker.name}/previews`) return cf([]);
        const gitRepository = `${base}/builds/repos/github/${cloudflare.gitNamespaceId}/${cloudflare.gitRepositoryId}`;
        if (method === 'GET' && path === `${gitRepository}/config_autofill` && url.searchParams.get('branch') === 'main') return cf({});
        if (method === 'GET' && path === `${base}/builds/tokens` && url.searchParams.get('page') === '1') {
          return ok({ success: true, errors: [], messages: [],
            result: [{ build_token_uuid: cloudflare.buildTokenUuid, build_token_name: 'Production' }],
            result_info: { page: 1, total_pages: 1 } });
        }
        const repoConnection = { repo_connection_uuid: cloudflare.gitConnectionUuid, provider_type: 'github',
          provider_account_id: cloudflare.gitNamespaceId, provider_account_name: 'journey', repo_name: 'app', repo_id: cloudflare.gitRepositoryId };
        if (method === 'PUT' && path === `${base}/builds/repos/connections`) return cf(repoConnection);
        const trigger = { trigger_uuid: cloudflare.triggerUuid, external_script_id: worker.id, repo_connection: repoConnection };
        if (method === 'POST' && path === `${base}/builds/triggers` && cloudflareWorkerExists) {
          cloudflareTriggerExists = true;
          return cf(trigger);
        }
        const triggerPath = `${base}/builds/triggers/${cloudflare.triggerUuid}`;
        if (method === 'DELETE' && path === triggerPath) {
          if (!cloudflareTriggerExists) return ok({ success: false, errors: [{ code: 12000 }], messages: [] }, 404);
          cloudflareTriggerExists = false;
          return cf(null);
        }
        if (method === 'GET' && path === `${base}/builds/workers/${worker.id}/triggers`) {
          return cf(cloudflareTriggerExists ? [trigger] : []);
        }
        if (method === 'POST' && path === `${triggerPath}/builds` && cloudflareTriggerExists) {
          if (rejectNextCloudflareDeployment) {
            rejectNextCloudflareDeployment = false;
            return ok({ success: false, errors: [{ code: 10000, message: 'Fixture deployment refused' }], messages: [] }, 403);
          }
          return cf({ build_uuid: cloudflare.deploymentId, status: 'queued' });
        }
        if (method === 'GET' && path === `${base}/builds/builds/${cloudflare.deploymentId}`) return cf({ build_uuid: cloudflare.deploymentId, status: 'stopped', build_outcome: 'success' });
        if (method === 'GET' && path === `${base}/workers/scripts/${cloudflare.name}/deployments`) return cf({ deployments: [{ id: 'journey-active', versions: [{ version_id: cloudflare.versionId, percentage: 100 }] }] });
        if (method === 'GET' && path === `${base}/builds/builds`) return cf({ builds: { [cloudflare.versionId]: { build_uuid: cloudflare.deploymentId } } });
        if (method === 'GET' && path === `${base}/workers/scripts/${cloudflare.name}/subdomain`) return cf({ enabled: true });
        if (method === 'GET' && path === `${base}/workers/subdomain`) return cf({ subdomain: 'journey' });
        const domain = { id: 'journey-domain', hostname: 'journey.example.test', service: cloudflare.name,
          zone_id: cloudflare.zoneId, zone_name: 'example.test', enabled: true };
        if (method === 'GET' && path === `${base}/workers/domains`) return cf(cloudflareDomainAttached ? [domain] : []);
        if (method === 'PUT' && path === `${base}/workers/domains`) { cloudflareDomainAttached = true; return cf(domain); }
        if (method === 'DELETE' && path === `${base}/workers/domains/journey-domain`) { cloudflareDomainAttached = false; return cf(null); }
      }
      if (url.hostname === 'console.neon.tech') {
        const project = { id: neon.projectId, org_id: neon.organizationId, name: 'Journey Neon project', region_id: 'aws-eu-central-1', pg_version: 17 };
        if (method === 'GET' && path === `/api/v2/projects/${neon.projectId}`) return ok({ project });
        const selectedBranchPath = `/api/v2/projects/${neon.projectId}/branches/${neon.branchId}`;
        if (method === 'GET' && path === selectedBranchPath) return ok({ branch: { id: neon.branchId,
          project_id: neon.projectId, name: 'main', current_state: 'ready', default: true, protected: false } });
        if (method === 'GET' && path === `${selectedBranchPath}/endpoints`) return ok({ endpoints: [{ id: neon.endpointId,
          project_id: neon.projectId, branch_id: neon.branchId, type: 'read_write', host: 'ep-journey.eu-central-1.aws.neon.tech' }] });
        if (method === 'GET' && path === `${selectedBranchPath}/databases`) return ok({ databases: [{ name: 'neondb', branch_id: neon.branchId }] });
        const branches = managedBranches.map(branch => ({ id: branch.neonId, project_id: neon.projectId,
          name: branch.name, current_state: 'ready', default: branch.name === 'production', protected: branch.name === 'production' }));
        if (method === 'GET' && path === `/api/v2/projects/${neon.projectId}/branches`) return ok({ branches });
        for (const branch of branches) {
          const base = `/api/v2/projects/${neon.projectId}/branches/${branch.id}`;
          if (method === 'GET' && path === base) return ok({ branch });
          if (method === 'GET' && path === `${base}/endpoints`) {
            const address = managedAddress?.();
            return ok({ endpoints: [{ id: `ep-${branch.name}`, project_id: neon.projectId, branch_id: branch.id, type: 'read_write',
              host: address ? `${address.hostname}:${address.port}` : `ep-journey.${branch.name}.aws.neon.tech` }] });
          }
          if (method === 'GET' && path === `${base}/databases`) return ok({ databases: [{ name: 'neondb', branch_id: branch.id }] });
        }
        if (method === 'GET' && path === `/api/v2/organizations/${neon.organizationId}`) return ok({ id: neon.organizationId, name: 'Journey organization', plan: 'launch' });
        if (method === 'GET' && path === '/api/v2/regions') return ok({ regions: [{ region_id: 'aws-eu-central-1', name: 'Frankfurt' }] });
        if (method === 'GET' && path === '/api/v2/projects') return ok({ projects: seedManagedProjects ? [project] : [] });
        if (method === 'POST' && path === '/api/v2/projects') return ok({
          project: { id: neon.projectId, org_id: neon.organizationId, name: 'Journey Neon project', region_id: 'aws-eu-central-1', pg_version: 17 },
          branch: { id: neon.branchId, project_id: neon.projectId, name: 'main', current_state: 'ready', default: true, protected: false },
          endpoints: [{ id: neon.endpointId, branch_id: neon.branchId, type: 'read_write' }], operations: [],
          connection_uris: ['ep-journey.neon.tech', 'ep-journey-pooler.neon.tech'].map(host => ({
            connection_uri: `postgresql://owner:journey-database-only-fixture@${host}/neondb`,
            connection_parameters: { database: 'neondb', role: 'owner', host: 'ep-journey.neon.tech', pooler_host: 'ep-journey-pooler.neon.tech' },
          })),
        }, 201);
      }
      if (url.hostname === 'api.supabase.com') {
        if (method === 'GET' && path === '/v1/organizations') return ok([{ slug: supabase.organizationSlug, name: 'Journey organization' }]);
        const project = (ref: string, name: string) => ({ ref, organization_slug: supabase.organizationSlug,
          name, status: 'ACTIVE_HEALTHY', database: { version: '17' } });
        if (method === 'GET' && path === '/v1/projects') return ok(seedManagedProjects
          ? [project(supabase.projectRef, 'Journey')] : []);
        if (method === 'GET' && path === `/v1/projects/${supabase.projectRef}`) return ok(project(supabase.projectRef, 'Journey'));
        if (method === 'GET' && path === `/v1/projects/${supabase.projectRef}/branches`) return ok(managedBranches.map(branch => ({
          id: `branch-${branch.name}`, project_ref: branch.supabaseRef, parent_project_ref: supabase.projectRef,
          name: branch.name, persistent: branch.name === 'production', preview_project_status: 'ACTIVE_HEALTHY' })));
        for (const branch of managedBranches) {
          if (method === 'GET' && path === `/v1/projects/${branch.supabaseRef}`) return ok(project(branch.supabaseRef, branch.name));
          if (method === 'GET' && path === `/v1/projects/${branch.supabaseRef}/config/database/pooler` && managedAddress) {
            if (rejectNextSupabasePooler) {
              rejectNextSupabasePooler = false;
              return ok({ message: 'Fixture pooler unavailable' }, 503);
            }
            const { hostname, port } = managedAddress();
            return ok([{ db_host: hostname, db_port: Number(port), db_user: `postgres.${branch.supabaseRef}`,
              db_name: 'postgres', pool_mode: 'session' }]);
          }
          if (method === 'GET' && path === `/v1/branches/${branch.supabaseRef}` && managedAddress) {
            const { hostname, port } = managedAddress();
            return ok({ ref: branch.supabaseRef, db_host: hostname, db_port: Number(port) });
          }
          if (method === 'POST' && path === `/v1/projects/${branch.supabaseRef}/database/query/read-only`) {
            // The external fixture models the Management API query body.
            const body = JSON.parse(request.body) as { query: string; parameters?: unknown[] };
            const selectsDatabase = body.query === 'SELECT current_database() AS database';
            if (!selectsDatabase && rejectNextManagedQuery) {
              rejectNextManagedQuery = false;
              return ok({ message: 'Fixture throttled' }, 429);
            }
            if (!Array.isArray(body.parameters)) throw new Error('Supabase query omitted the positional parameter array');
            const rows = await readManagedSupabase?.({ branchRef: branch.supabaseRef, sql: body.query, parameters: body.parameters });
            if (rows !== undefined) return ok(rows);
            if (selectsDatabase) return ok([{ database: 'postgres' }]);
            if (body.query.includes('FROM pg_catalog.pg_namespace')) return ok([{ nspname: 'public' }, { nspname: 'second' }]);
            if (body.query.includes('FROM pg_catalog.pg_class')) {
              return ok([{ nspname: 'public', relkind: 'r', size_bytes: '30', relname: 'dbw_managed_sentinel', estimated_rows: '1',
                relation_bytes: '10', table_bytes: '20', index_bytes: '10' }]);
            }
            return ok(body.query.includes('WHERE false') ? [] : [{ marker: branch.marker, absent: null, empty_text: '' }]);
          }
        }
      }
      const message = `Unexpected provider HTTP: ${method} ${url.hostname}${path}`;
      unexpectedRequests.push(message);
      return ok({ message }, 501);
    },
  });
  let routing: Awaited<ReturnType<typeof routeDeploymentProviderHttp>>;
  try { routing = await routeDeploymentProviderHttp({ proxyUrl: proxy.url, caPath: proxy.caCertPath, hosts: [...providerHosts] }); }
  catch (error) { await proxy.stop(); throw error; }
  return { vercel, cloudflare, neon, supabase, managedBranches, entries: proxy.entries, fetch: routing.fetch,
    env: { HAPPIER_E2E_DEPLOYMENT_PROVIDER_PROXY: proxy.url, HAPPIER_E2E_DEPLOYMENT_PROVIDER_CA: proxy.caCertPath,
      HAPPIER_E2E_DEPLOYMENT_PROVIDER_HOSTS: JSON.stringify([...providerHosts]),
      HTTPS_PROXY: proxy.url, https_proxy: proxy.url, HTTP_PROXY: proxy.url,
      NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost', NODE_EXTRA_CA_CERTS: proxy.caCertPath },
    isAbsent(provider: 'vercel' | 'cloudflare') { return provider === 'vercel' ? vercelDeleted : !cloudflareWorkerExists; },
    isCloudflareTriggerAbsent() { return !cloudflareTriggerExists; },
    isDomainAbsent(provider: 'vercel' | 'cloudflare') { return !(provider === 'vercel' ? vercelDomainAttached : cloudflareDomainAttached); },
    completeVercelDomainVerification() { vercelDomainVerified = true; },
    vercelDeploymentStates() { return [...vercelDeployments.values()]; },
    holdNextVercelDeployment() { holdNextVercelDeployment = true; },
    releaseVercelDeployments() {
      for (const [id, state] of vercelDeployments) {
        if (state === 'BUILDING') vercelDeployments.set(id, 'READY');
      }
    },
    rejectNextVercelDeployment() { rejectNextVercelDeployment = true; },
    rejectNextCloudflareDeployment() { rejectNextCloudflareDeployment = true; },
    /** Supabase answers the next read with 429. */
    rejectNextManagedQuery() { rejectNextManagedQuery = true; },
    rejectNextSupabasePooler() { rejectNextSupabasePooler = true; },
    async stop() {
      try { await routing.stop(); } finally { await proxy.stop(); }
      if (unexpectedRequests.length > 0) throw new Error(unexpectedRequests.join('\n'));
    },
  };
}

export type DeploymentProvidersHttp = Awaited<ReturnType<typeof startDeploymentProvidersHttp>>;
