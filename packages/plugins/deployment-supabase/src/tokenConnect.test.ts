import { afterEach, expect, it } from 'vitest';
import {
  createPluginHttpFixture,
  createPluginTestkit,
  type PluginTestkit,
} from '@happier-dev/plugin-sdk/testing';
import type {
  ConnectedAccountAuthenticationContext,
  ConnectedAccountCredentialStore,
  ConnectedAccountReadContext,
} from '@happier-dev/plugin-sdk/connected-accounts';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import * as entry from './index.js';

const service = { pluginId: entry.manifest.id, localId: 'supabase' };
const oneOrg = [{ id: 'acme-org', slug: 'acme-org', name: 'Acme' }];
const twoOrgs = [
  ...oneOrg,
  { id: 'beta-org', slug: 'beta-org', name: 'Beta' },
];
const kits: PluginTestkit[] = [];

afterEach(async () => {
  await Promise.all(kits.splice(0).map((kit) => kit.dispose()));
});

type Reply = { status: number; headers: Record<string, string>; body: Uint8Array };
function json(status: number, body: unknown): Reply {
  return {
    status,
    headers: { 'content-type': 'application/json' },
    body: new TextEncoder().encode(JSON.stringify(body)),
  };
}

function store(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const credentials: ConnectedAccountCredentialStore = {
    async get(key) {
      return values.get(key) ?? null;
    },
    async set(key, value) {
      values.set(key, value);
    },
    async delete(key) {
      values.delete(key);
    },
  };
  return { values, credentials };
}

async function harness(
  input: {
    values?: Record<string, JsonValue>;
    organizations?: unknown;
    status?: number;
    includeStageAccountConfiguration?: boolean;
  } = {},
) {
  const kit = await createPluginTestkit({
    manifest: entry.manifest,
    module: entry,
  });
  kits.push(kit);
  const runtime = kit.registration('connectedAccountDescriptors', 'supabase');
  const mode = runtime?.authentication.modes.token;
  if (!runtime || mode?.kind !== 'manual') {
    throw new Error('Missing Supabase manual token mode');
  }
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({
    async request(request) {
      requests.push(request);
      if (
        request.method === 'GET' &&
        request.url === 'https://api.supabase.com/v1/organizations'
      ) {
        return json(input.status ?? 200, input.organizations ?? oneOrg);
      }
      throw new Error(`Unexpected request ${request.method} ${request.url}`);
    },
  });
  const services = new Proxy({} as ConnectedAccountReadContext['services'], {
    get(_target, key) {
      if (key === 'http') return http;
      throw new Error('Unexpected host service');
    },
  });
  const staged: {
    fieldIds: string[];
    values: Record<string, JsonValue>;
  }[] = [];
  const attempt = store();
  const configuration = {
    target: {
      kind: 'attempt' as const,
      attemptId: 'attempt-token',
      service,
      modeId: 'token',
    },
    revision: '1',
    values: input.values ?? {},
    async getSecret() {
      return null;
    },
  };
  const context: ConnectedAccountAuthenticationContext = {
    plugin: { id: entry.manifest.id, version: entry.manifest.version },
    contribution: {
      id: 'supabase',
      qualifiedId: `${entry.manifest.id}/supabase`,
    },
    surface: 'ui',
    invokedAtMs: 1,
    service,
    attempt: { kind: 'connect', attemptId: 'attempt-token' },
    configuration,
    services,
    signal: new AbortController().signal,
    attemptCredentials: attempt.credentials,
    ...(input.includeStageAccountConfiguration === false
      ? {}
      : {
          async stageAccountConfiguration(replacement) {
            // Mirrors the attempt owner's snapshot rule: plugin configuration
            // updates must carry provider-discovered fields.
            if (!replacement.fields) {
              throw new Error('connected_account_attempt_snapshot_changed');
            }
            staged.push({
              fieldIds: replacement.fields.map((field) => field.id),
              values: { ...replacement.values },
            });
          },
        }),
  };
  return { mode, context, requests, staged, attempt: attempt.values };
}

it('declares organizationSlug optional in token-mode configuration', () => {
  const descriptor = entry.manifest.contributes.connectedAccountDescriptors?.find(
    (value) => value.id === 'supabase',
  );
  const modes = (
    descriptor?.authentication as
      | {
          modes?: readonly {
            id: string;
            configuration?: {
              fields: readonly { id: string; required?: boolean; secret?: boolean }[];
            };
          }[];
        }
      | undefined
  )?.modes;
  const mode = modes?.find((value) => value.id === 'token');
  const orgField = mode?.configuration?.fields.find(
    (field) => field.id === 'organizationSlug',
  );
  expect(orgField).toMatchObject({
    id: 'organizationSlug',
    required: false,
    secret: false,
  });
});

