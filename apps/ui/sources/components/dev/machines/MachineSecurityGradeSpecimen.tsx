import * as React from 'react';
import type { MachineSecurityInspectResultV1 } from '@happier-dev/protocol/machines/security/machineSecurityInspectV1';
import { LOCAL_SERVICE_PUBLIC_PREVIEW_REVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions';
import { SSH_HARDENING_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';

import {
  MachineSecurityGradeSummary,
  type MachineSecurityAdministratorCheckControl,
  type MachineSecurityGradeView,
} from '@/components/machines/security/grade/MachineSecurityGradeSummary';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { t } from '@/text';

export const MACHINE_SECURITY_GRADE_SPECIMEN_STATES = ['toFix', 'exposed', 'incomplete', 'checking', 'checkFailed', 'clear', 'noEvidence', 'offline', 'reading', 'failed', 'guest', 'hosted', 'hostedAgain', 'hostedAfter'] as const;
export type MachineSecurityGradeSpecimenState = (typeof MACHINE_SECURITY_GRADE_SPECIMEN_STATES)[number];

const machine = 'hetzner-fsn1';
const updates = { status: 'drifted', pendingSecurity: 3, pendingAll: 11, rebootNeeded: false } as unknown as MachineSecurityInspectResultV1['updates'];
const repairUpdates = { actionId: 'machines.setup.plan', target: { machineId: machine }, inputHints: { scope: 'security' } } as const;
const hostedUpdates = { status: 'unavailable', backend: 'apt', reason: 'package_lists_missing', rebootNeeded: false } satisfies MachineSecurityInspectResultV1['updates'];
const sshRepair = { actionId: 'machines.setup.plan', target: { machineId: machine }, inputHints: { recipe: SSH_HARDENING_RECIPE_REF_V1 } } as const;
const firewallRepair = { actionId: 'machines.reachability.configure', target: { machineId: machine } } as const;
const CHECKED_AT = new Date().setHours(15, 40, 0, 0);

/** Projection fixtures in the daemon's own shape (`machines.security.inspect`); the summary decides nothing itself. */
const RESULTS = {
  toFix: { grade: { kind: 'graded', band: 'C' }, updates, rows: [
    { check: 'osUpdates', state: 'fail', evidence: { pendingSecurity: 3, pendingAll: 11 }, repair: repairUpdates },
    { check: 'rebootRequired', state: 'pass', evidence: { rebootNeeded: false } },
    { check: 'sshPassword', state: 'pass' },
    { check: 'firewall', state: 'pass' },
    { check: 'isolation', state: 'pass' },
  ] },
  exposed: { grade: { kind: 'graded', band: 'F' }, updates, rows: [
    { check: 'privateExposure', state: 'fail', risk: 'direct', repair: {
      actionId: LOCAL_SERVICE_PUBLIC_PREVIEW_REVOKE_ACTION_ID_V1,
      target: { machineId: machine, sessionId: 'worktree-session', previewId: 'worktree-web', exposureId: 'temporary-web' },
    } },
    { check: 'privateExposure', state: 'unread', reason: 'private_routes_unobserved' },
    { check: 'sshPassword', state: 'inapplicable', reason: 'no_reachable_ssh_listener' },
  ] },
  incomplete: { grade: { kind: 'incomplete', lowerBand: 'C', upperBand: 'F' }, updates, rows: [
    { check: 'osUpdates', state: 'fail', evidence: { pendingSecurity: 3, pendingAll: 11 }, repair: repairUpdates },
    { check: 'rebootRequired', state: 'pass', evidence: { rebootNeeded: false } },
    { check: 'sshPassword', state: 'unread', reason: 'needs_admin_to_check',
      recovery: { actionId: 'machines.setup.adminAccess.set', target: { machineId: machine } } },
    { check: 'firewall', state: 'unread', reason: 'firewall_unobserved',
      recovery: { actionId: 'machines.security.inspect', target: { machineId: machine } } },
    { check: 'privateExposure', state: 'unread', reason: 'private_routes_unobserved' },
    // One SSH read leaves both SSH checks unread; each row says what it couldn't tell in its own words.
    { check: 'sshRootCredential', state: 'unread', reason: 'ssh_reachability_unobserved' },
    { check: 'isolation', state: 'inapplicable', reason: 'no_agent_sessions' },
  ] },
  // A provider's sandbox: root runs the daemon, the package lists were never downloaded, public addresses stay unseen.
  hosted: { grade: { kind: 'graded', band: 'F' }, updates: hostedUpdates, rows: [
    { check: 'sshRootCredential', state: 'fail', risk: 'direct', repair: sshRepair },
    { check: 'sshPassword', state: 'fail', risk: 'direct', repair: sshRepair },
    { check: 'privateExposure', state: 'unread', reason: 'public_addresses_not_included' },
    { check: 'firewall', state: 'fail', risk: 'gap', repair: firewallRepair },
    { check: 'isolation', state: 'inapplicable', reason: 'no_agent_sessions' },
    { check: 'osUpdates', state: 'unread', reason: 'package_lists_missing',
      recovery: { actionId: 'machines.security.inspect', target: { machineId: machine } } },
    { check: 'rebootRequired', state: 'pass', evidence: { rebootNeeded: false } },
  ] },
  hostedAfter: { grade: { kind: 'incomplete', lowerBand: 'C', upperBand: 'F' }, updates: hostedUpdates, rows: [
    { check: 'sshRootCredential', state: 'pass' },
    { check: 'sshPassword', state: 'pass' },
    { check: 'privateExposure', state: 'unread', reason: 'public_addresses_not_included' },
    { check: 'firewall', state: 'fail', risk: 'gap', repair: firewallRepair },
    { check: 'isolation', state: 'inapplicable', reason: 'no_agent_sessions' },
    { check: 'osUpdates', state: 'unread', reason: 'package_lists_missing',
      recovery: { actionId: 'machines.security.inspect', target: { machineId: machine } } },
    { check: 'rebootRequired', state: 'pass', evidence: { rebootNeeded: false } },
  ] },
  clear: { grade: { kind: 'graded', band: 'A' }, updates: { ...updates, pendingSecurity: 0, pendingAll: 0 }, rows: [
    { check: 'osUpdates', state: 'pass', evidence: { pendingSecurity: 0, pendingAll: 0 } },
    { check: 'rebootRequired', state: 'pass', evidence: { rebootNeeded: false } },
    { check: 'sshPassword', state: 'pass' },
    { check: 'firewall', state: 'pass' },
    { check: 'isolation', state: 'pass' },
  ] },
  noEvidence: { grade: { kind: 'no_applicable_evidence' }, updates, rows: [
    { check: 'osUpdates', state: 'inapplicable' },
    { check: 'rebootRequired', state: 'inapplicable' },
  ] },
} satisfies Record<string, MachineSecurityInspectResultV1>;

function viewFor(state: MachineSecurityGradeSpecimenState): MachineSecurityGradeView {
  switch (state) {
    case 'offline': return { kind: 'offline' };
    case 'reading': return { kind: 'reading' };
    case 'failed': return { kind: 'failed', message: 'hetzner-fsn1 refused the read.', onRetry: () => undefined };
    case 'guest': return { kind: 'ready', result: RESULTS.toFix, checkedAt: CHECKED_AT };
    case 'hostedAgain': return { kind: 'ready', result: RESULTS.hosted, checkedAt: CHECKED_AT };
    case 'checking': case 'checkFailed': return { kind: 'ready', result: RESULTS.incomplete, checkedAt: CHECKED_AT };
    default: return { kind: 'ready', result: RESULTS[state], checkedAt: CHECKED_AT };
  }
}

// The administrator check on the Not checked section: idle, running, and refused.
function administratorCheckFor(state: MachineSecurityGradeSpecimenState): MachineSecurityAdministratorCheckControl {
  return { onCheck: () => undefined, checking: state === 'checking', question: null,
    failure: state === 'checkFailed' ? 'hetzner-fsn1 refused the administrator check.' : null };
}

/** Machine → Security's grade summary in each state, on the production component. */
export function MachineSecurityGradeSpecimen(props: Readonly<{ state: MachineSecurityGradeSpecimenState }>) {
  const view = viewFor(props.state);
  return (
    <ItemList testID="machine-security-grade-specimen">
      <PageHeader title={machine} description={t('machineDetailPage.security.description', { machine })} />
      <MachineSecurityGradeSummary view={view} machineName={machine} updates={view.kind === 'ready' ? view.result.updates : null}
        fix={{ onFix: () => undefined, onRecover: () => undefined, onRecheck: () => undefined, busy: false, checking: props.state === 'hostedAgain', canFix: props.state !== 'guest', canRecheck: true }}
        administratorCheck={administratorCheckFor(props.state)} firewallFix={props.state.startsWith('hosted') ? 'sandbox' : 'offer'} />
    </ItemList>
  );
}
