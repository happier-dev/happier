import * as React from 'react';
import { deriveAutomationDefinitionDisplayV1 } from '@happier-dev/protocol/automations/automationDefinitionDisplayV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { addWorkflowTrigger, updateWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { formatCheckNumber } from './checkFormat';
import type { CheckPreviewRead } from './useCheckPreview';
import { readHomeCheckChange, useHomeCheckSave } from './useHomeCheck';
import { AT_ONCE, buildCheckMessage, buildHomeCheckWrite, buildViewCheckWrite, defaultCheckSchedule, homeCheckSchedule, isCheckOn, readCheckGranularity, renderCheckMessage, suggestCheckLimit, suggestCheckSide,
    type CheckPeriod, type CheckSide, type ViewCheckMissing, type ViewCheckRecord, type ViewCheckValue } from './viewCheck';

export type WindowCheckRecord = Extract<ViewCheckRecord, { kind: 'window' }>;

const MISSING = { limit: 'viewChecks.needsLimit', machine: 'viewChecks.needsMachine', schedule: 'viewChecks.needsSchedule', second_limit: 'viewChecks.secondLimitCloser' } as const satisfies Record<Exclude<ViewCheckMissing, 'too_often'>, string>;

export function defaultCheckTexts(name: string, side: CheckSide, limit: number | null) {
    const shown = limit === null ? '…' : formatCheckNumber(limit);
    return { title: limit === null ? name : t('viewChecks.defaultTitle', { name, side, limit: shown }), words: t('viewChecks.messageWords', { side, limit: shown }).replace('….', '…') };
}

/** The number leads the message; the words after it are the person's to change. */
export const checkMessageWith = (words: string) => buildCheckMessage(value => t('viewChecks.message', { value, words }), t('viewChecks.value'));

/** A check's message as it arrives, with the number it was about; its usual words unless somebody wrote others. */
export function checkMessageOf(own: ViewCheckValue['message'] | null, rule: Readonly<{ side: CheckSide; limit: string }>, value: string): string {
    return renderCheckMessage(own ?? checkMessageWith(t('viewChecks.messageWords', rule)), value);
}

/** Only what somebody wrote: words that just repeat the rule follow it. A message of another shape stays as it is until it is replaced. */
function readOwnTexts(name: string, { side, limit, title, message }: ViewCheckValue) {
    const usual = defaultCheckTexts(name, side, limit);
    const { text } = message.document;
    const lead = checkMessageWith('').document.text;
    const words = text.startsWith(lead) ? text.slice(lead.length) : null;
    return { title: title === usual.title ? null : title, words: words === usual.words ? null : words, kept: words === null ? message : null };
}

/**
 * A check while somebody changes it, and the one save behind it: its window and its own page both use this, so what needs
 * an approval, what is refused and what is written is the same wherever it is changed.
 */
