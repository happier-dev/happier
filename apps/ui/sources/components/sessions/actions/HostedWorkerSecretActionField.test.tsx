import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { SavedSecretCatalogEntryV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import type { ActionInputHints } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import {
  createSecretSettingsTestHarness,
  type SecretSettingsTestHarness,
} from '@/components/settings/secrets/secretSettingsTestHarness';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { settingsParse } from '@/sync/domains/settings/settings';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@expo/vector-icons', async () =>
  (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock(),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
);
vi.mock('@react-navigation/native', async () =>
  (
    await import('@/dev/testkit/mocks/reactNavigation')
  ).createReactNavigationNativeMock(),
);

const { captureLazyActionAccountContext } =
  await import('@/sync/ops/actions/actionAccountContext');
const { createActionInputForm } =
  await import('@/components/plugins/actions/actionInputForm');
const { ActionInputFormModal } =
  await import('@/components/plugins/actions/ActionInputFormModal');
const { upsertServerProfile } =
  await import('@/sync/domains/server/serverProfiles');
const { waitForHomeGovernance } =
  await import('@/dev/testkit/harness/homeGovernanceHarness');
const { t } = await import('@/text');

const CONSENTED =
  '/v1/account/saved-secrets/resources?includeHostedWorkerConsents=true';
const NOTICE_CONSENT = {
  service: 'always_on',
  purpose: 'channel_status_notice',
} as const;
const FIELD = 'telegramStatusNoticeSecret';
const DURABLE_PUSH = {
  op: 'eq',
  path: 'transport',
  value: 'durablePush',
} as const;
// The Telegram Channels setup form: the bot's account, the transport and the Home-readable status notice token.
const SETUP_HINTS: ActionInputHints = {
  title: 'Set up Telegram Channels',
  submitLabel: 'Verify bot',
  fields: [
    // The account picker is its own field; here only that the form needs it.
    { path: 'credentialRef', title: 'Telegram bot account', widget: 'text', required: true },
    {
      path: 'transport',
      title: 'Receive messages',
      widget: 'select',
      defaultValue: 'checkpointedPull',
      options: [
        { value: 'checkpointedPull', label: 'Poll Telegram' },
        { value: 'durablePush', label: 'Receive webhooks' },
      ],
    },
    {
      path: FIELD,
      title: 'Telegram bot token',
      placeholder: 'Paste the token from @BotFather',
      widget: 'select',
      inputType: { hostType: 'hostedWorkerSecret', consent: NOTICE_CONSENT },
      visibleWhen: DURABLE_PUSH,
    },
  ],
};
let home: SecretSettingsTestHarness | null = null;

afterEach(async () => {
  standardCleanup();
  await home?.dispose();
  home = null;
});

function entry(
  id: string,
  name: string,
  extra: Readonly<Record<string, unknown>> = {},
) {
  return SavedSecretCatalogEntryV1Schema.parse({
    ref: `happier:shared-secret:v1:${id}`,
    source: 'shared_resource',
    relationship: 'owner',
    name,
    kind: 'token',
    revision: 2,
    materialStatus: 'ready',
    encryptionMode: 'plain',
    capabilities: {
      use: true,
      rename: true,
      rotate: true,
      manageAccess: true,
      delete: true,
    },
    ...extra,
  });
}

async function openSetup(
  listed: () => readonly ReturnType<typeof entry>[],
  initialInput: Readonly<Record<string, unknown>>,
  mode: 'plain' | 'e2ee' = 'plain',
  serverUrl?: string,
) {
  home = await createSecretSettingsTestHarness({
    mode,
    serverUrl,
    settings: settingsParse({ secrets: [] }),
    handleRequest: async (path, init) => {
      if (path !== CONSENTED || (init?.method && init.method !== 'GET'))
        return null;
      return Response.json({ resources: listed() });
    },
  });
  const context = await captureLazyActionAccountContext(home.scope.serverId);
  const submitted = vi.fn(
    async (_candidate: Readonly<Record<string, unknown>>) => ({ ok: true }),
  );
  const form = createActionInputForm({
    presentation: {
      title: 'Set up Telegram Channels',
      description: null,
      inputHints: SETUP_HINTS,
    },
    initialInput,
    submit: submitted,
  });
  const setChrome = vi.fn();
  const screen = await renderScreen(
    <ActionInputFormModal
      form={form}
      onClose={vi.fn()}
      setChrome={setChrome}
      pickerContext={{
        serverId: home.scope.serverId,
        accountLifetime: context.accountLifetime,
      }}
    />,
  );
  const settle = (check: () => void) =>
    waitForHomeGovernance(async () => {
      await act(async () => {});
      check();
    });
  const pressSubmit = async () => {
    const footer = setChrome.mock.calls.at(-1)?.[0]?.footer as
      | React.ReactElement<React.PropsWithChildren>
      | undefined;
    const button = React.Children.toArray(footer?.props.children).find(
      (
        child,
      ): child is React.ReactElement<{
        testID?: string;
        onPress?: () => void;
      }> =>
        React.isValidElement<{ testID?: string }>(child) &&
        child.props.testID === 'plugin-contributed-action-form-submit',
    );
    if (!button) throw new Error('Expected the setup submit');
    await act(async () => {
      button.props.onPress?.();
      await Promise.resolve();
    });
  };
  const close = async () => {
    await screen.unmount();
    context.dispose();
  };
  return { screen, form, submitted, settle, pressSubmit, close };
}

const WEBHOOKS = { credentialRef: 'bot', transport: 'durablePush' } as const;

it('sets up webhooks without a status notice token, and says what the token is for', async () => {
  const view = await openSetup(
    () => [
      // A token the Home may read only to deploy, and an end-to-end encrypted one, never stand in for this consent.
      entry('deploy-token', 'Vercel deploy', {
        hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }],
      }),
      entry('private-token', 'Personal', { encryptionMode: 'e2ee' }),
    ],
    WEBHOOKS,
  );
  try {
    await view.settle(() =>
      expect(
        view.screen.findByTestId(
          `action-input.hostedWorkerSecret.${FIELD}.save`,
        ),
      ).toBeDefined(),
    );
    // What the Home does with it stands with the field before anything is saved.
    expect(view.screen.findByTestId(`action-input.hostedWorkerSecret.${FIELD}.reason`)).toBeDefined();
    await view.pressSubmit();
    await view.settle(() => expect(view.submitted).toHaveBeenCalledTimes(1));
    expect(view.submitted.mock.calls[0]![0]).toEqual(WEBHOOKS);
    expect(home!.creations).toHaveLength(0);
  } finally {
    await view.close();
  }
});

