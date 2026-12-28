import * as React from 'react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { FailureAgentActionsReadResult } from '@/hooks/inbox/accountNoticeInvestigation';
import type { HealthNoticeInvestigationOutcome } from './healthNoticeInvestigation';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { AgentActionButton } from '@happier-dev/plugin-ui/components';

const router = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock({ translate: (key) => key });
});
vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock({ router }).module;
});

afterEach(() => {
  standardCleanup();
  router.push.mockReset();
});

const { InboxNoticeDetail } = await import('./InboxItemDetail');

it('offers Sign out and It was me on a sign-in notice', async () => {
  const signOut = vi.fn(async () => {});
  const onDismiss = vi.fn(async () => {});
  const screen = await renderScreen(<InboxNoticeDetail title="New sign-in" body="Work browser" source={null}
    createdAt={Date.now()} serverId="home-a" onDismiss={onDismiss}
    accountSignIn={{ signOut }} />);
  const buttons = screen.findAllByType(RoundButton);
  const revoke = buttons.find(button => button.props.testID === 'inbox.notice.sign-out');
  const dismiss = buttons.find(button => button.props.testID === 'inbox.notice.dismiss');
  // One decision leads: signing the stranger out is the primary; "It was me" answers it quietly.
  expect(revoke?.props.display ?? 'default').toBe('default');
  expect(dismiss?.props.display).toBe('secondary');
  expect(dismiss?.props.title).toBe('settingsAccount.deviceSignIns.itWasMe');
  await act(async () => { await revoke?.props.onPress(); });
  expect(signOut).toHaveBeenCalledOnce();
  await act(async () => { await dismiss?.props.onPress(); });
  expect(onDismiss).toHaveBeenCalledOnce();
});

function render(answer: HealthNoticeInvestigationOutcome | ((call: number, options: unknown, delivery: unknown) => HealthNoticeInvestigationOutcome)) {
  let call = 0;
  return renderScreen(
    <InboxNoticeDetail
      title="checkout-api is failing its health check"
      body="Docker’s health check has failed since 11:02."
      source="Service health"
      createdAt={Date.now() - 60_000}
      serverId="home-a"
      onDismiss={async () => {}}
      subject={{ kind: 'service', machineId: 'machine-1', service: 'checkout-api', open: true, investigable: true }}
      investigation={{
        readAgentActions: async () => [{ actionId: 'investigate', label: 'Investigate', launchMode: 'start', startable: true }],
        launch: async (intent, options) => typeof answer === 'function' ? answer(call++, options, intent.delivery) : answer,
      }}
    />,
  );
}

describe('Inbox notice detail: the way to the cause (COR5B #162 "1 of 1 servers down")', () => {
  const environment = { serverId: 'home-a', projectSourceId: 'source-1', environmentId: 'env-1' };
  const header = (page: Record<string, unknown>) => ({ kind: 'account_notice.v1', source: { kind: 'host', topic: 'service_health' },
    page: { kind: 'host', ...page } }) as unknown as Parameters<typeof resolveInboxNoticeSubjectRoute>[0];
  let resolveInboxNoticeSubjectRoute: typeof import('../inboxItemFocus')['resolveInboxNoticeSubjectRoute'];

  it('resolves a health notice to its Environment or its service on the Machine, never to a raw id line', async () => {
    ({ resolveInboxNoticeSubjectRoute } = await import('../inboxItemFocus'));
    expect(resolveInboxNoticeSubjectRoute(header({ page: 'environment', environment }))).toContain('env-1');
    const service = { kind: 'adopted', machineId: 'machine-1', serviceId: 'svc-1' };
    const href = resolveInboxNoticeSubjectRoute(header({ page: 'machine_service', machine: { serverId: 'home-a', machineId: 'machine-1' }, service }));
    expect(href).toContain('machine-1');
    expect(href).toContain('svc-1');
    expect(resolveInboxNoticeSubjectRoute(undefined)).toBeNull();
  });

  it('opens the Environment from the notice and offers its recovery choices through the notice owner', async () => {
    const entry = { artifact: { id: 'notice-1' } } as never;
    const runRecoveryChoice = vi.fn(async () => ({ ok: true as const, result: null }));
    const screen = await renderScreen(
      <InboxNoticeDetail
        title="1 of 1 servers down" body={null} source="Service health" createdAt={Date.now() - 60_000} serverId="home-a"
        onDismiss={async () => {}}
        subject={{ kind: 'environment', environment, open: true, investigable: false }}
        subjectRoute="/deployments/source-1?deploymentEnvironment=env-1"
        recovery={{ entry, binding: {
          readRecoveryChoices: () => [{ label: 'Restart', actionId: 'deployments.restart' }] as never,
          runRecoveryChoice,
        } }}
      />,
    );
    await screen.pressByTestIdAsync('inbox.notice.health.environment');
    expect(router.push).toHaveBeenCalledWith('/deployments/source-1?deploymentEnvironment=env-1');
    expect(screen.findByTestId('inbox.notice.recovery')).not.toBeNull();
    expect(screen.getTextContent()).toContain('Restart');
  });
});

