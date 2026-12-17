import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AccountEncryptionModeResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { SharedSavedSecretListOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import type { ActionInputHints } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { act, createDeferred, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import {
  createAccountTokenForTests,
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
  type HomeDomainAnswer,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { encodeBase64 } from '@/encryption/base64';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@expo/vector-icons', async () =>
  (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock(),
);
vi.mock('expo-router', async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);
vi.mock('@/modal', async () =>
  (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
);
vi.mock('@react-navigation/native', async () =>
  (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock(),
);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { invalidateAccountEncryptionModeCache } = await import('@/sync/api/account/apiAccountEncryptionMode');
const { createActionInputForm } = await import('@/components/plugins/actions/actionInputForm');
const { ActionInputFormModal } = await import('@/components/plugins/actions/ActionInputFormModal');
const { t } = await import('@/text');

type Mode = 'plain' | 'e2ee';
const MODE_PATH = '/v1/account/encryption';
const CURRENTNESS_PATH = `${MODE_PATH}/currentness`;
const CONSENTED = '/v1/account/saved-secrets/resources?includeHostedWorkerConsents=true';
const FIELD = 'telegramStatusNoticeSecret';
const TEST_ID = `action-input.hostedWorkerSecret.${FIELD}`;
// The one field this file is about; the whole Telegram form is covered beside it.
const HINTS: ActionInputHints = {
  title: 'Set up Telegram Channels',
  submitLabel: 'Verify bot',
  fields: [
    {
      path: FIELD,
      title: 'Telegram bot token',
      widget: 'select',
      inputType: { hostType: 'hostedWorkerSecret', consent: { service: 'always_on', purpose: 'channel_status_notice' } },
      required: true,
    },
  ],
};

beforeEach(async () => {
  await homes.reset();
  invalidateAccountEncryptionModeCache();
});

afterEach(async () => {
  standardCleanup();
  invalidateAccountEncryptionModeCache();
  await homes.reset();
});

/** A saved Home whose Account reports `mode` on both mode routes, with exactly the key material that mode has. */
async function addAccount(name: string, mode: Mode, options: Readonly<{ active: boolean }>) {
  const accountId = `${name}-account`;
  const token = createAccountTokenForTests(accountId, { currentAccount: true });
  const credentials: AuthCredentials = mode === 'e2ee'
    ? { token, secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') }
    : { token };
  const serverId = await homes.addHome({
    name, serverUrl: `https://${name}.test`, accountId, credentials, currentAccount: true,
    accountEncryptionMode: mode, active: options.active,
  });
  answerMode(serverId, credentials, mode);
  homes.answer(serverId, `GET ${CONSENTED}`, { body: SharedSavedSecretListOutputV1Schema.parse({ resources: [] }) });
  return { serverId, credentials };
}

/** The Home answers its persisted mode the same way on the identity route and on the older mode route. */
function answerMode(serverId: string, credentials: AuthCredentials, mode: Mode, boundary: Omit<HomeDomainAnswer, 'body' | 'select'> = {}) {
  homes.answer(serverId, MODE_PATH, { ...boundary, body: AccountEncryptionModeResponseSchema.parse({ mode, updatedAt: 1 }) });
  homes.answer(serverId, CURRENTNESS_PATH, { ...boundary, body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
}

const modeReads = (serverId: string) => [...homes.requestsFor(MODE_PATH), ...homes.requestsFor(CURRENTNESS_PATH)]
  .filter((request) => request.serverId === serverId).length;

/** The form as a plugin surface bound to `formServerId` opens it, while the app is signed in to `focused`. */
async function openForm(formServerId: string, focused: AuthCredentials, hints: ActionInputHints = HINTS) {
  const context = await captureLazyActionAccountContext(formServerId);
  const screen = await renderScreen(
    <InjectedAuthProvider credentials={focused}>
      <ActionInputFormModal
        form={createActionInputForm({
          presentation: { title: 'Set up Telegram Channels', description: null, inputHints: hints },
          initialInput: {},
          submit: async () => ({ ok: true }),
        })}
        onClose={vi.fn()}
        setChrome={vi.fn()}
        pickerContext={{ serverId: formServerId, accountLifetime: context.accountLifetime }}
      />
    </InjectedAuthProvider>,
  );
  const tokenInputs = () => screen.root.findAll((node) =>
    node.props.testID === `${TEST_ID}.token` && typeof node.props.onChangeText === 'function');
  return {
    screen,
    tokenInputs,
    refused: () => screen.getTextContent().includes(t('alwaysOnLookAfter.statusNoticeE2eeUnavailable')),
    settle: (check: () => void) => waitForHomeGovernance(async () => {
      await act(async () => {});
      check();
    }),
    close: async () => {
      await screen.unmount();
      context.dispose();
    },
  };
}

it.each([
  { form: 'plain', focused: 'e2ee' },
  { form: 'e2ee', focused: 'plain' },
] as const)('decides by the Account the token is saved to: $form form Account, $focused focused Account', async ({ form, focused }) => {
  const formAccount = await addAccount('form', form, { active: false });
  const focusedAccount = await addAccount('focused', focused, { active: true });
  const view = await openForm(formAccount.serverId, focusedAccount.credentials);
  try {
    await view.settle(() => {
      expect(view.refused()).toBe(form === 'e2ee');
      expect(view.tokenInputs().length > 0).toBe(form === 'plain');
    });
    // Once every read has settled the answer is still the form Account's.
    await flushHookEffects();
    expect(view.refused()).toBe(form === 'e2ee');
    expect(view.tokenInputs().length > 0).toBe(form === 'plain');
  } finally {
    await view.close();
  }
});

it('offers an already-consented hosted token without reading the Account mode', async () => {
  const account = await addAccount('form', 'e2ee', { active: true });
  const consent = { service: 'always_on', purpose: 'telegram_automation_result' } as const;
  const name = 'Automation result bot';
  homes.answer(account.serverId, `GET ${CONSENTED}`, { body: SharedSavedSecretListOutputV1Schema.parse({
    resources: [{
      ref: 'happier:shared-secret:v1:result-bot', source: 'shared_resource', relationship: 'owner',
      name, kind: 'token', revision: 2, materialStatus: 'ready', encryptionMode: 'plain',
      capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
      hostedWorkerConsents: [consent],
    }],
  }) });
  const readsBefore = modeReads(account.serverId);
  const view = await openForm(account.serverId, account.credentials, {
    ...HINTS,
    fields: [{
      ...HINTS.fields[0]!,
      inputType: { hostType: 'hostedWorkerSecret', consent },
    }],
  });
  try {
    await view.settle(() => expect(view.screen.getTextContent()).toContain(name));
    await flushHookEffects();
    expect(modeReads(account.serverId) - readsBefore).toBe(0);
    expect(view.refused()).toBe(false);
  } finally {
    await view.close();
  }
});

it('offers the token once the plaintext mode arrives, and keeps what was typed while a reconnect reads the mode again', async () => {
  const account = await addAccount('form', 'plain', { active: true });
  const first = createDeferred<void>();
  const again = createDeferred<void>();
  answerMode(account.serverId, account.credentials, 'plain', { respondAfter: first.promise });
  const view = await openForm(account.serverId, account.credentials);
  try {
    await view.settle(() => {
      expect(modeReads(account.serverId)).toBeGreaterThan(0);
      expect(homes.requestsFor(CONSENTED).length).toBeGreaterThan(0);
    });
    await flushHookEffects();
    // Nothing to type into, and nothing refused, until the Account has answered.
    expect(view.tokenInputs()).toHaveLength(0);
    expect(view.refused()).toBe(false);
    expect(view.screen.getTextContent()).toContain(t('common.loading'));

    await act(async () => first.resolve());
    await view.settle(() => expect(view.tokenInputs().length).toBeGreaterThan(0));
    await act(async () => view.tokenInputs()[0]!.props.onChangeText('123:typed'));

    answerMode(account.serverId, account.credentials, 'plain', { respondAfter: again.promise });
    const reads = modeReads(account.serverId);
    await act(async () => invalidateAccountEncryptionModeCache({ serverId: account.serverId, reason: 'transport-withdrawal' }));
    await view.settle(() => expect(modeReads(account.serverId)).toBeGreaterThan(reads));
    expect(view.tokenInputs()[0]?.props.value).toBe('123:typed');
    expect(view.refused()).toBe(false);
  } finally {
    first.resolve();
    again.resolve();
    await view.close();
  }
});

it('stops waiting when the mode cannot be read, and still refuses once it arrives encrypted', async () => {
  const account = await addAccount('form', 'e2ee', { active: true });
  answerMode(account.serverId, account.credentials, 'e2ee', { status: 503 });
  const view = await openForm(account.serverId, account.credentials);
  try {
    await view.settle(() => expect(view.tokenInputs().length).toBeGreaterThan(0));
    answerMode(account.serverId, account.credentials, 'e2ee');
    await view.settle(() => {
      expect(view.refused()).toBe(true);
      expect(view.tokenInputs()).toHaveLength(0);
    });
  } finally {
    await view.close();
  }
});
