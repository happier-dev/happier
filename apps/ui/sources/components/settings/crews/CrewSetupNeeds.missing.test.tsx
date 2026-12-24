import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { SetupNeedsV1Schema } from '@happier-dev/protocol/sessions/creation/setupNeedsV1';
import { renderScreen, standardCleanup } from '@/dev/testkit';

import { CrewSetupNeeds } from './CrewSetupNeeds';

afterEach(standardCleanup);

const needs = SetupNeedsV1Schema.parse({
    connectedAccounts: [],
    software: [{ key: 'gh', name: 'GitHub CLI', requirement: 'optional', purpose: 'Open pull requests', skipConsequence: '',
        recipe: { pluginId: 'happier.machine.recipes', recipeId: 'gh', revision: '1' } }],
    mcpServers: ['search', 'tickets'].map(key => ({ key, name: key, requirement: 'optional', purpose: 'Find things', skipConsequence: '',
        definition: { name: key, transport: 'stdio', stdio: { command: { kind: 'literal', value: `${key}-mcp` }, args: [] }, env: {}, inputs: [] } })),
});

it('lists only what a saved Crew still misses, each with its own Set up, and none while its software installs', async () => {
    const onSetUp = vi.fn();
    const missing = {
        readiness: { connectedAccounts: {}, software: { gh: 'missing' }, mcpServers: { search: 'missing', tickets: 'ready' } } as const,
        installing: new Set<string>(), retryAccounts: () => {}, onSetUp,
    };
    const page = await renderScreen(<CrewSetupNeeds needs={needs} scope={null} title="Needs" missing={missing} testID="crew.needs" />);

    expect(page.findByTestId('crew.needs.mcpServers.tickets')).toBeNull();
    await page.pressByTestIdAsync('crew.needs.mcpServers.search.setUp');
    expect(onSetUp).toHaveBeenCalledWith('mcpServers', 'search');
    expect(page.findByTestId('crew.needs.software.gh.setUp')).toBeTruthy();

    await page.update(<CrewSetupNeeds needs={needs} scope={null} title="Needs" missing={{ ...missing, installing: new Set(['gh']) }}
        testID="crew.needs" />);
    expect(page.findByTestId('crew.needs.software.gh')).toBeTruthy();
    expect(page.findByTestId('crew.needs.software.gh.setUp')).toBeNull();
});

it('offers software the computer has not reported on, since only Set up can check it', async () => {
    const page = await renderScreen(<CrewSetupNeeds needs={needs} scope={null} title="Needs" testID="crew.needs" missing={{
        readiness: { connectedAccounts: {}, software: { gh: 'unknown' }, mcpServers: { search: 'unknown', tickets: 'unknown' } },
        installing: new Set<string>(), retryAccounts: () => {}, onSetUp: () => {},
    }} />);

    expect(page.findByTestId('crew.needs.software.gh.setUp')).toBeTruthy();
    expect(page.findByTestId('crew.needs.mcpServers.search')).toBeNull();
});
