import type {
    TerminalStreamReadResponse as ProtocolTerminalStreamReadResponse,
} from '@happier-dev/protocol/terminal/stream';

import { decodeBase64 } from '@/encryption/base64';

import type {
    TerminalStreamBytesFrame,
    TerminalStreamFrame,
    TerminalStreamReadResponse,
} from './model';

export type TerminalBase64BytesFrameInput = Readonly<{
    t: 'bytes';
    terminalId: string;
    seq: number;
    byteOffset: number;
    byteLength: number;
    encoding: 'base64';
    data: string;
}>;

export function mapTerminalBytesFrame(frame: TerminalBase64BytesFrameInput): TerminalStreamBytesFrame {
    const bytes = decodeBase64(frame.data, 'base64');
    if (bytes.byteLength !== frame.byteLength) {
        throw new Error(`Terminal byte frame byteLength mismatch: expected ${frame.byteLength}, decoded ${bytes.byteLength}`);
    }

    return {
        t: 'bytes',
        terminalId: frame.terminalId,
        seq: frame.seq,
        byteOffset: frame.byteOffset,
        byteLength: frame.byteLength,
        bytes,
        source: 'byte-stream',
    };
}

export function mapTerminalByteStreamReadResponse(response: ProtocolTerminalStreamReadResponse): TerminalStreamReadResponse {
    if (!response.ok) {
        return {
            ok: false,
            code: response.code,
            message: response.message,
        };
    }

    const frames: TerminalStreamFrame[] = [];
    for (const frame of response.frames) {
        if (frame.t === 'legacyOnly') {
            return { ok: false, code: 'terminal_byte_stream_unavailable', message: frame.reason };
        }
        if (frame.t === 'bytes') {
            frames.push(mapTerminalBytesFrame(frame));
            continue;
        }
        if (frame.t === 'gap') {
            frames.push({
                t: 'gap',
                terminalId: frame.terminalId,
                droppedBefore: frame.droppedBeforeByteOffset,
                reason: frame.reason,
            });
            continue;
        }
        if (frame.t === 'url') {
            frames.push({
                t: 'url',
                terminalId: frame.terminalId,
                byteOffset: frame.byteOffset,
                url: frame.url,
                kind: frame.kind,
                suggestOpen: frame.suggestOpen,
            });
            continue;
        }
        if (frame.t === 'exit') {
            frames.push({
                t: 'exit',
                terminalId: frame.terminalId,
                byteOffset: frame.byteOffset,
                exitCode: frame.exitCode,
                signal: frame.signal,
                ...(frame.detached ? { detached: true as const } : {}),
            });
        }
    }

    return {
        ok: true,
        terminalId: response.terminalId,
        mode: 'byte-offset',
        frames,
        nextCursor: response.nextByteOffset,
        done: response.done,
        ...(response.holdForOutput ? { holdForOutput: true } : {}),
        outputRetention: { mode: 'byte-offset', retainedFromCursor: response.droppedBeforeByteOffset,
            availableCursor: response.availableByteOffset, truncated: response.droppedBeforeByteOffset > 0 },
    };
}
