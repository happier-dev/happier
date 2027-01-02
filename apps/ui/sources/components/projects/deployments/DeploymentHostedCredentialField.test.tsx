import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { SavedSecretCatalogEntryV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSecretSettingsTestHarness, type SecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { settingsParse } from '@/sync/domains/settings/settings';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
const routerMock = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => routerMock.module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());

const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { DeploymentHostedCredentialField } = await import('./DeploymentHostedCredentialField');
const { resolveHomeSentenceLabel } = await import('@/components/settings/server/homeDisplayName');
const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { FieldTextInput } = await import('@/components/ui/forms/FieldTextInput');
const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');

const CONSENTED = '/v1/account/saved-secrets/resources?includeHostedWorkerConsents=true';
const DEPLOY_CONSENT = { service: 'always_on', purpose: 'api_deploy' } as const;
let home: SecretSettingsTestHarness | null = null;

afterEach(async () => {
  standardCleanup();
  await home?.dispose();
  home = null;
});

function entry(id: string, name: string, extra: Readonly<Record<string, unknown>> = {}) {
  return SavedSecretCatalogEntryV1Schema.parse({ ref: `happier:shared-secret:v1:${id}`, source: 'shared_resource', relationship: 'owner',
    name, kind: 'token', revision: 2, materialStatus: 'ready', encryptionMode: 'plain',
    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true }, ...extra });
}

function createdTokenEntry(created: SecretSettingsTestHarness['creations'][number], extra?: Readonly<Record<string, unknown>>) {
  if (created.displayName === undefined) throw new Error('Expected the Home-readable deployment token to have a display name');
  return entry(created.resourceId, created.displayName, extra);
}

async function open(listed: () => readonly ReturnType<typeof entry>[],
  intercept?: (path: string, init?: RequestInit) => Promise<Response | null>, mode: 'plain' | 'e2ee' = 'plain') {
  const consentedReads: string[] = [];
  home = await createSecretSettingsTestHarness({ mode, settings: settingsParse({ secrets: [] }), handleRequest: async (path, init) => {
    const intercepted = await intercept?.(path, init);
    if (intercepted) return intercepted;
    if (path !== CONSENTED || (init?.method && init.method !== 'GET')) return null;
    consentedReads.push(path);
    return Response.json({ resources: listed() });
  } });
  const context = await captureLazyActionAccountContext(home.scope.serverId);
  const chosen = vi.fn();
  const screen = await renderScreen(<DeploymentHostedCredentialField lifetime={context.accountLifetime} platform="Vercel"
    value={null} onChange={chosen} />);
  const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
  return { screen, chosen, settle, consentedReads, context };
}

