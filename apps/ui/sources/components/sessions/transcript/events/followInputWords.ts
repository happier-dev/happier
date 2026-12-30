import type { SessionFollowInputV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import type { WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';

import { describeWorkKind } from '@/components/sessions/work/workerKindGlyphs';
import { workerUpdateFallbackTitle } from '@/components/sessions/work/workerUpdateTitle';
import { describeWorkerUpdateHeadline, describeWorkerUpdateState } from '@/components/work/status/resolveWorkStatusTone';
import { followInputNeedsYou } from '@/sync/domains/session/input/hostAuthoredInput';
import { t } from '@/text';

/** The Session a followed update comes from; null when its source is a Run. */
export function readFollowInputSourceSessionId(input: SessionFollowInputV1): string | null {
    return 'sourceSessionId' in input.original ? input.original.sourceSessionId : null;
}

function followSourceName(input: SessionFollowInputV1, sessionTitle: string | null): string | null {
    return 'sourceSessionId' in input.original ? sessionTitle : describeWorkKind(input.original.source.kind);
}

/** The words of a followed update's own notice: "From Prepare the weekend itinerary". */
export function describeFollowInputSource(input: SessionFollowInputV1, sessionTitle: string | null): string {
    const name = followSourceName(input, sessionTitle);
    return name ? t('message.provenanceFrom', { source: name }) : t('message.provenanceFromOtherSession');
}

function followInputStateWord(input: SessionFollowInputV1): string | null {
    const word = (ownerState: Extract<WorkerUpdateV1, { workerKind: 'session' }>['ownerState']) =>
        describeWorkerUpdateState({ workerKind: 'session', ownerState, wake: 'finished' });
    if (followInputNeedsYou(input)) return word('needs_input');
    if ('sourceTurn' in input.original) {
        const { status } = input.original.sourceTurn;
        return word(status === 'completed' ? 'settled' : status);
    }
    if (!('event' in input)) return null;
    if (input.event.kind === 'helper_quiet') return t('sessionWork.workerUpdate.state.quiet');
    return input.event.kind === 'finished' ? word('settled') : input.event.kind === 'stalled' ? word('stalled') : null;
}

/**
 * One line for a followed update where its row is only named (the jump marks, the queue): the head of its report card,
 * "Prepare the weekend itinerary finished". The input's own text is written for the Agent.
 */
export function describeFollowInputLine(
    input: SessionFollowInputV1,
    sessionTitle: string | null,
    card: WorkerUpdateV1 | undefined,
): string {
    if (card) {
        const title = (card.workerKind === 'session' ? sessionTitle : null) ?? workerUpdateFallbackTitle(card);
        return `${title} ${describeWorkerUpdateHeadline(card, { title })}`;
    }
    const name = followSourceName(input, sessionTitle);
    const state = followInputStateWord(input);
    return name && state ? `${name} ${state}` : describeFollowInputSource(input, sessionTitle);
}
