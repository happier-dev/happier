import { isDeepStrictEqual } from 'node:util';

import type { AgentMessage, ToolCallMessage } from '@/agent/core';
import type { TransportHandler } from '@/agent/transport';
import {
    asRecord,
    extractTextFromContentBlock,
    extractToolInput,
    extractToolOutput,
} from '../../updates/content';
import type { SessionUpdate } from '../../updates/types';

import { AcpToolCallAccumulator } from '../AcpToolCallAccumulator';
import { buildAcpToolNameResolverInput } from '../toolNameResolverInput';
import { observeRawAcpToolUpdate, parseRawAcpToolUpdate } from '../observeRawToolUpdate';
import type {
    AcpToolAccumulatorEmission,
    AcpToolLifecycleStatus,
    MergedAcpToolCall,
    MergedAcpToolResult,
} from '../types';
import {
    projectLegacyAcpToolCallMessage,
    projectLegacyAcpToolResultMessage,
    readLegacyAcpToolResultValue,
} from './projectAgentMessages';
import { LegacyAcpSessionMediaPublisher } from './sessionMedia';

const GENERIC_TOOL_NAMES = new Set(['', 'other', 'unknown', 'unknown_tool']);

function isGenericToolName(value: string): boolean {
    return GENERIC_TOOL_NAMES.has(value.trim().toLowerCase());
}

function isRunningNativeChild(call: MergedAcpToolCall | null): boolean {
    return call?.status === 'running' && call.toolMetadata?.nativeSubagent?.kind === 'launch';
}

function inferGenericToolNameFromInput(input: unknown): string | null {
    if (!Array.isArray(input) || input.length === 0) return null;

    const parts: string[] = [];
    for (const item of input) {
        const text = extractTextFromContentBlock(item)
            ?? extractTextFromContentBlock(asRecord(item)?.content);
        if (text === null) return null;
        parts.push(text);
    }

    const text = parts.join('');
    return /^Command:\s*\S+/m.test(text) && /\bExit Code:\s*\d+/m.test(text)
        ? 'execute'
        : null;
}

type ToolChildObservations = NonNullable<ToolCallMessage['childObservations']>;

export type LegacyAcpToolRuntimeOptions = Readonly<{
    sessionId: () => string;
    turnId: () => string;
    sidechainId: string | null;
    emit: (message: AgentMessage) => void;
    transport: TransportHandler;
    onBecameActive: () => void;
    onBecameIdle: () => void;
    projectToolChildObservations?: (update: unknown, tool: Readonly<{ name: string; input: unknown }>) => ToolChildObservations | null;
    onPublishedTerminalResult?: (result: MergedAcpToolResult) => void;
    /** The provider finished a call while its permission request was still unanswered (it stopped waiting). */
    onPermissionAbandoned?: (toolCallId: string) => void;
}>;

export class LegacyAcpToolRuntime {
    private readonly accumulator = new AcpToolCallAccumulator();
    private readonly permissionWaiting = new Set<string>();
    private readonly sessionMedia: LegacyAcpSessionMediaPublisher;
    private revision = 0;
    private disposed = false;

    constructor(private readonly options: LegacyAcpToolRuntimeOptions) {
        this.sessionMedia = new LegacyAcpSessionMediaPublisher(options.emit);
    }

