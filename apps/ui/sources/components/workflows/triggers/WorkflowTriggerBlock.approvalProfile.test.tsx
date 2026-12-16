import * as React from 'react';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { afterEach, expect, it, vi } from 'vitest';

import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { t } from '@/text';

import type { WorkflowTriggerBlock as WorkflowTriggerBlockType } from './WorkflowTriggerBlock';

// Only the presentation SDKs and the socket are boundaries; the Account's profiles come from its stored Artifacts.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('socket.io-client', async original =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { WorkflowTriggerBlock } = await import('./WorkflowTriggerBlock');
const { TriggerPopover } = await import('./TriggerPopover');

type BlockProps = React.ComponentProps<typeof WorkflowTriggerBlockType>;
type Account = Awaited<ReturnType<typeof createSecretSettingsTestHarness>>;
const PROFILE = 't-approval-profile';
const CAREFUL = { id: 'artifact-careful', name: 'Careful' } as const;
const RUNS_ASK = t('workflows.triggers.guided.profile.applies.runsAsk');

let account: Account | undefined;
afterEach(async () => { standardCleanup(); await account?.dispose(); account = undefined; });

function storeCarefulProfile(home: Account) {
  const header = { kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, name: CAREFUL.name, title: CAREFUL.name };
  home.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({ id: CAREFUL.id, isDecrypted: true, title: CAREFUL.name,
    header, rawHeader: header, body: JSON.stringify({ kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile: { name: CAREFUL.name } }),
    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, home.scope.accountId));
}

function block(home: Account, when: BlockProps['when'], onChangeWhen?: BlockProps['onChangeWhen']) {
  return (
    <WorkflowTriggerBlock
      testID="t"
      title="Trigger"
      when={when}
      enabled
      incomplete={false}
      startOptions={[]}
      onSelectStart={vi.fn()}
      onChangeWhen={onChangeWhen}
      onRemove={vi.fn()}
      machineId={null}
      serverId={home.scope.serverId}
      accountLifetime={{ scope: home.scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) }}
    />
  );
}

// Owner 12-14: a pull request comes from outside, so its trigger says runs ask first and lets the person choose otherwise.
it.each(['prComment', 'ciFailed'] as const)('says what a %s trigger asks for and saves the profile chosen there', async (kind) => {
  account = await createSecretSettingsTestHarness({ mode: 'plain' });
  storeCarefulProfile(account);
  const when = { kind, pullRequest: { repository: 'owner/repo', number: 42 } } as const;
  const onChangeWhen = vi.fn();
  const screen = await renderScreen(block(account, when, onChangeWhen));
  expect(screen.getTextContent()).toContain(RUNS_ASK);
  const choose = async (id: string, saved: string | null) => {
    await screen.pressByTestIdAsync(PROFILE);
    // The list offers the Account's own profile only once its catalog is loaded; a choice before that is ignored.
    await vi.waitFor(() => expect(screen.findByTestId(`${PROFILE}:${CAREFUL.id}`)).not.toBeNull(), { timeout: 10_000 });
    await screen.pressByTestIdAsync(`${PROFILE}:${id}`);
    // The menu closes first and hands over the choice on a later frame.
    await vi.waitFor(() => expect(onChangeWhen).toHaveBeenLastCalledWith({ ...when, defaultApprovalProfileId: saved }), { timeout: 10_000 });
  };
  await choose(CAREFUL.id, CAREFUL.id);
  // Account settings is a choice of its own, kept as null so it wins over the default for outside starts.
  await choose('account_settings', null);
});

// A save that leaves the profile out keeps the stored one, so a kind switch must go on showing it.
it('still shows the stored profile after a saved pull request trigger is switched to another kind', async () => {
  account = await createSecretSettingsTestHarness({ mode: 'plain' });
  storeCarefulProfile(account);
  const screen = await renderScreen(<TriggerPopover testID="p" anchorRef={React.createRef()} onRequestClose={vi.fn()}
    whenKinds={['prComment', 'ciFailed']} sessionId="session-1" serverId={account.scope.serverId} showThen={false} workflowOptions={[]}
    accountLifetime={{ scope: account.scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) }} onSubmit={vi.fn()}
    initial={{ enabled: true, then: { kind: 'sendPrompt', prompt: 'Answer it' }, when: { kind: 'prComment',
      pullRequest: { repository: 'owner/repo', number: 42 }, defaultApprovalProfileId: CAREFUL.id } }} />);
  await screen.pressByTestIdAsync('p-when:ciFailed');
  await vi.waitFor(() => expect(screen.getTextContent()).toContain(
    t('workflows.triggers.guided.profile.applies.runsFollowProfile', { profile: CAREFUL.name })), { timeout: 10_000 });
  expect(screen.getTextContent()).not.toContain(RUNS_ASK);
});

it('keeps the profile off a schedule, which its owner starts', async () => {
  account = await createSecretSettingsTestHarness({ mode: 'plain' });
  const screen = await renderScreen(block(account, { kind: 'schedule',
    schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } }, vi.fn()));
  expect(screen.findByTestId(PROFILE)).toBeNull();
  expect(screen.getTextContent()).not.toContain(RUNS_ASK);
});
