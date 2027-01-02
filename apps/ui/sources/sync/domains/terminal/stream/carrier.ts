import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import type { TerminalInputEvent as ProtocolTerminalInputEvent } from '@happier-dev/protocol/terminal/input';
import type { MachineTerminalStreamActionIdV1 } from '@happier-dev/protocol/actions/specs/machineTerminalActionIdsV1';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { markRpcRequestDisposition } from '@happier-dev/sync-client';
import { TerminalStreamReadResponseSchema } from '@happier-dev/protocol/terminal/stream';
import { TerminalStreamInputResponseSchema } from '@happier-dev/protocol/terminal/input';
import type { FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';

import {
    machineTerminalStreamReadBytes,
    machineTerminalStreamSendInput,
} from '@/sync/ops/machineTerminal';

import { mapTerminalByteStreamReadResponse } from './frames';
import type {
    TerminalInputEvent,
    TerminalStreamCarrier,
    TerminalStreamReadRequest,
} from './model';

class TerminalStreamInputError extends Error {
    readonly code: string;
    readonly rpcErrorCode: string;

    constructor(code: string, message?: string | null) {
        const resolvedCode = code || 'terminal_input_failed';
        super(message || resolvedCode);
        this.name = 'TerminalStreamInputError';
        this.code = resolvedCode;
        this.rpcErrorCode = resolvedCode;
    }
}

export function readTerminalStreamInputErrorCode(error: unknown): string | null {
    if (error instanceof TerminalStreamInputError) {
        return error.code;
    }
    if (!error || typeof error !== 'object') {
        return null;
    }
    const raw = error as Readonly<{ code?: unknown; errorCode?: unknown }>;
    const rpcErrorCode = readRpcErrorCode(error);
    if (typeof rpcErrorCode === 'string' && rpcErrorCode.trim()) {
        return rpcErrorCode.trim();
    }
    const maybeCode = typeof raw.code === 'string' && raw.code.trim() ? raw.code.trim() : null;
    if (maybeCode) {
        return maybeCode;
    }
    const maybeErrorCode = typeof raw.errorCode === 'string' && raw.errorCode.trim() ? raw.errorCode.trim() : null;
    return maybeErrorCode;
}

type MachineTerminalStreamCarrierOptions = Readonly<{
    machineId: string;
    serverId?: string | null;
    accountId?: string | null;
    sessionId?: string;
    workspaceRefId?: string;
    timeoutMs?: number | null;
    signal?: AbortSignal;
}>;

function toMutableModifiers(modifiers: readonly string[]): ('shift' | 'ctrl' | 'alt' | 'meta')[] {
    return modifiers.filter((modifier): modifier is 'shift' | 'ctrl' | 'alt' | 'meta' => (
        modifier === 'shift' || modifier === 'ctrl' || modifier === 'alt' || modifier === 'meta'
    ));
}

function toProtocolTerminalInputEvent(event: TerminalInputEvent): ProtocolTerminalInputEvent {
    switch (event.t) {
        case 'text':
            return { t: 'text', text: event.text };
        case 'key':
            return { t: 'key', key: event.key, modifiers: toMutableModifiers(event.modifiers) };
        case 'paste':
            return { t: 'paste', text: event.text, bracketed: event.bracketed };
        case 'ime':
            return event.text === undefined
                ? { t: 'ime', phase: event.phase }
                : { t: 'ime', phase: event.phase, text: event.text };
        case 'mouse':
            return event.button === undefined
                ? {
                    t: 'mouse',
                    kind: event.kind,
                    x: event.x,
                    y: event.y,
                    modifiers: toMutableModifiers(event.modifiers),
                }
                : {
                    t: 'mouse',
                    kind: event.kind,
                    button: event.button,
                    x: event.x,
                    y: event.y,
                    modifiers: toMutableModifiers(event.modifiers),
                };
        case 'resize':
            return { t: 'resize', cols: event.cols, rows: event.rows };
    }
}

export function createMachineRpcTerminalStreamCarrier(
    options: MachineTerminalStreamCarrierOptions,
): TerminalStreamCarrier {
    const rpcOptions = { serverId: options.serverId, accountId: options.accountId, timeoutMs: options.timeoutMs,
        ...(options.signal ? { signal: options.signal } : {}) };
    // Admission supplies this Account binding. The Action owner selects own
    // Machine RPC or the signed requester carrier; the stream never guesses
    // custody or borrows the custodian's private Project/Session catalog.
    const accountBound = Boolean(options.accountId);
    let execute: FrontDoorActionExecute | null = null;
    const executeStreamAction = async (actionId: MachineTerminalStreamActionIdV1, input: unknown, signal = options.signal) => {
        if (!options.accountId || !options.serverId) throw Object.assign(new Error('terminal_access_denied'), { code: 'terminal_access_denied' });
        if (!execute) {
            const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
            execute ??= createFrontDoorActionExecute();
        }
        const response = await execute(actionId, input, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: options.serverId, expectedAccountId: options.accountId, defaultSessionId: options.sessionId, signal });
        if (!response.ok) {
            const schema = actionId === 'machines.terminal.read' ? TerminalStreamReadResponseSchema : TerminalStreamInputResponseSchema;
            const refusal = schema.safeParse(response.details);
            if (refusal.success && !refusal.data.ok && refusal.data.code === response.errorCode) return refusal.data;
            const error = Object.assign(new Error(response.error), { code: response.errorCode ?? response.error });
            throw response.effectAttempted === false ? markRpcRequestDisposition(error, 'notSent') : error;
        }
        const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(response.result);
        if (approval.success) throw new TerminalStreamInputError(approval.data.kind);
        return response.result;
    };
    const readMachineBytes = async (request: Parameters<typeof machineTerminalStreamReadBytes>[1], signal?: AbortSignal) => {
        const lifetime = mergeAbortSignals([options.signal, signal]);
        try {
            return accountBound
                ? TerminalStreamReadResponseSchema.parse(await executeStreamAction('machines.terminal.read', {
                    ...request, serverId: options.serverId, machineId: options.machineId,
                    ...(options.workspaceRefId ? { workspaceRefId: options.workspaceRefId } : {}),
                }, lifetime.signal))
                : await machineTerminalStreamReadBytes(options.machineId, request, {
                    ...rpcOptions, ...(lifetime.signal ? { signal: lifetime.signal } : {}) });
        } finally { lifetime.dispose(); }
    };
    let inputSendTail: Promise<void> = Promise.resolve();
    let controlCursorTerminalId: string | null = null;
    let controlCursor = 0;
    const sendInputNow = async (terminalId: string, event: TerminalInputEvent) => {
        const protocolEvent = toProtocolTerminalInputEvent(event);
        const response = accountBound
            ? TerminalStreamInputResponseSchema.parse(await executeStreamAction('machines.terminal.write', {
                serverId: options.serverId, machineId: options.machineId, terminalId, event: protocolEvent,
            }))
            : await machineTerminalStreamSendInput(options.machineId, { terminalId, event: protocolEvent }, rpcOptions);
        if (!response.ok) throw new TerminalStreamInputError(response.code, response.message);
    };
    const enqueueInputSend = (terminalId: string, event: TerminalInputEvent): Promise<void> => {
        const task = inputSendTail.then(() => sendInputNow(terminalId, event));
        inputSendTail = task.catch(() => {
            // Keep later terminal input moving after this send reports a transient failure.
        });
        return task;
    };

    return {
        kind: 'machine-rpc-base64',
        read: async (request: TerminalStreamReadRequest, readOptions) => {
            if (controlCursorTerminalId !== request.terminalId) {
                controlCursorTerminalId = request.terminalId;
                controlCursor = 0;
            }
            // A zero-credit control read leaves maxBytes absent: the byte RPC
            // admits positive page sizes only, with credit separately pausing bytes.
            const maxBytes = request.maxBytes ?? (request.creditBytes !== undefined && request.creditBytes > 0
                ? request.creditBytes : undefined);
            const response = await readMachineBytes(
                {
                    terminalId: request.terminalId,
                    byteOffset: request.cursor.value,
                    controlCursor,
                    holdForOutput: true,
                    ...(request.ackedByteOffset === undefined ? {} : { ackedByteOffset: request.ackedByteOffset }),
                    ...(request.creditBytes === undefined ? {} : { creditBytes: request.creditBytes }),
                    // Byte replay uses the admitted credit window instead of the
                    // daemon's smaller default write chunk.
                    ...(maxBytes === undefined ? {} : { maxBytes }),
                    ...(request.maxFrames === undefined ? {} : { maxFrames: request.maxFrames }),
                    ...(request.rendererId === undefined ? {} : { rendererId: request.rendererId }),
                    ...(request.surfaceEpoch === undefined ? {} : { surfaceEpoch: request.surfaceEpoch }),
                },
                readOptions?.signal,
            );
            if (response.ok && response.nextControlCursor !== undefined) {
                controlCursor = response.nextControlCursor;
            }
            return mapTerminalByteStreamReadResponse(response);
        },
        sendInput: enqueueInputSend,
    };
}