    /** Reports whether this update introduced a new call for the current turn. */
    handleRawUpdate(
        updateValue: unknown,
        retainedChildTurnId?: string,
        emit = this.options.emit,
    ): boolean {
        this.assertActive();
        const parsedInput = parseRawAcpToolUpdate(updateValue);
        const { turnId, known } = retainedChildTurnId === undefined
            ? this.resolveCorrelationTurnAndKnown(parsedInput)
            : { turnId: retainedChildTurnId, known: this.readCallInTurn(parsedInput.toolCallId, retainedChildTurnId) };
        const extractedInput = extractToolInput(parsedInput as SessionUpdate);
        const extractedOutput = extractToolOutput(parsedInput as SessionUpdate);
        const waiting = known ? this.permissionWaiting.has(known.localId) : false;

        const needsRawInput = !Object.prototype.hasOwnProperty.call(parsedInput, 'rawInput')
            && extractedInput !== undefined
            && !(known?.rawInput !== undefined && parsedInput.input === undefined);
        const needsRawOutput = extractedOutput !== undefined
            && !Object.is(parsedInput.rawOutput, extractedOutput);
        const needsPendingStatus = waiting && parsedInput.status === 'in_progress';

        let update = (needsRawInput || needsRawOutput || needsPendingStatus)
            ? {
                ...parsedInput,
                ...(needsRawInput ? { rawInput: extractedInput } : {}),
                ...(needsRawOutput ? { rawOutput: extractedOutput } : {}),
                ...(needsPendingStatus ? { status: 'pending' } : {}),
            }
            : parsedInput;

        const rawInput = Object.prototype.hasOwnProperty.call(update, 'rawInput')
            ? update.rawInput
            : known?.rawInput;
        const title = typeof update.title === 'string' ? update.title : known?.title;
        const knownSemanticName = known?.toolName && !isGenericToolName(known.toolName)
            ? known.toolName
            : null;
        const baseName = knownSemanticName
            ?? (typeof update.kind === 'string' && update.kind.trim()
                ? update.kind
                : this.options.transport.extractToolNameFromId?.(update.toolCallId)
                    ?? inferGenericToolNameFromInput(rawInput)
                    ?? 'other');
        const activeBefore = this.activeCallCount();
        let resolvedName = baseName;
        if (this.options.transport.determineToolName) {
            const inferenceInput = buildAcpToolNameResolverInput(rawInput, title, update.kind ?? known?.kind, update._meta);
            const resolved = this.options.transport.determineToolName(
                baseName,
                update.toolCallId,
                inferenceInput,
                {
                    nativeToolName: typeof update.kind === 'string' ? update.kind : known?.kind ?? baseName,
                    recentPromptHadChangeTitle: false,
                    toolCallCountSincePrompt: activeBefore + (known ? 0 : 1),
                },
            ) ?? baseName;
            resolvedName = typeof resolved === 'string' ? resolved : resolved.toolName;
            if (typeof resolved !== 'string') update = { ...update, rawInput: resolved.input };
        }
        const semanticName = isGenericToolName(resolvedName)
            && !isGenericToolName(baseName)
            ? baseName
            : resolvedName;
        const wasActive = activeBefore > 0;
        const emission = observeRawAcpToolUpdate({
            accumulator: this.accumulator,
            update,
            sessionId: this.options.sessionId(),
            turnId,
            sidechainId: this.options.sidechainId,
            revision: this.nextRevision(),
            observedAtMs: Date.now(),
            semanticName,
            retainedChild: retainedChildTurnId !== undefined,
        });
        const childObservations = emission.kind === 'ignored' || (parsedInput.sessionUpdate === 'tool_call_update' && !known)
            ? null : this.options.projectToolChildObservations?.(parsedInput, {
            name: emission.call.toolName,
            input: emission.call.rawInput,
        });
        this.publish(emission, childObservations, true, emit, known);
        if (emission.kind !== 'ignored'
            && (emission.call.status === 'completed' || emission.call.status === 'failed' || emission.call.status === 'cancelled')) {
            this.permissionWaiting.delete(emission.call.localId);
            if (waiting) this.options.onPermissionAbandoned?.(update.toolCallId);
        }
        const isActive = this.activeCallCount() > 0;
        if (!wasActive && isActive) this.options.onBecameActive();
        if (wasActive && !isActive) this.options.onBecameIdle();
        return retainedChildTurnId === undefined && known === null && emission.kind !== 'ignored';
    }

