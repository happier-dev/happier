import * as React from 'react';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { prepareSessionSpawnStartV1 } from '@happier-dev/protocol/sessions/creation/projectSessionSpawnStartV1';
import type { MachineSpawnReadinessV1 } from '@happier-dev/protocol/machines/machineSpawnReadinessV1';

import { useDiscussionCrewStartPreviews } from '@/components/discussions/useDiscussionCrewStartPreviews';
import { resolveSessionStartPreview, type SessionStartPreview } from '@/components/sessions/new/resolveSessionStartPreview';
import { useManagedSessionDefaults } from '@/hooks/teams/useManagedSessionDefaults';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';

import { useVisibleTaskJoin, type VisibleTaskJoinPreview, type VisibleTaskRecipientLeftOut } from './useVisibleTaskJoin';

type Delivery = { kind: 'taken' } | { kind: 'notTaken' | 'notDelivered'; reason: string };
type JoinInput = Parameters<typeof useVisibleTaskJoin<Delivery>>[0];
type Target = VisibleTaskJoinPreview['target'];
type Choice = Readonly<{ agentId: string; name: string; target: Target }>;
type AskIdentity = Readonly<{ by: string; at: number; to: string; task: JoinInput['taskRef'] }>;
type Preview = { kind: 'ready'; preview: VisibleTaskJoinPreview; agentName: string };
type ReadState =
    | { kind: 'off' }
    | { kind: 'reading' }
    | { kind: 'failed'; reason: string }
    | { kind: 'noComputer'; readiness: MachineSpawnReadinessV1['status'] }
    | Preview;
export type OpenWorkState = Exclude<ReadState, Preview>
    | { kind: 'ready'; preview: VisibleTaskJoinPreview; start: SessionStartPreview };
export type OpenWorkResult =
    | { kind: 'taken' }
    | { kind: 'audienceChanged' }
    | { kind: 'notStarted'; reason: string }
    | { kind: 'notTaken' | 'notDelivered'; reason: string; session: SessionAddress };

const OFF = { kind: 'off' } as const;
const EMPTY_RECIPIENTS: readonly VisibleTaskRecipientLeftOut[] = [];

function useStartPreview(scope: JoinInput['taskRef']['scope'], ready: Preview | null): SessionStartPreview | null {
    const preview = ready?.preview;
    const targetKey = preview ? buildBackendTargetKeyV2(preview.target) : '';
    const defaults = useManagedSessionDefaults({
        serverId: scope.serverId, teamId: null, agentTargetKey: targetKey,
        access: preview?.startInput.initialAccess, enabled: preview !== undefined,
    }).read;
    const rows = React.useMemo((): Parameters<typeof useDiscussionCrewStartPreviews>[1] => {
        if (!ready || defaults.status !== 'ready') return [];
        const { preview, agentName } = ready;
        const prepared = prepareSessionSpawnStartV1(preview.startInput, {
            managed: defaults.context, routingFor: () => undefined, deferredRouting: true,
        });
        return prepared.ok ? [{ crewRowId: 'task', target: preview.target, agentName, computer: preview.computer,
            documents: {}, prepared }] : [];
    }, [defaults, ready]);
    const starts = useDiscussionCrewStartPreviews(scope, rows);
    return ready ? starts.get('task') ?? resolveSessionStartPreview({
        target: ready.preview.target, computer: ready.preview.computer, agentName: ready.agentName,
    }) : null;
}

export function useTaskOpenWork(input: JoinInput & Readonly<{
    askIdentity: AskIdentity | null;
    offeredBy: string | null;
    choices: readonly Choice[];
}>) {
    const { askIdentity, offeredBy, choices, taskRef } = input;
    const join = useVisibleTaskJoin(input);
    const latestJoin = React.useRef(join);
    latestJoin.current = join;
    const selection = React.useRef<object | null>(null);
    const [read, setRead] = React.useState<{ ask: AskIdentity; state: ReadState } | null>(null);
    const [result, setResult] = React.useState<{
        ask: AskIdentity; pendingAsker: string | null; leftOut: readonly VisibleTaskRecipientLeftOut[];
    } | null>(null);
    const observed = read && read.ask === askIdentity ? read.state : OFF;
    const start = useStartPreview(taskRef.scope, observed.kind === 'ready' ? observed : null);
    const state: OpenWorkState = observed.kind === 'ready' && start
        ? { kind: 'ready', preview: observed.preview, start } : observed.kind === 'ready' ? OFF : observed;

    /** Changes only with the ask or the agents on offer: the page reads again whenever it does. */
    const choose = React.useCallback(async (agentId: string | null): Promise<void> => {
        const selected = agentId === null ? undefined : choices.find(choice => choice.agentId === agentId);
        if (!selected || !askIdentity || !offeredBy) {
            selection.current = null;
            latestJoin.current.cancelPreview();
            setRead(null);
            return;
        }
        const ticket = {};
        selection.current = ticket;
        setRead({ ask: askIdentity, state: { kind: 'reading' } });
        const preview = await latestJoin.current.preview(selected.target);
        if (selection.current !== ticket) return;
        if (preview.kind === 'ready') {
            const targetKey = buildBackendTargetKeyV2(preview.preview.target);
            const agentName = choices.find(choice => buildBackendTargetKeyV2(choice.target) === targetKey)?.name ?? selected.name;
            setRead({ ask: askIdentity, state: { ...preview, agentName } });
        } else {
            setRead({ ask: askIdentity, state: preview.kind === 'noUsableComputer'
                ? { kind: 'noComputer', readiness: preview.readiness } : preview });
        }
    }, [askIdentity, choices, offeredBy]);

    async function take(): Promise<OpenWorkResult> {
        if (!askIdentity || observed.kind !== 'ready' || (!offeredBy && !(result?.ask === askIdentity && result.pendingAsker !== null))) {
            return { kind: 'notStarted', reason: 'stale_surface' };
        }
        const pendingAsker = askIdentity.by;
        const ticket = selection.current;
        setResult(previous => ({
            ask: askIdentity, pendingAsker, leftOut: previous?.ask.task === taskRef ? previous.leftOut : EMPTY_RECIPIENTS,
        }));
        const outcome = await join.start();
        const taken = outcome.kind === 'entry' && outcome.result.kind === 'taken';
        setResult(previous => ({
            ask: askIdentity,
            pendingAsker: 'session' in outcome && outcome.session && !taken ? pendingAsker : null,
            leftOut: outcome.leftOut ?? (previous?.ask.task === taskRef ? previous.leftOut : EMPTY_RECIPIENTS),
        }));
        if (outcome.kind === 'audienceChanged') {
            if (selection.current === ticket) setRead({ ask: askIdentity, state: { ...observed, preview: outcome.preview } });
            return { kind: 'audienceChanged' };
        }
        if (outcome.kind === 'entry') {
            if (outcome.result.kind !== 'taken') return { ...outcome.result, session: outcome.session };
            if (selection.current === ticket) setRead(null);
            return outcome.result;
        }
        return outcome.session
            ? { kind: 'notTaken', reason: outcome.reason, session: outcome.session }
            : { kind: 'notStarted', reason: outcome.reason };
    }

    return {
        openWork: { choose, state, take },
        leftOut: result?.ask.task === taskRef ? result.leftOut : EMPTY_RECIPIENTS,
        pendingAsker: result?.ask === askIdentity ? result.pendingAsker : null,
        leaveClaim: join.leave,
    };
}
