import * as React from 'react';
import {
    projectTriggerDispositionTrailV1,
    type AutomationTriggerDispositionCodeV1,
    type AutomationTriggerDispositionEntryV1,
    type AutomationTriggerDispositionTrailV1,
} from '@happier-dev/protocol/automations/automationTriggerDispositionV1';

export type TriggerDispositionTrail = AutomationTriggerDispositionTrailV1;
export type TriggerDispositionCode = AutomationTriggerDispositionCodeV1;
export type TriggerDispositionEntry = AutomationTriggerDispositionEntryV1;

type Listed = ReadonlyMap<string, readonly string[]>;
type Report = (automationId: string, runIds: readonly string[] | null) => void;
type DispositionMap = ReadonlyMap<string, TriggerDispositionTrail>;
type ReportDispositions = (triggerId: string, trail: TriggerDispositionTrail | null) => void;

const NO_RUNS: ReadonlySet<string> = new Set();
const NO_DISPOSITIONS: DispositionMap = new Map();
const ListedContext = React.createContext<ReadonlySet<string>>(NO_RUNS);
const ReportContext = React.createContext<Report | null>(null);
const DispositionsContext = React.createContext<DispositionMap>(NO_DISPOSITIONS);
const ReportDispositionsContext = React.createContext<ReportDispositions | null>(null);

/**
 * Projects a bounded UI trigger disposition trail from canonical server disposition facts,
 * preserving the E2EE Content locked boundary for viewers without decryption keys.
 */
export function projectUiTriggerDispositionTrail(params: Readonly<{
    triggerId: string;
    automationId?: string;
    entries: readonly TriggerDispositionEntry[];
    canDecryptContent: boolean;
    sourceUnavailable?: Readonly<{ code?: string; observedAt: number }> | null;
    limit?: number;
}>): TriggerDispositionTrail {
    return projectTriggerDispositionTrailV1(params);
}

/**
 * The Runs an open trigger History lists, for the Work pane's other Run list: a Run already shown
 * under its trigger is not shown a second time under "Writes here". It only carries what History
 * renders; both lists keep reading their own windows.
 */
export function SessionTriggerHistoryScope(props: Readonly<{ children: React.ReactNode }>) {
    const [byAutomation, setByAutomation] = React.useState<Listed>(() => new Map());
    const [byTriggerDisposition, setByTriggerDisposition] = React.useState<DispositionMap>(() => new Map());
    const report = React.useCallback<Report>((automationId, runIds) => {
        setByAutomation((current) => {
            const known = current.get(automationId);
            if (runIds === null ? known === undefined : known?.join('\u0000') === runIds.join('\u0000')) return current;
            const next = new Map(current);
            if (runIds === null) next.delete(automationId);
            else next.set(automationId, runIds);
            return next;
        });
    }, []);
    const reportDispositions = React.useCallback<ReportDispositions>((triggerId, trail) => {
        setByTriggerDisposition((current) => {
            const known = current.get(triggerId);
            if (trail === null && known === undefined) return current;
            const next = new Map(current);
            if (trail === null) next.delete(triggerId);
            else next.set(triggerId, trail);
            return next;
        });
    }, []);
    const listed = React.useMemo(() => new Set([...byAutomation.values()].flat()), [byAutomation]);
    return (
        <ReportContext.Provider value={report}>
            <ReportDispositionsContext.Provider value={reportDispositions}>
                <DispositionsContext.Provider value={byTriggerDisposition}>
                    <ListedContext.Provider value={listed}>{props.children}</ListedContext.Provider>
                </DispositionsContext.Provider>
            </ReportDispositionsContext.Provider>
        </ReportContext.Provider>
    );
}

/** History mounts this for the Runs it lists; unmounting (the History closing) releases them. */
export function useReportTriggerHistoryRuns(automationId: string, runIds: readonly string[]): void {
    const report = React.useContext(ReportContext);
    const signature = runIds.join('\u0000');
    React.useEffect(() => {
        report?.(automationId, signature === '' ? [] : signature.split('\u0000'));
        return () => report?.(automationId, null);
    }, [automationId, report, signature]);
}

export function useReportTriggerDispositions(triggerId: string, trail: TriggerDispositionTrail | null): void {
    const report = React.useContext(ReportDispositionsContext);
    React.useEffect(() => {
        report?.(triggerId, trail);
        return () => report?.(triggerId, null);
    }, [triggerId, report, trail]);
}

export function useTriggerDispositionTrail(triggerId: string): TriggerDispositionTrail | null {
    return React.useContext(DispositionsContext).get(triggerId) ?? null;
}

export function useRunsListedInTriggerHistory(): ReadonlySet<string> {
    return React.useContext(ListedContext);
}
