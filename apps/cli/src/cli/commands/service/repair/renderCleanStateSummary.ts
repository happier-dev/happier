import { formatReleaseChannel } from '@/ui/format/releaseChannel';
import { bold, compactHomePath, compactVersion, muted, success } from '@/ui/format/styles';
import type { DoctorRepairReport } from '@/diagnostics/doctorRepair';

import {
  CLEAN_STATE_HEADER,
  CONFIGURED_NOT_RUNNING,
  HEALTHY_WORD,
  MATCHES_THIS_CLI,
  MISMATCHED_STATE_HEADER,
  SECTION_BACKGROUND_SERVICES,
  SECTION_CURRENT_CLI,
  SECTION_LOCAL_RELAYS,
  UNHEALTHY_WORD,
} from './prompts/_copy';
import { renderAuthentication } from './sections/renderAuthentication';
import { localRelayStatus } from './sections/renderLocalRelays';

function column1(label: string): string {
  return bold(label.padEnd(20));
}

function summarizeAutomaticStartupStatus(
  entry: DoctorRepairReport['automaticStartup'][number],
  cli: DoctorRepairReport['currentCli'],
): string {
  if (entry.running !== true) {
    return muted(CONFIGURED_NOT_RUNNING);
  }
  if (entry.ringId !== cli.ringId) {
    return `${muted('running')}, ${muted('different release channel')}`;
  }
  const runningVersion = entry.runningCliVersion ?? entry.configuredCliVersion;
  if (runningVersion !== null && runningVersion !== undefined && runningVersion !== cli.version) {
    return `${muted('running')}, ${muted('different CLI version')}`;
  }
  return `${muted('running')}, ${muted(MATCHES_THIS_CLI)}`;
}

/**
 * Compact aligned "looks good" block. No prompts. No Currently running
 * section — when everything matches, the Automatic startup line already says so.
 */
export function renderCleanStateSummary(report: DoctorRepairReport, invocationLine?: string): string[] {
  const cli = report.currentCli;
  const matchingRelay = report.localRelays.find((r) => r.ringId === cli.ringId);
  const relayStatus = matchingRelay ? localRelayStatus(matchingRelay) : null;
  // The Home didn't confirm the sign-in, so nothing here is known to work.
  const signInUnconfirmed = report.authProfiles.some(profile => profile.isActive && profile.credentialState === 'unknown');
  const lines: string[] = [];
  lines.push(relayStatus === UNHEALTHY_WORD || signInUnconfirmed ? MISMATCHED_STATE_HEADER : success(CLEAN_STATE_HEADER));
  lines.push('');

  const cliSummary = `${formatReleaseChannel(cli.releaseChannel)} • ${compactVersion(cli.version)}`;
  const compactedPath = compactHomePath(cli.binaryPath);
  const binarySuffix = cli.shim && compactedPath
    ? muted(`${cli.shim} → ${compactedPath}`)
    : muted(compactedPath ?? '');
  lines.push(`     ${column1(SECTION_CURRENT_CLI)}${cliSummary}   ${binarySuffix}`);
  if (invocationLine) lines.push(`     ${column1('')}${invocationLine}`);

  // Automatic startup
  const aEntry = report.automaticStartup.find((e) => e.ringId === cli.ringId) ?? report.automaticStartup[0] ?? null;
  if (aEntry) {
    const version = compactVersion(aEntry.configuredCliVersion ?? aEntry.runningCliVersion ?? cli.version);
    const status = summarizeAutomaticStartupStatus(aEntry, cli);
    lines.push(`     ${column1(SECTION_BACKGROUND_SERVICES)}${formatReleaseChannel(aEntry.releaseChannel)} • ${version}   ${status}`);
  } else {
    lines.push(`     ${column1(SECTION_BACKGROUND_SERVICES)}${muted('none configured to auto-start')}`);
  }

  // Local relay line — only if a matching one is installed
  if (matchingRelay) {
    const ver = compactVersion(matchingRelay.version ?? cli.version);
    const url = matchingRelay.relayUrl ?? '(no URL)';
    const status = relayStatus === HEALTHY_WORD ? 'running' : relayStatus;
    lines.push(`     ${column1(SECTION_LOCAL_RELAYS)}${formatReleaseChannel(matchingRelay.releaseChannel)} • ${ver}   ${muted(`${status} on ${url}`)}`);
  }
  if (signInUnconfirmed) lines.push('', ...renderAuthentication(report.authProfiles, report.hasAnyServerProfile, cli.invoker));

  return lines;
}
