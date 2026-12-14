/**
 * Outgoing Message Queue with strict ordering using incremental IDs
 * 
 * Ensures messages are always sent in the order they were received,
 * while allowing delayed messages to be released early when needed.
 */

import { AsyncLock } from '@/utils/lock';
import { logger } from '@/ui/logger';

interface QueueItem {
    id: number;                    // Incremental ID for ordering
    logMessage: any;               
    meta?: Record<string, unknown>;
    delayed: boolean;              // Whether this message should be delayed
    delayMs: number;               // Delay duration (e.g., 250ms)
    toolCallIds?: string[];        // Tool calls to track for early release
    released: boolean;             // Whether delay has been released
    sent: boolean;                 // Whether message has been sent
    orderedTask?: () => Promise<void>; // Another transcript writer's commit, run in queue order
}

export class OutgoingMessageQueue {
    private queue: QueueItem[] = [];
    private nextId = 1;
    private lock = new AsyncLock();
    private processTimer?: NodeJS.Timeout;
    private delayTimers = new Map<number, NodeJS.Timeout>();
    
    constructor(private sendFunction: (message: any, meta?: Record<string, unknown>) => void | Promise<void>) {}
    
    /**
     * Add message to queue
     *
     * @param releaseToolCallIds - Tool call IDs to release atomically before enqueuing.
     *   This ensures the release and enqueue happen within the same lock acquisition,
     *   preventing head-of-line blocking race conditions.
     */
    enqueue(logMessage: any, options?: {
        delay?: number,
        toolCallIds?: string[],
        releaseToolCallIds?: string[],
        meta?: Record<string, unknown>,
    }) {
        void this.lock.inLock(async () => {
            if (options?.releaseToolCallIds && options.releaseToolCallIds.length > 0) {
                for (const toolCallId of options.releaseToolCallIds) {
                    for (const existing of this.queue) {
                        if (existing.toolCallIds?.includes(toolCallId) && !existing.released) {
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
                logMessage,
                meta: options?.meta,
                delayed: !!options?.delay,
                delayMs: options?.delay || 0,
                toolCallIds: options?.toolCallIds,
                released: !options?.delay,  // Not delayed = already released
                sent: false
            };
            
            this.queue.push(item);
            
            // If delayed, set timer to release it
            if (item.delayed) {
                const timer = setTimeout(() => {
                    void this.releaseItem(item.id).catch((error) => {
                        logger.debug('[OutgoingMessageQueue] Failed releasing delayed item (non-fatal)', { error });
                    });
                }, item.delayMs);
                this.delayTimers.set(item.id, timer);
            }
        }).catch((error) => {
            logger.debug('[OutgoingMessageQueue] Failed enqueueing message (non-fatal)', { error });
        });
        
        // Try to process queue
        this.scheduleProcessing();
    }
    
    /**
     * Run another transcript writer's commit after every message enqueued before it, so the
     * relay receives rows in production order. The task's result or error reaches the caller.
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
                    logMessage: null,
                    delayed: false,
                    delayMs: 0,
                    released: true,
                    sent: false,
                    orderedTask,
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
                if (item.toolCallIds?.includes(toolCallId) && !item.released) {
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
        // Sort by ID to ensure order
        this.queue.sort((a, b) => a.id - b.id);
        
        // Process from front of queue
        while (this.queue.length > 0) {
            const item = this.queue[0];
            
            // If not released yet, stop processing (maintain order)
            if (!item.released) {
                break;
            }
            
            // Send if not already sent
            if (!item.sent && item.orderedTask) {
                // Settles its caller's promise itself; never rejects.
                await item.orderedTask();
                item.sent = true;
            } else if (!item.sent) {
                try {
                    if (item.logMessage.type !== 'system') {
                        await this.sendFunction(item.logMessage, item.meta);
                    }
                } catch (error) {
                    // Best-effort: avoid crashing the entire runner if the transport fails.
                    // Drop the item and proceed so the queue doesn't wedge.
                    logger.debug('[OutgoingMessageQueue] Send failed (non-fatal)', { error });
                }
                item.sent = true;
            }
            
            // Remove from queue
            this.queue.shift();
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
