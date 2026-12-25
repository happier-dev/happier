import { describe, expect, it } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { isActionEnabledByActionsSettings } from '@happier-dev/protocol/actions/actionSettings';
import { listActionSpecs } from '@happier-dev/protocol/actions/actionSpecs';
import { readActionAudiencePolicy } from '@happier-dev/protocol/actions/actionAudiencePolicy';
import type { StoredCredentials } from '@/persistence';
import { createWithheldRequesterAccountSettings } from './withheldRequesterAccountSettings';

const credentials: StoredCredentials = { token: 'withheld-test-token', encryption: null };

describe('withheld requester Account Settings', () => {
  it('lets an Agent run, without asking, only safe Actions that only read and a question to its person, as the Session process parses it', () => {
    // A Session process receives this policy through the Account settings schema.
    const { actionsSettingsV1 } = accountSettingsParse(JSON.parse(JSON.stringify(
      createWithheldRequesterAccountSettings(credentials, 1).settings)));
    const unasked: string[] = [];
    for (const spec of listActionSpecs()) {
      const reads = spec.safety === 'safe' && (spec.sideEffectClass === 'none' || spec.sideEffectClass === 'read');
      for (const audience of ['agent', 'mcp', 'plugin', 'voice'] as const) {
        // The stored row is what readActionAudiencePolicy reads; reading it directly keeps 1,300 Actions fast.
        const row = actionsSettingsV1.actions[spec.id];
        const asked = row?.disabledSurfaces?.includes(audience) || row?.approvalRequiredSurfaces?.includes(audience);
        if (!reads && !asked) unasked.push(`${spec.id}:${audience}`);
      }
    }
    expect(unasked).toEqual(['agent', 'mcp', 'plugin', 'voice'].map(audience => `session.needs_you.raise:${audience}`));
    for (const id of ['session.spawn_new', 'session.message.send', 'session.title.set', 'session.permission_mode.set',
      'session.model.set', 'session.mode.set'] as const) {
      expect(readActionAudiencePolicy(actionsSettingsV1, id, 'agent').mode).toBe('off');
      // The host's own calls in that Session stay enabled.
      expect(isActionEnabledByActionsSettings(id, actionsSettingsV1)).toBe(true);
    }
    // It reads the Session's folder by name, by content and by listing alike.
    for (const id of ['session.list', 'daemon.filesystem.readFile', 'daemon.filesystem.listFiles', 'workspace.files.search'] as const) {
      expect(readActionAudiencePolicy(actionsSettingsV1, id, 'agent').mode, id).toBe('default');
    }
  });
});
