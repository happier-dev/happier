/**
 * Outgoing Message Queue with strict ordering using incremental IDs
 * 
 * Ensures messages are always sent in the order they were received,
 * while allowing delayed messages to be released early when needed.
 */

import { AsyncLock } from '@/utils/lock';
import { logger } from '@/ui/logger';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import type { ClaudeTranscriptObservation } from '@/api/session/sessionClientPort';
import { LruSet } from '@/utils/collections/lru';
import { readNonBlankOpaqueIdentifier } from '@/utils/opaqueIdentifiers';
import type { RawJSONLines } from '../types';
import { buildClaudeJsonlMessageKey } from './claudeJsonlMessageKey';

/** Bounds memory in long sessions; the two copies of a row arrive within one sub-agent's run. */
const MAX_REMEMBERED_SIDECHAIN_ROWS = 20_000;

type QueueItem = { id: number; released: boolean } & (
    | { kind: 'observation'; observation: ClaudeTranscriptObservation; toolCallIds?: string[] }
    | { kind: 'ordered_task'; run: () => Promise<void> }
);

function readSidechainRowKey(message: RawJSONLines): string | null {
    return readNonBlankOpaqueIdentifier(message.sidechainId) ? buildClaudeJsonlMessageKey(message) : null;
}

export class OutgoingMessageQueue {
    private queue: QueueItem[] = [];
    /**
     * Claude streams a sub-agent's rows and also writes them to the sub-agent's file, and both are
     * collected here. The server refuses the second copy, because each one carries its own
     * observation time, and the session then reports a row that could not be saved.
     */
    private readonly admittedSidechainRows = new LruSet(MAX_REMEMBERED_SIDECHAIN_ROWS);
    private nextId = 1;
    private lock = new AsyncLock();
    private processTimer?: NodeJS.Timeout;
    private delayTimers = new Map<number, NodeJS.Timeout>();
    
    constructor(private admit: (observations: readonly ClaudeTranscriptObservation[]) => void | Promise<void>) {}
    
    /**
     * Add message to queue
     *
     * @param releaseToolCallIds - Tool call IDs to release atomically before enqueuing.
     *   This ensures the release and enqueue happen within the same lock acquisition,
     *   preventing head-of-line blocking race conditions.
     */
    enqueue(message: RawJSONLines, options?: {
        delay?: number,
        toolCallIds?: string[],
        releaseToolCallIds?: string[],
        meta?: Record<string, unknown>,
    }) {
        void this.lock.inLock(async () => {
            if (options?.releaseToolCallIds && options.releaseToolCallIds.length > 0) {
                for (const toolCallId of options.releaseToolCallIds) {
                    for (const existing of this.queue) {
                        if (existing.kind === 'observation' && existing.toolCallIds?.includes(toolCallId) && !existing.released) {
                            existing.released = true;

                            const timer = this.delayTimers.get(existing.id);
                            if (timer) {
                                clearTimeout(timer);
                                this.delayTimers.delete(existing.id);
                            }
                        }
                    }
                }
            }

            const item: QueueItem = {
                id: this.nextId++,
                kind: 'observation',
                observation: { message, meta: options?.meta },
                toolCallIds: options?.toolCallIds,
                released: !options?.delay,
            };
            
            this.queue.push(item);
            
            // If delayed, set timer to release it
            if (options?.delay) {
                const timer = setTimeout(() => {
                    void this.releaseItem(item.id).catch((error) => {
                        logger.debug('[OutgoingMessageQueue] Failed releasing delayed item (non-fatal)', { error });
                    });
                }, options.delay);
                this.delayTimers.set(item.id, timer);
            }
        }).catch((error) => {
            logger.debug('[OutgoingMessageQueue] Failed enqueueing message (non-fatal)', { error });
        });
        
        // Try to process queue
        this.scheduleProcessing();
    }
    