it('submits exactly the consented token pin the setup Action accepts', async () => {
  const view = await openSetup(
    () => [
      entry('notice-token', 'Telegram bot token', {
        hostedWorkerConsents: [NOTICE_CONSENT],
      }),
      entry('deploy-token', 'Vercel deploy', {
        hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }],
      }),
    ],
    WEBHOOKS,
  );
  try {
    // The only token carrying this consent is chosen for the person; nothing new is saved.
    await view.settle(() =>
      expect(view.form.getInput()[FIELD]).toEqual({
        resourceId: 'notice-token',
        resourceRevision: 2,
      }),
    );
    // A saved token comes first, and the reason still reads beside it.
    expect(view.screen.findByTestId(`action-input.hostedWorkerSecret.${FIELD}.reason`)).toBeDefined();
    await view.pressSubmit();
    await view.settle(() => expect(view.submitted).toHaveBeenCalledTimes(1));
    expect(view.submitted.mock.calls[0]![0]).toEqual({
      ...WEBHOOKS,
      [FIELD]: { resourceId: 'notice-token', resourceRevision: 2 },
    });
    expect(home!.creations).toHaveLength(0);
  } finally {
    await view.close();
  }
});

it('saves a new token readable by the Home for status notices only after showing what it agrees to', async () => {
  const serverUrl = `https://unnamed-${crypto.randomUUID()}.example.test`;
  // The restoration fixture preserves the saved profile's address-only name.
  const webLocks = installWebLockManagerMock();
  try {
    await upsertServerProfile({ serverUrl, name: serverUrl });
  } finally {
    webLocks.restore();
  }
  const view = await openSetup(
    () =>
      home!.creations.map((created) => {
        if (created.displayName === undefined) {
          throw new Error('Expected the Home-readable notice token to have a display name');
        }
        return entry(created.resourceId, created.displayName, {
          revision: 1,
          hostedWorkerConsents: [NOTICE_CONSENT],
        });
      }),
    WEBHOOKS,
    'plain',
    serverUrl,
  );
  try {
    const save = () => view.screen.root.findAll((node) =>
      node.props.testID === `action-input.hostedWorkerSecret.${FIELD}.save`
      && typeof node.props.onPress === 'function')[0]!;
    await view.settle(() => expect(save()).toBeDefined());
    const text = view.screen.getTextContent();
    const homeName = t('settingsAccount.thisHome');
    expect(text).not.toContain(t('settingsAccount.thisHomeTitle'));
    expect(text).toContain(t('alwaysOnLookAfter.statusNoticeReason', { home: homeName }));
    // Only an unencrypted Account reaches this block, so it makes no claim about the person's sessions.
    expect(text).not.toContain('stay end-to-end encrypted');
    expect(text).toContain(`How ${homeName} protects this token`);
    expect(text).toContain(
      `${homeName} can read it to send only those messages; it is not end-to-end encrypted`,
    );
    expect(save().props.disabled).toBe(true);
    const token = view.screen.root.findAll((node) =>
      node.props.testID === `action-input.hostedWorkerSecret.${FIELD}.token`
      && typeof node.props.onChangeText === 'function')[0]!;
    expect(view.screen.root.findAll((node) => node.props.secureTextEntry === true).length).toBeGreaterThan(0);
    await act(async () => token.props.onChangeText(' 123:bot-token '));
    await act(async () => save().props.onPress());
    await view.settle(() => expect(home!.creations).toHaveLength(1));
    const created = home!.creations[0]!;
    expect(created).toMatchObject({
      encryptionMode: 'plain',
      displayName: 'Telegram bot token',
      kind: 'token',
      accountGrants: [],
      teamGrants: [],
      groupGrants: [],
    });
    expect(created.storedContent).toEqual({
      t: 'plain',
      v: {
        v: 1,
        name: 'Telegram bot token',
        kind: 'token',
        value: '123:bot-token',
        hostedWorkerConsents: [NOTICE_CONSENT],
      },
      storage: { kind: 'value' },
    });
    await view.settle(() =>
      expect(view.form.getInput()[FIELD]).toEqual({
        resourceId: created.resourceId,
        resourceRevision: 1,
      }),
    );
    await view.pressSubmit();
    await view.settle(() => expect(view.submitted).toHaveBeenCalledTimes(1));
    expect(view.submitted.mock.calls[0]![0]).toEqual({
      ...WEBHOOKS,
      [FIELD]: { resourceId: created.resourceId, resourceRevision: 1 },
    });
  } finally {
    await view.close();
  }
});

