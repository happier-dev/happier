import * as React from 'react';
import { buildSessionHandoffWorkspaceAction } from '@/sync/domains/sessionHandoff/sessionHandoffDefaults';
import { t } from '@/text';
import { afterEach, expect, it } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { WorkspaceActivationModeField, WorkspaceActivationSyncFields } from './WorkspaceActivationEditor';

afterEach(standardCleanup);

it('shows the state its host names instead of what the chosen mode says about itself', async () => {
    const field = (subtitle?: string) => <WorkspaceActivationModeField open={false} onOpenChange={() => {}} onSelect={() => {}}
        selectedId="none" title="Workspace" subtitle={subtitle} disabled={subtitle !== undefined}
        items={[{ id: 'none', title: 'Don’t move files', subtitle: 'Moves only the session.' }]} />;
    const screen = await renderScreen(field('That folder already updates this one.'));
    expect(screen.getTextContent()).toContain('That folder already updates this one.');
    expect(screen.getTextContent()).not.toContain('Moves only the session.');
    await screen.update(field());
    expect(screen.getTextContent()).toContain('Moves only the session.');
});

it('keeps the ignored-path field open while replacing the final pattern', async () => {
    const initial = buildSessionHandoffWorkspaceAction({ workspaceSyncMode: 'copy_once',
        contentSelection: 'git_worktree', includeIgnoredMode: 'include_selected', ignoredIncludeGlobs: ['old/**'] });
    if (!initial || initial.kind !== 'copy_once') throw new Error('Expected copy action');
    type Action = React.ComponentProps<typeof WorkspaceActivationSyncFields>['action'];
    let committed: Action = initial;
    function Editor() {
        const [action, setAction] = React.useState(committed);
        return <WorkspaceActivationSyncFields action={action} onChange={next => {
            committed = next;
            setAction(next);
        }} testIdPrefix="workspace" />;
    }
    const screen = await renderScreen(<Editor />);
    await screen.pressByTestIdAsync('workspace.files');
    const input = () => screen.findAll(node => node.props.accessibilityLabel === t('settingsSession.handoff.includeIgnoredMode.globsTitle')
        && typeof node.props.onChangeText === 'function')[0];
    expect(input()?.props.value).toBe('old/**');
    await act(async () => input()!.props.onChangeText(''));
    expect(input()?.props.value).toBe('');
    await act(async () => input()!.props.onChangeText('new/**'));
    expect(input()?.props.value).toBe('new/**');
    expect(committed).toMatchObject({ contentPolicy: { extraIncludePatterns: ['new/**'] } });
    const control = screen.findAllByType(WorkspaceActivationModeField)
        .find(node => node.props.testID === 'workspace-ignored-mode-trigger');
    expect(control).toBeDefined();
    await act(async () => control?.props.onSelect('exclude'));
    expect(input()).toBeUndefined();
    expect(committed).toMatchObject({ contentPolicy: { extraIncludePatterns: [] } });
});
