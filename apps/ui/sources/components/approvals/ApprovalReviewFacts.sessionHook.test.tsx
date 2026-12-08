import * as React from 'react';
import { afterEach, expect, it } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';

installApprovalCommonModuleMocks();
const { ApprovalReviewFacts } = await import('./ApprovalReviewFacts');

afterEach(standardCleanup);

it('shows the configuration changes carried by an Agent hook installation approval', async () => {
    const previewId = `hook-install-preview:v1:${'a'.repeat(64)}`;
    const path = '/agents/config.json';
    const command = 'happier hook --event started';
    const screen = await renderScreen(<ApprovalReviewFacts actionId="plugins.sessionHooks.install"
        actionArgs={{ agent: { pluginId: 'example.agent', localId: 'assistant' }, expectedPreviewId: previewId,
        installPreview: { previewId, targets: [{ targetId: 'settings', absolutePath: path, changes: [{
            kind: 'append_json_array_entry', collectionId: 'hooks', eventId: 'session-start', nativeEventName: 'SessionStart',
            entry: { matcher: 'specific-session', hooks: [{ type: 'command', command, timeout: 1 }] },
        }] }] } }} preview={undefined} serverId={null} testID="hook-approval" />);

    const text = screen.getTextContent();
    expect(text).toContain(path);
    expect(text).toContain('SessionStart · hooks');
    expect(text).toContain('specific-session');
    expect(text).toContain(command);
});
