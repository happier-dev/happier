import type { ManagedMachineFullV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { ManagedGuestDiagnosticsV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { BugReportMachineDiagnosticsSnapshotSchema } from '@happier-dev/protocol/bugs/reports/machineDiagnostics';
import type { ManagedNativeBootstrapIO } from '../../systemTasks/kinds/managedMachineEnrollment.js';
import { buildDedicatedDaemonInvocationCommand, buildInstalledHappierInvocationCommand } from '../../systemTasks/ssh/remoteBootstrapCommandBuilder.js';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DoctorSnapshotSchema } from '@happier-dev/protocol/diagnostics/doctorSnapshot';

type GuestDiagnosticsNative = Pick<ManagedNativeBootstrapIO, 'exec'>;

/** Explicit finite read: the installed collector owns selection, redaction and tail budgets. */
export async function readManagedGuestDiagnostics(input: Readonly<{
    machine: ManagedMachineFullV1; requesterAccountId: string | undefined; requestId?: string;
    native?: GuestDiagnosticsNative | (() => Promise<GuestDiagnosticsNative | undefined>); signal?: AbortSignal;
}>): Promise<ManagedGuestDiagnosticsV1> {
    const unavailable = (code: string, phase: string, exitCode?: number): ManagedGuestDiagnosticsV1 => ({
        status: 'unavailable', code, phase,
        ...(input.requestId ? { requestId: input.requestId } : {}),
        ...(exitCode !== undefined ? { exitCode } : {}),
    });
    if (input.requesterAccountId !== input.machine.custodianAccountId) return unavailable('permission_denied', 'guest_custody');
    if (!input.machine.enrolledMachineId) return unavailable('guest_not_enrolled', 'guest_identity');
    if (!input.machine.resource || !input.native) return unavailable('provider_unavailable', 'guest_transport');
    const dedicated = input.machine.enrollmentIdentity?.kind === 'dedicatedDaemonUser';
    const channel = input.machine.guestCli?.channel === 'alpha' ? input.machine.guestCli.channel : undefined;
    const command = buildInstalledHappierInvocationCommand({ args: ['doctor', '--json', '--include-daemon-log'], channel });
    try {
        input.signal?.throwIfAborted();
        const native = typeof input.native === 'function' ? await input.native() : input.native;
        if (!native) return unavailable('provider_unavailable', 'guest_transport');
        const result = await native.exec({ command: dedicated ? buildDedicatedDaemonInvocationCommand(command, channel) : command,
            allowWake: false, signal: input.signal });
        if (result.status !== 0) return unavailable('remote_command_failed', 'guest_collection', result.status);
        let value: unknown;
        try { value = JSON.parse(result.stdout); } catch { return unavailable('invalid_action_output', 'guest_output'); }
        const parsed = BugReportMachineDiagnosticsSnapshotSchema.safeParse(value);
        // Pre-collector CLIs ignore --include-daemon-log and return ordinary
        // doctor output. Name that unsupported capability without exposing it.
        if (!parsed.success && DoctorSnapshotSchema.safeParse(value).success) return unavailable('guest_cli_incompatible', 'guest_capability');
        if (!parsed.success) return unavailable('invalid_action_output', 'guest_output');
        const { daemonState, sessionDiagnostics } = parsed.data;
        if (!daemonState?.machineId) return unavailable('guest_identity_unavailable', 'guest_identity');
        if (daemonState.machineId !== input.machine.enrolledMachineId) return unavailable('resource_mismatch', 'guest_identity');
        return { status: 'collected', snapshot: { daemonState, sessionDiagnostics } };
    } catch (error) {
        input.signal?.throwIfAborted();
        return unavailable(readActionErrorCodeV1(error) ?? 'action_failed', 'guest_collection');
    }
}
