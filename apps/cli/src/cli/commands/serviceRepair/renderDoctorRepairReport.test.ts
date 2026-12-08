import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  AutomaticStartupEntry,
  CurrentCliInfo,
  DoctorRepairReport,
  LocalRelayEntry,
  RepairFinding,
  RunningDaemonEntry,
} from '@/diagnostics/doctorRepair';

import { renderDoctorRepairReport } from './renderDoctorRepairReport';
import { renderAuthentication } from './sections/renderAuthentication';
import { compactHomePath } from '@/ui/format/styles';
import { warn } from '@happier-dev/cli-common/output';

const cli: CurrentCliInfo = {
  releaseChannel: 'dev',
  ringId: 'publicdev',
  version: '0.12.3',
  binaryPath: '/home/me/.happier/cli-dev/current/bin/happier',
  shim: 'hdev',
  invoker: 'hdev',
  pathWinnerShim: 'happier',
  pathWinnerResolvesToThisBinary: true,
};

const entry: AutomaticStartupEntry = {
  serverId: 'default',
  name: 'Default automatic startup',
  releaseChannel: 'dev',
  ringId: 'publicdev',
  mode: 'user',
  targetMode: 'default-following',
  relayUrl: 'https://api.happier.dev',
  running: true,
  configuredCliVersion: '0.12.3',
  runningCliVersion: '0.12.3',
  path: '/home/me/Library/LaunchAgents/com.happier.default.plist',
  happierHomeDir: '/home/me/.happier',
  isForeignHome: false,
  installedDefinitionMatchesExpected: true,
  isLegacyChannelScoped: false,
};

function makeReport(overrides: Partial<DoctorRepairReport> = {}): DoctorRepairReport {
  return {
    currentCli: cli,
    automaticStartup: [entry],
    currentlyRunning: [],
    localRelays: [],
    authProfiles: [],
    hasAnyServerProfile: false,
    findings: [],
    manualWarnings: [],
    ...overrides,
  };
}

describe('renderDoctorRepairReport invocation context', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([false, true])('shows the invocation context with findings: %s', (withFindings) => {
    vi.stubEnv('HOME', '/home/me');
    vi.stubEnv('USERPROFILE', '/home/me');
    const findings: RepairFinding[] = withFindings ? [{
      kind: 'cli_self_update_available',
      severity: 'info',
      autoApplyWithoutPrompt: false,
      releaseChannel: 'dev',
      currentVersion: '0.12.3',
      latestVersion: '0.12.4',
    }] : [];

    const output = renderDoctorRepairReport(makeReport({ findings }), {
      invocationContext: { activeServerId: 'staging-relay', happierHomeDir: '/home/me/.happier-isolated' },
    }).join('\n');

    expect(output).toContain('staging-relay');
    expect(output).toContain('~/.happier-isolated');
  });

  it('compacts the Windows home without abbreviating a sibling directory', () => {
    vi.stubEnv('HOME', 'C:\\Users\\me');
    vi.stubEnv('USERPROFILE', 'C:\\Users\\me');
    const invocationContext = { activeServerId: 'cloud', happierHomeDir: 'C:/Users/me\\.happier-isolated' };
    const sibling = 'C:\\Users\\me-other\\.happier-isolated';

    expect(compactHomePath(invocationContext.happierHomeDir)).toBe('~/.happier-isolated');
    expect(renderDoctorRepairReport(makeReport(), { invocationContext }).join('\n'))
      .toContain('~/.happier-isolated');
    expect(renderDoctorRepairReport(makeReport(), {
      invocationContext: { ...invocationContext, happierHomeDir: sibling },
    }).join('\n')).toContain(sibling);
  });
});

