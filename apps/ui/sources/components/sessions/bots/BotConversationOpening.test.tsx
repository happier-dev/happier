import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { ListHeader } from '@/components/sessions/transcript/ChatListFrameSlots';
import { resolveSessionViewHeaderProps } from '@/components/sessions/shell/view/resolveSessionViewHeaderProps';
import { EmptyMessages } from '@/components/ui/empty/EmptyMessages';
import { storage } from '@/sync/domains/state/storageStore';

const before = storage.getState();
afterEach(async () => { await standardCleanup(); storage.setState(before); });

const TEMPLATE = '00000000-0000-4000-8000-0000000000b3';

function putBot(metadata: Record<string, unknown> = {}, work: Record<string, unknown> = {}) {
  const session = createSessionFixture({
    id: 'born', serverId: 'home', metadata: { path: '/home/nora', homeDir: '/home/nora', host: 'Nora’s laptop', flavor: 'claude',
      summary: { text: 'Customer help', updatedAt: 1 }, bot: { kind: 'bot' }, createdAsBot: true,
      work: { templateInstance: {
        v: 2, source: { kind: 'artifact', serverId: 'home', artifactId: TEMPLATE },
        acceptedVersion: '1.0.0', acceptedBase: { serverId: 'home', artifactId: TEMPLATE },
        installedRole: { id: 'r', revision: { headerVersion: 1, bodyVersion: 1 } }, installedPreset: { id: 'p', revision: 1 },
        skillIds: {}, mcpServerIds: {}, follow: false,
      }, ...work }, ...metadata } as never,
  });
  storage.setState({ sessions: { [session.id]: session },
    artifacts: { [TEMPLATE]: { id: TEMPLATE, header: { title: 'Customer help', description: 'Answers customers.' } } as never } });
  return session;
}

const startOf = { sessionId: 'born', serverId: 'home' };

describe('a Bot’s first look', () => {
  it('aaw-ao- opens the conversation with the Bot, its name and its job, before and after the first message', async () => {
    const session = putBot();
    for (const node of [<ListHeader startOf={startOf} />, <EmptyMessages session={session} />]) {
      const screen = await renderScreen(node);
      expect(screen.findByTestId('transcript-bot-opening')).not.toBeNull();
      expect(screen.getTextContent()).toContain('Customer help');
      expect(screen.getTextContent()).toContain('Answers customers.');
      await screen.unmount();
    }
  });

  it('aaw-ao- leaves a chat that became a Bot later, and a conversation with older messages to come, as they are', async () => {
    putBot();
    expect((await renderScreen(<ListHeader startOf={null} />)).findByTestId('transcript-bot-opening')).toBeNull();
    putBot({ createdAsBot: undefined });
    expect((await renderScreen(<ListHeader startOf={startOf} />)).findByTestId('transcript-bot-opening')).toBeNull();
  });

  it('aaw-ao- says where the Bot lives and what drives it, and its role only in a Crew', () => {
    const header = (session: ReturnType<typeof putBot>) => resolveSessionViewHeaderProps({
      isDataReady: true, session, sessionId: session.id, sessionInfoHref: '/session/born/info', sessionRunsHref: '/session/born/runs',
      sessionAutomationsHref: '/session/born/automations', paneScopeId: 'born', sessionExecutionRunsSupported: true, showAutomations: true,
      shouldShowSubagentsButton: false, navigateWithBlurOnWeb: action => action(), handleHeaderExtraItemSelect: () => false,
      router: { push: () => {}, navigate: () => {} }, actionIconColor: '#000', headerTintColor: '#000', statusErrorColor: '#f00',
      externalSessionRuntime: null, workspaceSubtitle: session.metadata?.path === '/home/nora' ? 'Home folder' : 'shop',
    });
    const role = { sessionRolesV1: { roleId: 'builder', overrides: {}, notes: '', sessionRoles: {} } };
    const home = header(putBot({}, role));
    expect(home.subtitle).toBe('Nora’s laptop · Claude');
    expect(home.titleAccessory).toBeUndefined();
    expect(header(putBot({ path: '/home/nora/shop' })).subtitle).toBe('Nora’s laptop · shop · Claude');
    expect(header(putBot({ bot: undefined }, role)).titleAccessory).toBeDefined();
  });
});
