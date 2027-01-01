import * as React from 'react';
import { describe, expect, it } from 'vitest';

import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { ExternalSessionRuntimePresentation } from '@/components/sessions/presentation/externalSessionRuntimePresentation';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { t } from '@/text';

import { resolveSessionViewHeaderProps } from './resolveSessionViewHeaderProps';
import { SessionHeaderExternalAgentStatus } from './SessionHeaderExternalAgentStatus';
import { SessionPaneHeader } from './SessionPaneHeader';

/** The external-Agent status the header's actions row renders, by its host testIDs. */
async function headerTestIds(
  props: ReturnType<typeof resolveSessionViewHeaderProps>,
): Promise<string[]> {
  const pills = React.Children.toArray(
    (props.rightElement as React.ReactElement<{ children?: React.ReactNode }>)
      .props.children,
  ).filter((child) => React.isValidElement(child) && child.type === SessionHeaderExternalAgentStatus);
  const screen = await renderScreen(<>{pills}</>);
  return screen
    .findAll((node) => typeof node.type === 'string' && typeof node.props.testID === 'string')
    .map((node) => node.props.testID as string);
}

function runtime(
  externalAgent: ExternalSessionRuntimePresentation['externalAgent'],
): ExternalSessionRuntimePresentation {
  return {
    controlConnectivity: 'connected',
    detachedActivity: 'unknown',
    externalAgent,
  };
}

function input(externalSessionRuntime: ExternalSessionRuntimePresentation | null = null) {
  const session = createSessionFixture({
    id: 'external-status',
    metadata: { path: '/tmp/project', host: 'test-host' },
  });
  return {
    isDataReady: true,
    session,
    sessionId: session.id,
    sessionInfoHref: `/session/${session.id}/info`,
    sessionRunsHref: `/session/${session.id}/runs`,
    sessionAutomationsHref: `/session/${session.id}/automations`,
    paneScopeId: 'pane-1',
    sessionExecutionRunsSupported: false,
    showAutomations: false,
    shouldShowSubagentsButton: false,
    subagentActiveCount: 0,
    workSummary: {
      outstanding: 0,
      needsYou: 0,
      stalled: 0,
      sessions: 0,
      runs: 0,
    },
    navigateWithBlurOnWeb: (action: () => void) => action(),
    handleHeaderExtraItemSelect: () => false,
    router: { push: () => {}, navigate: () => {} },
    actionIconColor: '#000',
    headerTintColor: '#000',
    statusErrorColor: '#f00',
    externalSessionRuntime,
  } as const;
}

