// The guest has no Tailscale, whatever runs on the computer executing this journey.
import '@/daemon/agentIsolation/agentIsolationTailscaleOs.testkit';
import { it, vi } from 'vitest';
import { runMemberInstallJourney } from './memberInstallJourney.composed.testkit';

// Writable wrappers replace only native system boundaries; all admission and
// install owners keep their real implementations.
vi.mock('node:child_process', async importOriginal => {
    const actual = await importOriginal<typeof import('node:child_process')>();
    return { ...actual, spawn: vi.fn(actual.spawn) };
});

it.skipIf(process.platform !== 'linux')('Acquire enrolls and initializes member install, inventory, selection and active Cancel', () => runMemberInstallJourney(), 300_000);
