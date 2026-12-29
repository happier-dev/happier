import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  AutomaticStartupEntry,
  CurrentCliInfo,
  DoctorRepairReport,
  LocalRelayEntry,
  RepairFinding,
} from '@/diagnostics/doctorRepair';

import { renderDoctorRepairReport } from './renderDoctorRepairReport';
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

    const output = renderDoctorRepairReport(makeReport({
      findings,
      hasAnyServerProfile: true,
      authProfiles: [{
        serverId: 'staging-relay', serverName: 'Staging', serverUrl: 'https://staging.example.test',
        credentialState: 'missing', machineRegistered: false, isActive: true,
      }],
    }), {
      invocationContext: { happierHomeDir: '/home/me/.happier-isolated' },
    }).join('\n');

    expect(output).toContain('staging-relay');
    expect(output).toContain('~/.happier-isolated');
  });

  it('shows the installation folder without presenting the runtime fallback as a saved Relay profile', () => {
    const report = makeReport({
      authProfiles: [{
        serverId: 'cloud', serverName: 'cloud', serverUrl: 'https://api.happier.dev',
        credentialState: 'missing', machineRegistered: false, isActive: true, isRuntimeOnly: true,
      }],
    });
    const output = renderDoctorRepairReport(report, {
      invocationContext: { happierHomeDir: '/home/me/.happier-alpha' },
    }).join('\n');

    expect(output).toContain('Happier Home:');
    expect(output).not.toContain('Relay profile:');
  });

  it('compacts the Windows home without abbreviating a sibling directory', () => {
    vi.stubEnv('HOME', 'C:\\Users\\me');
    vi.stubEnv('USERPROFILE', 'C:\\Users\\me');
    const invocationContext = { happierHomeDir: 'C:/Users/me\\.happier-isolated' };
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

  it('does not call the installation good when the Home did not confirm the sign-in', () => {
    const profile = { serverId: 'home', serverName: 'Attic', serverUrl: 'http://10.0.0.5:3005', machineRegistered: true, isActive: true };
    const report = (credentialState: 'valid' | 'unknown') => renderDoctorRepairReport(makeReport({
      hasAnyServerProfile: true, authProfiles: [{ ...profile, credentialState }] })).join('\n');
    expect(report('valid')).toContain('Your Happier installation looks good');
    expect(report('unknown')).not.toContain('Your Happier installation looks good');
    expect(report('unknown')).toContain('http://10.0.0.5:3005');
  });

  it('omits the local-relay line when no relay is installed', () => {
    const out = renderDoctorRepairReport(makeReport()).join('\n');
    expect(out).not.toContain('Local relay');
  });

  it.each([true, false])('reports matching active relay health in both report layouts (%s)', (healthy) => {
    const relay: LocalRelayEntry = {
      releaseChannel: 'dev',
      ringId: 'publicdev',
      mode: 'user',
      version: '0.12.3',
      serviceActive: true,
      serviceEnabled: true,
      healthy,
      relayUrl: 'http://localhost:41872',
      port: 41872,
      installRoot: '/home/me/.happier/relay-host-dev',
    };
    const out = renderDoctorRepairReport(makeReport({ localRelays: [relay] })).join('\n');
    const findings: RepairFinding[] = [{
      kind: 'local_relay_version_stale',
      severity: 'info',
      autoApplyWithoutPrompt: true,
      entry: relay,
      latestVersion: '0.12.4',
    }];
    const detailed = renderDoctorRepairReport(makeReport({ localRelays: [relay], findings })).join('\n');
    expect(detailed).toMatch(healthy ? /\bhealthy\b/ : /\bunhealthy\b/);
    expect(out).toContain(healthy ? 'running on http://localhost:41872' : 'unhealthy on http://localhost:41872');
    expect(out.includes('Your Happier installation looks good')).toBe(healthy);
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

  it.each(['manual', 'automatic-startup'] as const)('renders the %s daemon according to its recorded service ownership', (startedBy) => {
    const ownerLabel = 'com.happier.cli.daemon.default';
    const selected = {
      ...entry,
      running: false,
      serviceOwnerLabels: [ownerLabel],
      managedServerIds: ['cloud'],
    };
    const other = { ...selected, name: 'Another background service', serviceOwnerLabels: ['com.happier.cli.daemon.cloud'] };
    const running = {
      serverId: 'cloud',
      pid: 1234,
      httpPort: 41800,
      startedBy,
      serviceLabel: ownerLabel,
      startedWithReleaseChannel: 'dev' as const,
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
      automaticStartup: [selected, other],
      currentlyRunning: [running],
      findings: [finding],
    })).join('\n');
    expect(out).toContain('Background services');
    expect(out.match(/pid 1234/g)).toHaveLength(1);
    expect(out).toMatch(/Another background service[^\n]*stopped/);
    expect(out).toMatch(new RegExp(`Default automatic startup[^\n]*${startedBy === 'manual' ? 'stopped' : 'running'}`));
    expect(out.includes('started manually')).toBe(startedBy === 'manual');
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
