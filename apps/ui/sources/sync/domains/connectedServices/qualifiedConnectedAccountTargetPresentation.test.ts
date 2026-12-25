import { describe, expect, it } from 'vitest';

import {
  connectedServiceProfileKey,
  qualifiedConnectedAccountPreferenceServiceKey,
} from './connectedServiceProfilePreferences';
import {
  presentQualifiedConnectedAccountTarget,
} from './qualifiedConnectedAccountTargetPresentation';
import { presentConnectedAccountIdentity, type ConnectedAccountIdentityInput } from './maskAccountEmail';
import { connectedEntitySubjectKeyV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { TeamCredentialResourceCatalogEntryV1Schema } from '@happier-dev/protocol/teams';
import { t } from '@/text';

const service = Object.freeze({
  pluginId: 'example.external.gateway',
  localId: 'managed-accounts',
});
const account = Object.freeze({
  ref: Object.freeze({ service, accountId: 'account_opaque_123' }),
  displayName: 'Plugin-supplied account',
  providerIdentity: Object.freeze({
    email: 'work@example.com',
    accountId: 'provider-account-42',
  }),
  // Presentation must not read a credential/configuration shape even when one
  // happens to share the account projection object at a caller boundary.
  credential: 'secret-never-presented',
});
const group = Object.freeze({
  ref: Object.freeze({ service, groupId: 'pool_opaque_456' }),
  displayName: 'Team pool',
});

describe('presentQualifiedConnectedAccountTarget', () => {
  it('distinguishes a service fallback from a named account for consumers describing its owner', () => {
    const present = (displayName?: string) => presentQualifiedConnectedAccountTarget({
      target: { kind: 'account', account: account.ref },
      accounts: [{ ref: account.ref, displayName }], groups: [], labelsByKey: {}, serviceTitle: 'External Gateway',
    });
    expect(present()).toMatchObject({ serviceFallback: true });
    expect(present('My cloud')).not.toHaveProperty('serviceFallback');
  });

  it.each([
    { name: 'E2B', load: () => import('../../../../../../packages/plugins/machine-e2b/src/manifest'),
      account: () => import('../../../../../../packages/plugins/machine-e2b/src/account'), response: [] },
    { name: 'Freestyle', load: () => import('../../../../../../packages/plugins/machine-freestyle/src/manifest'),
      account: () => import('../../../../../../packages/plugins/machine-freestyle/src/account'), response: { vms: [], totalCount: 0 } },
    { name: 'Agent37', load: () => import('../../../../../../packages/plugins/machine-agent37/src/manifest'),
      account: () => import('../../../../../../packages/plugins/machine-agent37/src/account'), response: { data: [] } },
    { name: 'Boat', load: () => import('../../../../../../packages/plugins/machine-boat/src/manifest'),
      account: () => import('../../../../../../packages/plugins/machine-boat/src/account'), response: { ok: true, type: 'limits' } },
    { name: 'DigitalOcean', load: () => import('../../../../../../packages/plugins/machine-digitalocean/src/manifest'),
      account: () => import('../../../../../../packages/plugins/machine-digitalocean/src/account'), response: { account: { status: 'active' } } },
    { name: 'Fly', load: () => import('../../../../../../packages/plugins/machine-fly/src/manifest'),
      account: () => import('../../../../../../packages/plugins/machine-fly/src/account'), response: { total_apps: 0, apps: [] } },
    { name: 'Hetzner', load: () => import('../../../../../../packages/plugins/machine-hetzner/src/manifest'),
      account: () => import('../../../../../../packages/plugins/machine-hetzner/src/account'), response: { servers: [] } },
    { name: 'Maritime', load: () => import('../../../../../../packages/plugins/machine-maritime/src/manifest'),
      account: () => import('../../../../../../packages/plugins/machine-maritime/src/account'), response: { plan: 'fixture-plan' } },
    { name: 'Superserve', load: () => import('../../../../../../packages/plugins/machine-superserve/src/manifest'),
      account: () => import('../../../../../../packages/plugins/machine-superserve/src/account'), response: [] },
    { name: 'Modal', load: async () => ({ PLUGIN: (await import('../../../../../../packages/plugins/machine-modal/src/manifest')).MODAL_PLUGIN }),
      account: async () => ({ connectedAccountRuntime: (await import('../../../../../../packages/plugins/machine-modal/src/machine/connectedAccount')).MODAL_CONNECTED_ACCOUNT_RUNTIME }), response: {} },
    { name: 'Upstash Box', load: () => import('../../../../../../packages/plugins/machine-upstash-box/src/manifest'),
      account: () => import('../../../../../../packages/plugins/machine-upstash-box/src/account'), response: [] },
  ])('recognizes $name’s real unnamed connection as a service fallback while preserving a personal label', async ({ load, account, response }) => {
    const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
    const { projectConnectedAccountDescriptorV1 } = await import('@happier-dev/protocol/connect/connectedAccountUiProjectionV1');
    const { projectConnectedServiceRegistryEntries } = await import('./connectedServiceRegistry');
    const { resolveQualifiedConnectedServiceRegistryDisplayName } = await import('@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName');
    const manifest = PluginPortableReleaseManifestV1Schema.parse((await load()).PLUGIN.manifest);
    const declaration = manifest.contributes.connectedAccountDescriptors[0]!;
    const service = { pluginId: manifest.id, localId: declaration.id };
    // The vendor HTTP/credential adapters are boundaries; the real probe produces the saved display facts.
    const connected = await (await account()).connectedAccountRuntime.status({
      signal: new AbortController().signal, credentials: { get: async () => 'fixture-token' },
      configuration: { target: { modeId: 'token' }, values: { organizationSlug: 'fixture-organization', serverUrl: 'https://api.modal.com' } },
      services: { http: { request: async (request: { url: string }) => ({ status: 200, finalUrl: request.url,
        headers: {}, body: new TextEncoder().encode(JSON.stringify(response)) }) } },
    } as unknown as import('@happier-dev/plugin-sdk/connected-accounts').ConnectedAccountReadContext);
    if (connected.status !== 'connected') throw new Error('Expected the provider’s default connected projection');
    const descriptor = projectConnectedAccountDescriptorV1({ descriptor: declaration, pluginId: manifest.id, serviceId: declaration.id,
      provenance: 'first_party', sourceKind: 'bundled', availability: { state: 'available', reason: 'resolved' }, diagnostics: [] });
    const entries = projectConnectedServiceRegistryEntries({ scopeKey: 'home', status: 'ready', descriptors: [descriptor], conflicts: [], errorReason: null });
    const ref = { service, accountId: 'unnamed-cloud-account' };
    const input = { target: { kind: 'account' as const, account: ref }, accounts: [{ ref, displayName: connected.displayName }],
      groups: [], labelsByKey: {}, serviceTitle: resolveQualifiedConnectedServiceRegistryDisplayName({ entries }, service, key => key) };
    expect(presentQualifiedConnectedAccountTarget(input)).toMatchObject({ serviceFallback: true });
    const named = presentQualifiedConnectedAccountTarget({ ...input, labelsByKey: {
      [connectedServiceProfileKey({ serviceId: qualifiedConnectedAccountPreferenceServiceKey(service), profileId: ref.accountId })]: 'My cloud',
    } });
    expect(named.primaryLabel).toBe('My cloud');
    expect(named).not.toHaveProperty('serviceFallback');
  });

  it('hides the provider name in an account and its active pool summary while retaining a nickname', () => {
    const input = {
      accounts: [account],
      groups: [{ ...group, members: [{ enabled: true }], activeConnectedAccountId: account.ref.accountId }],
      labelsByKey: {},
      serviceTitle: 'External Gateway',
      presentIdentity: (identity: ConnectedAccountIdentityInput) => presentConnectedAccountIdentity({
        ...identity, label: identity.label ?? null, email: identity.email ?? null, accountId: identity.accountId ?? null, hidden: true,
      }),
    };
    const target = { kind: 'account', account: account.ref } as const;
    expect(presentQualifiedConnectedAccountTarget({ ...input, target }).primaryLabel).toBe('wo•••@e•••.com');
    expect(presentQualifiedConnectedAccountTarget({ ...input, target: { kind: 'group', ...group.ref } }).summaryLabel)
      .toBe('1 account · using wo•••@e•••.com');
    expect(presentQualifiedConnectedAccountTarget({
      ...input, target, accountLabelsByAccountId: { [account.ref.accountId]: 'My nickname' },
    }).primaryLabel).toBe('My nickname');
  });

  it('says what tells two same-named connections apart on its own line, where a cut name never hides it (R7 #10)', () => {
    const vercel = { pluginId: 'happier.deploy.vercel', localId: 'vercel-account' };
    const connection = (accountId: string, providerAccountId: string) => ({
      ref: { service: vercel, accountId }, displayName: "leeroybrun-gmailcom's projects",
      providerIdentity: { accountId: providerAccountId },
    });
    const present = (accounts: ReturnType<typeof connection>[]) => accounts.map(entry => presentQualifiedConnectedAccountTarget({
      target: { kind: 'account', account: entry.ref }, accounts, groups: [], labelsByKey: {}, serviceTitle: 'Vercel',
      serviceNamedBySurface: true,
    }).secondaryLabel);
    // The same Vercel identity twice: only their number tells them apart.
    const numbered = present([connection('first', 'team_same'), connection('second', 'team_same')]);
    expect(numbered).toEqual([t('connectedServicesCollection.accountNumbered', { number: 1 }),
      t('connectedServicesCollection.accountNumbered', { number: 2 })]);
    // Two identities: each one's identity hint.
    const identities = present([connection('first', 'team_one'), connection('second', 'team_two')]);
    expect(identities[0]).toBeTruthy();
    expect(identities[0]).not.toBe(identities[1]);
  });

  it('gives the number that ends an unnamed account\'s name on its own, leaving its second line as it was', () => {
    const unnamed = (accountId: string) => ({ ref: { service, accountId } });
    const accounts = [unnamed('first'), unnamed('second')];
    const presented = accounts.map((entry) => presentQualifiedConnectedAccountTarget({
      target: { kind: 'account', account: entry.ref }, accounts, groups: [], labelsByKey: {}, serviceTitle: 'Anthropic API key',
    }));
    expect(presented.map((entry) => entry.primaryLabel)).toEqual([
      t('connectedServicesCollection.accountLabel', { service: 'Anthropic API key' }),
      t('connectedServicesCollection.accountLabelNumbered', { service: 'Anthropic API key', number: 2 }),
    ]);
    expect(presented.map((entry) => entry.nameNumber)).toEqual([undefined, 2]);
    expect(presented.map((entry) => entry.secondaryLabel)).toEqual([undefined, undefined]);
  });

  it('names the recorded vendor-native Team route without claiming direct disclosure', async () => {
    const { presentConnectedAccountPurposeTeamResource } = await import('./qualifiedConnectedAccountTargetPresentation');
    const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({ id: 'shared', teamId: 'team', displayName: null, resourceRevision: 1,
      readiness: { kind: 'available' }, recoveryAction: null, mayBroker: false, mayReceiveDirect: false,
      allowedRoutes: ['vendor-native'], directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed', providerModels: [],
      sourcePresentation: { kind: 'connected_service', service },
    });
    const presentation = presentConnectedAccountPurposeTeamResource({ teamResource: { teamId: 'team',
      selection: { resourceId: 'shared', deliveryMode: 'vendor-native' } }, teamResources: [resource], serviceTitle: null });
    expect(presentation.accessibilityLabel).toContain(t('teams.credentials.delivery.vendorNative'));
    expect(presentation.accessibilityLabel).not.toContain(t('teams.credentials.delivery.direct'));
  });

  it('ignores stored labels for accounts or pools that this Home no longer lists', () => {
    const targets = [{ kind: 'account', account: account.ref }, { kind: 'group', ...group.ref }] as const;
    const input = {
      accounts: [], groups: [], serviceTitle: 'ChatGPT',
      accountLabelsByAccountId: { [account.ref.accountId]: 'Old nickname' },
      labelsByKey: { [connectedEntitySubjectKeyV1(targets[1])]: 'Old pool nickname' },
    };
    for (const target of targets) {
      expect(presentQualifiedConnectedAccountTarget({ ...input, target }))
        .toMatchObject({ targetMissing: true, primaryLabel: t('common.unavailable') });
    }
    expect(presentQualifiedConnectedAccountTarget({ ...input, accounts: [{ ref: account.ref }], target: targets[0] }))
      .toMatchObject({ primaryLabel: 'Old nickname' });
  });

  it('keeps retained account and pool names meaningful when their descriptor title is absent', () => {
    const unnamed = { ref: account.ref };
    const pool = { ref: group.ref };
    const input = { accounts: [unnamed], groups: [pool], labelsByKey: {}, serviceTitle: null };
    const accountPresentation = presentQualifiedConnectedAccountTarget({ ...input, target: { kind: 'account', account: unnamed.ref } });
    const poolPresentation = presentQualifiedConnectedAccountTarget({ ...input, target: { kind: 'group', ...pool.ref } });

    expect(accountPresentation.primaryLabel).toBe('Managed Accounts account');
    expect(poolPresentation.primaryLabel).toBe('Managed Accounts');
    expect(accountPresentation.accessibilityLabel).not.toContain(account.ref.accountId);
    expect(poolPresentation.accessibilityLabel).not.toContain(group.ref.groupId);
  });

  it('summarizes a pool by the accounts it rotates and the one in use, never by an id', () => {
    const second = { ref: { service, accountId: 'account_opaque_789' }, displayName: 'Bot account' };
    const member = (connectedAccountId: string, enabled = true) => ({ connectedAccountId, enabled });
    const present = (pool: Record<string, unknown>) => presentQualifiedConnectedAccountTarget({
      target: { kind: 'group', service, groupId: group.ref.groupId },
      accounts: [account, second], groups: [{ ...group, ...pool }], labelsByKey: {}, serviceTitle: 'External Gateway',
    });
    const inUse = present({ members: [member(account.ref.accountId), member(second.ref.accountId), member('gone', false)],
      activeConnectedAccountId: second.ref.accountId });
    expect(inUse.summaryLabel).toBe('2 accounts · using Bot account');
    expect(inUse.secondaryLabel).toContain('2 accounts · using Bot account');
    expect(present({ members: [member(account.ref.accountId)], activeConnectedAccountId: null }).summaryLabel).toBe('1 account');
    // An empty pool says nothing here: the eligibility owner's repair reason speaks for it.
    expect(present({ members: [], activeConnectedAccountId: null }).summaryLabel).toBeUndefined();
    expect(present({}).summaryLabel).toBeUndefined();
  });

  it('uses every resolved personal label when numbering unnamed siblings', () => {
    const accounts = ['a', 'b', 'c'].map(accountId => ({ ref: { service, accountId } }));
    const input = {
      accounts, groups: [], labelsByKey: {}, serviceTitle: 'Claude',
      accountLabelsByAccountId: { a: 'Primary' },
    };
    const names = accounts.map(account => presentQualifiedConnectedAccountTarget({
      ...input, target: { kind: 'account', account: account.ref },
    }).primaryLabel);
    expect(names).toEqual(['Primary', 'Claude account', 'Claude account 2']);
  });
  it('uses the Account-assigned pool label and returns to the definition label after reset', () => {
    const target = { kind: 'group' as const, service, groupId: group.ref.groupId };
    const input = { target, accounts: [account], groups: [group], serviceTitle: 'External Gateway' };
    expect(presentQualifiedConnectedAccountTarget({ ...input,
      labelsByKey: { [connectedEntitySubjectKeyV1(target)]: 'Personal pool name' } }).primaryLabel).toBe('Personal pool name');
    expect(presentQualifiedConnectedAccountTarget({ ...input, labelsByKey: {} }).primaryLabel).toBe('Team pool');
    expect(group.displayName).toBe('Team pool');
  });
  it('preserves an assigned name while giving an unnamed account service copy', () => {
    const idOnlyAccount = { ref: account.ref, providerIdentity: { accountId: 'provider-account-42' } };
    const present = (accountLabel?: string) => {
      const target = presentQualifiedConnectedAccountTarget({
        target: { kind: 'account', account: account.ref },
        accounts: [idOnlyAccount], groups: [], labelsByKey: {},
        accountLabelsByAccountId: { [account.ref.accountId]: accountLabel },
        serviceTitle: 'External Gateway',
      });
      return presentConnectedAccountIdentity({
        hidden: true, label: target.primaryLabel, labelKind: target.primaryLabelKind,
        email: null, accountId: idOnlyAccount.providerIdentity.accountId,
      }).label;
    };
    expect(present()).toBe('External Gateway account');
    // A user-assigned name is a name even if its text matches the provider id.
    expect(present('provider-account-42')).toBe('provider-account-42');
  });
  it('uses an author-provided service title and stable identities without exposing credentials', () => {
    const presentation = presentQualifiedConnectedAccountTarget({
      target: { kind: 'account', account: account.ref },
      accounts: [account],
      groups: [group],
      labelsByKey: {
        [connectedServiceProfileKey({
          serviceId: qualifiedConnectedAccountPreferenceServiceKey(service),
          profileId: account.ref.accountId,
        })]: 'Work account',
      },
      serviceTitle: 'External Gateway',
    });

    expect(presentation).toEqual({
      primaryLabel: 'Work account',
      identityLabel: 'work@example.com',
      secondaryLabel: 'External Gateway · work@example.com',
      accessibilityLabel: 'External Gateway · Work account · work@example.com',
    });
    expect(presentation.accessibilityLabel).not.toContain('secret-never-presented');
  });

  it('never routes a canonical account or pool id into visible or assistive output', () => {
    // The canonical ids stay structured: they key routing, list rows and
    // mutation payloads, and a user cannot recognise an account by one.
    const accountPresentation = presentQualifiedConnectedAccountTarget({
      target: { kind: 'account', account: account.ref },
      accounts: [account],
      groups: [group],
      labelsByKey: {},
      serviceTitle: 'External Gateway',
    });
    const groupPresentation = presentQualifiedConnectedAccountTarget({
      target: { kind: 'group', service, groupId: group.ref.groupId },
      accounts: [account],
      groups: [group],
      labelsByKey: {},
      serviceTitle: 'External Gateway',
    });

    for (const presentation of [accountPresentation, groupPresentation]) {
      for (const text of [
        presentation.primaryLabel,
        presentation.secondaryLabel ?? '',
        presentation.accessibilityLabel,
      ]) {
        expect(text).not.toContain(account.ref.accountId);
        expect(text).not.toContain(group.ref.groupId);
      }
    }
    // The provider-side identity is still offered, so two unnamed accounts of
    // one service stay distinguishable without an internal id.
    expect(accountPresentation.accessibilityLabel).toContain('work@example.com');
  });

  it('does not promote opaque account or pool ids to the primary label', () => {
    const unnamedAccount = {
      ref: { service, accountId: 'account_opaque_123' },
      providerIdentity: undefined,
      displayName: undefined,
    };
    const unnamedGroup = {
      ref: { service, groupId: 'pool_opaque_456' },
      displayName: null,
    };

    const accountPresentation = presentQualifiedConnectedAccountTarget({
      target: { kind: 'account', account: unnamedAccount.ref },
      accounts: [unnamedAccount],
      groups: [unnamedGroup],
      labelsByKey: {},
      serviceTitle: 'External Gateway',
    });
    const groupPresentation = presentQualifiedConnectedAccountTarget({
      target: { kind: 'group', service, groupId: unnamedGroup.ref.groupId },
      accounts: [unnamedAccount],
      groups: [unnamedGroup],
      labelsByKey: {},
      serviceTitle: 'External Gateway',
    });

    expect(accountPresentation).toEqual({
      primaryLabel: 'External Gateway account',
      serviceFallback: true,
      accessibilityLabel: 'External Gateway · External Gateway account',
    });
    expect(groupPresentation).toEqual({
      primaryLabel: 'External Gateway',
      accessibilityLabel: 'External Gateway',
    });
  });

  it('reads stored UUID display names tolerantly and never shows a masked id on the second line (DESIGN-ACCEPT-WIZARD-1201 #10)', () => {
    const providerId = '00ae5eea-6286-48bc-b82a-30a5f8492864';
    const presentation = presentQualifiedConnectedAccountTarget({
      target: { kind: 'account', account: account.ref },
      accounts: [{ ref: account.ref, displayName: providerId, providerIdentity: { accountId: providerId } }],
      groups: [], labelsByKey: {}, serviceTitle: 'ChatGPT',
    });
    expect(presentation.primaryLabel).toBe('ChatGPT account');
    expect(presentation.secondaryLabel ?? '').not.toContain('•••');
    expect(presentation.accessibilityLabel).not.toContain(providerId);
  });
  it('does not treat a service-title placeholder as an available human name', () => {
    const input = {
      target: { kind: 'account' as const, account: account.ref },
      accounts: [{ ref: account.ref, displayName: 'ChatGPT', providerIdentity: { accountId: 'provider-account-42' } }],
      groups: [], labelsByKey: {}, serviceTitle: 'ChatGPT',
    };
    const presentation = presentQualifiedConnectedAccountTarget(input);
    expect(presentation.primaryLabel).toBe('ChatGPT account');
    expect(presentation.identityLabel).toBe('provi•••42');
    // Rename writes the Account preference, not provider-owned displayName.
    expect(presentQualifiedConnectedAccountTarget({ ...input, labelsByKey: {
      [connectedServiceProfileKey({ serviceId: qualifiedConnectedAccountPreferenceServiceKey(service), profileId: account.ref.accountId })]: 'ChatGPT',
    } }).primaryLabel).toBe('ChatGPT');
  });
});

describe('presentConnectedAccountNames', () => {
  it('keeps matching display names in titles and distinguishes them by their secondary identities', async () => {
    const { presentConnectedAccountNames } = await import('./qualifiedConnectedAccountTargetPresentation');
    const entries = ['personal', 'work'].map(key => ({
      key, serviceTitle: 'ChatGPT', providerDisplayName: 'Leeroy Brun', email: `${key}@example.com`,
    }));
    const names = presentConnectedAccountNames(entries);
    expect(names.get('personal')).toMatchObject({ primaryLabel: 'Leeroy Brun', identityLabel: 'personal@example.com' });
    expect(names.get('work')).toMatchObject({ primaryLabel: 'Leeroy Brun', identityLabel: 'work@example.com' });
    expect(names.get('personal')).toMatchObject({ inlineLabel: 'Leeroy Brun · personal@example.com' });
    expect(names.get('work')).toMatchObject({ inlineLabel: 'Leeroy Brun · work@example.com' });
    expect(presentConnectedAccountNames(entries.slice(0, 1)).get('personal')?.primaryLabel).toBe('Leeroy Brun');
    expect(presentConnectedAccountNames(entries.slice(0, 1)).get('personal')).not.toHaveProperty('inlineLabel');
  });

  it('numbers indistinguishable names in list order after applying identity privacy', async () => {
    const { presentConnectedAccountNames } = await import('./qualifiedConnectedAccountTargetPresentation');
    const named = (key: string) => ({ key, serviceTitle: 'ChatGPT', userLabel: 'Personal label',
      email: `leeroy+${key}@example.com`,
      presentIdentity: (identity: ConnectedAccountIdentityInput) => presentConnectedAccountIdentity({
        ...identity, label: identity.label ?? null, email: identity.email ?? null, accountId: identity.accountId ?? null, hidden: true,
      }),
    });
    const names = presentConnectedAccountNames([named('b'), named('a')]);
    expect(names.get('b')?.primaryLabel).toBe('Personal label 1');
    expect(names.get('a')?.primaryLabel).toBe('Personal label 2');
    expect([...names.values()].map(name => name.primaryLabel).join(' ')).not.toContain('@example.com');
  });

  it('keeps the nickname and numbers generic labels when provider names are hidden', async () => {
    const { presentConnectedAccountNames } = await import('./qualifiedConnectedAccountTargetPresentation');
    const entry = {
      serviceTitle: 'ChatGPT', providerDisplayName: 'Provider Name',
      presentIdentity: (identity: ConnectedAccountIdentityInput) => presentConnectedAccountIdentity({
        ...identity, label: identity.label ?? null, email: identity.email ?? null, accountId: identity.accountId ?? null, hidden: true,
      }),
    };
    const names = presentConnectedAccountNames([
      { ...entry, key: 'b' }, { ...entry, key: 'a' }, { ...entry, key: 'c', userLabel: 'My nickname' },
    ]);
    expect(names.get('b')?.primaryLabel).toBe('ChatGPT account');
    expect(names.get('a')?.primaryLabel).toBe('ChatGPT account 2');
    expect(names.get('c')?.primaryLabel).toBe('My nickname');
  });

  it('keeps every unnamed account\'s name when another one is added after them', async () => {
    const { presentConnectedAccountNames } = await import('./qualifiedConnectedAccountTargetPresentation');
    // Oldest first, as the Home lists them; the random ids sort differently.
    const saved = ['m', 'z', 'c'].map(key => ({ key, serviceTitle: 'Claude' }));
    const label = (names: ReturnType<typeof presentConnectedAccountNames>) => [...names].map(([key, name]) => [key, name.primaryLabel]);
    const before = label(presentConnectedAccountNames(saved));
    expect(before).toEqual([['m', 'Claude account'], ['z', 'Claude account 2'], ['c', 'Claude account 3']]);
    expect(label(presentConnectedAccountNames([...saved, { key: 'a', serviceTitle: 'Claude' }])))
      .toEqual([...before, ['a', 'Claude account 4']]);
  });

  it('tells apart accounts that read as their service account by their list order, never an id', async () => {
    const { presentConnectedAccountNames } = await import('./qualifiedConnectedAccountTargetPresentation');
    const entry = (key: string, extra: Readonly<{ serviceTitle?: string; email?: string }> = {}) => ({
      key, serviceTitle: extra.serviceTitle ?? 'Claude', accountId: key.split('/')[1], email: extra.email ?? null,
    });
    const claudeA = entry('claude/97bd5614-8970');
    const claudeB = entry('claude/7e9ced1f-60ac');
    const named = entry('claude/c', { email: 'kevin@gmail.com' });
    const codex = entry('codex/z', { serviceTitle: 'Codex' });
    const names = presentConnectedAccountNames([claudeA, named, codex, claudeB]);
    expect(names.get(claudeA.key)?.primaryLabel).toBe('Claude account');
    expect(names.get(claudeB.key)?.primaryLabel).toBe('Claude account 2');
    expect(names.get(named.key)?.primaryLabel).toBe('kevin@gmail.com');
    expect(names.get(codex.key)?.primaryLabel).toBe('Codex account');
    expect([...names.values()].map((name) => name.primaryLabel).join(' ')).not.toMatch(/97bd|7e9c/);
  });
});
