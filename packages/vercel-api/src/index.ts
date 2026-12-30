/** Local credential entries that must stay outside Vercel source uploads. */
export function isVercelUploadCredentialEntry(name: string): boolean {
  return name === '.env' || name.startsWith('.env.') || name === '.npmrc' || name === '.vercel';
}

export type VercelProjectChoice = Readonly<{ id: string; name: string; framework?: string;
  latestDeployment?: Readonly<{ domain?: string; createdAt: number }> }>;
type ProjectPage = Readonly<{ choices: readonly VercelProjectChoice[]; nextCursor?: string; accountId?: string }>;

/** Both forms of continuation documented by the Vercel v10 projects endpoint. */
export function vercelProjectsPageUrl(input: Readonly<({ accountId?: string } | { teamId: string }) & {
  search?: string;
  cursor?: string;
  limit?: number;
}>): URL | null {
  const url = new URL('https://api.vercel.com/v10/projects');
  const teamId = 'teamId' in input ? input.teamId : input.accountId?.startsWith('team_') ? input.accountId : undefined;
  if (teamId) url.searchParams.set('teamId', teamId);
  if (input.search) url.searchParams.set('search', input.search);
  if (input.limit !== undefined) url.searchParams.set('limit', String(input.limit));
  if (input.cursor) {
    const divider = input.cursor.indexOf(':');
    if (divider < 0) return null;
    const kind = input.cursor.slice(0, divider);
    const value = input.cursor.slice(divider + 1);
    if ((kind !== 'until' && kind !== 'from') || !value) return null;
    url.searchParams.set(kind, value);
  }
  return url;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function decodeVercelProjectsPage(value: unknown, accountId?: string): ProjectPage | null {
  const projects = record(value) ? value.projects : value;
  if (!Array.isArray(projects)) return null;
  const choices: VercelProjectChoice[] = [];
  let owner = accountId;
  for (const project of projects) {
    if (!record(project) || typeof project.accountId !== 'string' || !project.accountId
      || (owner !== undefined && project.accountId !== owner)
      || typeof project.id !== 'string' || !project.id || /\s/u.test(project.id)
      || project.id === '.' || project.id === '..'
      || typeof project.name !== 'string' || !project.name.trim()) return null;
    owner = project.accountId;
    let latestDeployment: VercelProjectChoice['latestDeployment'];
    if (Array.isArray(project.latestDeployments)) {
      for (const deploy of project.latestDeployments) {
        if (!record(deploy) || typeof deploy.createdAt !== 'number'
          || !Number.isFinite(new Date(deploy.createdAt).getTime())
          || (latestDeployment && deploy.createdAt <= latestDeployment.createdAt)) continue;
        const alias: unknown = Array.isArray(deploy.alias) ? deploy.alias[0] : undefined;
        const domain = typeof alias === 'string' && alias ? alias : typeof deploy.url === 'string' ? deploy.url : undefined;
        latestDeployment = { createdAt: deploy.createdAt, ...(domain ? { domain } : {}) };
      }
    }
    choices.push({ id: project.id, name: project.name,
      ...(typeof project.framework === 'string' && project.framework.trim() ? { framework: project.framework } : {}),
      ...(latestDeployment ? { latestDeployment } : {}) });
  }

  const page = { choices, ...(accountId === undefined && owner !== undefined ? { accountId: owner } : {}) };
  if (Array.isArray(value)) return page;
  const pagination = record(value) ? value.pagination : undefined;
  if (!record(pagination)) return null;
  const next = pagination.next;
  if (next === null) return page;
  if (typeof next === 'number' && Number.isSafeInteger(next)) return { ...page, nextCursor: `until:${next}` };
  if (typeof next === 'string' && next.length > 0) return { ...page, nextCursor: `from:${next}` };
  return null;
}
