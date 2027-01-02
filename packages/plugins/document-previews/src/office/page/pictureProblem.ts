import { isPluginError, projectPluginFailureText } from '@happier-dev/plugin-sdk';
import { isMachineRequestReachabilityFailureV1, isMachineTransferReachabilityFailureCodeV1 } from '@happier-dev/plugin-sdk/protocol';

import { documentFailureCode } from '../../preview.js';
import { isPptxPictureRefusal } from '../pptxPicture.js';
import { isOfficeRefusal } from '../refusal.js';

/** Why a picture or its description isn't in the file: Happier's own sentence, or the page's words for it. */
export type PictureProblem = Readonly<{ words: string }>
    | Readonly<{ copy: 'officePage.pictureKind' | 'officePage.pictureNotTaken' | 'officePage.notSentYet' | 'officePage.couldNotCheck' | 'typing.unreachable' | 'typing.notSaved' }>;

export function pictureProblem(error: unknown): PictureProblem {
    const code = documentFailureCode(error, '');
    if (code === 'office_pptx_image_kind') return { copy: 'officePage.pictureKind' };
    if (isPptxPictureRefusal(code)) return { copy: 'officePage.pictureNotTaken' };
    if (code === 'action_outcome_unknown') return { copy: 'officePage.couldNotCheck' };
    // Happier says what is wrong in the person's language, for example which computer is offline.
    if (isPluginError(error) && error.message.trim() && error.message !== code && !isOfficeRefusal(code)) {
        return { words: projectPluginFailureText(new Error(error.message)) };
    }
    const reached = !isMachineRequestReachabilityFailureV1(error) && !isMachineTransferReachabilityFailureCodeV1(code)
        && !(isPluginError(error) && error.diagnostics?.some(entry => entry.code.endsWith(':machine_unavailable')));
    // The App turned the press away before anything was sent, though the computer answers.
    if (reached && code === 'unavailable') return { copy: 'officePage.notSentYet' };
    return { copy: reached ? 'typing.notSaved' : 'typing.unreachable' };
}

/** The computer wasn't asked: nothing is wrong with the picture, so the same press can work later. */
export function pictureCanWait(problem: PictureProblem): boolean {
    return 'words' in problem || problem.copy === 'typing.unreachable' || problem.copy === 'officePage.notSentYet';
}