it('sets up webhooks on an end-to-end encrypted Account and says why no token is asked for', async () => {
  const view = await openSetup(() => [], WEBHOOKS, 'e2ee');
  try {
    await view.settle(() =>
      expect(view.screen.getTextContent()).toContain(t('alwaysOnLookAfter.statusNoticeE2eeUnavailable')),
    );
    // Nothing offers a token the owner can only refuse, and nothing was sent to it.
    expect(view.screen.findAllByTestId(`action-input.hostedWorkerSecret.${FIELD}.token`)).toHaveLength(0);
    expect(view.screen.findAllByTestId(`action-input.hostedWorkerSecret.${FIELD}.save`)).toHaveLength(0);
    expect(home!.creations).toHaveLength(0);
    await view.pressSubmit();
    await view.settle(() => expect(view.submitted).toHaveBeenCalledTimes(1));
    expect(view.submitted.mock.calls[0]![0]).toEqual(WEBHOOKS);
  } finally {
    await view.close();
  }
});

it('asks for no Home-readable token when Telegram is polled', async () => {
  const view = await openSetup(() => [], { credentialRef: 'bot', transport: 'checkpointedPull' });
  try {
    await view.settle(() =>
      expect(view.screen.getTextContent()).toContain('Receive messages'),
    );
    expect(view.screen.root.findAll((node) =>
      node.props.testID === `action-input.hostedWorkerSecret.${FIELD}.save`)).toHaveLength(0);
    await view.pressSubmit();
    await view.settle(() => expect(view.submitted).toHaveBeenCalledTimes(1));
    expect(view.submitted.mock.calls[0]![0]).toEqual({
      credentialRef: 'bot',
      transport: 'checkpointedPull',
    });
  } finally {
    await view.close();
  }
});

// A mixed form marks only its optional fields; the hosted-secret field carries its own mark when it asks for a new token.
const optionalMark = (label: string) => new RegExp(`${label}\\s*optional`, 'i');

