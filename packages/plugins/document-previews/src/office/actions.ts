import { OFFICE_ACTION_IDS } from './officeActionIds.js';
import { betterOfficeDependencyId, betterOfficeWordReaderId } from './betterOffice.js';
import { type OfficeChangeRecord, type OfficeEditResult, type OfficeInspectResult, OfficeEditInputSchema, OfficeEditResultSchema, OfficeInspectInputSchema, OfficeInspectResultSchema } from './contracts.js';
import { editOffice, inspectOffice } from './engine.js';
import { withRefusalWords } from './refusal.js';

export { OfficeChangeSchema, OfficeEditInputSchema, OfficeEditResultSchema, OfficeInspectInputSchema, OfficeInspectResultSchema } from './contracts.js';
export type { OfficeChange, OfficeEditInput, OfficeEditResult, OfficeInspectInput, OfficeInspectResult } from './contracts.js';

export { OFFICE_ACTION_IDS, OFFICE_ACTION_REFS } from './officeActionIds.js';

function publicOfficeResult<T extends OfficeInspectResult | OfficeEditResult>(result: T): T {
    if (!('change' in result) || !result.change) return result;
    const record: OfficeChangeRecord = result.change;
    const { previousPictureParts: _localParts, ...change } = record;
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
        confirmation: {
            title: { key: 'plugins.documentPreviews.office.confirmEdit', fallback: 'Make this change in the file?' },
            // What the person decides on: the file, the place and what will stand there. Ids and hashes stay in the details.
            inputFields: [
                { path: 'address.source.path', title: { key: 'plugins.documentPreviews.office.approvalFile', fallback: 'File' } },
                { path: 'address.label', title: { key: 'plugins.documentPreviews.office.approvalPlace', fallback: 'Place' } },
                { path: 'operations.[].cells.[].ref', title: { key: 'plugins.documentPreviews.office.approvalCell', fallback: 'Cell' }, lead: true },
                { path: 'operations.[].cells.[].was', title: { key: 'plugins.documentPreviews.office.approvalNow', fallback: 'Now' }, lead: true },
                { path: 'operations.[].cells.[].value', title: { key: 'plugins.documentPreviews.office.approvalValue', fallback: 'New value' }, lead: true },
                { path: 'operations.[].match', title: { key: 'plugins.documentPreviews.office.approvalReplaces', fallback: 'Replaces' }, lead: true },
                { path: 'operations.[].text', title: { key: 'plugins.documentPreviews.office.approvalText', fallback: 'New words' }, lead: true },
                { path: 'operations.[].image.path', title: { key: 'plugins.documentPreviews.office.approvalPicture', fallback: 'New picture' }, lead: true },
                { path: 'operations.[].description', title: { key: 'plugins.documentPreviews.office.approvalDescription', fallback: 'Picture description' }, lead: true },
            ],
        },
        hostAccess: [writeAccess, stagedAccess, processAccess],
        inputSchema: OfficeEditInputSchema,
        resultSchema: OfficeEditResultSchema,
        run: withRefusalWords(async (...args: Parameters<typeof editOffice>) => publicOfficeResult(await editOffice(...args))),
    },
} as const;
