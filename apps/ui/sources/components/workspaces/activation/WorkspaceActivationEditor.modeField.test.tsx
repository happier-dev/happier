import { afterEach, expect, it } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { WorkspaceActivationModeField } from './WorkspaceActivationEditor';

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