export function useCheckEdit(props: Readonly<{
    artifactId: string;
    name: string;
    /** Null for a check that isn't saved yet. */
    record: WindowCheckRecord | null;
    lifetime: ServerAccountScopeLifetime | null;
    /** The Home the person addressed; without one the active Home's own list is read again after a write. */
    accountLifetime?: ServerAccountScopeLifetime;
    read: Pick<CheckPreviewRead, 'source' | 'machineId' | 'homeCanLook'>;
    /** The numbers a new check's limit is suggested from. */
    periods: readonly CheckPeriod[] | null;
    /** What the Home does needs an approval that only the desktop and phone apps can give. */
    canApprove: boolean;
}>) {
    const { artifactId, name, record, lifetime, accountLifetime, read, periods, canApprove } = props;
    const stored = record?.value ?? null;
    const notifyOnMissingUpdates = stored?.notifyOnMissingUpdates;
    const investigation = record?.looker === 'computer' ? record.value.investigation : undefined;
    const [chosenSide, setSide] = React.useState<CheckSide | undefined>(stored?.side);
    const side = React.useMemo(() => chosenSide ?? suggestCheckSide(periods ?? []), [chosenSide, periods]);
    // undefined: nobody chose a limit yet, so the window suggests one from the numbers.
    const [chosenLimit, setLimit] = React.useState<number | null | undefined>(stored?.limit);
    const suggested = React.useMemo(() => periods ? suggestCheckLimit(periods, side) : null, [periods, side]);
    const limit = chosenLimit === undefined ? suggested : chosenLimit;
    const texts = React.useMemo(() => defaultCheckTexts(name, side, limit), [name, side, limit]);
    const [own, setOwn] = React.useState<ReturnType<typeof readOwnTexts>>(() => record?.looker === 'computer' ? readOwnTexts(name, record.value) : { title: null, words: null, kept: null });
    const [sendTo, setSendTo] = React.useState(record?.looker === 'computer' ? record.value.sendTo : []);
    const [care, setCare] = React.useState(stored?.care ?? AT_ONCE);
    const [chosenWhen, setWhen] = React.useState(stored?.when ?? null);
    const { source } = read;
    const granularity = source ? readCheckGranularity(source) : 'day';
    const defaultWhen = React.useMemo(() => defaultCheckSchedule(granularity), [granularity]);
    const machineId = read.machineId ?? (record?.looker === 'computer' ? record.machineId : null);
    // The Home tells the phone and the Inbox itself; another place to send to is only reached from a computer.
    const homeCanLook = read.homeCanLook && sendTo.length === 0;
    const [computerInstead, setComputerInstead] = React.useState(false);
    // A saved check stays with who looks for it.
    const home = record ? record.looker === 'home' : homeCanLook && !(computerInstead && machineId !== null);
    const ownWhen = chosenWhen ?? defaultWhen;
    const when = React.useMemo(() => home ? homeCheckSchedule(ownWhen) : ownWhen, [home, ownWhen]);
    const [enabled, setEnabled] = React.useState(record ? isCheckOn(record.set) : true);
    const [status, setStatus] = React.useState<string | null>(null);
    const [pending, setPending] = React.useState<'save' | 'stop' | 'undo' | null>(null);

    const value = React.useMemo<ViewCheckValue>(() => ({ side, limit, title: own.title?.trim() ? own.title : texts.title,
        message: own.kept ?? checkMessageWith(own.words?.trim() ? own.words : texts.words), sendTo, when, care,
        notifyOnMissingUpdates, investigation }), [side, limit, own, texts, sendTo, when, care, notifyOnMissingUpdates, investigation]);
    const byComputer = React.useMemo(() => source ? buildViewCheckWrite(source, value, machineId) : null, [source, value, machineId]);
    const byHome = React.useMemo(() => home && (source || record)
        ? buildHomeCheckWrite({ side, limit, when, care, notifyOnMissingUpdates }) : null,
    [home, source, record, side, limit, when, care, notifyOnMissingUpdates]);
    const built = home ? byHome : byComputer;
    const { add: addHome, change: changeHome } = useHomeCheckSave(artifactId, lifetime);
    const homeRecord = record?.looker === 'home' ? record : null;
    const changes = homeRecord && byHome?.ready ? readHomeCheckChange(homeRecord, byHome, enabled) : null;
    // What the Home does is what the person approved, and the old rule counts until they approve the new one.
    const asks = !changes?.needsApproval ? null : !changes.rule || !changes.on || !enabled ? t('viewChecks.approve')
        : homeRecord?.value.limit != null && homeRecord.value.limit !== limit ? t('viewChecks.approveLimit', { limit: formatCheckNumber(homeRecord.value.limit) }) : t('viewChecks.approveRule');
    const locked = homeRecord !== null && !canApprove;
    const missing = built && !built.ready && built.missing !== 'too_often' ? t(MISSING[built.missing]) : null;
    // What was last saved, so that a page showing the check in place knows whether there is something to save.
    const [saved, setSaved] = React.useState(() => ({ side, limit, when, care }));
    const changed = !sameStrictJsonValue(saved, { side, limit, when, care }, { omitUndefinedObjectMembers: true });
    const edit = React.useCallback(<Args extends readonly unknown[]>(set: (...args: Args) => void) => (...args: Args) => { setStatus(null); set(...args); }, []);
    const onSideChange = React.useMemo(() => edit(setSide), [edit]);
    const onCareChange = React.useMemo(() => edit(setCare), [edit]);
    const onLimitChange = React.useMemo(() => edit((next: number | null) => { setSide(side); setLimit(next); }), [edit, side]);
    const onSecondLimitChange = React.useMemo(() => edit((secondLimit: number) => setCare(current => ({ ...current, secondLimit }))), [edit]);

    const act = React.useCallback(async (kind: 'save' | 'stop' | 'undo', run: () => Promise<unknown>, fallback: string) => {
        setPending(kind);
        setStatus(null);
        try {
            // Saying no to the review is no failure: the check stays as it is.
            if (await run() === false) return false;
            if (!accountLifetime) fireAndForget(sync.refreshAutomations());
            return true;
        } catch (error) {
            setStatus(resolveWorkflowProblemPresentation(error).message || fallback);
            return false;
        } finally {
            setPending(null);
        }
    }, [accountLifetime]);
    /** True once it is saved. */
    const save = React.useCallback(async () => {
        const run = byHome?.ready ? () => homeRecord ? changeHome(homeRecord, byHome, enabled) : addHome(byHome, name)
            : home || !byComputer?.ready ? null : () => {
                const { write } = byComputer;
                // A saved name can't follow a later limit, so it is the View's alone.
                if (!record) return addWorkflowTrigger({ ...write, display: deriveAutomationDefinitionDisplayV1({ title: name }) }, { accountLifetime });
                const { enabled: _enabled, ...trigger } = write.trigger;
                return updateWorkflowTrigger({ automationId: record.set.automationId, triggerId: record.triggerId, expectedRevision: record.set.revision,
                    patch: { target: write.target, project: write.project, trigger, enabled, executionTarget: write.executionTarget,
                        inputs: write.inputs } }, { accountLifetime });
            };
        if (!run || !await act('save', run, t('viewChecks.saveFailed'))) return false;
        setSaved({ side, limit, when, care });
        return true;
    }, [home, byHome, byComputer, homeRecord, addHome, changeHome, act, record, name, enabled, accountLifetime, side, limit, when, care]);
    return { side, limit, texts, own, setOwn, sendTo, setSendTo, care, when, home, homeCanLook, computerInstead, setComputerInstead, machineId, enabled, setEnabled,
        value, byComputer, built, asks, locked, missing, changed, status, pending, act, save, addHome, onSideChange, onCareChange, onLimitChange, onSecondLimitChange,
        // The Home keeps its clock times in UTC, but the person's own zone stays theirs.
        onWhenChange: (next: typeof when) => setWhen(home ? { ...next, timezone: ownWhen.timezone } : next) };
}