describe('renderDoctorRepairReport — clean state', () => {
  it('renders the 3-line "looks good" block when no findings', () => {
    const out = renderDoctorRepairReport(makeReport()).join('\n');
    expect(out).toContain('Your Happier installation looks good');
    expect(out).toContain('Current CLI');
    expect(out).toContain('Background services');
    expect(out).toContain('matches this CLI');
    // 'Currently running' is gone — its content lives inside Background services.
    expect(out).not.toContain('Currently running');
  });

  it('omits the local-relay line when no relay is installed', () => {
    const out = renderDoctorRepairReport(makeReport()).join('\n');
    expect(out).not.toContain('Local relay');
  });

  it('includes the local-relay line when a matching relay is installed', () => {
    const relay: LocalRelayEntry = {
      releaseChannel: 'dev',
      ringId: 'publicdev',
      mode: 'user',
      version: '0.12.3',
      serviceActive: true,
      serviceEnabled: true,
      healthy: true,
      relayUrl: 'http://localhost:41872',
      port: 41872,
      installRoot: '/home/me/.happier/relay-host-dev',
    };
    const out = renderDoctorRepairReport(makeReport({ localRelays: [relay] })).join('\n');
    expect(out).toContain('Local relay');
    expect(out).toContain('http://localhost:41872');
  });

  it('shows configured (not running) when startup is present but stopped', () => {
    const stopped = { ...entry, running: false };
    const out = renderDoctorRepairReport(makeReport({ automaticStartup: [stopped] })).join('\n');
    expect(out).toContain('configured (not currently running)');
  });

  it('does not call a fallback wrong-lane background service a CLI match', () => {
    const stableEntry: AutomaticStartupEntry = {
      ...entry,
      releaseChannel: 'stable',
      ringId: 'stable',
      configuredCliVersion: '0.2.1-preview.4227',
      runningCliVersion: '0.2.1-preview.4227',
    };
    const out = renderDoctorRepairReport(makeReport({
      automaticStartup: [stableEntry],
    })).join('\n');
    expect(out).toContain('different release channel');
    expect(out).not.toContain('matches this CLI');
  });
});

describe('renderDoctorRepairReport — mismatched state', () => {
  it('renders the mismatch header and all relevant sections', () => {
    const stale = { ...entry, running: true, runningCliVersion: '0.12.1' };
    const finding: RepairFinding = {
      kind: 'automatic_startup_version_stale',
      severity: 'info',
      autoApplyWithoutPrompt: true,
      entry: stale,
      currentCliVersion: '0.12.3',
    };
    const out = renderDoctorRepairReport(
      makeReport({ automaticStartup: [stale], findings: [finding] }),
    ).join('\n');
    expect(out).toContain('might need some attention');
    expect(out).toContain('Current CLI');
    expect(out).toContain('Background services');
    expect(out).toContain('restart to pick it up');
  });

  it('lists manually-started daemons inside Background services', () => {
    // Use a distinct serverId so the merge doesn't dedupe this row against
    // the default automatic-startup entry in `makeReport()`.
    const running: RunningDaemonEntry = {
      serverId: 'company',
      pid: 1234,
      httpPort: 41800,
      startedBy: 'manual',
      startedWithReleaseChannel: 'dev',
      startedWithCliVersion: '0.11.9',
      matchesCurrentCli: false,
      staleStateFile: false,
    };
    const finding: RepairFinding = {
      kind: 'running_daemon_cli_mismatch',
      severity: 'warning',
      autoApplyWithoutPrompt: false,
      daemon: running,
      currentCliReleaseChannel: 'dev',
      currentCliVersion: '0.12.3',
      driftKind: 'version-only',
      recoveryStrategy: 'daemon-takeover',
      serviceManagerName: null,
    };
    const out = renderDoctorRepairReport(makeReport({
      currentlyRunning: [running],
      findings: [finding],
    })).join('\n');
    expect(out).toContain('Background services');
    expect(out).toContain('pid 1234');
    expect(out).toContain('started manually');
  });

  it('renders "is on the stable release channel" wording (no "is stable")', () => {
    const relay: LocalRelayEntry = {
      releaseChannel: 'stable',
      ringId: 'stable',
      mode: 'user',
      version: '0.11.4',
      serviceActive: true,
      serviceEnabled: true,
      healthy: true,
      relayUrl: 'http://localhost:41870',
      port: 41870,
      installRoot: '/home/me/.happier/relay-host-stable',
    };
    const finding: RepairFinding = {
      kind: 'local_relay_lane_missing',
      severity: 'info',
      autoApplyWithoutPrompt: false,
      targetReleaseChannel: 'dev',
      installed: [relay],
    };
    const out = renderDoctorRepairReport(makeReport({
      localRelays: [relay],
      findings: [finding],
    })).join('\n');
    expect(out).toContain('Local relays');
    expect(out).toContain('different release channel');
  });
});