describe('Inbox notice detail', () => {
  it('names where it is failing only while the notice is open (BL2-HEALTH #177 recovered notice)', async () => {
    const draw = (open: boolean) => renderScreen(
      <InboxNoticeDetail title="web: http recovered" body={null} source="Service health" createdAt={Date.now() - 60_000}
        serverId="home-a" onDismiss={async () => {}}
        subject={{ kind: 'service', machineId: 'machine-1', service: null, open, investigable: false }} />,
    );
    const recovered = await draw(false);
    expect(recovered.findByTestId('inbox.notice.health.service')).not.toBeNull();
    expect(recovered.getTextContent()).not.toContain('inbox.work.healthNotice.where');
  });

  it('heads an open service notice with where it is failing', async () => {
    const screen = await renderScreen(
      <InboxNoticeDetail title="web: http needs attention" body={null} source="Service health" createdAt={Date.now() - 60_000}
        serverId="home-a" onDismiss={async () => {}}
        subject={{ kind: 'service', machineId: 'machine-1', service: null, open: true, investigable: false }} />,
    );
    expect(screen.getTextContent()).toContain('inbox.work.healthNotice.where');
  });

  it('holds Investigate pending, shows catalog refusals and retries before starting a configured action', async () => {
    let finishRead: (answer: FailureAgentActionsReadResult) => void = () => {};
    const readAgentActions = vi.fn(() => new Promise<FailureAgentActionsReadResult>(resolve => { finishRead = resolve; }));
    const launch = vi.fn(async () => ({ kind: 'started' as const }));
    const line = 'investigation.agentActions.unavailable';
    const screen = await renderScreen(
      <InboxNoticeDetail title="Service health check failed" body={null} source={null} createdAt={Date.now()}
        serverId="home-a" onDismiss={async () => {}}
        subject={{ kind: 'service', machineId: 'machine-1', service: 'api', open: true, investigable: true }}
        investigation={{ readAgentActions, launch }} />,
    );
    expect(screen.findAllByType(AgentActionButton)[0]?.props.pending).toBe(true);
    await act(async () => { finishRead({ kind: 'unavailable', code: 'plugin_surface_client_action_unavailable' }); });
    expect(screen.findAllByType(AgentActionButton)).toHaveLength(0);
    await screen.pressByTestIdAsync(`${line}-details-toggle`);
    expect(screen.getTextContent()).toContain('plugin_surface_client_action_unavailable');
    await screen.pressByTestIdAsync(`${line}-action`);
    await act(async () => { finishRead([]); });
    expect(screen.findAllByType(AgentActionButton)).toHaveLength(0);
    expect(screen.getTextContent()).toContain('inbox.work.healthNotice.agentActionsNotConfigured');
    expect(launch).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync(`${line}-action`);
    await act(async () => { finishRead([{ actionId: 'read-health', label: 'Read health', launchMode: 'start', startable: true }]); });
    const [configured] = screen.findAllByType(AgentActionButton);
    expect(configured?.props.title).toBe('Read health');
    expect(configured?.props.pending).toBe(false);
    await act(async () => { configured?.props.onLaunch('start'); });
    expect(launch).toHaveBeenCalledOnce();
  });

  it('shows the typed refusal when the Session exists but its input was rejected', async () => {
    const screen = await render({ kind: 'unavailable', code: 'session_input_target_unavailable' });
    await act(async () => { await screen.findAllByType(AgentActionButton)[0]!.props.onLaunch('start'); });
    expect(screen.findByTestId('inbox.notice.investigate.unavailable')).not.toBeNull();
    expect(screen.getTextContent()).toContain('session.pendingMessages.admissionRejected.targetUnavailable');
    expect(screen.findByTestId('inbox.notice.investigate.unavailable.details')).toBeNull();
  });

  it('offers the configured action launch and edit modes and keeps Dismiss secondary', async () => {
    const screen = await render({ kind: 'started' });
    const button = (testID: string) => screen.findAllByType(RoundButton).find((node) => node.props.testID === testID);
    expect(screen.findAllByType(AgentActionButton)[0]?.props.launchMode).toBe('start');
    expect(button('inbox.notice.dismiss')?.props.display).toBe('secondary');
  });

  it('reviews an approval from Investigate in place over the waiting notice', async () => {
    const { Modal } = await import('@/modal');
    const show = vi.spyOn(Modal, 'show').mockReturnValue('investigate-approval-review');
    const hide = vi.spyOn(Modal, 'hide').mockImplementation(() => {});
    onTestFinished(() => {
      show.mockRestore();
      hide.mockRestore();
    });
    const screen = await render({ kind: 'approval', artifactId: 'artifact-7' });
    await act(async () => { await screen.findAllByType(AgentActionButton)[0]!.props.onLaunch('start'); });
    expect(show).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync('inbox.notice.investigate.approval.open');
    expect(show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      chrome: expect.objectContaining({ testID: 'approvals.in-place.modal' }),
      props: expect.objectContaining({ artifactId: 'artifact-7', serverId: 'home-a' }),
    }));
    expect(router.push).not.toHaveBeenCalled();
    expect(screen.findByTestId('inbox.notice.investigate.approval')).not.toBeNull();
  });
  it('opens the seeded composer when placement is unresolved without a caller opt-in', async () => {
    const folder = (machineId: string, rootPath: string) => ({ serverId: 'home-a', workspaceId: `ws-${machineId}`, machineId, rootPath });
    const choice = { kind: 'placement_choice_required', reason: 'ambiguous_workspace', candidates: [
      { machine: { serverId: 'home-a', machineId: 'machine-1' }, workspace: folder('machine-1', '/srv/checkout'), reachable: true },
      { machine: { serverId: 'home-a', machineId: 'machine-2' }, workspace: folder('machine-2', '/srv/checkout-b'), reachable: true },
      { machine: { serverId: 'home-a', machineId: 'machine-3' }, reachable: false },
    ], agents: [{ targetKey: 'agent:happier.agent.claude/claude', label: 'Claude Code' }, { targetKey: 'agent:happier.agent.codex/codex', label: 'Codex' }] } as const;
    const deliveries: unknown[] = [];
    const screen = await render((call, _options, delivery) => {
      deliveries.push(delivery);
      return call === 0 ? choice : { kind: 'started' };
    });
    await act(async () => { await screen.findAllByType(AgentActionButton)[0]!.props.onLaunch('start'); });
    expect(deliveries).toEqual(['send', 'compose']);
    expect(screen.findByTestId('inbox.notice.investigate.placement')).toBeNull();
  });
});
