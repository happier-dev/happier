import { describe, expect, it } from 'vitest';
import { getActionSpec } from '../actions/actionSpecs.js';
import { describeApprovalActionFields } from '../actions/actionApprovalPresentation.js';

const actionId = 'deployments.domains.add';
const target = { service: 'app', containerPort: 8080 };
const temporary = (id: string) => ({ hostname: null, target,
  ingress: { provider: { kind: 'builtin', id }, config: { machineId: 'machine-uuid' }, credentialRefs: [] } });
const base = { serverId: 'home', environmentId: 'production', expectedRevision: 4, domainId: 'domain',
  targetLinkId: 'runtime', expectedTargetLinkRevision: 1, requestKey: 'request' };
const summary = (input: Record<string, unknown>) => {
  const args = getActionSpec(actionId).inputSchema.parse({ ...base, ...input });
  return getActionSpec(actionId).approvalPresentation?.summary?.(args);
};

describe('what an address request says before somebody approves it', () => {
  it.each([
    ['private Tailscale', temporary('tailscaleServe'), 'Gives app an address that only devices in your Tailscale network can open.'],
    ['quick tunnel', temporary('cloudflareQuick'), 'Gives app a temporary address that anyone with the link can open.'],
    ['own hostname', { hostname: 'app.example.com', target }, 'app.example.com opens app for anyone who can reach this server.'],
    ['path', { hostname: 'app.example.com', target: { ...target, path: '/shop' } }, 'app.example.com/shop opens app for anyone who can reach this server.'],
    ['password', { hostname: 'app.example.com', target, basicAuth: { username: 'team' } }, 'app.example.com opens app for people with the user name and password.'],
    ['redirect of one path', { hostname: 'www.example.com', target: { ...target, path: '/shop', redirectTo: 'example.com' } }, 'www.example.com/shop sends visitors to example.com.'],
    ['redirect', { hostname: 'www.example.com', target: { ...target, redirectTo: 'example.com' } }, 'www.example.com sends visitors to example.com.'],
    ['named tunnel', { hostname: 'app.example.com', target, ingress: { provider: { kind: 'builtin', id: 'cloudflareNamed' }, config: { controller: {} }, credentialRefs: [] } },
      'app.example.com opens app via Cloudflare Tunnel for anyone on the internet.'],
    ['redirect a named tunnel ignores', { hostname: 'app.example.com', target: { ...target, redirectTo: 'example.com' },
      ingress: { provider: { kind: 'builtin', id: 'cloudflareNamed' }, config: { controller: {} }, credentialRefs: [] } }, 'app.example.com opens app via Cloudflare Tunnel for anyone on the internet.'],
    ['password a hosting platform ignores', { hostname: 'app.example.com', target: { kind: 'provider' }, basicAuth: { username: 'team' } },
      'app.example.com opens the app for anyone on the internet.'],
    ['maintenance page', { hostname: 'app.example.com', target, maintenancePage: true }, 'Adds or changes an address of this Environment.'],
    ['hosting platform', { hostname: 'app.example.com', target: { kind: 'provider' } }, 'app.example.com opens the app for anyone on the internet.'],
    ['an ingress whose reach is not known here', { hostname: 'app.example.com', target,
      ingress: { provider: { pluginId: 'example.ingress', localId: 'edge' }, config: {}, credentialRefs: [] } }, 'app.example.com opens app.'],
  ])('says the address and who can reach it (%s)', (_name, content, expected) => {
    expect(summary({ content })).toBe(expected);
  });

  it('says that a request with only stored content changes an address', () => {
    expect(summary({ contentArtifactId: 'content', contentHeaderVersion: 1, contentBodyVersion: 1 }))
      .toBe('Adds or changes an address of this Environment.');
  });

  it('names the computer and keeps identifiers under Technical details', () => {
    const { rows } = describeApprovalActionFields({ actionId, status: 'open', actionArgs: { ...base, content: temporary('tailscaleServe') } });
    const content = rows.find(row => row.path === 'content');
    if (content?.kind !== 'value') throw new Error('Missing address row');
    expect(content.entries).toContainEqual(expect.objectContaining({ value: 'machine-uuid', reference: { kind: 'machine', id: 'machine-uuid' } }));
    expect(content.entries).toContainEqual(expect.objectContaining({ value: 'tailscaleServe', technical: true }));
    expect(JSON.stringify(content.entries?.filter(entry => !entry.technical))).not.toMatch(/builtin|tailscale/i);
    for (const path of ['domainId', 'targetLinkId']) expect(rows.find(row => row.path === path)).toMatchObject({ technical: true });
  });
});
