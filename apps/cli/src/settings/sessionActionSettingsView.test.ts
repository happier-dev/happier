import { describe, expect, it } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { ApprovalProfileV1Schema, type ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import { resolveCodingPromptBehaviorV1 } from '@happier-dev/protocol/prompts/codingPromptBehaviorV1';
import { isActionAvailableOnToolSurface } from '@/agent/tools/happierTools/actionToolCatalog';
import { listBuiltInHappierTools } from '@/agent/tools/happierTools/listBuiltInHappierTools';
import { createMcpActionEnablement } from '@/mcp/server/createMcpActionEnablement';
import { createSessionActionSettingsView } from './actionsSettingsProvider';

describe('Session advertisement under an approval profile', () => {
  const account = normalizeActionsSettingsV1({
    v: 1,
    machineApprovalProfiles: { 'machine-a': 'careful' },
  });
  const profiles: readonly ReadableApprovalProfileV1[] = [{
    id: 'careful',
    profile: ApprovalProfileV1Schema.parse({
      id: 'careful',
      name: 'Careful agent',
      actions: { 'session.list': { disabledSurfaces: ['agent'] } },
    }),
    access: 'owner',
    revision: { headerVersion: 1, bodyVersion: 1 },
  }];
  const provider = { getActionsSettings: () => account, getApprovalProfiles: () => profiles };

  it('hides an Action the Session profile turns Off, following the Session at each read', () => {
    let metadata: Record<string, unknown> = { machineId: 'machine-b' };
    const isEnabled = createMcpActionEnablement({
      surface: 'agent',
      actionSettingsProvider: createSessionActionSettingsView(
        provider,
        () => metadata,
      ),
    });
    expect(isEnabled('session.list')).toBe(true);
    // Session creation already stamped the Machine's default profile; this view doesn't choose it again.
    metadata = { machineId: 'machine-a' };
    expect(isEnabled('session.list')).toBe(true);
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
      approvalProfileId: 'careful',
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
