import { createReadStream } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';

import type {
  AgentAcpCompletionEvidenceOutcome as AcpTurnOutcome,
  AgentAcpProviderTurnSourceFactory as AcpProviderTurnSourceFactory,
  AgentAcpProviderTurnSourceHost,
  AgentAcpProviderTurnSink as AcpProviderTurnSink,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { isKimiDetachedAgentCall } from './childTasks.js';
import { decodeKimiWireRecord } from './wireEvents.js';
import { resolveKimiConfiguredHome } from '../connectedAccount.js';
import { resolveKimiSessionDirectory } from '../sessionDirectory.js';
import { isKimiAcpReleaseAtLeast } from './version.js';
type SessionUpdate = Record<string, unknown>;

function record(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown> : null;
}

function missingSessionState(cause?: unknown): Error {
    return Object.assign(new Error('Kimi native session state is unavailable for resume', { cause }), {
        code: 'provider_session_state_unavailable_for_resume',
        failureCause: {
            code: 'provider_session_state_unavailable_for_resume', phase: 'thread_open',
            failureReason: 'unclassified_provider_error', providerErrorCode: 'kimi_session_state_not_found',
        },
    });
}

function readSessionIndexEntry(line: string, sessionId: string): Readonly<{ sessionDir: string; workDir: string }> | null | undefined {
    if (!line.trim() || !line.includes(sessionId)) return;
    let entry: Record<string, unknown> | null;
    try { entry = record(JSON.parse(line)); }
    catch { return; }
    if (entry?.sessionId !== sessionId) return;
    if (entry.deleted === true) return null;
    if (typeof entry.sessionDir !== 'string' || typeof entry.workDir !== 'string') {
        throw new Error('Kimi session index does not match the active workspace');
    }
    return { sessionDir: entry.sessionDir, workDir: entry.workDir };
}

/** Resolve only a usable active-session entry; corrupt unrelated index rows cannot own this session. */
async function openSessionWirePath(home: string, cwd: string, sessionId: string) {
    let directory: string | undefined;
    let canonicalCwd: string | undefined;
    const input = createReadStream(join(home, 'session_index.jsonl'), { encoding: 'utf8' });
    const lines = createInterface({ input, crlfDelay: Infinity });
    try {
        for await (const line of lines) {
            const entry = readSessionIndexEntry(line, sessionId);
            if (entry === undefined) continue;
            if (entry === null) { directory = undefined; continue; }
            canonicalCwd ??= await realpath(cwd);
            if (await realpath(entry.workDir) !== canonicalCwd) {
                throw new Error('Kimi session index does not match the active workspace');
            }
            directory = resolveKimiSessionDirectory(home, entry.sessionDir, sessionId);
        }
    } finally { lines.close(); input.destroy(); }
    if (!directory) throw missingSessionState();
    const root = await realpath(join(home, 'sessions'));
    const actual = await realpath(directory);
    const within = relative(root, actual);
    if (!within || within === '..' || within.startsWith(`..${sep}`) || isAbsolute(within)
        || basename(actual) !== sessionId) {
        throw new Error('Kimi session journal is outside its session storage');
    }
    return { path: join(actual, 'agents', 'main', 'wire.jsonl'), homeDir: dirname(root), sessionDirectory: actual };
}

function readJournalVersion(line: string): string {
    const metadata = decodeKimiWireRecord(JSON.parse(line));
    if (metadata?.kind !== 'metadata') throw new Error('Kimi journal has no protocol metadata');
    return metadata.version;
}

async function journalVersion(path: string): Promise<string | null> {
    const input = createReadStream(path, { encoding: 'utf8' });
    const lines = createInterface({ input, crlfDelay: Infinity });
    try {
        for await (const line of lines) {
            if (!line.trim()) continue;
            return readJournalVersion(line);
        }
        return null;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
    } finally { lines.close(); input.destroy(); }
}

async function openMemberJournal(host: AgentAcpProviderTurnSourceHost, journal: NonNullable<AgentAcpProviderTurnSourceHost['memberJournal']>) {
    let directory: string | undefined;
    await journal.read({ path: join(journal.home, 'session_index.jsonl'), onLine(line) {
        const entry = readSessionIndexEntry(line, host.sessionId);
        if (entry === undefined) return;
        if (entry === null) { directory = undefined; return; }
        // The native process admitted by ACP records the same working directory.
        // The member filesystem proves the journal's real containment at open.
        if (!isAbsolute(entry.workDir) || resolve(entry.workDir) !== resolve(host.cwd)) {
            throw new Error('Kimi session index does not match the active workspace');
        }
        directory = resolveKimiSessionDirectory(journal.home, entry.sessionDir, host.sessionId);
    } });
    if (!directory) throw missingSessionState();
    const path = join(directory, 'agents', 'main', 'wire.jsonl');
    let version: string | null = null;
    await journal.read({ path, onLine(line) {
        if (!line.trim()) return;
        version = readJournalVersion(line);
        return false;
    } });
    return { path, version };
}

async function openLocalJournal(host: AgentAcpProviderTurnSourceHost) {
    const home = resolveKimiConfiguredHome(host.env, host.cwd);
    const { path, homeDir, sessionDirectory } = await openSessionWirePath(home, host.cwd, host.sessionId);
    return { path, version: await journalVersion(path), nativeExternalTranscriptSource: { kind: 'kimiCodeHome', homeDir, sessionDirectory } };
}

type ReadMemberJournal = NonNullable<AgentAcpProviderTurnSourceHost['memberJournal']>['read'];

async function readLocalChildJournal({ path, onLine }: Parameters<ReadMemberJournal>[0], signal: AbortSignal) {
    // The parent Session directory was already resolved. The child may only
    // open its exact journal within that directory.
    if (await realpath(path) !== path) throw new Error('Kimi child journal is outside its agent storage');
    const input = createReadStream(path, { encoding: 'utf8', signal });
    const lines = createInterface({ input, crlfDelay: Infinity });
    try {
        for await (const line of lines) if (onLine(line) === false) break;
    } finally { lines.close(); input.destroy(); }
}

async function replayChildJournal(read: ReadMemberJournal, path: string, childId: string,
    emit: (update: SessionUpdate) => void): Promise<void> {
    let version: string | null = null;
    let currentTurn: string | null = null;
    let updates: SessionUpdate[] = [];
    const tools = new Map<string, string>();
    await read({ path, onLine(line) {
        if (!line.trim()) return;
        let value: unknown;
        try { value = JSON.parse(line); }
        catch { throw new Error('Cannot decode Kimi child journal'); }
        const event = decodeKimiWireRecord(value, childId);
        if (version === null) {
            if (event?.kind !== 'metadata' || event.version !== '1.5') throw new Error('Unsupported Kimi child journal protocol');
            version = event.version;
            return;
        }
        if (event?.kind === 'turn-start') {
            currentTurn = event.turnId;
            updates = [];
            tools.clear();
        } else if (event?.kind === 'turn-end' && event.turnId === currentTurn) {
            for (const update of updates) emit(update);
            currentTurn = null;
            updates = [];
            tools.clear();
        } else if (event?.kind === 'update' && currentTurn !== null) {
            if (event.parentToolCallUuid) {
                if (tools.get(event.parentToolCallUuid) !== event.toolCallId) return;
            } else if (event.turnId !== currentTurn) return;
            if (event.toolCallUuid && event.toolCallId) tools.set(event.toolCallUuid, event.toolCallId);
            for (const update of event.updates) {
                if (update.sessionUpdate === 'agent_message_chunk') updates.push(update);
                else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
                    // Replay the ACP-visible content. Kimi's raw output can carry hidden records.
                    const { rawOutput: _hiddenOutput, ...visible } = update;
                    updates.push({ ...visible, toolCallId: `${currentTurn}:${update.toolCallId}` });
                }
            }
        }
    } });
}

