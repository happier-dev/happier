import type { HandoffImportResultV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { int as zInt, literal as zLiteral, minLength as zMinLength, nonnegative as zNonnegative, number as zNumber, optional as zOptional, refine as zRefine, strictObject as zStrictObject, string as zString } from 'zod/mini';

import { hasClaudeProviderIdentityValue } from '../../../../protocol/providerIdentity.js';
import type { ClaudeExternalSessionSource } from '../external/source.js';

export const ClaudeSessionBundleSchema = zStrictObject({
    agentId: zLiteral('claude'),
    remoteSessionId: zString().check(zRefine(hasClaudeProviderIdentityValue, {
        message: 'Claude handoff bundle requires a vendor session id',
    })),
    transcriptBase64: zOptional(zString()),
    transcriptFile: zOptional(zStrictObject({
        t: zLiteral('happier.handoff.file.v1'),
        filePath: zString().check(zMinLength(1)),
        offsetBytes: zNumber().check(zInt(), zNonnegative()),
        sizeBytes: zNumber().check(zInt(), zNonnegative()),
    })),
}).check(zRefine((bundle) => Boolean(bundle.transcriptBase64) !== Boolean(bundle.transcriptFile), { message: 'Claude handoff bundle requires exactly one transcript source' }));

export type ClaudeHandoffBundleFile = Readonly<{
    t: 'happier.handoff.file.v1';
    filePath: string;
    offsetBytes: number;
    sizeBytes: number;
}>;

export type ClaudeSessionBundle = Readonly<{
    agentId: 'claude';
    remoteSessionId: string;
}> & (
    | Readonly<{ transcriptBase64: string; transcriptFile?: never }>
    | Readonly<{ transcriptFile: ClaudeHandoffBundleFile; transcriptBase64?: never }>
);

export type ImportedClaudeSessionHandoffBundle = HandoffImportResultV1 & Readonly<{
    directSource: ClaudeExternalSessionSource;
}>;
