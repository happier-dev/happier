import { describe, expect, it } from 'vitest';
import { ORGANIZATION_POLICY_CHECK_ACTION_ID } from '../actions/specs/organizationPolicyActionIdsV1.js';
import { executeOrganizationPolicyAction } from './executeOrganizationPolicyAction.js';
import * as organizationPolicy from './organizationPolicyV1.js';

const { assertOrganizationPolicyActionAllowed, assertOrganizationPolicyEndpointAllowed, getOrganizationPolicyLock, getOrganizationPolicySessionDefaults, parseOrganizationPolicyV1 } = organizationPolicy;

describe('organization policy v1', () => {
  it('reads version two Session defaults through the same policy reader', () => {
    const result = parseOrganizationPolicyV1(JSON.stringify({ schemaVersion: 2, organization: 'Example', supportUrl: 'https://example.org/help',
      sessionDefaults: { locked: true, values: { permissionModeByAgentTargetKey: { 'agent:example/agent': 'read-only' } } },
    }));
    expect(result.status).toBe('loaded');
    expect(getOrganizationPolicySessionDefaults(result)).toEqual({
      organization: 'Example', supportUrl: 'https://example.org/help', locked: true,
      values: { permissionModeByAgentTargetKey: { 'agent:example/agent': 'read-only' } },
    });
  });

  it('reads V3 limits and rejects a locked permission default above the ceiling', () => {
    const policy = { schemaVersion: 3, organization: 'Example', limits: { permissionCeiling: 'acceptEdits', allowedAgents: ['example/agent'] } };
    expect(parseOrganizationPolicyV1(JSON.stringify(policy))).toMatchObject({ status: 'loaded', policy });
    const sessionDefaults = { values: { permissionModeByAgentTargetKey: { 'agent:example/agent': 'yolo' } }, locked: true };
    expect(parseOrganizationPolicyV1(JSON.stringify({ ...policy, sessionDefaults }))).toEqual({
      status: 'invalid', error: { path: 'sessionDefaults.values.permissionModeByAgentTargetKey', code: 'custom' },
    });
    const unlocked = parseOrganizationPolicyV1(JSON.stringify({ ...policy, sessionDefaults: { ...sessionDefaults, locked: false } }));
    expect(getOrganizationPolicySessionDefaults(unlocked)).toMatchObject({ locked: false, values: sessionDefaults.values });
  });

  it('reads a managed certificate selector for one HTTPS endpoint without disclosing its reference in policy diagnostics', () => {
    const reference = 'managed-fixture-identity';
    const policy = {
      schemaVersion: 4,
      organization: 'Example',
      home: {
        url: 'https://home.example.org/private',
        locked: true,
        signInMethod: 'mtls',
        clientCertificate: { reference, locked: true },
      },
      accountService: { url: 'https://accounts.example.org', locked: false },
    };
    const raw = JSON.stringify(policy);
    const installed = () => parseOrganizationPolicyV1(raw);
    expect(installed()).toMatchObject({ status: 'loaded', policy });
    const diagnostic = executeOrganizationPolicyAction(ORGANIZATION_POLICY_CHECK_ACTION_ID, {}, installed);
    expect(diagnostic).toMatchObject({
      status: 'loaded',
      policy: {
        schemaVersion: 4,
        home: {
          origin: 'https://home.example.org', locked: true, signInMethod: 'mtls',
          clientCertificate: { locked: true },
        },
        accountService: { origin: 'https://accounts.example.org', locked: false },
      },
    });
    expect(JSON.stringify(diagnostic)).not.toContain(reference);

    const insecureHome = { ...policy.home, url: 'http://localhost:3000' };
    expect(parseOrganizationPolicyV1(JSON.stringify({ ...policy, home: insecureHome }))).toMatchObject({ status: 'invalid' });
  });

  it('reads the company catalogue, plugin rules and Team of a version four policy', () => {
    const policy = {
      schemaVersion: 4, organization: 'Example', supportUrl: 'https://example.org/help?ref=1',
      home: { url: 'https://home.example.org', locked: true, team: 'team_1' },
      plugins: {
        catalog: { url: 'https://plugins.example.org/catalog.json', title: 'Example plugins' },
        required: ['example.audit'], blocked: ['example.leak'],
      },
    };
    const read = (value: unknown) => parseOrganizationPolicyV1(JSON.stringify(value));
    const result = read(policy);
    expect(result).toMatchObject({ status: 'loaded', policy });
    const managed = { organization: 'Example', supportUrl: 'https://example.org/help' };
    expect(organizationPolicy.getOrganizationPolicyPluginCatalog(result)).toEqual({ ...policy.plugins.catalog, organization: 'Example' });
    const change = organizationPolicy.evaluateOrganizationPolicyPluginChange;
    expect(change(result, 'example.audit', 'remove')).toEqual({ ok: false, code: 'organization_policy_plugin_required', ...managed });
    expect(change(result, 'example.audit', 'use')).toEqual({ ok: true });
    expect(change(result, 'example.leak', 'use')).toEqual({ ok: false, code: 'organization_policy_plugin_blocked', ...managed });
    expect(change(result, 'example.leak', 'remove')).toEqual({ ok: true });
    expect(change(result, 'example.other', 'use')).toEqual({ ok: true });
    expect(change(result, 'example.other', 'remove')).toEqual({ ok: true });
    expect(change({ status: 'absent' }, 'example.leak', 'use')).toEqual({ ok: true });
    expect(change(result, 'example.leak', 'add')).toEqual({ ok: false, code: 'organization_policy_plugin_blocked', ...managed });
    expect(change(result, 'example.other', 'add')).toEqual({ ok: true });
    // An unreadable file may block the very plugin somebody adds. What is already here goes on.
    expect(change(read({ schemaVersion: 9 }), 'example.other', 'add')).toEqual({ ok: false, code: 'organization_policy_invalid' });
    expect(change(read({ schemaVersion: 9 }), 'example.other', 'use')).toEqual({ ok: true });
    expect(change(read({ schemaVersion: 9 }), 'example.other', 'remove')).toEqual({ ok: true });

    expect(organizationPolicy.getOrganizationPolicyHomeTeamId(result, 'https://home.example.org/')).toBe('team_1');
    expect(organizationPolicy.getOrganizationPolicyHomeTeamId(result, 'https://other.example.org')).toBeUndefined();

    expect(executeOrganizationPolicyAction(ORGANIZATION_POLICY_CHECK_ACTION_ID, {}, () => result)).toMatchObject({
      status: 'loaded',
      policy: {
        home: { origin: 'https://home.example.org', team: 'team_1' },
        plugins: { catalogOrigin: 'https://plugins.example.org', required: ['example.audit'], blocked: ['example.leak'] },
      },
    });

    expect(read({ ...policy, plugins: { required: ['example.audit'], blocked: ['example.audit'] } }))
      .toEqual({ status: 'invalid', error: { path: 'plugins.blocked', code: 'custom' } });
    for (const url of ['ftp://plugins.example.org/catalog.json', 'https://name:pass@plugins.example.org/catalog.json']) {
      expect(read({ ...policy, plugins: { catalog: { url } } })).toMatchObject({ status: 'invalid', error: { path: 'plugins.catalog.url' } });
    }
  });

  it('uses a single canonical company catalogue address for equivalent URLs', () => {
    for (const url of ['https://PLUGINS.example.org/', 'https://plugins.example.org', 'https://plugins.example.org:443/']) {
      const result = parseOrganizationPolicyV1(JSON.stringify({
        schemaVersion: 4, organization: 'Example', plugins: { catalog: { url, title: 'Example plugins' } },
      }));
      expect(organizationPolicy.getOrganizationPolicyPluginCatalog(result)).toEqual({
        url: 'https://plugins.example.org/', title: 'Example plugins', organization: 'Example',
      });
    }
  });

  it.each(['android_managed', 'ios_managed'] as const)('uses the %s policy before selecting an exact-origin certificate', (kind) => {
    const home = { url: 'https://home.example.org:8443/work', locked: true };
    const homeSelector = { reference: 'home-managed-identity', locked: true };
    const serviceSelector = { reference: 'service-managed-identity', locked: false };
    const raw = JSON.stringify({
      schemaVersion: 4,
      organization: 'Example',
      home: { ...home, clientCertificate: homeSelector },
      accountService: { url: 'https://home.example.org:8443/accounts', locked: false, clientCertificate: serviceSelector },
    });
    const file = { status: 'present', raw: JSON.stringify({ schemaVersion: 1, organization: 'File' }) } as const;
    const installed = organizationPolicy.resolveInstalledOrganizationPolicy({ file, mobileManaged: { kind, content: { status: 'present', raw } } });
    expect(installed).toMatchObject({ status: 'loaded', source: { kind, shadowedFile: false }, policy: { organization: 'Example' } });
    const select = organizationPolicy.getOrganizationPolicyClientCertificateSelector;
    expect(select(installed, 'home', 'https://home.example.org:8443/work/v1/features')).toEqual(homeSelector);
    expect(select(installed, 'accountService', 'https://home.example.org:8443/accounts/v1/features')).toEqual(serviceSelector);
    expect(select(installed, 'home', 'wss://home.example.org:8443/work/v1/socket')).toEqual(homeSelector);
    expect(select(installed, 'home', 'https://home.example.org/work')).toBeUndefined();
    expect(select(installed, 'home', 'https://other.example.org:8443/work')).toBeUndefined();
    expect(select(installed, 'home', 'http://home.example.org:8443/work')).toBeUndefined();
    expect(select(installed, 'home', 'https://user@home.example.org:8443/work')).toBeUndefined();
    const displayed = executeOrganizationPolicyAction(ORGANIZATION_POLICY_CHECK_ACTION_ID, {}, () => installed);
    expect(displayed).toMatchObject({ status: 'loaded', source: { kind, shadowedFile: false } });
    expect(JSON.stringify(displayed)).not.toContain('managed-identity');

    const missing = organizationPolicy.resolveInstalledOrganizationPolicy({ file, mobileManaged: { kind, content: { status: 'absent' } } });
    expect(missing).toEqual({ status: 'absent' });
    const invalid = organizationPolicy.resolveInstalledOrganizationPolicy({ file, mobileManaged: { kind, content: { status: 'present', raw: '{' } } });
    expect(invalid).toMatchObject({ status: 'invalid', source: { kind, shadowedFile: false }, error: { code: 'invalid_json' } });
    expect(select(invalid, 'home', home.url)).toBeUndefined();
  });

  it('refuses invalid sources and unrepresentable or over-ceiling launches with actionable fields', () => {
    const result = parseOrganizationPolicyV1(JSON.stringify({ schemaVersion: 3, organization: 'Example', limits: { permissionCeiling: 'acceptEdits', allowedAgents: ['example/agent'] } }));
    const identity = { matchesRoutingId: (configuredId: string) => configuredId === 'example/agent' };
    const evaluate = organizationPolicy.evaluateOrganizationPolicyLaunchCeiling;
    expect(evaluate(result, identity, 'safe-yolo')).toEqual({ ok: true });
    expect(evaluate(result, identity, 'yolo')).toEqual({ ok: false, code: 'permission_exceeds_ceiling', path: 'limits.permissionCeiling' });
    expect(evaluate(result, identity, null)).toEqual({ ok: false, code: 'policy_denied_field', path: 'limits.permissionCeiling' });
    expect(evaluate(result, null, 'read-only')).toEqual({ ok: false, code: 'policy_denied_field', path: 'limits.allowedAgents' });
    expect(evaluate(parseOrganizationPolicyV1('{'), identity, 'default')).toEqual({ ok: false, code: 'policy_denied_field', path: '$', issueCode: 'invalid_json' });
    expect(evaluate({ status: 'invalid', error: { path: '/etc/happier/policy.json', code: 'file_unreadable' } }, identity, 'default'))
      .toEqual({ ok: false, code: 'policy_denied_field', path: '$', issueCode: 'file_unreadable' });
    const denyAll = parseOrganizationPolicyV1(JSON.stringify({ schemaVersion: 3, organization: 'Example', limits: { allowedAgents: [] } }));
    expect(evaluate(denyAll, identity, 'read-only')).toEqual({ ok: false, code: 'policy_denied_field', path: 'limits.allowedAgents' });
  });
  it('parses defaults and exposes locks without changing absent policy', () => {
    expect(getOrganizationPolicyLock({ status: 'absent' }, 'home')).toBeNull();
    expect(getOrganizationPolicySessionDefaults({ status: 'absent' })).toBeNull();
    const result = parseOrganizationPolicyV1(JSON.stringify({ schemaVersion: 1, organization: 'Example', supportUrl: 'https://example.org/help', home: { url: 'https://home.example.org/', locked: true }, personalHome: { value: 'off', locked: false }, features: { deny: ['voice'] } }));
    expect(result.status).toBe('loaded');
    expect(getOrganizationPolicySessionDefaults(result)).toBeNull();
    expect(getOrganizationPolicyLock(result, 'home')).toEqual({ organization: 'Example', supportUrl: 'https://example.org/help' });
    expect(() => assertOrganizationPolicyActionAllowed(result, 'home')).toThrow('organization_policy_locked');
    expect(() => assertOrganizationPolicyActionAllowed(result, 'accountService')).not.toThrow();
  });

  it.each([
    '{secret-invalid-json',
    JSON.stringify({ schemaVersion: 2, organization: 'secret-value' }),
    JSON.stringify({ schemaVersion: 1, organization: 'secret-value', sessionDefaults: { values: {}, locked: false } }),
    JSON.stringify({ schemaVersion: 2, organization: 'Example', sessionDefaults: { values: { locked: 'secret-value' }, locked: false } }),
    JSON.stringify({ schemaVersion: 2, organization: 'Example', sessionDefaults: { values: {}, locked: false, secretKey: 'secret-value' } }),
    JSON.stringify({ schemaVersion: 3, organization: 'Example', limits: { secretKey: 'secret-value' } }),
    JSON.stringify({ schemaVersion: 3, organization: 'Example', limits: { permissionCeiling: 'secret-value' } }),
    JSON.stringify({ schemaVersion: 3, organization: 'Example', sessionDefaults: { values: { permissionModeByAgentTargetKey: { 'secret-value': false } }, locked: false } }),
    JSON.stringify({ schemaVersion: 1, organization: 'Example', supportUrl: 'secret-value' }),
    JSON.stringify({ schemaVersion: 1, organization: 'Example', secretKey: 'secret-value' }),
    JSON.stringify({ schemaVersion: 1, organization: 'Example', home: { url: 'https://example.org', webappUrl: 'https://secret-value.org' } }),
    JSON.stringify({ schemaVersion: 1, organization: 'Example', accountService: { url: 'https://secret-value@example.org' } }),
    JSON.stringify({ schemaVersion: 1, organization: 'Example', features: { deny: ['secret-value'] } }),
    JSON.stringify({ schemaVersion: 1, organization: 'Example', relays: { policy: 'disabled', urls: ['https://secret-value.org'] } }),
  ])('rejects invalid input with path/code only', (raw) => {
    const result = parseOrganizationPolicyV1(raw);
    expect(result.status).toBe('invalid');
    expect(getOrganizationPolicySessionDefaults(result)).toBeNull();
    expect(JSON.stringify(result)).not.toContain('secret-value');
    expect(() => assertOrganizationPolicyActionAllowed(result, 'accountService')).toThrow('organization_policy_invalid');
  });

  it('removing the lock permits selection; explicit defaults are not locks', () => {
    const result = parseOrganizationPolicyV1(JSON.stringify({ schemaVersion: 1, organization: 'Example', home: { url: 'https://example.org', locked: false } }));
    expect(getOrganizationPolicyLock(result, 'home')).toBeNull();
    expect(() => assertOrganizationPolicyActionAllowed(result, 'home')).not.toThrow();
  });

  it('permits locked endpoint admission only to the configured canonical URL', () => {
    const result = parseOrganizationPolicyV1(JSON.stringify({ schemaVersion: 1, organization: 'Example', home: { url: 'https://home.example.org', locked: true } }));
    expect(() => assertOrganizationPolicyEndpointAllowed(result, 'home', 'https://home.example.org/')).not.toThrow();
    expect(() => assertOrganizationPolicyEndpointAllowed(result, 'home', 'https://outside.example.org')).toThrow('organization_policy_locked');
    expect(() => assertOrganizationPolicyEndpointAllowed({ status: 'invalid', error: { path: '$', code: 'invalid_json' } }, 'home', 'https://home.example.org')).toThrow('organization_policy_invalid');
  });

  it('tells the person that their organization decides, and keeps the code for support', () => {
    const { OrganizationPolicyActionError } = organizationPolicy;
    for (const [code, words] of [['organization_policy_locked', 'Your organization'], ['organization_policy_off', 'Your organization'], ['organization_policy_invalid', "can't be read"]] as const) {
      const message = new OrganizationPolicyActionError(code, 'home').message;
      expect(message.startsWith('organization_policy')).toBe(false);
      expect(message).toContain(words);
      expect(message).toContain(code);
    }
  });

  it.each(['home', 'accountService'] as const)('keeps a %s lock to its own path on a shared gateway address', (field) => {
    const locked = (url: string) => parseOrganizationPolicyV1(JSON.stringify({ schemaVersion: 1, organization: 'Example', [field]: { url, locked: true } }));
    const gatewayHome = locked('https://gateway.example.org/a');
    expect(() => assertOrganizationPolicyEndpointAllowed(gatewayHome, field, 'https://GATEWAY.example.org:443/a/')).not.toThrow();
    for (const other of ['https://gateway.example.org/b', 'https://gateway.example.org/A', 'https://gateway.example.org']) {
      expect(() => assertOrganizationPolicyEndpointAllowed(gatewayHome, field, other)).toThrow('organization_policy_locked');
    }
    expect(() => assertOrganizationPolicyEndpointAllowed(locked('https://gateway.example.org'), field, 'https://gateway.example.org/b')).toThrow('organization_policy_locked');
  });
});