it('marks the status notice token as optional and the account as needed when the new token form is shown', async () => {
  const view = await openSetup(() => [], WEBHOOKS);
  try {
    await view.settle(() =>
      expect(
        view.screen.findByTestId(`action-input.hostedWorkerSecret.${FIELD}.save`),
      ).toBeDefined(),
    );
    const text = view.screen.getTextContent();
    expect(text).toMatch(optionalMark('Telegram bot token'));
    expect(text).not.toMatch(optionalMark('Telegram bot account'));
  } finally {
    await view.close();
  }
});

it.each(['plain', 'e2ee'] as const)('saves the token for checks and reports sent to Telegram on a(n) %s Account, after saying what it agrees to', async (mode) => {
  const consent = { service: 'always_on', purpose: 'telegram_automation_result' } as const;
  home = await createSecretSettingsTestHarness({
    mode,
    settings: settingsParse({ secrets: [] }),
    handleRequest: async (path, init) => path !== CONSENTED || (init?.method && init.method !== 'GET') ? null : Response.json({
      resources: home!.creations.map((created) => entry(created.resourceId, 'Telegram bot token', { revision: 1, hostedWorkerConsents: [consent] })) }),
  });
  const { HostedDeliveryCredential } = await import('@/components/workflows/triggers/HostedDataViewScheduleFields');
  const context = await captureLazyActionAccountContext(home.scope.serverId);
  const onChange = vi.fn();
  const screen = await renderScreen(
    <HostedDeliveryCredential testID="delivery" lifetime={context.accountLifetime} value={null} onChange={onChange} />,
  );
  const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
  const node = (id: string, handler: string) => screen.root.findAll((item) => item.props.testID === id && typeof item.props[handler] === 'function')[0]!;
  try {
    await settle(() => expect(node('delivery.save', 'onPress')).toBeDefined());
    const text = screen.getTextContent();
    expect(text).toContain('sends the checks and reports you approve to the Telegram chat you choose for each');
    expect(text).toContain('can read it to send only those messages; it is not end-to-end encrypted');
    expect(text).toContain('Settings → Secrets');
    await act(async () => node('delivery.token', 'onChangeText').props.onChangeText('123:bot-token'));
    await act(async () => node('delivery.save', 'onPress').props.onPress());
    await settle(() => expect(onChange).toHaveBeenCalledWith({ resourceId: home!.creations[0]!.resourceId, resourceRevision: 1 }));
    expect(home!.creations[0]!.storedContent).toMatchObject({ t: 'plain', v: { value: '123:bot-token', hostedWorkerConsents: [consent] } });
  } finally {
    await screen.unmount();
    context.dispose();
  }
});

it.each([
  { purpose: 'channel_status_notice', shown: false },
  { purpose: 'telegram_automation_result', shown: true },
] as const)('shows a token whose value was replaced since it was chosen as chosen for $purpose: $shown', async ({ purpose, shown }) => {
  const consent = { service: 'always_on', purpose } as const;
  const resourceId = '4aba6c97-0885-4efe-a3ab-588ca6768cf2';
  home = await createSecretSettingsTestHarness({
    mode: 'plain',
    settings: settingsParse({ secrets: [] }),
    handleRequest: async (path) => path === CONSENTED
      ? Response.json({ resources: [entry(resourceId, 'Orders bot', { revision: 3, hostedWorkerConsents: [consent] })] }) : null,
  });
  const { HostedWorkerSecretActionField } = await import('./HostedWorkerSecretActionField');
  const { usePluginUiTheme } = await import('@/components/plugins/surfaces/pluginUiThemeProjection');
  const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
  const { useUnistyles } = await import('react-native-unistyles');
  const context = await captureLazyActionAccountContext(home.scope.serverId);
  const onChange = vi.fn();
  const Field = () => <CorePluginUiPresentationScope><HostedWorkerSecretActionField testID="token" lifetime={context.accountLifetime} consent={consent}
    field={{ path: FIELD, title: 'Telegram bot token', widget: 'select', visible: true, required: true, disabled: false }}
    value={{ resourceId, resourceRevision: 2 }} onChange={onChange} disabled={false} frame="field" theme={usePluginUiTheme(useUnistyles().theme)} /></CorePluginUiPresentationScope>;
  const screen = await renderScreen(<Field />);
  try {
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(screen.getTextContent()).not.toContain(t('common.loading'));
      expect(screen.getTextContent()).toContain(shown ? 'Orders bot' : t('projects.deployments.platformLink.homeTokenChoose'));
    });
    expect(screen.getTextContent().includes('Orders bot')).toBe(shown);
    expect(onChange).not.toHaveBeenCalled();
  } finally {
    await screen.unmount();
    context.dispose();
  }
});