describe('renderDoctorRepairReport — card layout', () => {
  it('a card with a finding renders an arrow-prefixed sub-line with the diagnostic text', () => {
    const finding: RepairFinding = {
      kind: 'automatic_startup_stale_definition',
      severity: 'warning',
      autoApplyWithoutPrompt: true,
      entry,
    };
    const mismatched = renderDoctorRepairReport(makeReport({ findings: [finding] })).join('\n');
    // An arrow-prefixed sub-line appears specifically for the drift diagnosis.
    expect(mismatched).toMatch(/→.*service definition drifted/);
  });

  it('marks a card that needs attention with the shared warning glyph', () => {
    const finding: RepairFinding = {
      kind: 'automatic_startup_stale_definition',
      severity: 'warning',
      autoApplyWithoutPrompt: true,
      entry,
    };
    const out = renderDoctorRepairReport(makeReport({ findings: [finding] })).join('\n');
    expect(out).toContain(warn());
  });
});

describe('renderDoctorRepairReport — authentication evidence', () => {
  it('does not call an unreachable active credential signed in', () => {
    const out = renderAuthentication(
      [
        {
          serverId: 'cloud', serverName: 'Cloud', serverUrl: 'https://api.happier.dev',
          hasCredentials: true, isExpired: false, machineRegistered: true,
          credentialEvidence: 'inspected-store',
          isActive: true, reachability: 'unreachable',
        },
      ],
      true,
      'hdev',
    ).join('\n');

    expect(out).toContain('credential could not be verified');
    expect(out).not.toContain('signed in');
  });

  it.each([
    { hasCredentials: true, expected: 'sign-in recorded · not verified', rejected: 'signed in' },
    { hasCredentials: false, expected: 'no recorded sign-in', rejected: 'not signed in' },
  ])('keeps scoped inactive-profile evidence historical when hasCredentials=$hasCredentials', ({ hasCredentials, expected, rejected }) => {
    const out = renderAuthentication(
      [
        {
          serverId: 'old-profile', serverName: 'Old profile', serverUrl: 'https://old.example.test',
          hasCredentials, isExpired: false, machineRegistered: true,
          credentialEvidence: 'historical-record',
          isActive: true, reachability: 'not-probed',
        },
      ],
      true,
      'hdev',
    ).join('\n');

    expect(out).toContain(expected);
    expect(out).not.toContain(rejected);
  });

  it('renders inactive historical metadata as unverified and prints executable login remedies', () => {
    const out = renderAuthentication(
      [
        {
          serverId: 'cloud', serverName: 'Cloud', serverUrl: 'https://api.happier.dev',
          hasCredentials: true, isExpired: false, machineRegistered: true,
          credentialEvidence: 'inspected-store',
          isActive: true, reachability: 'verified',
        },
        {
          serverId: 'old-profile', serverName: 'Old profile', serverUrl: 'https://old.example.test',
          hasCredentials: false, isExpired: false, machineRegistered: false,
          credentialEvidence: 'historical-record',
          isActive: false, reachability: 'not-probed',
        },
      ],
      true,
      'hdev',
    ).join('\n');

    expect(out).toContain('no recorded sign-in');
    expect(out).toContain('hdev auth login --server old-profile');
    expect(out).not.toContain('hdev auth --server old-profile');
  });

  it('offers an executable sign-in command when no profiles are configured', () => {
    const out = renderAuthentication([], false, 'hdev').join('\n');

    // `happier auth` alone only prints help; the remedy must be the parsed
    // `auth login` form so the printed command actually runs.
    expect(out).toContain('hdev auth login');
    expect(out).not.toMatch(/^\s*hdev auth\s*$/m);
  });
});