/** Observe the same ACP process's versioned journal; ACP remains the execution and permission owner. */
export function createKimiWireSource(): AcpProviderTurnSourceFactory {
    return async (host) => {
        const opened = await (host.memberJournal ? openMemberJournal(host, host.memberJournal) : openLocalJournal(host)).catch((error: unknown) => {
            if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
                throw missingSessionState(error);
            }
            throw error;
        });
        const { path } = opened;
        let version = opened.version;
        if (version !== null && version !== '1.5') throw new Error(`Unsupported Kimi journal protocol: ${version}`);
        let failure: Error | null = null;
        let disposed = false;
        let currentTurn: string | null = null;
        let currentOrigin: string | null = null;
        type DeliveryAction =
            | { kind: 'update'; update: SessionUpdate }
            | { kind: 'end'; outcome: AcpTurnOutcome };
        type Delivery = { id: string; turnId: string; sink: AcpProviderTurnSink | null; actions: DeliveryAction[]; actionIndex: number };
        const deliveries: Delivery[] = [];
        let deliveryHead = 0;
        const compactDeliveries = () => {
            if (deliveryHead >= deliveries.length) {
                deliveries.length = 0;
                deliveryHead = 0;
            } else if (deliveryHead >= 64 && deliveryHead * 2 >= deliveries.length) {
                deliveries.splice(0, deliveryHead);
                deliveryHead = 0;
            }
        };
        let currentDelivery: Delivery | null = null;
        let deliveryTail = Promise.resolve();
        const tools = new Map<string, { turnId: string; toolCallId: string }>();
        const turnTools = new Set<string>();
        const tasks = new Map<string, { toolCallId: string; status: 'running' | 'completed' | 'failed' | 'cancelled' } | null>();
        const pendingTasks = new Map<string, string>();
        const endedToolCalls = new Set<string>();
        const foregroundChildren = new Map<string, string>();
        let latestTurn = -1;
        let latestCompaction: { finished: boolean } | null = null;
        const wakeups = new Set<() => void>();
        const wake = () => { for (const resolveWait of wakeups) resolveWait(); wakeups.clear(); };
        const waitForJournalChange = (signal?: AbortSignal) => new Promise<void>(resolveWait => {
            const done = () => {
                wakeups.delete(done);
                signal?.removeEventListener('abort', done);
                resolveWait();
            };
            wakeups.add(done);
            signal?.addEventListener('abort', done, { once: true });
        });
        /** Latch the first live-source failure, notify the session owner, and wake requests blocked on missing journal evidence. */
        const fail = (error: unknown) => {
            if (failure || disposed) return;
            failure = error instanceof Error ? error : new Error('Cannot observe the Kimi session journal');
            host.fail(failure);
            wake();
        };
        /** Retry native task witnesses only through host admission; journal presence alone grants no continuation authority. */
        const registerTasks = () => {
            for (const [id, parentToolCallId] of pendingTasks) {
                if (host.registerContinuation({ id, parentToolCallId })) pendingTasks.delete(id);
            }
        };
        /** Retain ended parent witnesses while buffered turn delivery or pending task admission can still need them. */
        const releaseEndedTools = () => {
            const bufferedTurnIds = new Set<string>();
            for (let i = deliveryHead; i < deliveries.length; i += 1) {
                bufferedTurnIds.add(deliveries[i]!.turnId);
            }
            const hasBufferedParent = (toolCallId: string) => {
                if (bufferedTurnIds.size === 0) return false;
                const sepIndex = toolCallId.indexOf(':');
                return sepIndex > 0 && bufferedTurnIds.has(toolCallId.slice(0, sepIndex));
            };
            let pruned = 0;
            for (const [id, parentToolCallId] of pendingTasks) {
                // A buffered parent can still deliver the tool witness for its child.
                if (!endedToolCalls.has(parentToolCallId) || hasBufferedParent(parentToolCallId)) continue;
                pendingTasks.delete(id);
                tasks.delete(id);
                pruned++;
                for (let index = deliveryHead; index < deliveries.length; index += 1) {
                    if (deliveries[index]!.id !== id) continue;
                    if (currentDelivery === deliveries[index]) currentDelivery = null;
                    if (index === deliveryHead) {
                        deliveryHead += 1;
                        compactDeliveries();
                    } else {
                        deliveries.splice(index, 1);
                    }
                    break;
                }
            }
            const pendingParents = new Set(pendingTasks.values());
            const released: string[] = [];
            for (const toolCallId of endedToolCalls) {
                if (hasBufferedParent(toolCallId) || pendingParents.has(toolCallId)) continue;
                released.push(toolCallId);
                endedToolCalls.delete(toolCallId);
            }
            host.releaseToolCalls(released);
            return pruned;
        };
        /** Serialize admitted native updates and terminals, retaining exact task events until the foreground owner releases them. */
        const deliver = () => {
            deliveryTail = deliveryTail.then(async () => {
                if (disposed || failure || host.signal.aborted) return;
                registerTasks();
                while (deliveryHead < deliveries.length) {
                    const delivery = deliveries[deliveryHead]!;
                    if (!delivery.sink) {
                        delivery.sink = host.beginContinuation({ id: delivery.id, turnId: delivery.turnId });
                        if (delivery.sink) wake();
                    }
                    // Native foreground completion can reach disk before the ACP response.
                    // Keep these exact task events until that foreground owner settles.
                    if (!delivery.sink) return;
                    while (delivery.actionIndex < delivery.actions.length) {
                        const action = delivery.actions[delivery.actionIndex]!;
                        delivery.actionIndex += 1;
                        if (action.kind === 'update') {
                            await delivery.sink.update(action.update);
                            registerTasks();
                        } else {
                            await delivery.sink.finish(action.outcome);
                            delivery.actions.length = 0;
                            delivery.actionIndex = 0;
                            if (deliveries[deliveryHead] === delivery) {
                                deliveryHead += 1;
                                compactDeliveries();
                            }
                            break;
                        }
                    }
                    if (delivery.actionIndex >= delivery.actions.length && delivery.actions.length > 0) {
                        delivery.actions.length = 0;
                        delivery.actionIndex = 0;
                    }
                    if (deliveries[deliveryHead] === delivery) return;
                }
            }).catch(fail);
            return deliveryTail;
        };
        const follower = await host.followJournal({
            path, startAt: 'end',
            onError: fail,
            onReset: () => fail(new Error('Kimi journal was replaced or truncated while active')),
            onLine: async ({ line }) => {
                if (disposed || failure || host.signal.aborted) return;
                try {
                    const raw: unknown = JSON.parse(line);
                    const event = decodeKimiWireRecord(raw);
                    if (!event) return;
                    if (event.kind === 'metadata') {
                        if (event.version !== '1.5') throw new Error(`Unsupported Kimi journal protocol: ${event.version}`);
                        version = event.version;
                        return;
                    }
                    if (version !== '1.5') throw new Error('Kimi journal protocol was not established');
                    if (event.kind === 'manual-compaction-start') {
                        latestCompaction = { finished: false };
                        return;
                    }
                    if (event.kind === 'compaction-end') {
                        if (latestCompaction) latestCompaction.finished = true;
                        return;
                    }
                    if (event.kind === 'turn-start') {
                        if (currentTurn !== null) throw new Error('Kimi started overlapping native turns');
                        if (Number(event.turnId) <= latestTurn) throw new Error('Kimi replayed a native turn during a live session');
                        latestTurn = Number(event.turnId);
                        currentTurn = event.turnId;
                        currentOrigin = event.originKind;
                        turnTools.clear();
                        tools.clear();
                        foregroundChildren.clear();
                        currentDelivery = event.taskId && tasks.delete(event.taskId)
                            ? { id: event.taskId, turnId: event.turnId, sink: null, actions: [], actionIndex: 0 } : null;
                        if (currentDelivery) deliveries.push(currentDelivery);
                    } else if (event.kind === 'child-spawned') {
                        if (currentTurn && currentOrigin === 'user') {
                            foregroundChildren.set(currentTurn + ':' + event.parentToolCallId, event.childId);
                        }
                    } else if (event.kind === 'task') {
                        if (currentTurn && turnTools.has(`${currentTurn}:${event.parentToolCallId}`)) {
                            const toolCallId = `${currentTurn}:${event.parentToolCallId}`;
                            pendingTasks.set(event.taskId, toolCallId);
                            if (!tasks.has(event.taskId)) tasks.set(event.taskId, event.child ? { toolCallId, status: 'running' } : null);
                        }
                    } else if (event.kind === 'child-ended') {
                        const child = tasks.get(event.taskId);
                        if (child?.status === 'running' && child.toolCallId.endsWith(`:${event.parentToolCallId}`)) {
                            child.status = event.status;
                            host.settleRetainedChild?.(child.toolCallId, event.status);
                        }
                    } else if (event.kind === 'turn-end') {
                        if (event.turnId !== currentTurn) return;
                        for (const id of turnTools) endedToolCalls.add(id);
                        if (currentDelivery) currentDelivery.actions.push({ kind: 'end', outcome: event.outcome });
                        currentTurn = null;
                        currentOrigin = null;
                        currentDelivery = null;
                        turnTools.clear();
                        tools.clear();
                    } else if (event.kind === 'update') {
                        const parent = event.parentToolCallUuid ? tools.get(event.parentToolCallUuid) : undefined;
                        const turnId = event.turnId ?? parent?.turnId;
                        if (!turnId || turnId !== currentTurn) return;
                        if (event.toolCallId && event.toolCallUuid) {
                            tools.set(event.toolCallUuid, { turnId, toolCallId: event.toolCallId });
                            turnTools.add(`${turnId}:${event.toolCallId}`);
                        }
                        if (event.parentToolCallUuid && (!parent || parent.toolCallId !== event.toolCallId)) return;
                        if (currentDelivery) for (const update of event.updates) {
                            currentDelivery.actions.push({ kind: 'update', update: update.toolCallId
                                ? { ...update, toolCallId: `${turnId}:${update.toolCallId}` } : update });
                        }
                    }
                    await deliver();
                } catch (error) { fail(error); }
                finally { wake(); }
            },
        });
        if (failure) { await follower.close({ finalDrain: false }); throw failure; }
        host.signal.addEventListener('abort', wake, { once: true });
        return {
            ...('nativeExternalTranscriptSource' in opened ? { nativeExternalTranscriptSource: opened.nativeExternalTranscriptSource } : {}),
            // From 2.9 the peer streams autonomous turn output on ACP as well as recording it.
            foregroundUpdatesEndAtPromptResponse: isKimiAcpReleaseAtLeast(host.agentVersion, '2.9.0'),
            claimLiveUpdate(update, { foregroundActive, tool }) {
                if (!foregroundActive || disposed || failure || host.signal.aborted || !isKimiDetachedAgentCall(tool)
                    || update.sessionUpdate !== 'tool_call_update' || update.status !== 'completed'
                    || typeof update.toolCallId !== 'string' || !Array.isArray(update.rawOutput)) return false;
                const first = record(update.rawOutput[0]);
                const taskId = first?.type === 'text' && typeof first.text === 'string'
                    ? /^task_id: (agent-[^\r\n]+)\r?\nstatus: running\r?\n/u.exec(first.text)?.[1] : undefined;
                if (!taskId) return false;
                const toolCallId = update.toolCallId;
                const known = tasks.get(taskId);
                if (known === null || (known && known.toolCallId !== toolCallId)) return false;
                // The live launch acknowledgement may precede the journal follower's task.started record.
                const child = known ?? { toolCallId, status: 'running' as const };
                tasks.set(taskId, child);
                return host.releaseClaimedUpdates([{
                    ...update, status: 'in_progress', toolMetadata: { nativeSubagent: { kind: 'launch' } },
                }]).then(() => {
                    if (child.status !== 'running') host.settleRetainedChild?.(child.toolCallId, child.status);
                    return true;
                });
            },
            onForegroundTurnFinished() {
                return [...tasks.values()].flatMap(child => child?.status === 'running' ? [child.toolCallId] : []);
            },
            async readRetainedChildUpdates({ launchToolCallId, childId }, emit) {
                if (!foregroundChildren.has(launchToolCallId)) await follower.drainNow();
                if (disposed || failure || host.signal.aborted || foregroundChildren.get(launchToolCallId) !== childId) return;
                foregroundChildren.delete(launchToolCallId);
                const childPath = join(dirname(dirname(path)), childId, 'wire.jsonl');
                const read: ReadMemberJournal = host.memberJournal?.read
                    ?? (input => readLocalChildJournal(input, host.signal));
                await replayChildJournal(read, childPath, childId, emit);
            },
            capturePromptRefusalRecovery() {
                const latestAtSend = latestCompaction;
                const compactionAtSend = latestAtSend?.finished === false ? latestAtSend : null;
                return async signal => {
                    try {
                        await follower.drainNow();
                    } catch (error) {
                        fail(error);
                    }
                    const hold = compactionAtSend ?? (latestAtSend !== latestCompaction ? latestCompaction : null);
                    if (!hold) return null;
                    const ready = async () => {
                        while (!hold.finished && !disposed && !failure && !host.signal.aborted && !signal.aborted) {
                            await waitForJournalChange(signal);
                        }
                        return hold.finished && !disposed && !failure && !host.signal.aborted && !signal.aborted;
                    };
                    return { ready: ready() };
                };
            },
            /** Drain journal evidence before permission admission and wait for the exact native turn or an ownership failure. */
            async catchUp(input) {
                await follower.drainNow();
                await deliver();
                if (input?.foregroundActive === false) {
                    let progressed: boolean;
                    do {
                        const queued = deliveries.length - deliveryHead;
                        const pruned = releaseEndedTools();
                        await deliver();
                        progressed = pruned > 0 || (deliveries.length - deliveryHead) < queued;
                    } while (progressed);
                }
                const requested = input?.permissionToolCallId?.match(/^(\d+):/u)?.[1];
                if (input?.permissionToolCallId && !requested) throw new Error('Kimi permission request has no native turn identity');
                // Persistence may trail the ACP callback. Exact native evidence must
                // arrive before an approval can use the host's captured permission policy.
                while (requested && !disposed && !failure && !host.signal.aborted && !input?.signal?.aborted) {
                    if (requested === currentTurn && (currentDelivery?.sink || (currentOrigin === 'user' && input?.foregroundActive))) break;
                    const pendingTaskTurn = requested === currentTurn && currentDelivery !== null;
                    if (!pendingTaskTurn && (Number(requested) <= latestTurn || (!input?.foregroundActive && tasks.size === 0))) {
                        if (input?.allowUnattributedPermission && !input.foregroundActive) return 'unattributed';
                        throw new Error('Kimi permission request does not belong to an admitted native turn');
                    }
                    await waitForJournalChange(input?.signal);
                    await follower.drainNow();
                    await deliver();
                }
                if (requested && (disposed || host.signal.aborted || input?.signal?.aborted)) {
                    throw new Error('Kimi permission request was cancelled');
                }
                if (failure) throw failure;
            },
            async dispose() {
                disposed = true;
                wake();
                host.signal.removeEventListener('abort', wake);
                await follower.close({ finalDrain: false });
                deliveries.length = 0;
                deliveryHead = 0;
                tasks.clear();
                pendingTasks.clear();
                endedToolCalls.clear();
                tools.clear();
                foregroundChildren.clear();
            },
        };
    };
}
