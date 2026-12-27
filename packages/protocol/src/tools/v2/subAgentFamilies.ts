import { readNonBlankOpaqueIdentifier } from '../../strings/opaqueIdentifier.js';

export const LEGACY_SUBAGENT_TOOL_NAME_ALIASES = ['Task', 'Agent'] as const;

export type LegacySubAgentToolNameAlias = (typeof LEGACY_SUBAGENT_TOOL_NAME_ALIASES)[number];

export const GENERIC_SUBAGENT_TOOL_NAME_ALIASES = ['SubAgent', ...LEGACY_SUBAGENT_TOOL_NAME_ALIASES] as const;

export type GenericSubAgentToolNameAlias = (typeof GENERIC_SUBAGENT_TOOL_NAME_ALIASES)[number];

export function isGenericSubAgentToolName(toolName: string): toolName is GenericSubAgentToolNameAlias {
    return GENERIC_SUBAGENT_TOOL_NAME_ALIASES.includes(toolName as GenericSubAgentToolNameAlias);
}

export function canonicalizeGenericSubAgentToolName(toolName: string): 'SubAgent' | null {
    return isGenericSubAgentToolName(toolName) ? 'SubAgent' : null;
}

export function isSubAgentTranscriptToolName(toolName: string): boolean {
    return toolName === 'SubAgentRun' || isGenericSubAgentToolName(toolName);
}

const SUBAGENT_LAUNCH_RECEIPT_STATUS = 'async_launched';

export function createSubAgentLaunchReceipt(sidechainId: string): Readonly<{
    status: typeof SUBAGENT_LAUNCH_RECEIPT_STATUS;
    sidechainId: string;
}> {
    return { status: SUBAGENT_LAUNCH_RECEIPT_STATUS, sidechainId };
}

function readLinkedSubAgentResultStatus(value: unknown): unknown {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const result = value as Record<string, unknown>;
    return readNonBlankOpaqueIdentifier(result.sidechainId) ? result.status : null;
}

/** A child link with an acknowledged submission. Child execution is recorded separately. */
export function isSubAgentLaunchReceipt(value: unknown): boolean {
    return readLinkedSubAgentResultStatus(value) === SUBAGENT_LAUNCH_RECEIPT_STATUS;
}

export function isSubAgentRunOutcomeUnknown(value: unknown): boolean {
    return readLinkedSubAgentResultStatus(value) === 'unknown';
}