    observePermission(params: Readonly<{
        toolCallId: string;
        toolName: string;
        input: Readonly<Record<string, unknown>>;
    }>): AcpToolAccumulatorEmission {
        this.assertActive();
        const wasActive = this.activeCallCount() > 0;
        const emission = this.accumulator.observe({
            sessionId: this.options.sessionId(),
            turnId: this.options.turnId(),
            sidechainId: this.options.sidechainId,
            toolCallId: params.toolCallId,
            revision: this.nextRevision(),
            observedAtMs: Date.now(),
            source: 'permission',
            semanticName: params.toolName,
            patch: { status: 'pending', rawInput: params.input },
        });
        this.publish(emission);
        if (emission.kind !== 'ignored') {
            this.permissionWaiting.add(emission.call.localId);
        }
        if (!wasActive && this.activeCallCount() > 0) this.options.onBecameActive();
        return emission;
    }

    markWaitingForPermission(toolCallId: string): void {
        const call = this.readCall(toolCallId);
        if (!call) return;
        this.permissionWaiting.add(call.localId);
        this.observeStatus(call, 'pending');
    }

    markRunningAfterPermission(toolCallId: string): void {
        const call = this.readCall(toolCallId);
        if (!call) return;
        this.permissionWaiting.delete(call.localId);
        this.observeStatus(call, 'running');
    }

    terminalizeCall(toolCallId: string, status: Extract<AcpToolLifecycleStatus, 'completed' | 'failed' | 'cancelled'>): void {
        const call = this.readCall(toolCallId);
        if (!call) return;
        const emission = this.accumulator.observe({
            sessionId: call.sessionId,
            turnId: call.turnId,
            sidechainId: call.sidechainId,
            toolCallId: call.toolCallId,
            revision: this.nextRevision(),
            observedAtMs: Date.now(),
            source: 'terminalize_turn',
            patch: { status },
        });
        this.publish(emission);
        this.permissionWaiting.delete(call.localId);
    }

    terminalizeTurn(
        status: Extract<AcpToolLifecycleStatus, 'completed' | 'failed' | 'cancelled'>,
        retainToolCallIds?: readonly string[],
    ): void {
        const wasActive = this.activeCallCount() > 0;
        const emissions = this.accumulator.terminalizeTurn({
            sessionId: this.options.sessionId(),
            turnId: this.options.turnId(),
            sidechainId: this.options.sidechainId,
            status,
            retainToolCallIds,
            revision: this.nextRevision(),
            observedAtMs: Date.now(),
        });
        for (const emission of emissions) {
            this.publish(emission);
            if (emission.kind !== 'ignored') this.permissionWaiting.delete(emission.call.localId);
        }
        if (wasActive && this.activeCallCount() === 0) this.options.onBecameIdle();
    }

    activeCallCount(): number {
        return this.accumulator.countActiveCalls({
            sessionId: this.options.sessionId(),
            turnId: this.options.turnId(),
            sidechainId: this.options.sidechainId,
        });
    }

    activeCalls(): readonly MergedAcpToolCall[] {
        return this.accumulator.listActiveCalls({
            sessionId: this.options.sessionId(),
            turnId: this.options.turnId(),
            sidechainId: this.options.sidechainId,
        });
    }

    hasRetainedCall(toolCallId: string): boolean {
        return this.accumulator.findNewestRetainedTurnId({
            sessionId: this.options.sessionId(),
            sidechainId: this.options.sidechainId,
            toolCallId,
        }) !== null;
    }

    readCall(toolCallId: string): MergedAcpToolCall | null {
        return this.readCallInTurn(toolCallId, this.options.turnId());
    }

    readRunningNativeChild(toolCallId: string): Readonly<{ turnId: string; fromPriorTurn: boolean }> | null {
        const { turnId, known } = this.resolveCorrelationTurnAndKnown({ sessionUpdate: 'tool_call_update', toolCallId });
        return isRunningNativeChild(known) ? { turnId, fromPriorTurn: turnId !== this.options.turnId() } : null;
    }

    listRunningNativeChildIds(): readonly string[] {
        return this.activeCalls().filter(isRunningNativeChild).map(call => call.toolCallId);
    }