    /**
     * Admit another transcript observation after every message enqueued before it. Relay
     * delivery runs in the Session outbox. The task's result or error reaches the caller.
     */
    runInOrder<T>(task: () => Promise<T>): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            const orderedTask = async (): Promise<void> => {
                try {
                    resolve(await task());
                } catch (error) {
                    reject(error);
                }
            };
            void this.lock.inLock(async () => {
                this.queue.push({
                    id: this.nextId++,
                    kind: 'ordered_task',
                    released: true,
                    run: orderedTask,
                });
                // Process now rather than on a timer: destroy() at launch teardown clears timers,
                // and this caller awaits the result.
                await this.processQueueInternal();
            }).catch(reject);
        });
    }

    /**
     * Release specific item by ID
     */
    private async releaseItem(itemId: number): Promise<void> {
        await this.lock.inLock(async () => {
            const item = this.queue.find(i => i.id === itemId);
            if (item && !item.released) {
                item.released = true;
                
                // Clear timer if exists
                const timer = this.delayTimers.get(itemId);
                if (timer) {
                    clearTimeout(timer);
                    this.delayTimers.delete(itemId);
                }
            }
        });
        
        this.scheduleProcessing();
    }
    
    /**
     * Release all messages with specific tool call ID
     */
    async releaseToolCall(toolCallId: string): Promise<void> {
        await this.lock.inLock(async () => {
            for (const item of this.queue) {
                if (item.kind === 'observation' && item.toolCallIds?.includes(toolCallId) && !item.released) {
                    item.released = true;
                    
                    // Clear timer if exists
                    const timer = this.delayTimers.get(item.id);
                    if (timer) {
                        clearTimeout(timer);
                        this.delayTimers.delete(item.id);
                    }
                }
            }
        });
        
        this.scheduleProcessing();
    }
    
    /**
     * Process queue - send messages in ID order that are released
     * (Internal implementation without lock)
     */
    private async processQueueInternal(): Promise<void> {
        while (this.queue.length > 0) {
            const item = this.queue[0];
            if (!item.released) break;
            if (item.kind === 'ordered_task') {
                this.queue.shift();
                await item.run();
                continue;
            }
            const ready: ClaudeTranscriptObservation[] = [];
            const sidechainRows = new Set<string>();
            let count = 0;
            for (const candidate of this.queue) {
                if (!candidate.released || candidate.kind !== 'observation') break;
                count += 1;
                const { message } = candidate.observation;
                if (message.type === 'system') continue;
                const sidechainRow = readSidechainRowKey(message);
                if (sidechainRow) {
                    if (sidechainRows.has(sidechainRow) || this.admittedSidechainRows.has(sidechainRow)) continue;
                    sidechainRows.add(sidechainRow);
                }
                ready.push(candidate.observation);
            }
            try {
                if (ready.length > 0) await this.admit(ready);
                for (const sidechainRow of sidechainRows) this.admittedSidechainRows.add(sidechainRow);
            } catch (error) {
                logger.warnFile('[OutgoingMessageQueue] Failed to admit Claude transcript observations', {
                    count: ready.length, error: serializeAxiosErrorForLog(error),
                });
            }
            this.queue.splice(0, count);
        }
    }
    
    /**
     * Process queue - send messages in ID order that are released
     */
    private async processQueue(): Promise<void> {
        await this.lock.inLock(async () => {
            await this.processQueueInternal();
        });
    }
    
    /**
     * Flush all messages immediately (for cleanup)
     */
    async flush(): Promise<void> {
        await this.lock.inLock(async () => {
            // Clear all delay timers
            for (const timer of this.delayTimers.values()) {
                clearTimeout(timer);
            }
            this.delayTimers.clear();
            
            // Mark all as released
            for (const item of this.queue) {
                item.released = true;
            }
            
            // Process everything - use internal method since we already have the lock
            await this.processQueueInternal();
        });
    }
    
    /**
     * Schedule processing on next tick
     */
    private scheduleProcessing(): void {
        if (this.processTimer) {
            clearTimeout(this.processTimer);
        }
        
        this.processTimer = setTimeout(() => {
            void this.processQueue().catch((error) => {
                logger.debug('[OutgoingMessageQueue] Failed processing queue (non-fatal)', { error });
            });
        }, 0);
    }
    
    /**
     * Cleanup timers and resources
     */
    destroy(): void {
        if (this.processTimer) {
            clearTimeout(this.processTimer);
        }
        
        for (const timer of this.delayTimers.values()) {
            clearTimeout(timer);
        }
        this.delayTimers.clear();
    }
}
