import { describe, expect, it } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';

import { resolveCodingPromptBehaviorV1 } from '@happier-dev/protocol/prompts/codingPromptBehaviorV1';
import { isActionAvailableOnToolSurface } from '@/agent/tools/happierTools/actionToolCatalog';
import { listBuiltInHappierTools } from '@/agent/tools/happierTools/listBuiltInHappierTools';
import { createMcpActionEnablement } from '@/mcp/server/createMcpActionEnablement';
import { createSessionActionSettingsView } from './actionsSettingsProvider';

describe('Session advertisement under an approval profile', () => {
  const account = normalizeActionsSettingsV1({
    v: 1,
    approvalProfiles: [
      {
        id: 'careful',
        name: 'Careful agent',
        actions: { 'session.list': { disabledSurfaces: ['agent'] } },
      },
    ],
    machineApprovalProfiles: { 'machine-a': 'careful' },
  });
  const provider = { getActionsSettings: () => account };

  it('hides an Action the Session profile turns Off, following Session > Machine > Account at each read', () => {
    let metadata: Record<string, unknown> = { machineId: 'machine-b' };
    const isEnabled = createMcpActionEnablement({
      surface: 'agent',
      actionSettingsProvider: createSessionActionSettingsView(
        provider,
        () => metadata,
      ),
    });
    expect(isEnabled('session.list')).toBe(true);
    metadata = { machineId: 'machine-a' };
    expect(isEnabled('session.list')).toBe(false);
    metadata = { machineId: 'machine-b', approvalProfileId: 'careful' };
    expect(isEnabled('session.list')).toBe(false);
    metadata = { machineId: 'machine-a', approvalProfileId: 'deleted' };
    expect(isEnabled('session.list')).toBe(true);
    // The Account view, used by approval routing and every non-Session caller, is unchanged.
    expect(
      createMcpActionEnablement({
        surface: 'agent',
        actionSettingsProvider: provider,
      })('session.list'),
    ).toBe(true);
  });

  it('reuses the merged policy across per-tool enablement reads until a fact changes', () => {
    const view = createSessionActionSettingsView(provider, () => ({
      machineId: 'machine-a',
    }));
    const first = view.getActionsSettings();
    expect(view.getActionsSettings()).toBe(first);
    expect(first).not.toBe(account);
  });

  it('hides the direct title tool in background mode while keeping the title Action available', () => {
    let createdAsBot = false;
    let behavior = resolveCodingPromptBehaviorV1({});
    const view = createSessionActionSettingsView(provider, () => ({ createdAsBot }), 'agent', () => behavior);
    const toolNames = () => listBuiltInHappierTools({ surface: 'agent', actionsSettings: view.getActionsSettings() })
      .map(tool => tool.name);

    expect(toolNames()).not.toContain('change_title');
    expect(toolNames()).toEqual(expect.arrayContaining(['action_spec_search', 'action_execute']));
    expect(isActionAvailableOnToolSurface({ actionId: 'session.title.set', surface: 'agent',
      actionsSettings: view.getActionsSettings() })).toBe(true);
    createdAsBot = true;
    expect(toolNames()).toContain('change_title');
    createdAsBot = false;
    behavior = resolveCodingPromptBehaviorV1({ codingPromptBehaviorV1: { sessionTitleUpdates: 'initial' } });
    expect(toolNames()).toContain('change_title');
  });

  it('waits for the Session prompt plan before advertising the direct title tool', () => {
    const settings = accountSettingsParse({ codingPromptBehaviorV1: { sessionTitleUpdates: 'ongoing' } });
    let behavior: ReturnType<typeof resolveCodingPromptBehaviorV1> | null = null;
    const view = createSessionActionSettingsView({ ...provider, getAccountSettings: () => settings },
      () => ({ createdAsBot: false, profileId: 'published-profile' }), 'agent', () => behavior);
    const toolNames = () => listBuiltInHappierTools({ surface: 'agent', actionsSettings: view.getActionsSettings() })
      .map(tool => tool.name);

    expect(toolNames()).not.toContain('change_title');
    behavior = resolveCodingPromptBehaviorV1(settings);
    expect(toolNames()).toContain('change_title');
    behavior = null;
    expect(toolNames()).not.toContain('change_title');
  });
});
