import { questionSet } from '@/components/tools/renderers/workflow/questionSet';

/** Ends the running set once Send is through with it: nothing on its way, nothing refused or unclear, no answer still held. */
export function putAwayFinishedQuestions(): void {
    const { entries } = questionSet.readState();
    const through = entries.every(({ sending, outcome, answered }) =>
        !sending && (outcome === null ? answered === 0 : outcome !== 'unconfirmed' && typeof outcome !== 'object'));
    if (through && entries.some(({ outcome }) => outcome !== null)) questionSet.close();
}
