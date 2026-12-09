/**
 * PushableAsyncIterable - A generic async iterable that allows external pushing
 * Provides a clean API for creating async iterables that can be pushed to from external sources
 */

/**
 * A pushable async iterable implementation
 * Allows asynchronous pushing of values that can be consumed via for-await-of
 */
export class PushableAsyncIterable<T> implements AsyncIterableIterator<T> {
    private queue: Array<T | undefined> = []
    private queueHead = 0
    private waiters: Array<{
        resolve: (value: IteratorResult<T>) => void
        reject: (error: Error) => void
    } | undefined> = []
    private waitersHead = 0
    private isDone = false
    private error: Error | null = null
    private started = false

    constructor() {}

    private dequeueQueue(): T {
        const value = this.queue[this.queueHead] as T
        this.queue[this.queueHead] = undefined
        this.queueHead += 1
        if (this.queueHead === this.queue.length) {
            this.queue.length = 0
            this.queueHead = 0
        } else if (this.queueHead >= 64 && this.queueHead * 2 >= this.queue.length) {
            this.queue = this.queue.slice(this.queueHead)
            this.queueHead = 0
        }
        return value
    }

    private dequeueWaiter(): {
        resolve: (value: IteratorResult<T>) => void
        reject: (error: Error) => void
    } | undefined {
        if (this.waitersHead >= this.waiters.length) {
            return undefined
        }
        const waiter = this.waiters[this.waitersHead]
        this.waiters[this.waitersHead] = undefined
        this.waitersHead += 1
        if (this.waitersHead === this.waiters.length) {
            this.waiters.length = 0
            this.waitersHead = 0
        } else if (this.waitersHead >= 64 && this.waitersHead * 2 >= this.waiters.length) {
            this.waiters = this.waiters.slice(this.waitersHead)
            this.waitersHead = 0
        }
        return waiter
    }

    /**
     * Push a value to the iterable
     */
    push(value: T): void {
        if (this.isDone) {
            throw new Error('Cannot push to completed iterable')
        }
        
        if (this.error) {
            throw this.error
        }

        // If there's a waiting consumer, deliver directly
        const waiter = this.dequeueWaiter()
        if (waiter) {
            waiter.resolve({ done: false, value })
        } else {
            // Otherwise queue the value
            this.queue.push(value)
        }
    }

    /**
     * Mark the iterable as complete
     */
    end(): void {
        if (this.isDone) {
            return
        }
        
        this.isDone = true
        this.cleanup()
    }

    /**
     * Set an error on the iterable
     */
    setError(err: Error): void {
        if (this.isDone) {
            return
        }
        
        this.error = err
        this.isDone = true
        this.cleanup()
    }

    /**
     * Cleanup waiting consumers
     */
    private cleanup(): void {
        // Resolve or reject all waiting consumers
        for (let index = this.waitersHead; index < this.waiters.length; index += 1) {
            const waiter = this.waiters[index]
            if (!waiter) continue
            if (this.error) {
                waiter.reject(this.error)
            } else {
                waiter.resolve({ done: true, value: undefined })
            }
        }
        this.waiters.length = 0
        this.waitersHead = 0
    }

    /**
     * AsyncIterableIterator implementation
     */
    async next(): Promise<IteratorResult<T>> {
        // Return queued items first
        if (this.queueHead < this.queue.length) {
            return { done: false, value: this.dequeueQueue() }
        }

        // Check if we're done or have an error
        if (this.isDone) {
            if (this.error) {
                throw this.error
            }
            return { done: true, value: undefined }
        }

        // Wait for next value
        return new Promise<IteratorResult<T>>((resolve, reject) => {
            this.waiters.push({ resolve, reject })
        })
    }

    /**
     * AsyncIterableIterator return implementation
     */
    async return(_value?: any): Promise<IteratorResult<T>> {
        this.end()
        return { done: true, value: undefined }
    }

    /**
     * AsyncIterableIterator throw implementation
     */
    async throw(e: any): Promise<IteratorResult<T>> {
        this.setError(e instanceof Error ? e : new Error(String(e)))
        throw this.error
    }

    /**
     * Make this iterable
     */
    [Symbol.asyncIterator](): AsyncIterableIterator<T> {
        if (this.started) {
            throw new Error('PushableAsyncIterable can only be iterated once')
        }
        this.started = true
        return this
    }

    /**
     * Check if the iterable is done
     */
    get done(): boolean {
        return this.isDone
    }

    /**
     * Check if the iterable has an error
     */
    get hasError(): boolean {
        return this.error !== null
    }

    /**
     * Get the current queue size
     */
    get queueSize(): number {
        return this.queue.length - this.queueHead
    }

    /**
     * Get the number of waiting consumers
     */
    get waiterCount(): number {
        return this.waiters.length - this.waitersHead
    }
}