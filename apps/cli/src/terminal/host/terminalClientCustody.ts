import { basename } from 'node:path';
import { processInstanceFingerprintMatches, readProcessInstanceFingerprintSync } from '@happier-dev/cli-common/processInstance';
import { captureProcessBirthWitness, compareProcessBirth, inspectProcessBirthWitness, type ProcessBirthWitness } from '@/daemon/processIdentity';
import { readProcessRunState } from '@/daemon/processRunState';
import { terminateProcessTree } from '@/processes/terminate/terminateProcessTree';
import type { HerdrProcessInfo } from '@/integrations/herdr/client';
import { logger } from '@/ui/logger';
import { readProcessCensus } from '@/processes/census/processCensus';
import { ancestorsOf, indexCensus } from '@/processes/tree/processTree';
import { withBorrowedTerminalClientCustody, type BorrowedTerminalClientDescendant, type TerminalAttachmentId } from '@/terminal/attachment/terminalAttachmentInfo';
import type { BorrowedTerminalProcessIdentity } from './borrowedTerminalProcess';

/** Native process custody is independent of the borrowed shell's lifetime. */
export async function readTerminalClientProcessState(identity: BorrowedTerminalClientDescendant): Promise<'alive' | 'dead' | 'unknown'> {
    if ('start' in identity) {
        const { status } = await inspectProcessBirthWitness(identity);
        if (status === 'same') return 'alive';
        return status === 'unknown' ? 'unknown' : 'dead';
    }
    const state = await readProcessRunState(identity.pid);
    if (state === 'dead' || state === 'zombie') return 'dead';
    if (identity.processInstanceFingerprint === null) return 'unknown';
    const fingerprint = readProcessInstanceFingerprintSync(identity.pid, { expectedFingerprint: identity.processInstanceFingerprint });
    if (!fingerprint) return 'unknown';
    return processInstanceFingerprintMatches(identity.processInstanceFingerprint, fingerprint) ? 'alive' : 'dead';
}

async function admitTerminalClient(target: BorrowedTerminalClientDescendant): Promise<ProcessBirthWitness | null> {
    // Capture a native birth before checking a predecessor's portable identity.
    // A later census must never adopt that PID afresh.
    const witness = 'start' in target ? target : await captureProcessBirthWitness(target.pid);
    const state = await readTerminalClientProcessState(target);
    if (state === 'dead') return null;
    if (state !== 'alive' || !witness) throw new Error('terminal_native_client_custody_unknown');
    return witness;
}

export async function retireTerminalClientProcess(identity: BorrowedTerminalProcessIdentity, custody?: Readonly<{
    retainedDescendants: readonly BorrowedTerminalClientDescendant[];
    retainDescendants: (descendants: readonly BorrowedTerminalClientDescendant[]) => Promise<void>;
}>): Promise<void> {
    const retained = new Map<number, BorrowedTerminalClientDescendant>((custody?.retainedDescendants ?? []).map(member => [member.pid, member]));
    const liveTargets: ProcessBirthWitness[] = [];
    const primary = await admitTerminalClient(identity);
    if (primary) liveTargets.push(primary);
    for (const target of retained.values()) {
        if ('processInstanceFingerprint' in target && (target.ancestryUnverified || target.processInstanceFingerprint === null)) continue;
        const witness = await admitTerminalClient(target);
        if (witness) liveTargets.push(witness);
    }
    if (liveTargets.length === 0) {
        await verifyTerminalClientExit([...retained.values()]);
        return;
    }
    const result = await terminateProcessTree({
        targets: liveTargets,
        verifyDescendantsBeforeSignal: true,
        ...(custody ? { retainBeforeSignal: async (witnesses: readonly ProcessBirthWitness[]) => {
            for (const witness of witnesses) {
                if (primary && compareProcessBirth(primary, { status: 'same', witness }).status === 'same') continue;
                retained.set(witness.pid, witness);
            }
            await custody.retainDescendants([...retained.values()]);
        } } : {}),
    });
    if (result.status !== 'complete') throw Object.assign(new Error('terminal_native_client_exit_unverified'), { result });
    await verifyTerminalClientExit([...retained.values()]);
}

async function verifyTerminalClientExit(targets: readonly BorrowedTerminalClientDescendant[]): Promise<void> {
    for (const target of targets) {
        if (await readTerminalClientProcessState(target) !== 'dead') throw new Error('terminal_native_client_exit_unverified');
    }
}

export async function retireBorrowedTerminalClient(input: Readonly<{
    happyHomeDir: string;
    sessionId: string;
    attachmentId: TerminalAttachmentId;
    identity: BorrowedTerminalProcessIdentity;
    capturedDescendants?: readonly BorrowedTerminalClientDescendant[];
}>): Promise<void> {
    const status = await withBorrowedTerminalClientCustody(input, custody => retireTerminalClientProcess(input.identity, custody));
    if (status === 'absent') await verifyTerminalClientExit([input.identity, ...(input.capturedDescendants ?? [])]);
}

/** Compare the complete, already platform-normalized native invocation. */
export function matchesTerminalClientInvocation(
    argv: readonly string[],
    invocation: Readonly<{ command: string; args: readonly string[] }>,
): boolean {
    return argv[0] === invocation.command
        && argv.length === invocation.args.length + 1
        && invocation.args.every((argument, index) => argv[index + 1] === argument);
}

/** Invocation is the exact, already platform-normalized private attach preparation. */
export async function proveTerminalClientCustody(input: Readonly<{
    launcher: BorrowedTerminalProcessIdentity;
    processes: HerdrProcessInfo;
    invocation: Readonly<{ command: string; args: readonly string[] }>;
}>): Promise<boolean> {
    const reject = (reason: string): false => {
        logger.infoFile('[terminal] Native client custody refused', {
            reason, launcherPid: input.launcher.pid, shellPid: input.processes.shellPid,
            expectedExecutable: basename(input.invocation.command.replaceAll('\\', '/')),
            expectedArgvLength: input.invocation.args.length + 1,
        });
        return false;
    };
    if (await readTerminalClientProcessState(input.launcher) !== 'alive') return reject('launcher_not_alive');
    if (!input.processes.shellPid) return reject('missing_shell');
    const snapshot = await readProcessCensus({ freshness: 'fresh', fields: [] });
    if (snapshot.status !== 'ok') return reject('ancestry_unavailable');
    const processTree = indexCensus(snapshot.rows);
    const descendsFrom = (pid: number, ancestor: number): boolean => pid === ancestor
        || ancestorsOf(processTree, pid).some(row => row.pid === ancestor);
    const foreground = input.processes.foregroundProcesses;
    const launcher = foreground.find(process => process.pid === input.launcher.pid);
    if (!launcher || !launcher.argv.some(arg => basename(arg) === 'terminal_launch_spec_runner.cjs')) return reject('launcher_not_foreground');
    if (!descendsFrom(input.launcher.pid, input.processes.shellPid)) return reject('launcher_not_within_shell');
    if (foreground.some(process => !descendsFrom(process.pid, input.launcher.pid)
        && !descendsFrom(input.launcher.pid, process.pid))) return reject('unrelated_foreground_process');
    const native = foreground.some(process => process.pid !== input.launcher.pid
        && descendsFrom(process.pid, input.launcher.pid)
        && matchesTerminalClientInvocation(process.argv, input.invocation));
    if (!native) return reject('native_invocation_not_observed');
    return await readTerminalClientProcessState(input.launcher) === 'alive' || reject('launcher_changed');
}