describe('resolveSessionViewHeaderProps external Agent status', () => {
  it('marks a plain Home Session in the header', () => {
    const base = input();
    const session = { ...base.session, runtimePlacement: { kind: 'home' as const }, encryptionMode: 'plain' as const };
    expect(resolveSessionViewHeaderProps({ ...base, session }).subtitleState).toBe(t('settingsAccount.notEndToEndEncrypted'));
    expect(resolveSessionViewHeaderProps({ ...base, session: { ...session, encryptionMode: 'e2ee' } }).subtitleState ?? '')
      .not.toContain(t('settingsAccount.notEndToEndEncrypted'));
  });
  it('tells an encrypted Account that its Home can read a plain Session', () => {
    const base = input();
    const plainText = t('settingsAccount.notEndToEndEncrypted');
    const plain = { ...base, session: { ...base.session, encryptionMode: 'plain' as const } };
    const told = resolveSessionViewHeaderProps({ ...plain, accountEncrypted: true });
    expect(told.subtitleState).toBe(plainText);
    expect(told.subtitle).toBe(resolveSessionViewHeaderProps(plain).subtitle);
    // An Account without encryption expects this of all its Sessions; an encrypted Session has nothing to tell.
    expect(resolveSessionViewHeaderProps({ ...plain, accountEncrypted: false }).subtitleState).toBeUndefined();
    expect(resolveSessionViewHeaderProps({
      ...base, session: { ...base.session, encryptionMode: 'e2ee' }, accountEncrypted: true,
    }).subtitleState).toBeUndefined();
  });
  it('keeps Cloud navigation visible offline and distinguishes an accepted turn from a created thread', async () => {
    const offline = { ...input(runtime({
      state: 'unknown', labelKey: 'status.externalStatusUnknown', tone: 'muted',
      indicator: 'none', nextExpiryAtMs: null,
    })), externalSessionRuntime: { ...runtime({
      state: 'unknown', labelKey: 'status.externalStatusUnknown', tone: 'muted',
      indicator: 'none', nextExpiryAtMs: null,
    }), controlConnectivity: 'offline' as const } };
    const session = createSessionFixture({
      id: 'codex-cloud',
      serverId: 'home',
      metadata: {
        path: '/private/controller',
        host: 'MacBook Pro',
        runtimeDescriptorV1: {
          v: 1, agentId: 'codex', agent: {
            backendMode: 'appServer', appServerTransport: 'cloud',
            providerSessionId: 'f4955236-ac12-4410-9b67-fb8411b246db',
          },
        },
      },
    });
    const created = resolveSessionViewHeaderProps({ ...offline, session });
    expect(created.subtitle).toBe('Codex Cloud · MacBook Pro');
    expect(created.subtitleState).toBe('Live updates paused · Check Codex for status');
    const actions = (created.rightElement as React.ReactElement<{ children: React.ReactNode }>).props.children;
    const vendorActions = React.Children.toArray(actions).filter(child => React.isValidElement<{ testID?: string }>(child)
      && child.props.testID?.startsWith('session-header-agent-cloud-'));
    const screen = await renderScreen(<>{vendorActions}</>);
    try {
      expect(screen.findByTestId('session-header-agent-cloud-open')?.props.accessibilityLabel).toBe('Open in Codex');
      expect(screen.findByTestId('session-header-agent-cloud-copy-id')).not.toBeNull();
      expect(screen.findByTestId('session-header-agent-cloud-copy-resume')).not.toBeNull();
    } finally { await screen.unmount(); }
    const accepted = resolveSessionViewHeaderProps({ ...offline, session: {
      ...session, latestTurnId: 'accepted-turn', latestTurnStatus: 'in_progress',
    } });
    expect(accepted.subtitleState).toBe('Still running in Codex Cloud · Live updates paused');
    // The Home can read this one: that alone stays whole, and the run state may be cut with the place.
    const plain = resolveSessionViewHeaderProps({ ...offline, session: {
      ...session, runtimePlacement: { kind: 'home' as const }, encryptionMode: 'plain' as const,
    } });
    expect(plain.subtitleState).toBe(t('settingsAccount.notEndToEndEncrypted'));
    expect(plain.subtitle).toBe('Codex Cloud · MacBook Pro');
  });

  it('removes the Cursor Cloud pause after the Home receives another answer', async () => {
    const base = input({
      ...runtime({ state: 'unknown', labelKey: 'status.externalStatusUnknown', tone: 'muted', indicator: 'none', nextExpiryAtMs: null }),
      controlConnectivity: 'offline',
    });
    const metadata = {
      path: '/managed',
      host: 'Home',
      runtimeDescriptorV1: {
        v: 1 as const, agentId: 'cursor' as const,
        agent: { source: 'cloud' as const, providerSessionId: 'bc-00000000-0000-0000-0000-000000000001' },
      },
    };
    const session = createSessionFixture({
      id: 'cursor-home',
      runtimePlacement: { kind: 'home' },
      encryptionMode: 'plain',
      active: true,
      activeAt: Date.now(),
      presence: 'online',
      thinking: true,
      thinkingAt: Date.now(),
      latestTurnId: 'first',
      latestTurnStatus: 'in_progress',
      metadata: {
        ...metadata,
        sessionTurnProgressV1: { turnId: 'first', phase: 'retrying', reason: 'server_error' },
      },
    });
    function header(current: typeof session) {
      const { title, subtitle, subtitleState } = resolveSessionViewHeaderProps({ ...base, session: current });
      return <SessionPaneHeader title={title} subtitle={subtitle} subtitleState={subtitleState} />;
    }
    const screen = await renderScreen(header(session));
    try {
      expect.soft(screen.getTextContent()).toContain('Live updates paused');
      await screen.update(header({
        ...session, active: false, presence: 0, thinking: false, latestTurnId: 'second', latestTurnStatus: 'completed', metadata,
      }));
      expect(screen.getTextContent()).toContain('Cursor Cloud');
      expect(screen.getTextContent()).not.toContain('Live updates paused');
    } finally { await screen.unmount(); }
  });

  it('shows an observed external Agent state and says nothing when there is no current evidence', async () => {
    const working = resolveSessionViewHeaderProps(
      input(
        runtime({
          state: 'working',
          labelKey: 'status.workingExternally',
          tone: 'live',
          indicator: 'working',
          nextExpiryAtMs: null,
        }),
      ),
    );
    expect(await headerTestIds(working)).toContain(
      'session-header-external-agent-status-working',
    );

    const unknown = resolveSessionViewHeaderProps(
      input(
        runtime({
          state: 'unknown',
          labelKey: 'status.externalStatusUnknown',
          tone: 'muted',
          indicator: 'none',
          nextExpiryAtMs: null,
        }),
      ),
    );
    expect(
      (await headerTestIds(unknown)).some((id) =>
        id.startsWith('session-header-external-agent-status'),
      ),
    ).toBe(false);
  });
});
