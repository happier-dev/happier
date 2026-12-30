export const tokenValue = 'fixture-provider-credential';
export const repository = {
    provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
    repository: { nameWithOwner: 'example/backend' }, protocol: 'https' as const,
};
export const normalEnvironment = { kind: 'native', selection: { kind: 'production' } };
export const vercel = {
    target: { pluginId: 'happier.deploy.vercel', localId: 'runtime' },
    fields: { providerAccountId: 'team_exact', projectId: 'prj_exact', providerEnvironment: normalEnvironment },
};
export const hostedTargetChecks = [
    { ...vercel, origin: 'https://api.vercel.com', providerResourceId: 'prj_exact', method: 'GET', calls: 2,
        respond: (path: string) => path === '/v9/projects/prj_exact'
            ? { id: 'prj_exact', accountId: 'team_exact', name: 'backend', link: {
                type: 'github', org: 'example', repo: 'backend', repoId: 123, productionBranch: 'main' } }
            : { repos: [{ id: 123, provider: 'github', namespace: 'example', slug: 'backend' }] } },
    { target: { pluginId: 'happier.deploy.railway', localId: 'runtime' },
        fields: { providerAccountId: 'project', providerEnvironment: { kind: 'native', selection: {
            projectId: 'project', environmentId: 'environment', serviceId: 'service' } } },
        origin: 'https://backboard.railway.com', providerResourceId: 'service', method: 'POST', calls: 1,
        respond: () => ({ data: { serviceInstance: { serviceId: 'service', environmentId: 'environment',
            serviceName: 'backend', service: { projectId: 'project' }, source: { repo: 'example/backend' } },
        gitHubRepoAccessAvailable: { hasAccess: true } } }) },
    { target: { pluginId: 'happier.deploy.cloudflare', localId: 'workers' },
        fields: { providerAccountId: 'a'.repeat(32), providerEnvironment: { kind: 'native', selection: {
            kind: 'script', scriptName: 'backend', workerTag: 'b'.repeat(32) } } },
        origin: 'https://api.cloudflare.com', providerResourceId: 'b'.repeat(32), method: 'GET', calls: 2,
        respond: (path: string) => ({ success: true, result: path.endsWith('/triggers') ? [
            { trigger_uuid: 'trigger-selected', external_script_id: 'b'.repeat(32),
                repo_connection: { provider_type: 'github', provider_account_name: 'example', repo_name: 'backend', repo_id: '123' } },
        ] : { id: 'b'.repeat(32), name: 'backend' } }) },
    { target: { pluginId: 'happier.deploy.cloudflare', localId: 'pages' },
        fields: { providerAccountId: 'cf_account', providerEnvironment: normalEnvironment, preparedNative: { projectName: 'backend' } },
        origin: 'https://api.cloudflare.com', providerResourceId: 'cf_project', method: 'GET', calls: 1,
        respond: () => ({ success: true, result: { id: 'cf_project', name: 'backend', production_branch: 'main',
            source: { type: 'github', config: { owner: 'example', repo_name: 'backend' } } } }) },
];

export const hostedTargetOptions = [
    { target: vercel.target, fieldPath: 'providerAccountId', fields: {}, origin: hostedTargetChecks[0].origin,
        path: '/v10/projects',
        upstream: { projects: [{ id: 'prj_exact', name: 'backend', accountId: 'team_exact' }], pagination: { next: null } },
        value: 'team_exact' },
    { target: vercel.target, fieldPath: 'projectId', fields: { providerAccountId: 'team_exact' }, origin: hostedTargetChecks[0].origin,
        path: '/v10/projects',
        upstream: { projects: [{ id: 'prj_exact', name: 'backend', accountId: 'team_exact' }], pagination: { next: 123 } },
        value: 'prj_exact', nextCursor: 'until:123' },
    { target: hostedTargetChecks[1].target, fieldPath: 'providerEnvironment',
        fields: { providerAccountId: 'project', railwayEnvironmentId: 'environment' }, origin: hostedTargetChecks[1].origin,
        path: '/graphql/v2', upstream: { data: { environment: { id: 'environment', projectId: 'project',
            serviceInstances: { edges: [{ node: { serviceId: 'service', serviceName: 'backend', deletedAt: null } }],
                pageInfo: { hasNextPage: false, endCursor: null } } } } },
        value: { kind: 'native', selection: { projectId: 'project', environmentId: 'environment', serviceId: 'service' } } },
    { target: hostedTargetChecks[2].target, fieldPath: 'providerEnvironment', fields: { providerAccountId: 'a'.repeat(32) },
        origin: hostedTargetChecks[2].origin, path: `/client/v4/accounts/${'a'.repeat(32)}/workers/scripts`,
        upstream: { success: true, result: [{ id: 'backend', tag: 'b'.repeat(32) }] },
        value: { kind: 'native', selection: { kind: 'script', scriptName: 'backend', workerTag: 'b'.repeat(32) } } },
    { target: hostedTargetChecks[3].target, fieldPath: 'providerEnvironment', fields: { providerAccountId: 'cf_account' },
        origin: hostedTargetChecks[3].origin, path: null, upstream: null, value: normalEnvironment },
];