it('auto-selects the organization when a token without organizationSlug can see exactly one org', async () => {
  const { mode, context, requests, staged, attempt } = await harness({
    values: {},
    organizations: oneOrg,
  });

  const done = await mode.complete({ fields: { token: 'sbp_single_org' } }, context);

  expect(done).toEqual({
    status: 'connected',
    displayName: 'Acme',
    providerIdentity: {
      accountId: null,
      email: null,
      organizationId: 'acme-org',
    },
    scopes: [],
  });
  expect(requests.map((r) => r.url)).toEqual([
    'https://api.supabase.com/v1/organizations',
  ]);
  expect(requests[0]?.headers?.authorization).toBe('Bearer sbp_single_org');
  expect(staged).toEqual([
    {
      fieldIds: ['organizationSlug'],
      values: { organizationSlug: 'acme-org' },
    },
  ]);
  expect(attempt.get('token')).toBe('sbp_single_org');
});

it('offers organization choices when a token without organizationSlug can see multiple orgs and connects on reconcile', async () => {
  const { mode, context, staged, attempt } = await harness({
    values: {},
    organizations: twoOrgs,
  });

  const offered = await mode.complete({ fields: { token: 'sbp_multi_org' } }, context);

  expect(offered).toMatchObject({
    status: 'configurationRequired',
    fields: [
      {
        id: 'organizationSlug',
        required: true,
        schema: { type: 'string', enum: ['acme-org', 'beta-org'] },
        presentation: {
          options: [
            { value: 'acme-org', title: 'Acme' },
            { value: 'beta-org', title: 'Beta' },
          ],
        },
      },
    ],
  });
  expect(staged).toEqual([]);
  expect(attempt.get('token')).toBe('sbp_multi_org');

  const chosenContext: ConnectedAccountAuthenticationContext = {
    ...context,
    configuration: {
      ...context.configuration,
      values: { organizationSlug: 'beta-org' },
    },
  };
  const reconciled = await mode.reconcile?.(chosenContext);
  expect(reconciled).toEqual({
    status: 'connected',
    displayName: 'Beta',
    providerIdentity: {
      accountId: null,
      email: null,
      organizationId: 'beta-org',
    },
    scopes: [],
  });
});

it('rejects when a token without organizationSlug sees zero organizations', async () => {
  const { mode, context, staged, attempt } = await harness({
    values: {},
    organizations: [],
  });

  const result = await mode.complete({ fields: { token: 'sbp_empty_orgs' } }, context);

  expect(result).toMatchObject({
    status: 'rejected',
    diagnostic: { code: 'supabase_organization_unavailable' },
  });
  expect(staged).toEqual([]);
  expect(attempt.size).toBe(0);
});

it('falls back to configurationRequired for a single org when stageAccountConfiguration is unavailable', async () => {
  const { mode, context, attempt } = await harness({
    values: {},
    organizations: oneOrg,
    includeStageAccountConfiguration: false,
  });

  const offered = await mode.complete({ fields: { token: 'sbp_no_stage' } }, context);

  expect(offered).toMatchObject({
    status: 'configurationRequired',
    fields: [
      {
        id: 'organizationSlug',
        schema: { enum: ['acme-org'] },
      },
    ],
  });
  expect(attempt.get('token')).toBe('sbp_no_stage');
});

it('validates explicit organizationSlug directly and rejects a mismatch even when only one org is visible', async () => {
  const matching = await harness({
    values: { organizationSlug: 'beta-org' },
    organizations: twoOrgs,
  });
  expect(
    await matching.mode.complete(
      { fields: { token: 'sbp_explicit' } },
      matching.context,
    ),
  ).toEqual({
    status: 'connected',
    displayName: 'Beta',
    providerIdentity: {
      accountId: null,
      email: null,
      organizationId: 'beta-org',
    },
    scopes: [],
  });
  expect(matching.staged).toEqual([]);
  expect(matching.attempt.get('token')).toBe('sbp_explicit');

  const mismatched = await harness({
    values: { organizationSlug: 'foreign-org' },
    organizations: oneOrg,
  });
  expect(
    await mismatched.mode.complete(
      { fields: { token: 'sbp_explicit' } },
      mismatched.context,
    ),
  ).toMatchObject({
    status: 'rejected',
    diagnostic: { code: 'supabase_scope_mismatch' },
  });
  expect(mismatched.staged).toEqual([]);
  expect(mismatched.attempt.size).toBe(0);
});

it('rejects token-mode reconcile when no staged token exists', async () => {
  const { mode, context } = await harness({
    values: { organizationSlug: 'acme-org' },
    organizations: oneOrg,
  });

  expect(await mode.reconcile?.(context)).toMatchObject({
    status: 'rejected',
    diagnostic: { code: 'supabase_invalid_token' },
  });
});
