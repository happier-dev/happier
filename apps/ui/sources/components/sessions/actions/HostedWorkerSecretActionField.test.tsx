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
// The Telegram Channels setup form: the transport, the private chat and the Home-readable status notice token.
const SETUP_HINTS: ActionInputHints = {
  title: 'Set up Telegram Channels',
  submitLabel: 'Verify bot',
  fields: [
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
      path: 'directChatId',
      title: 'Private Telegram chat ID',
      widget: 'text',
      visibleWhen: DURABLE_PUSH,
      requiredWhen: DURABLE_PUSH,
    },
    {
      path: FIELD,
      title: 'Telegram bot token',
      placeholder: 'Paste the token from @BotFather',
      widget: 'select',
      inputType: { hostType: 'hostedWorkerSecret', consent: NOTICE_CONSENT },
      visibleWhen: DURABLE_PUSH,
      requiredWhen: DURABLE_PUSH,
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

const WEBHOOKS = { transport: 'durablePush', directChatId: '4242' } as const;

it('refuses webhook setup until the person gives the Home its status notice token, and says why', async () => {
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
    // Why the Home needs it stands with the field before anything is saved.
    expect(view.screen.findByTestId(`action-input.hostedWorkerSecret.${FIELD}.reason`)).toBeDefined();
    await view.pressSubmit();
    expect(view.submitted).not.toHaveBeenCalled();
    await view.settle(() => expect(view.screen.getTextContent()).toContain(t('pluginRuntime.requiredFieldMissing')));
    expect(view.form.getInput()).not.toHaveProperty(FIELD);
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
      home!.creations.map((created) =>
        entry(created.resourceId, created.displayName, {
          revision: 1,
          hostedWorkerConsents: [NOTICE_CONSENT],
        }),
      ),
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

it('says before a token is typed that webhooks are unavailable on an end-to-end encrypted Account, and keeps polling open', async () => {
  const view = await openSetup(() => [], WEBHOOKS, 'e2ee');
  try {
    await view.settle(() =>
      expect(view.screen.getTextContent()).toContain(t('alwaysOnLookAfter.statusNoticeE2eeUnavailable')),
    );
    // Nothing offers a token the owner can only refuse, and nothing was sent to it.
    expect(view.screen.findAllByTestId(`action-input.hostedWorkerSecret.${FIELD}.token`)).toHaveLength(0);
    expect(view.screen.findAllByTestId(`action-input.hostedWorkerSecret.${FIELD}.save`)).toHaveLength(0);
    expect(home!.creations).toHaveLength(0);
    // The way out stays in the form: choosing polling clears the requirement.
    await act(async () => { view.form.replaceInput({ transport: 'checkpointedPull' }); });
    await view.pressSubmit();
    await view.settle(() => expect(view.submitted).toHaveBeenCalledTimes(1));
  } finally {
    await view.close();
  }
});

it('asks for no Home-readable token when Telegram is polled', async () => {
  const view = await openSetup(() => [], { transport: 'checkpointedPull' });
  try {
    await view.settle(() =>
      expect(view.screen.getTextContent()).toContain('Receive messages'),
    );
    expect(view.screen.root.findAll((node) =>
      node.props.testID === `action-input.hostedWorkerSecret.${FIELD}.save`)).toHaveLength(0);
    await view.pressSubmit();
    await view.settle(() => expect(view.submitted).toHaveBeenCalledTimes(1));
    expect(view.submitted.mock.calls[0]![0]).toEqual({
      transport: 'checkpointedPull',
    });
  } finally {
    await view.close();
  }
});

// A mixed form marks only its optional fields, so a required hosted-secret field must carry its requiredness
// when it asks for a new token.
const optionalMark = (label: string) => new RegExp(`${label}\\s*optional`, 'i');

it('does not mark the required status notice token or chat as optional when the new token form is shown', async () => {
  const view = await openSetup(() => [], WEBHOOKS);
  try {
    await view.settle(() =>
      expect(
        view.screen.findByTestId(`action-input.hostedWorkerSecret.${FIELD}.save`),
      ).toBeDefined(),
    );
    const text = view.screen.getTextContent();
    // Control: the form does mark its genuinely optional field.
    expect(text).toMatch(optionalMark('Receive messages'));
    expect(text).not.toMatch(optionalMark('Telegram bot token'));
    expect(text).not.toMatch(optionalMark('Private Telegram chat ID'));
  } finally {
    await view.close();
  }
});
