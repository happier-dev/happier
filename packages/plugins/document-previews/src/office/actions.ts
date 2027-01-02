import type { PluginActionDeclaration } from '@happier-dev/plugin-sdk/actions';
import { OFFICE_ACTION_IDS } from './officeActionIds.js';
import { betterOfficeDependencyId, betterOfficeWordReaderId } from './betterOffice.js';
import { type OfficeChangeRecord, type OfficeInspectResult, OfficeEditInputSchema, OfficeEditResultSchema, OfficeInspectInputSchema, OfficeInspectResultSchema, OfficeSettleInputSchema, OfficeSettleResultSchema, type OfficeSettleResult } from './contracts.js';
import { editOffice, inspectOffice, settleOffice } from './engine.js';
import { withRefusalWords } from './refusal.js';

export { OfficeChangeSchema, OfficeEditInputSchema, OfficeEditResultSchema, OfficeInspectInputSchema, OfficeInspectResultSchema, OfficeSettleResultSchema } from './contracts.js';
export type { OfficeChange, OfficeEditInput, OfficeEditResult, OfficeInspectInput, OfficeInspectResult } from './contracts.js';

export { OFFICE_ACTION_IDS, OFFICE_ACTION_REFS } from './officeActionIds.js';

function publicOfficeResult<T extends OfficeInspectResult | OfficeSettleResult>(result: T): T {
    if (!('change' in result) || !result.change) return result;
    const record: OfficeChangeRecord = result.change;
    const { previousPictureParts: _localParts, groupOrder: _groupOrder, ...change } = record;
    return { ...result, change };
}

const readAccess = 'office-workspace-read';
const writeAccess = 'office-workspace-write';
const stagedAccess = 'office-private-files';
const processAccess = 'office-engine-process';

export const officeHostAccess = [
    { id: readAccess, capability: 'filesystem', reason: 'Read the selected workbook on its computer.',
        scope: { locations: [{ root: 'workspace' }], access: ['read'] } },
    { id: writeAccess, capability: 'filesystem', reason: 'Replace the selected workbook using its opened version.',
        scope: { locations: [{ root: 'workspace' }], access: ['read', 'write'] } },
    { id: stagedAccess, capability: 'filesystem', reason: 'Stage a private workbook copy and retain the two versions for review.',
        scope: { locations: [{ root: 'pluginData', pathPrefix: 'office' }], access: ['read', 'write'] } },
    { id: processAccess, capability: 'process', reason: 'Run the managed BetterOffice file engine.',
        scope: { executables: [
            { kind: 'managedDependency', id: betterOfficeDependencyId },
            { kind: 'managedDependency', id: betterOfficeWordReaderId },
        ] } },
] as const;

