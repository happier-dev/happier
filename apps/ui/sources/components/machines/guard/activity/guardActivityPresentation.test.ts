import { describe, expect, it } from 'vitest';
import { MachineGuardActivityRowV1Schema } from '@happier-dev/protocol/machines/guard/activityV1';
import { GuardKeepReasonV1Schema } from '@happier-dev/protocol/machines/guard/guardViewV1';

import { describeGuardActivityRow, groupGuardActivityByDay, summarizeGuardActivity } from './guardActivityPresentation';
import { formatMachineBytes } from '@/components/machines/vitals/machineVitalsPresentation';
import { guardKeepReasonLabel, guardLevelWord } from '../guardPresentation';
import { t } from '@/text';

describe('Guard Activity presentation data', () => {
    it('names an idle Machine terminal from its Machine when the receipt contains the historical terminal key', () => {
        const terminalKey = 'machine-shell:9f442ac9:70fdceb2';
        const receipt = MachineGuardActivityRowV1Schema.parse({
            v: 1, id: 'idle-terminal', at: 1, kind: 'closed_terminal', rule: 'idle_terminals',
            subject: { kind: 'terminal', terminalKey, label: terminalKey, idleMs: 360_000 },
            outcome: 'done', attribution: { kind: 'unknown' },
        });
        const title = describeGuardActivityRow(receipt, 'Lima · 9f44').title;
        expect(title).toContain(t('machineDetailPage.terminalSheetTitle', { machine: 'Lima · 9f44' }));
        expect(title).not.toContain(terminalKey);
        const namedReceipt = { ...receipt, subject: { kind: 'terminal' as const, terminalKey, label: 'Build shell', idleMs: 360_000 } };
        expect(describeGuardActivityRow(namedReceipt, 'Lima · 9f44').title).toContain('Build shell');
    });

    it('localizes an untitled Session while preserving a saved receipt title', () => {
        const receipt = (title: string | null) => MachineGuardActivityRowV1Schema.parse({
            v: 1, id: 'untitled', at: 1, kind: 'stopped_session', rule: 'idle_sessions',
            subject: { kind: 'session', sessionId: '3f9a0c21', title }, outcome: 'done', attribution: { kind: 'unknown' },
        });
        expect(describeGuardActivityRow(receipt(null)).title).toBe(t('machineGuard.activity.kinds.stoppedSession', { title: t('session.untitled') }));
        expect(describeGuardActivityRow(receipt('Saved title')).title).toBe(t('machineGuard.activity.kinds.stoppedSession', { title: 'Saved title' }));
    });
    it('keeps reclaimed housekeeping and emptied Trash as decimal disk bytes beside binary freed memory', () => {
        const receipt = (kind: 'housekeeping' | 'stopped_session' | 'trash_emptied', freedBytes: number, undoneAt?: number) => MachineGuardActivityRowV1Schema.parse({
            v: 1, id: kind, at: 1000, kind, rule: kind === 'stopped_session' ? 'idle_sessions' : 'housekeeping',
            subject: kind === 'stopped_session' ? { kind: 'session', sessionId: 'session', title: 'Build' }
                : kind === 'housekeeping' ? { kind: 'housekeeping', logs: 4, recordings: 1, trashEntries: 2 }
                : { kind: 'trash', items: 3 },
            outcome: 'done', attribution: { kind: 'unknown' }, freedBytes, ...(undoneAt === undefined ? {} : { undoneAt }),
        });
        const housekeeping = receipt('housekeeping', 1_000_000_000);
        const memory = receipt('stopped_session', 1024 ** 3);
        const trash = receipt('trash_emptied', 2_000_000_000);
        const entries = [housekeeping, memory, trash, receipt('housekeeping', 9_000_000_000, 2000), receipt('stopped_session', 1024 ** 3, 2000)];
        expect(summarizeGuardActivity(entries).freedBytes).toBe(1024 ** 3);
        expect(groupGuardActivityByDay(entries)[0]?.freedMemoryBytes).toBe(1024 ** 3);
        for (const entry of [housekeeping, trash]) expect(describeGuardActivityRow(entry).figure).toBe(
            t('machineGuard.activity.freed', { amount: formatMachineBytes(entry.freedBytes!, 'storage') }),
        );
        expect(describeGuardActivityRow(memory).figure).toBe(t('machineGuard.activity.freed', { amount: formatMachineBytes(1024 ** 3, 'memory') }));
        expect(describeGuardActivityRow(entries[3]!).figure).toBeNull();
    });
    it('explains a pressure episode by the time it had lasted when the receipt was written, not by its absolute start', () => {
        const at = Date.UTC(2026, 9, 20, 14, 30);
        const entry = MachineGuardActivityRowV1Schema.parse({
            v: 1, id: 'pressure', at, kind: 'stopped_session', rule: 'memory_guard',
            subject: { kind: 'session', sessionId: 'session', title: 'Build' }, outcome: 'done', attribution: { kind: 'unknown' },
            trigger: { level: 'elevated', sinceMs: at - 2 * 60_000 },
        });
        expect(describeGuardActivityRow(entry).reason).toBe(t('machineGuard.activity.trigger', {
            level: guardLevelWord('elevated'), duration: t('machineVitals.alerts.durations.minutes', { minutes: 2 }) }));
    });
    it('says a near-ceiling notice left the Session running, and only a reached ceiling says it was stopped', () => {
        const ceiling = (kind: 'ceiling_near' | 'ceiling_reached') => describeGuardActivityRow(MachineGuardActivityRowV1Schema.parse({
            v: 1, id: kind, at: 1000, kind, rule: 'ceiling', subject: { kind: 'session', sessionId: 'session', title: 'Build' },
            outcome: 'done', attribution: { kind: 'unknown' },
        })).reason;
        expect(ceiling('ceiling_reached')).toBe(t('machineGuard.activity.because.ceiling'));
        expect(ceiling('ceiling_near')).toBe(t('machineGuard.activity.because.ceiling_near'));
        expect(ceiling('ceiling_near')).not.toBe(ceiling('ceiling_reached'));
    });
    it('says why a stop did not happen in words, for every reason the machine can send, and never shows the reason itself', () => {
        const describe = (kind: 'stop_failed' | 'stopped_left_behind' | 'stopped_session' | 'system_oom_kill', note: string) => describeGuardActivityRow(MachineGuardActivityRowV1Schema.parse({
            v: 1, id: 'receipt', at: 1000, kind, rule: kind === 'stopped_left_behind' ? 'left_behind' : kind === 'system_oom_kill' ? 'system' : 'idle_sessions',
            subject: kind === 'stopped_left_behind' ? { kind: 'processes', count: 2 } : { kind: 'session', sessionId: 'session', title: 'Build' },
            outcome: kind === 'stop_failed' ? 'failed' : 'done', attribution: { kind: 'unknown' }, note,
            wayBack: [{ label: 'resume', actionId: 'session.open', input: { sessionId: 'session' } }],
        }));
        const stopFailed = (note: string) => describe('stop_failed', note);
        // Left running on purpose: it never stopped, so there is nothing to resume.
        expect(stopFailed('activity_changed')).toMatchObject({ reason: t('machineGuard.activity.because.activity_changed'), wayBack: [] });
        for (const code of GuardKeepReasonV1Schema.options.filter(option => option !== 'stop_failed')) {
            expect(stopFailed(code)).toMatchObject({ reason: t('machineGuard.activity.because.left_running', { reason: guardKeepReasonLabel(code) }), wayBack: [] });
        }
        expect(stopFailed('identity_changed, identity_changed').reason).toBe(stopFailed('identity_changed').reason);
        // Any other reason, also one a newer machine sends, reads as one plain sentence and keeps its way back.
        for (const code of ['native_stop_failed', 'stop_marker_unavailable', 'identity_changed, gone_before', 'reason_of_a_newer_machine']) {
            expect(stopFailed(code)).toMatchObject({ reason: t('machineGuard.activity.because.stop_failed'), wayBack: [{ label: 'resume' }] });
        }
        expect(describe('stopped_left_behind', 'not_confirmed, reason_of_a_newer_machine').reason).toBe([t('machineGuard.activity.because.left_behind'),
            t('machineProcesses.results.skipped', { count: 2, reason: guardKeepReasonLabel('stop_failed') })].join(' · '));
        expect(describe('stopped_session', 'Memory measurement unavailable').reason).toBe(t('machineGuard.activity.because.idle_sessions'));
        expect(describe('system_oom_kill', 'This Session ran out of memory.').reason).toBe(t('machineGuard.activity.because.system_oom_kill'));
    });
    it.each(['too_many_open_files', 'no_ptys', 'process_limit', 'out_of_memory', 'other'] as const)(
        'preserves the typed %s start failure and next step without diagnostic prose', failureReason => {
            const nextStep = failureReason === 'no_ptys' ? 'close_idle_terminals' : 'review_processes';
            const entry = MachineGuardActivityRowV1Schema.parse({
                v: 1, id: 'failed-resume', at: 1, kind: 'start_failed', rule: 'idle_sessions',
                subject: { kind: 'session', sessionId: 'session', title: 'Build' },
                outcome: 'failed', attribution: { kind: 'unknown' },
                failure: { reason: failureReason }, nextStep,
                note: 'Could not resume: spawn-rejected',
            });

            const model = describeGuardActivityRow(entry);

            expect(model).toMatchObject({
                tone: 'danger',
                startFailure: {
                    reasonKey: `machineGuard.activity.startFailure.${failureReason}`,
                    nextStepKey: `machineGuard.activity.nextStep.${nextStep}`,
                },
            });
            expect(model.reason).toBeNull();
        },
    );

    it('counts under "In Trash" only the items still there, not moves the Trash has since emptied', () => {
        const moved = (id: string, items: number, inTrashBytes: number) => MachineGuardActivityRowV1Schema.parse({
            v: 1, id, at: 1, kind: 'trash_moved', rule: 'approved_proposal',
            subject: { kind: 'trash', items }, outcome: 'done', attribution: { kind: 'unknown' }, inTrashBytes,
        });
        const summary = summarizeGuardActivity([moved('emptied', 6, 0), moved('kept', 2, 4_096)]);

        expect(summary).toMatchObject({ inTrashBytes: 4_096, trashItems: 2 });
        expect(summarizeGuardActivity([moved('emptied', 6, 0)])).toMatchObject({ inTrashBytes: 0, trashItems: 0 });
    });
});
