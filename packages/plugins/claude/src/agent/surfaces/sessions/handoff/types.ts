import type { HandoffImportResultV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { array as zArray, boolean as zBoolean, int as zInt, literal as zLiteral, minLength as zMinLength, nonnegative as zNonnegative, nullable as zNullable, number as zNumber, optional as zOptional, refine as zRefine, strictObject as zStrictObject, string as zString } from 'zod/mini';

import { hasClaudeProviderIdentityValue } from '../../../../protocol/providerIdentity.js';
import type { ClaudeExternalSessionSource } from '../external/source.js';

const ClaudeHandoffBundleFileSchema = zStrictObject({
    t: zLiteral('happier.handoff.file.v1'),
    filePath: zString().check(zMinLength(1)),
    offsetBytes: zNumber().check(zInt(), zNonnegative()),
    sizeBytes: zNumber().check(zInt(), zNonnegative()),
});

export function isClaudeHandoffSubagentFileName(name: string): boolean {
    return /^agent-[a-zA-Z0-9][a-zA-Z0-9_-]*\.(?:jsonl|meta\.json)$/.exec(name)?.[0] === name;
}

const ClaudeSubagentFileSchema = zStrictObject({
    name: zString().check(zRefine(isClaudeHandoffSubagentFileName)),
    contentFile: zNullable(zStrictObject({
        ...ClaudeHandoffBundleFileSchema.shape,
        optionalSnapshot: zOptional(zLiteral(true)),
    })),
});

export const ClaudeSessionBundleSchema = zStrictObject({
    agentId: zLiteral('claude'),
    remoteSessionId: zString().check(zRefine(hasClaudeProviderIdentityValue, {
        message: 'Claude handoff bundle requires a vendor session id',
    })),
    transcriptBase64: zOptional(zString()),
    transcriptFile: zOptional(ClaudeHandoffBundleFileSchema),
    subagentFiles: zOptional(zArray(ClaudeSubagentFileSchema).check(zRefine(files =>
        new Set(files.map(file => file.name.toLowerCase())).size === files.length))),
    subagentFilesIncomplete: zOptional(zBoolean()),
}).check(zRefine((bundle) => Boolean(bundle.transcriptBase64) !== Boolean(bundle.transcriptFile), { message: 'Claude handoff bundle requires exactly one transcript source' }));

export type ClaudeSubagentHandoffFile = Readonly<ReturnType<typeof ClaudeSubagentFileSchema.parse>>;

export type ClaudeSessionBundle = Readonly<ReturnType<typeof ClaudeSessionBundleSchema.parse>>;

export type ImportedClaudeSessionHandoffBundle = HandoffImportResultV1 & Readonly<{
    directSource: ClaudeExternalSessionSource;
}>;
