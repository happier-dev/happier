import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';

const unreadable = 'This file can’t be read as an Office file.';
const placeGone = 'This place is no longer in the file, so the file stays as it was.';
const changedSince = 'The file has changed since it was read, so it stays as it is.';
const notPossible = 'This change can’t be made here, so the file stays as it was.';
const toolStopped = 'The tool for Office files stopped before it was done, so the file stays as it was.';

/** The file is the one that was read, but a call gave something else as what stands at the place now. */
export const otherPresentContent = 'The file doesn’t hold what was given as its present content here, so it stays as it is. An Agent reads the place again first.';
/** The words are right, but the question would show another paragraph than the page does, or none. */
export const otherParagraphName = 'Nothing was changed. The question didn’t name this paragraph the way the page does, so the Agent has to read the place again and pass it on unchanged.';

// Every code here is thrown before the file is written.
const words: Readonly<Record<string, string>> = {
    'locked-target': 'This part of the file is protected, so the file stays as it was.',
    office_macros: 'This workbook has macros, so the file stays as it was.',
    office_password: 'This file has a password, so it can’t be read or changed here.',
    office_sheet_not_found: placeGone,
    UNKNOWN_SHEET: placeGone,
    UNKNOWN_REF: placeGone,
    STALE_TARGET: changedSince,
    hash_mismatch: changedSince,
    UNSUPPORTED_TARGET: notPossible,
    office_format_unsupported: notPossible,
    office_no_changes: 'The file already says this, so nothing was changed.',
    office_invalid_workbook: unreadable,
    office_invalid_document: unreadable,
    UNSUPPORTED_FORMAT: unreadable,
    unreadableFile: unreadable,
    encryptedFile: 'This file has a password, so it can’t be read or changed here.',
    macroFile: 'This presentation has macros, so the file stays as it was.',
    placeNotFound: placeGone,
    notAPicture: 'There is no picture at this place, so the file stays as it was.',
    layoutOrMasterPicture: 'This picture belongs to the slide’s layout and can’t be changed here, so the file stays as it was.',
    office_pptx_modify_protected: 'This presentation is protected against changes, so the file stays as it was.',
    office_pptx_image_kind: 'Only a PNG, JPEG or GIF picture can go in here, so the file stays as it was.',
    unsupportedImage: 'This picture can’t be used here, so the file stays as it was.',
    office_checkout_unavailable: 'This folder can’t be opened on the computer right now.',
    office_change_not_found: 'This change is no longer kept, so it can’t be taken back or made again.',
    office_engine_unavailable: 'The tool for Office files isn’t ready on this computer.',
    office_engine_failed: toolStopped,
    office_engine_incomplete: toolStopped,
    office_engine_invalid_result: toolStopped,
    UNEXPECTED_EDIT: toolStopped,
    VERIFY_FAILED: toolStopped,
    FAILED: toolStopped,
};

/** The person's page says these in the person's language, by their code. */
export function isOfficeRefusal(code: string): boolean {
    return Object.hasOwn(words, code);
}

/** The approval card and the Agent show an Action's own words; a bare code reads there as "No reason was recorded". */
export function withRefusalWords<Input extends unknown[], Result>(run: (...input: Input) => Promise<Result>) {
    return async (...input: Input): Promise<Result> => {
        try {
            return await run(...input);
        } catch (error) {
            if (!isPluginError(error) || error.message !== error.code || !Object.hasOwn(words, error.code)) throw error;
            throw new PluginError({ ...error.data, message: words[error.code] }, { cause: error });
        }
    };
}