    diagnostics(): Readonly<{
        active: number;
        tombstones: number;
        closedTurns: number;
        permissionWaiters: number;
        mediaFingerprints: number;
    }> {
        return Object.freeze({
            active: this.accumulator.activeSize,
            tombstones: this.accumulator.tombstoneSize,
            closedTurns: this.accumulator.closedTurnSize,
            permissionWaiters: this.permissionWaiting.size,
            mediaFingerprints: this.sessionMedia.size,
        });
    }

    reset(): void {
        this.permissionWaiting.clear();
        this.sessionMedia.reset();
        this.accumulator.reset();
    }

    dispose(): void {
        if (this.disposed) return;
        this.permissionWaiting.clear();
        this.sessionMedia.reset();
        this.accumulator.dispose();
        this.disposed = true;
    }

    private observeStatus(call: MergedAcpToolCall, status: string): AcpToolAccumulatorEmission {
        const emission = this.accumulator.observe({
            sessionId: call.sessionId,
            turnId: call.turnId,
            sidechainId: call.sidechainId,
            toolCallId: call.toolCallId,
            revision: this.nextRevision(),
            observedAtMs: Date.now(),
            source: 'permission',
            patch: { status },
        });
        this.publish(emission);
        return emission;
    }

    private publish(
        emission: AcpToolAccumulatorEmission,
        childObservations?: ToolChildObservations | null,
        reported = false,
        emit = this.options.emit,
        previousCall?: MergedAcpToolCall | null,
    ): void {
        if (emission.kind === 'ignored') return;
        const { message, progress } = projectLegacyAcpToolCallMessage(emission.call, emission.kind === 'late-enrichment');
        // Command output has its own progress event and can leave the durable call row identical.
        if (childObservations || !progress || !previousCall
            || !isDeepStrictEqual(message, projectLegacyAcpToolCallMessage(previousCall, false).message)) {
            emit(childObservations ? { ...message, childObservations } : message);
        }
        if (progress) emit(progress);
        if (emission.kind !== 'progress' && emission.publishResult && emission.result) {
            const value = readLegacyAcpToolResultValue(emission.result);
            const callKind = emission.call.kind ?? null;
            // An Agent may report a tool as done without output; that is its result. A call its turn closed over keeps
            // the undefined output that is no result, so the transcript says it never answered.
            emit(projectLegacyAcpToolResultMessage(emission.result, callKind, value, reported && value === undefined));
            this.sessionMedia.publish(emission.result, value, callKind);
            if (emission.kind === 'terminal') {
                this.options.onPublishedTerminalResult?.(emission.result);
            }
        }
    }

    private resolveCorrelationTurnAndKnown(
        update: ReturnType<typeof parseRawAcpToolUpdate>,
    ): Readonly<{ turnId: string; known: MergedAcpToolCall | null }> {
        const currentTurnId = this.options.turnId();
        const currentKnown = this.readCallInTurn(update.toolCallId, currentTurnId);
        if (update.sessionUpdate !== 'tool_call_update' || currentKnown !== null) {
            return { turnId: currentTurnId, known: currentKnown };
        }
        const retainedTurnId = this.accumulator.findNewestRetainedTurnId({
            sessionId: this.options.sessionId(),
            sidechainId: this.options.sidechainId,
            toolCallId: update.toolCallId,
        });
        if (retainedTurnId === null || retainedTurnId === currentTurnId) {
            return { turnId: currentTurnId, known: null };
        }
        return {
            turnId: retainedTurnId,
            known: this.readCallInTurn(update.toolCallId, retainedTurnId),
        };
    }

    private readCallInTurn(toolCallId: string, turnId: string): MergedAcpToolCall | null {
        return this.accumulator.peek(
            this.options.sessionId(),
            turnId,
            this.options.sidechainId,
            toolCallId,
        );
    }

    private nextRevision(): number {
        return this.revision++;
    }

    private assertActive(): void {
        if (this.disposed) throw new Error('Legacy ACP tool runtime is disposed');
    }
}
