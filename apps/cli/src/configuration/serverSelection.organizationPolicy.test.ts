import { describe, expect, it } from 'vitest';
import { parseOrganizationPolicyV1 } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { resolveServerSelection } from './serverSelection';
import { deriveServerIdFromUrl } from '@/server/serverId';

const input = { envServerUrl: null, envLocalServerUrl: null, envPublicServerUrl: null, envWebappUrl: null, envActiveServerId: null, persisted: null, serversDir: '/unused' };
const organizationPolicy = (locked: boolean) => parseOrganizationPolicyV1(JSON.stringify({ schemaVersion: 1, organization: 'Example', home: { url: 'https://company.example', locked } }));
describe('organization Home selection', () => {
  const homeA = { id: 'home-a', serverUrl: 'https://gw.example.test/a', webappUrl: 'https://app.example.test/a' };
  const homeB = { id: 'home-b', serverUrl: 'https://gw.example.test/b', webappUrl: 'https://app.example.test/b' };

  it('locks to the saved credential scope for the exact Home path', () => {
    const policy = parseOrganizationPolicyV1(JSON.stringify({ schemaVersion: 1, organization: 'Example',
      home: { url: 'https://GW.example.test:443/a/', locked: true } }));
    const selected = resolveServerSelection({ ...input, organizationPolicy: policy,
      persisted: { activeServerId: homeB.id, servers: { [homeB.id]: homeB, [homeA.id]: homeA } } });
    expect(selected.activeServerId).toBe(homeA.id);
  });

  it('does not use a saved sibling Home sign-in for an environment URL', () => {
    const selected = resolveServerSelection({ ...input, envServerUrl: homeB.serverUrl,
      persisted: { activeServerId: homeA.id, servers: { [homeA.id]: homeA } } });
    expect(selected.activeServerId).toBe(deriveServerIdFromUrl(homeB.serverUrl));
  });

  it('keeps the released origin-derived id when the saved profile binds it to this Home path', () => {
    const legacyHome = { ...homeA, id: 'env_38d98eea' };
    const selected = resolveServerSelection({ ...input, envServerUrl: homeA.serverUrl,
      persisted: { activeServerId: legacyHome.id, servers: { [legacyHome.id]: legacyHome } } });
    expect(selected.activeServerId).toBe(legacyHome.id);
  });

  it('gives two unsaved Home paths separate credential scopes and preserves the released root id', () => {
    const selectId = (url: string) => resolveServerSelection({ ...input, envServerUrl: url }).activeServerId;
    expect(selectId('https://GW.example.test:443/')).toBe('env_38d98eea');
    expect(selectId(homeA.serverUrl)).not.toBe('env_38d98eea');
    expect(selectId(homeB.serverUrl)).not.toBe(selectId(homeA.serverUrl));
    expect(selectId('https://GW.example.test:443/a/')).toBe(selectId(homeA.serverUrl));
  });

  it('uses a policy default only without an explicit choice', () => {
    expect(resolveServerSelection({ ...input, organizationPolicy: organizationPolicy(false) }).serverUrl).toBe('https://company.example');
    expect(resolveServerSelection({ ...input, organizationPolicy: organizationPolicy(false), envServerUrl: 'https://mine.example' }).serverUrl).toBe('https://mine.example');
  });
  it('a locked Home overrides all process route and profile overrides', () => {
    expect(resolveServerSelection({ ...input, organizationPolicy: organizationPolicy(true), envServerUrl: 'https://mine.example', envPublicServerUrl: 'https://public.example', envLocalServerUrl: 'http://127.0.0.1:9999', envWebappUrl: 'https://app.example', envActiveServerId: 'mine', persisted: { activeServerId: 'mine', servers: { mine: { id: 'mine', serverUrl: 'https://mine.example', webappUrl: 'https://app.example' } } } })).toMatchObject({ serverUrl: 'https://company.example', apiServerUrl: 'https://company.example', webappUrl: 'https://company.example' });
  });
  it('removing policy restores the retained user choice; invalid policy keeps existing runtime reads', () => {
    expect(resolveServerSelection({ ...input, organizationPolicy: { status: 'absent' }, envServerUrl: 'https://mine.example' }).serverUrl).toBe('https://mine.example');
    expect(resolveServerSelection({ ...input, organizationPolicy: { status: 'invalid', error: { path: '$', code: 'invalid_json' } }, envServerUrl: 'https://mine.example' }).serverUrl).toBe('https://mine.example');
  });
  it('keeps the matching locked Home profile identity and its credentials namespace', () => {
    const selected = resolveServerSelection({ ...input, organizationPolicy: organizationPolicy(true), persisted: { activeServerId: 'company', servers: { company: { id: 'company', serverUrl: 'https://company.example/', webappUrl: 'https://app.company.example' } } } });
    expect(selected.activeServerId).toBe('company');
    expect(selected.serverUrl).toBe('https://company.example');
  });
});
