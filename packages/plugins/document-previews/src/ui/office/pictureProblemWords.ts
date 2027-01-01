import { pictureProblem, type PictureProblem } from '../../office/page/pictureProblem.js';
import type { useDocumentPreviewCopy } from '../copy.js';

export function pictureProblemWords(copy: ReturnType<typeof useDocumentPreviewCopy>, problem: PictureProblem): string {
    return 'words' in problem ? problem.words : copy(problem.copy);
}

/** Why what the person typed about a picture isn't in the file. */
export function descriptionNotSaved(copy: ReturnType<typeof useDocumentPreviewCopy>, error: unknown): string {
    const problem = pictureProblem(error);
    return 'words' in problem ? `${copy('officePage.wordsNotSaved')} ${problem.words}`
        : copy(problem.copy === 'typing.unreachable' ? problem.copy : 'officePage.wordsNotSaved');
}