const editHint = {
    title: { key: 'plugins.documentPreviews.office.edit', fallback: 'Change Office file' },
    description: { key: 'plugins.documentPreviews.office.editHelp', fallback: 'Give the place in the file and each new value or text, and what is there now: for a cell as “was”, its stored value, or “=” and its formula; for a paragraph or a slide’s text as the place’s “text”. Change one sheet per call. Paragraphs and slides in the operations count from 1. For a paragraph, a slide’s text or a picture, read the place first and give the answer’s “operationPlace” unchanged as the operation’s place. If the file has changed, read the place again first. To take an earlier change back or make it again, send the place and the value it should have. Keep, Undo and Apply again are for the person at the file.' },
};
type Confirmation = NonNullable<PluginActionDeclaration['confirmation']>;
/** What will be written, read from the operations themselves. Ids and hashes stay in the details. */
const writtenFields = [
    { path: 'operations.[].sheet', title: { key: 'plugins.documentPreviews.office.approvalSheet', fallback: 'Sheet' }, lead: true },
    // The page's own count. A date or a signature has none there and goes by its words alone.
    { path: 'operations.[].place.shownAs.paragraph', title: { key: 'plugins.documentPreviews.office.approvalParagraph', fallback: 'Paragraph' }, lead: true },
    { path: 'operations.[].place.shownAs.under', title: { key: 'plugins.documentPreviews.office.approvalHeading', fallback: 'Under the heading' }, lead: true },
    { path: 'operations.[].place.slideNumber', title: { key: 'plugins.documentPreviews.office.approvalSlide', fallback: 'Slide' }, lead: true },
    { path: 'operations.[].place.picture', title: { key: 'plugins.documentPreviews.office.approvalPictureNow', fallback: 'Picture on the slide' }, lead: true },
    { path: 'operations.[].cells.[].ref', title: { key: 'plugins.documentPreviews.office.approvalCell', fallback: 'Cell' }, lead: true },
    { path: 'operations.[].cells.[].was', title: { key: 'plugins.documentPreviews.office.approvalNow', fallback: 'Now' }, lead: true },
    { path: 'operations.[].place.text', title: { key: 'plugins.documentPreviews.office.approvalNow', fallback: 'Now' }, lead: true },
    { path: 'operations.[].cells.[].value', title: { key: 'plugins.documentPreviews.office.approvalValue', fallback: 'New value' }, lead: true },
    { path: 'operations.[].match', title: { key: 'plugins.documentPreviews.office.approvalReplaces', fallback: 'Replaces' }, lead: true },
    { path: 'operations.[].text', title: { key: 'plugins.documentPreviews.office.approvalText', fallback: 'New words' }, lead: true },
    { path: 'operations.[].image.path', title: { key: 'plugins.documentPreviews.office.approvalPicture', fallback: 'New picture' }, lead: true },
    // The picture's own data never reads as text.
    { path: 'operations.[].image.kind', title: { key: 'plugins.documentPreviews.office.approvalPicture', fallback: 'New picture' }, lead: true, valueLabels: {
        sent: { key: 'plugins.documentPreviews.office.approvalPictureSent', fallback: 'a picture sent with this request' } } },
    { path: 'operations.[].description', title: { key: 'plugins.documentPreviews.office.approvalDescription', fallback: 'Picture description' }, lead: true },
    // The caller's own words for the place: an addition under Details, never the place itself.
    { path: 'address.label', title: { key: 'plugins.documentPreviews.office.approvalPlace', fallback: 'Described as' } },
] satisfies Confirmation['inputFields'];
const editConfirmation = {
    title: { key: 'plugins.documentPreviews.office.confirmEdit', fallback: 'Make this change in the file?' },
    inputFields: [{ path: 'address.source.path', title: { key: 'plugins.documentPreviews.office.approvalFile', fallback: 'File' } }, ...writtenFields],
    // A file kept in Happier has no path. It reads by its name.
    variant: { when: { op: 'eq', path: 'address.source.kind', value: 'artifact' }, title: { key: 'plugins.documentPreviews.office.confirmEdit', fallback: 'Make this change in the file?' },
        inputFields: [{ path: 'address.source', title: { key: 'plugins.documentPreviews.office.approvalKeptFile', fallback: 'File kept in Happier' } }, ...writtenFields] },
} satisfies Confirmation;
const defaults = {
    scopes: ['global', 'session', 'workspace', 'machine'], surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
    execution: { target: 'daemon' },
    placementBindings: [],
} as const;

export const officeActions = {
    [OFFICE_ACTION_IDS.inspect]: {
        ...defaults,
        title: { key: 'plugins.documentPreviews.office.inspect', fallback: 'Read Office file' },
        tool: { name: 'office_inspect' },
        cli: { path: ['office', 'inspect'] },
        dangerLevel: 'safe',
        readOnly: true,
        hostAccess: [readAccess, stagedAccess, processAccess],
        inputSchema: OfficeInspectInputSchema,
        resultSchema: OfficeInspectResultSchema,
        run: withRefusalWords(async (...args: Parameters<typeof inspectOffice>) => publicOfficeResult(await inspectOffice(...args))),
    },
    [OFFICE_ACTION_IDS.edit]: {
        ...defaults,
        title: { key: 'plugins.documentPreviews.office.edit', fallback: 'Change Office file' },
        tool: { name: 'office_edit' },
        cli: { path: ['office', 'edit'] },
        dangerLevel: 'writesLocal',
        // On the Office page the person picked the picture or typed the value, and Undo stands beside the result.
        confirmationWhen: { presentUserUi: false },
        confirmation: editConfirmation,
        // An Agent reads this in the Action's input, and again when a call left out the place or a value.
        inputHints: { fields: [{ path: 'address', widget: 'json', ...editHint }, { path: 'operations', widget: 'json', ...editHint }] },
        hostAccess: [writeAccess, stagedAccess, processAccess],
        inputSchema: OfficeEditInputSchema,
        resultSchema: OfficeEditResultSchema,
        run: withRefusalWords(async (...args: Parameters<typeof editOffice>) => publicOfficeResult(await editOffice(...args))),
    },
    [OFFICE_ACTION_IDS.settle]: {
        ...defaults,
        // Only the person's own press on the Office page: a Board button or an Agent's page would ask about a change nobody can see.
        surfaces: ['ui'], personOnly: true,
        title: { key: 'plugins.documentPreviews.office.edit', fallback: 'Change Office file' },
        dangerLevel: 'writesLocal',
        confirmationWhen: { presentUserUi: false },
        confirmation: { title: { key: 'plugins.documentPreviews.office.confirmEdit', fallback: 'Make this change in the file?' } },
        hostAccess: [writeAccess, stagedAccess, processAccess],
        inputSchema: OfficeSettleInputSchema,
        resultSchema: OfficeSettleResultSchema,
        run: withRefusalWords(async (...args: Parameters<typeof settleOffice>) => publicOfficeResult(await settleOffice(...args))),
    },
} as const;
