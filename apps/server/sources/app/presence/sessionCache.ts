interface SessionCacheEntry {
    validUntil: number;
    sessionId: string;
    active: boolean;
}

/**
 * Session-scoped publisher activity observed at socket handshake, read by the
 * retention rule so it never deletes a Session a live publisher just bound.
 */
class ActivityCache {
    private sessionsById = new Map<string, Map<string, SessionCacheEntry>>();
    private nextCleanupAt = 0;
    
    // Cache TTL (30 seconds)
    private readonly CACHE_TTL = 30 * 1000;
    
    private readonly CLEANUP_INTERVAL = 5 * 60 * 1000;

    seedSessionValidity(params: Readonly<{
        sessionId: string;
        userId: string;
        active: boolean;
    }>): void {
        const now = Date.now();
        this.maybeCleanup(now);
        let entries = this.sessionsById.get(params.sessionId);
        if (!entries) {
            entries = new Map();
            this.sessionsById.set(params.sessionId, entries);
        }
        entries.set(params.userId, {
            validUntil: now + this.CACHE_TTL,
            sessionId: params.sessionId,
            active: params.active,
        });
    }

    private maybeCleanup(now: number): void {
        if (this.nextCleanupAt && now < this.nextCleanupAt) return;
        this.cleanup(now);
        this.nextCleanupAt = now + this.CLEANUP_INTERVAL;
    }

    isSessionObservedActive(sessionId: string, now = Date.now()): boolean {
        this.maybeCleanup(now);
        const entries = this.sessionsById.get(sessionId);
        if (!entries) return false;
        for (const entry of entries.values()) {
            if (entry.validUntil <= now) continue;
            if (entry.active) {
                return true;
            }
        }
        return false;
    }

    markSessionInactive(sessionId: string, _userId: string, _timestamp: number): void {
        this.sessionsById.delete(sessionId);
    }

    // Cleanup old cache entries periodically
    cleanup(now = Date.now()): void {
        for (const [sessionId, entries] of this.sessionsById.entries()) {
            for (const [userId, entry] of entries.entries()) {
                if (entry.validUntil < now) {
                    entries.delete(userId);
                }
            }
            if (entries.size === 0) {
                this.sessionsById.delete(sessionId);
            }
        }
    }

    async shutdown(): Promise<void> {
        this.nextCleanupAt = 0;
        this.sessionsById.clear();
    }
}

// Global instance
export const activityCache = new ActivityCache();
