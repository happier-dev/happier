import { createHash } from 'node:crypto';

export type AcpToolIdentity = Readonly<{
    callLocalId: string;
    resultLocalId: string;
}>;

type AcpToolIdentityInput = Readonly<{
    sessionId: string;
    turnId: string | null;
    sidechainId: string | null;
    toolCallId: string;
}>;

type OpaqueIdentityPart = string | null | undefined;

function assertNonBlankOpaqueIdentity(name: string, value: string): void {
    if (value.trim().length === 0) {
        throw new Error(`ACP tool ${name} identity must be non-empty`);
    }
}

function isAsciiString(value: string): boolean {
    for (let i = 0; i < value.length; i += 1) {
        if (value.charCodeAt(i) >= 0x80) return false;
    }
    return true;
}

function encodeLengthDelimited(parts: readonly OpaqueIdentityPart[]): Buffer {
    let totalBytes = 0;
    const lengths: number[] = new Array(parts.length);
    const prefixes: string[] = new Array(parts.length);
    for (let i = 0; i < parts.length; i += 1) {
        const part = parts[i];
        if (part === undefined) {
            lengths[i] = -1;
            prefixes[i] = 'u:';
            totalBytes += 2;
        } else if (part === null) {
            lengths[i] = -2;
            prefixes[i] = 'n:';
            totalBytes += 2;
        } else {
            const byteLen = Buffer.byteLength(part, 'utf8');
            const prefix = `s${byteLen}:`;
            lengths[i] = byteLen;
            prefixes[i] = prefix;
            totalBytes += prefix.length + byteLen;
        }
    }
    const out = Buffer.allocUnsafe(totalBytes);
    let offset = 0;
    for (let i = 0; i < parts.length; i += 1) {
        const prefix = prefixes[i]!;
        offset += out.write(prefix, offset, 'utf8');
        const byteLen = lengths[i]!;
        if (byteLen > 0) {
            offset += out.write(parts[i] as string, offset, 'utf8');
        }
    }
    return out;
}

function operationalId(domain: 'call' | 'result', encodedIdentity: Buffer): string {
    const digest = createHash('sha256')
        .update(`happier-acp-tool-${domain}-v1\0`, 'utf8')
        .update(encodedIdentity)
        .digest('base64url');
    return `acp-${domain}-v1:${digest}`;
}

export function createAcpToolIdentity(input: AcpToolIdentityInput): AcpToolIdentity {
    assertNonBlankOpaqueIdentity('session', input.sessionId);
    if (input.turnId !== null) assertNonBlankOpaqueIdentity('turn', input.turnId);
    assertNonBlankOpaqueIdentity('call', input.toolCallId);
    if (input.sidechainId !== null) {
        assertNonBlankOpaqueIdentity('sidechain', input.sidechainId);
    }
    const encodedIdentity = encodeLengthDelimited([
        input.sessionId,
        input.turnId,
        input.sidechainId,
        input.toolCallId,
    ]);
    return Object.freeze({
        callLocalId: operationalId('call', encodedIdentity),
        resultLocalId: operationalId('result', encodedIdentity),
    });
}

/** A source log knows a call but not the host turn that ran it, so its replay names the call as its own turn. */
export function createReplayedAcpToolIdentity(input: Omit<AcpToolIdentityInput, 'turnId'>): AcpToolIdentity {
    return createAcpToolIdentity({ ...input, turnId: input.toolCallId });
}

/** Correlation for provider updates, which carry a call ID but omit its turn. */
export function createAcpProviderCallKey(input: Pick<AcpToolIdentityInput, 'sessionId' | 'sidechainId' | 'toolCallId'>): string {
    const side = input.sidechainId;
    if (side === null) {
        return `s${input.sessionId.length}:${input.sessionId}n:s${input.toolCallId.length}:${input.toolCallId}`;
    }
    return `s${input.sessionId.length}:${input.sessionId}s${side.length}:${side}s${input.toolCallId.length}:${input.toolCallId}`;
}

export function createAcpTurnIdentity(input: Readonly<{
    sessionId: string;
    turnId: string;
    /** `undefined` denotes every sidechain; `null` denotes only the main turn. */
    sidechainId?: string | null;
}>): string {
    assertNonBlankOpaqueIdentity('session', input.sessionId);
    assertNonBlankOpaqueIdentity('turn', input.turnId);
    const side = input.sidechainId;
    if (side !== undefined && side !== null) {
        assertNonBlankOpaqueIdentity('sidechain', side);
    }
    if (
        isAsciiString(input.sessionId)
        && isAsciiString(input.turnId)
        && (side === undefined || side === null || isAsciiString(side))
    ) {
        const sidePart = side === undefined ? 'u:' : side === null ? 'n:' : `s${side.length}:${side}`;
        return `s${input.sessionId.length}:${input.sessionId}s${input.turnId.length}:${input.turnId}${sidePart}`;
    }
    return encodeLengthDelimited([input.sessionId, input.turnId, side]).toString('latin1');
}