it('offers only the tokens the person let the Home read to deploy, and picks the only one', async () => {
  const view = await open(() => [
    entry('vercel-token', 'Vercel deploy', { hostedWorkerConsents: [DEPLOY_CONSENT] }),
    // An end-to-end encrypted secret, and one the Home may read only to wake a Machine, are never offered or converted.
    entry('private-token', 'Personal', { encryptionMode: 'e2ee' }),
    entry('wake-token', 'Hetzner', { hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_machine_wake' }] }),
  ]);
  try {
    await view.settle(() => expect(view.chosen).toHaveBeenCalledWith({ resourceId: 'vercel-token', resourceRevision: 2 }));
    const menu = view.screen.findAllByType(DropdownMenu)[0]!;
    expect(menu.props.items.map((item: { title: string }) => item.title)).toEqual(['Vercel deploy', 'New token…']);
    expect(view.consentedReads).toHaveLength(1);
    // Nothing is created by choosing an existing token.
    expect(home!.creations).toHaveLength(0);
  } finally {
    await view.screen.unmount();
    view.context.dispose();
  }
});

it('links a key already shared with the Team together with that share, and says who can use it', async () => {
  const appConfig = await import('@/sync/runtime/appConfig');
  const config = appConfig.loadAppConfig();
  const pin = vi.spyOn(appConfig, 'loadAppConfig');
  const { homeDomainActionTransportV1 } = await import('@happier-dev/protocol/actions/homeDomainActionFamily');
  const teamShares = homeDomainActionTransportV1('teams.credentials.list').path;
  const key = entry('vercel-token', 'Vercel deploy', { hostedWorkerConsents: [DEPLOY_CONSENT] });
  home = await createSecretSettingsTestHarness({ mode: 'plain', settings: settingsParse({ secrets: [] }), handleRequest: async path => {
    if (path === '/v1/account/saved-secrets/resources?includeHostedWorkerConsents=broker') return Response.json({ resources: [key] });
    if (path === teamShares) return Response.json({ resources: [], viewer: { manageCredentials: false, offerOwnCredential: true }, nextCursor: null,
      brokerPermissionSources: [{ id: 'team-share', teamId: 'team-a',
        source: { v: 1, kind: 'saved_secret', resourceId: 'vercel-token', resourceRevision: 2 } }] });
    return null;
  } });
  const context = await captureLazyActionAccountContext(home.scope.serverId);
  pin.mockReturnValue({ ...config, happierCloudBrokerPin: { v: 1, homeOrigin: new URL(context.endpointUrl!).origin, homeId: context.serverIdentityId!,
    brokerId: 'private-broker', proofLifetimeMs: 55_000, wrappingKey: { keyId: 'field-fixture', publicKey: 'fixture' },
    callbackUrl: 'https://broker.example.test/oauth/callback', appCallbackUrl: 'happier://broker/callback' } });
  const chosen = vi.fn();
  const Field = () => {
    const [value, setValue] = React.useState<React.ComponentProps<typeof DeploymentHostedCredentialField>['value']>(null);
    return <DeploymentHostedCredentialField lifetime={context.accountLifetime} platform="Vercel" brokerCustody teamId="team-a"
      value={value} onChange={next => { chosen(next); setValue(next); }} />;
  };
  const screen = await renderScreen(<Field />);
  try {
    await waitForHomeGovernance(async () => { await act(async () => {});
      expect(chosen).toHaveBeenCalledWith({ resourceId: 'vercel-token', resourceRevision: 2, teamCredentialResourceId: 'team-share' }); });
    expect(screen.getTextContent()).toContain('Everyone in the Team who can deploy can use it');
  } finally {
    pin.mockRestore();
    await screen.unmount();
    context.dispose();
  }
});

it('says at Link that only the key owner can deploy, leads to sharing it, and links the same key with its share on return', async () => {
  const appConfig = await import('@/sync/runtime/appConfig');
  const config = appConfig.loadAppConfig();
  const pin = vi.spyOn(appConfig, 'loadAppConfig');
  const { ModalRoutePresentationContext } = await import('@/modal/context/ModalRoutePresentationContext');
  const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
  const { homeDomainActionTransportV1 } = await import('@happier-dev/protocol/actions/homeDomainActionFamily');
  const teamShares = homeDomainActionTransportV1('teams.credentials.list').path;
  const key = entry('vercel-token', 'Vercel deploy', { hostedWorkerConsents: [DEPLOY_CONSENT] });
  let shared = false;
  home = await createSecretSettingsTestHarness({ mode: 'plain', settings: settingsParse({ secrets: [] }), handleRequest: async path => {
    if (path === '/v1/account/saved-secrets/resources?includeHostedWorkerConsents=broker') return Response.json({ resources: [key] });
    if (path === teamShares) return Response.json({ resources: [], viewer: { manageCredentials: false, offerOwnCredential: true }, nextCursor: null,
      brokerPermissionSources: [{ id: 'team-share', teamId: shared ? 'team-a' : 'another-team',
        source: { v: 1, kind: 'saved_secret', resourceId: 'vercel-token', resourceRevision: 2 } }] });
    return null;
  } });
  const context = await captureLazyActionAccountContext(home.scope.serverId);
  pin.mockReturnValue({ ...config, happierCloudBrokerPin: { v: 1, homeOrigin: new URL(context.endpointUrl!).origin, homeId: context.serverIdentityId!,
    brokerId: 'private-broker', proofLifetimeMs: 55_000, wrappingKey: { keyId: 'field-fixture', publicKey: 'fixture' },
    callbackUrl: 'https://broker.example.test/oauth/callback', appCallbackUrl: 'happier://broker/callback' } });
  routerMock.spies.push.mockClear();
  const chosen = vi.fn();
  const Field = (props: Readonly<{ suspended: boolean }>) => {
    const [value, setValue] = React.useState<React.ComponentProps<typeof DeploymentHostedCredentialField>['value']>(null);
    const route = React.useMemo(() => ({ suspended: props.suspended, willNavigate: () => {} }), [props.suspended]);
    return <ModalRoutePresentationContext.Provider value={route}>
      <DeploymentHostedCredentialField lifetime={context.accountLifetime} platform="Vercel" brokerCustody teamId="team-a"
        value={value} onChange={next => { chosen(next); setValue(next); }} />
    </ModalRoutePresentationContext.Provider>;
  };
  const screen = await renderScreen(<Field suspended={false} />);
  const line = () => screen.findAllByType(AttentionBanner).find(node => node.props.testID === 'project-deployments.platform.homeToken.notShared');
  const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
  try {
    await settle(() => expect(line()).toBeDefined());
    expect(chosen.mock.calls).toEqual([[{ resourceId: 'vercel-token', resourceRevision: 2 }]]);
    expect(screen.getTextContent()).toContain('Only you can deploy with this key so far');
    await act(async () => line()!.props.action.onPress());
    expect(routerMock.spies.push.mock.calls.map(([path]) => path)).toEqual([
      `/settings/teams/${encodeURIComponent(home.scope.serverId)}/team-a/credentials/new?savedSecret=vercel-token`]);

    shared = true;
    await screen.update(<Field suspended />);
    await screen.update(<Field suspended={false} />);
    // The list the person left stays while the shares are read again.
    expect(screen.findByTestId('project-deployments.platform.homeToken.loading')).toBeNull();
    await settle(() => expect(chosen).toHaveBeenLastCalledWith(
      { resourceId: 'vercel-token', resourceRevision: 2, teamCredentialResourceId: 'team-share' }));
    await settle(() => expect(line()).toBeUndefined());
    expect(chosen).toHaveBeenCalledTimes(2);
    expect(screen.getTextContent()).toContain('Everyone in the Team who can deploy can use it');
  } finally {
    pin.mockRestore();
    await screen.unmount();
    context.dispose();
  }
});

it('retries first Cloud secret delegation after a specific Terms tick', async () => {
  const requests: Array<{ termsAcceptance?: { version: string } }> = [];
  const view = await open(() => home!.creations.map(created => createdTokenEntry(created)),
    async (path, init) => {
      if (path !== '/v1/account/saved-secrets/resources' || init?.method !== 'POST') return null;
      const body = JSON.parse(String(init.body)) as { termsAcceptance?: { version: string } };
      requests.push(body);
      return body.termsAcceptance ? null : Response.json({ error: 'terms_acceptance_required' }, { status: 403 });
    });
  const { Modal } = await import('@/modal');
  vi.mocked(Modal.show).mockImplementationOnce((config) => {
    queueMicrotask(() => (config.props as { onDecision: (accepted: boolean) => void }).onDecision(true));
    return 'terms-modal';
  });
  try {
    await view.settle(() => expect(view.screen.findAllByType(FieldTextInput)).toHaveLength(1));
    const token = view.screen.findAllByType(FieldTextInput)[0]!;
    await act(async () => token.props.onChangeText('cloud-token'));
    await act(async () => view.screen.pressByTestId('project-deployments.platform.homeToken.save'));
    await view.settle(() => expect(requests).toHaveLength(2));
    expect(requests[0]).not.toHaveProperty('termsAcceptance');
    expect(requests[1]).toMatchObject({ termsAcceptance: { version: '2026-12-06' } });
  } finally {
    await view.screen.unmount();
    view.context.dispose();
  }
});

it('says the sessions stay end-to-end encrypted on an Account that is', async () => {
  const view = await open(() => [], undefined, 'e2ee');
  try {
    await view.settle(() => expect(view.screen.getTextContent()).toContain('stay end-to-end encrypted'));
    expect(view.screen.getTextContent()).toContain('can read it to deploy; it is not end-to-end encrypted');
  } finally {
    await view.screen.unmount();
    view.context.dispose();
  }
});

it('saves a new token readable by the Home only after saying so, and chooses it', async () => {
  const view = await open(() => home!.creations.map(created => createdTokenEntry(created,
    { revision: 1, hostedWorkerConsents: [DEPLOY_CONSENT] })));
  try {
    const save = () => view.screen.root.findAll(node => node.props.testID === 'project-deployments.platform.homeToken.save'
      && typeof node.props.onPress === 'function')[0]!;
    await view.settle(() => expect(save()).toBeDefined());
    // The disclosure is read before Save: this one token is the Home's to read.
    const home_ = resolveHomeSentenceLabel(getServerProfileById(home!.scope.serverId), home!.scope.serverId);
    const text = view.screen.getTextContent();
    expect(text).toContain(`How ${home_} protects this Vercel token`);
    expect(text).toContain(`${home_} can read it to deploy; it is not end-to-end encrypted`);
    // This Account is not end-to-end encrypted, so its sessions are not said to be.
    expect(text).not.toContain('stay end-to-end encrypted');
    expect(save().props.disabled).toBe(true);
    const token = view.screen.findAllByType(FieldTextInput)[0]!;
    expect(token.props.secureTextEntry).toBe(true);
    await act(async () => token.props.onChangeText(' vercel-api-token '));
    await act(async () => save().props.onPress());
    await view.settle(() => expect(home!.creations).toHaveLength(1));
    const created = home!.creations[0]!;
    expect(created).toMatchObject({ encryptionMode: 'plain', displayName: 'Vercel deploy token', kind: 'token',
      accountGrants: [], teamGrants: [], groupGrants: [] });
    expect(created.keyEnvelopes).toBeUndefined();
    expect(created.storedContent).toEqual({ t: 'plain', v: { v: 1, name: 'Vercel deploy token', kind: 'token',
      value: 'vercel-api-token', hostedWorkerConsents: [DEPLOY_CONSENT] }, storage: { kind: 'value' } });
    await view.settle(() => expect(view.chosen).toHaveBeenLastCalledWith({ resourceId: created.resourceId, resourceRevision: 1 }));
  } finally {
    await view.screen.unmount();
    view.context.dispose();
  }
});
