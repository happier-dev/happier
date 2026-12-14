import { describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

describe('Sharing row summary', () => {
    it('reports who shares a machine with you, and says nothing when nothing is known (plan 10 MPG-10: no purpose line)', async () => {
        const { describeMachineSharingSummary } = await import('./machineThisMachineSummaries');
        expect(describeMachineSharingSummary({ isShared: true, access: { custodian: { displayName: 'Ben' } } })).toContain('sharedByOwner');
        expect(describeMachineSharingSummary({ isShared: true, access: null })).toContain('sharedWithYou');
        expect(describeMachineSharingSummary({})).toBeUndefined();
    });

    it('says who can use an owned machine in words: no grants reads "Only you", never a bare 0 (R4-23)', async () => {
        const { describeMachineSharingSummary } = await import('./machineThisMachineSummaries');
        expect(describeMachineSharingSummary({}, 0)).toContain('onlyYou');
        expect(describeMachineSharingSummary({}, 3)).toContain('sharedWithCount(count=3)');
        // Before the grants are read there is no value at all.
        expect(describeMachineSharingSummary({}, undefined)).toBeUndefined();
        // A machine shared with you still names its owner, whatever the grant count.
        expect(describeMachineSharingSummary({ isShared: true, access: { custodian: { displayName: 'Ben' } } }, 0)).toContain('sharedByOwner');
    });

    it('never counts agents still being checked as zero ready (D5-3)', async () => {
        const { describeMachineAgentsTile } = await import('./machineThisMachineSummaries');
        const agent = (title: string, state: string) => ({ title, state }) as never;
        // Nothing listed yet, or every listed agent still being checked: the tile is blank, not "0 ready".
        expect(describeMachineAgentsTile([], 'ready')).toEqual({ value: null, signedOut: null });
        expect(describeMachineAgentsTile([agent('Codex', 'checking'), agent('Claude', 'unknown')], 'loading')).toEqual({ value: null, signedOut: null });
        // While some still check, a count would grow under the reader: stay blank until the inventory settles.
        expect(describeMachineAgentsTile([agent('Codex', 'ready'), agent('Claude', 'checking')], 'loading').value).toBeNull();
        // A settled inventory counts its ready agents, zero included, and names one that needs a sign-in.
        expect(describeMachineAgentsTile([agent('Codex', 'ready'), agent('Claude', 'updateAvailable'), agent('Gemini', 'notInstalled')], 'ready').value)
            .toContain('agentsReady(count=2)');
        expect(describeMachineAgentsTile([agent('Gemini', 'notInstalled')], 'ready').value).toContain('agentsReady(count=0)');
        expect(describeMachineAgentsTile([agent('Codex', 'needsSignIn'), agent('Claude', 'checking')], 'loading').signedOut).toBe('Codex');
    });

    it('settles on the known count once checks end, though some agents never answered (D5-3)', async () => {
        const { describeMachineAgentsTile } = await import('./machineThisMachineSummaries');
        const agent = (title: string, state: string) => ({ title, state }) as never;
        const mixed = [agent('Codex', 'ready'), agent('Claude', 'updateAvailable'), agent('Grok', 'unknown'), agent('Kilo', 'unknown')];
        // The same unanswered agents are still in flight while the read runs, or has not been asked for at all.
        expect(describeMachineAgentsTile(mixed, 'loading').value).toBeNull();
        expect(describeMachineAgentsTile(mixed, 'idle').value).toBeNull();
        // Once the read has ended, "unknown" is an answer: the known agents are counted.
        for (const status of ['ready', 'error', 'offline'] as const) {
            expect(describeMachineAgentsTile(mixed, status).value).toContain('agentsReady(count=2)');
        }
        // Nothing is known at all: no claim of zero.
        expect(describeMachineAgentsTile([agent('Grok', 'unknown'), agent('Kilo', 'unknown')], 'ready').value).toBeNull();
    });

    it('states whether the default computer provider is really there, not only its name (D5-11)', async () => {
        const { describeMachineComputerUse } = await import('./machineThisMachineSummaries');
        const settings = { v: 1, defaultProvider: 'cua', enabledProviders: ['cua', 'agent-desktop'] } as never;
        const rows = (cua: string, desktop: string) => [
            { provider: 'cua', availability: cua }, { provider: 'agent-desktop', availability: desktop },
        ] as never;
        expect(describeMachineComputerUse(settings, rows('not_installed', 'ready'))).toContain('summaryNotInstalled(name=Cua)');
        expect(describeMachineComputerUse(settings, rows('unavailable', 'ready'))).toContain('summaryUnavailable(name=Cua)');
        // A provider that is enabled but missing is not offered as usable beside the default.
        expect(describeMachineComputerUse(settings, rows('ready', 'not_installed'))).toBe('Cua');
        expect(describeMachineComputerUse(settings, rows('ready', 'ready'))).toContain('summaryPair(first=Cua,second=Agent Desktop)');
        // The first read is still out: no claim yet.
        expect(describeMachineComputerUse(settings, rows('loading', 'loading'))).toBeNull();
        // Never read (offline, nothing cached): the preference is what is known.
        expect(describeMachineComputerUse(settings, rows('unknown', 'unknown'))).toContain('summaryPair(first=Cua,second=Agent Desktop)');
    });

    it('gives a cold row its title alone: no summary for Agents and Doctor until their caches hold state', async () => {
        const { describeMachineAgentsReady, describeMachineDoctorSummary } = await import('./machineThisMachineSummaries');
        expect(describeMachineAgentsReady([])).toBeNull();
        expect(describeMachineDoctorSummary(null)).toBeUndefined();
        expect(describeMachineDoctorSummary({ cachedAt: 1_700_000_000_000 })).toContain('doctorChecked');
    });

    it('says installed and ready tools only once the inventory is held: no spinner, no zero from an unobserved registry', async () => {
        const { describeMachineToolsSummary } = await import('./machineThisMachineSummaries');
        expect(describeMachineToolsSummary({ status: 'ready', installed: 3, ready: 2, held: false })).toContain('toolsInstalledReady');
        // A refresh that failed keeps the inventory it already held; a settled zero is a reading.
        expect(describeMachineToolsSummary({ status: 'ready', installed: 0, ready: 0, held: true })).toContain('toolsInstalledReady');
        for (const status of ['unknown', 'loading', 'unavailable'] as const) {
            expect(describeMachineToolsSummary({ status })).toBeUndefined();
        }
    });

    it('keeps a Happier-created machine’s provider instance name out of the Details row: platform only', async () => {
        const { describeMachineDetailsSummary } = await import('./machineThisMachineSummaries');
        expect(describeMachineDetailsSummary({ host: 'studio', platform: 'Linux', managed: false })).toBe('studio · Linux');
        expect(describeMachineDetailsSummary({ host: 'lima-happier-5bi1h6q00rlp5zjoh5njd664', platform: 'Linux', managed: true })).toBe('Linux');
        expect(describeMachineDetailsSummary({ host: undefined, platform: undefined, managed: false })).toBeUndefined();
    });

    it('summarises Setup on the Security tab from the daemon’s published observation, without reading a plan', async () => {
        const { describeMachineSetupRowSummary } = await import('./machineThisMachineSummaries');
        const recipe = (status: 'satisfied' | 'drifted' | 'checking') => ({ ref: { kind: 'builtin', id: 'docker' }, status, steps: [] });
        // Before the Machine publishes an observation the row still leads to Setup, saying what is there.
        expect(describeMachineSetupRowSummary(null)).toEqual({ title: expect.stringContaining('setupRowUnknown'), subtitle: undefined });
        expect(describeMachineSetupRowSummary({ status: 'satisfied', recipes: [] })?.title).toContain('setupRowNone');
        expect(describeMachineSetupRowSummary({ status: 'satisfied', recipes: [recipe('satisfied'), recipe('satisfied')] }))
            .toEqual({ title: expect.stringContaining('setupRowRecipes(count=2)'), subtitle: undefined });
        expect(describeMachineSetupRowSummary({ status: 'drifted', recipes: [recipe('drifted')] })?.subtitle).toContain('setupRowDrifted');
        expect(describeMachineSetupRowSummary({ status: 'checking', recipes: [recipe('checking')] })?.subtitle).toContain('setupRowChecking');
    });
});

