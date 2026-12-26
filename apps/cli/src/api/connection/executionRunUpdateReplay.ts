/** Latest Run publications whose receipt by Home's transport is still uncertain. */
export class ExecutionRunUpdateReplay<Update> {
    private connection: object | undefined;
    private sincePing = new Map<string, Update>();
    private awaitingPong = new Map<string, Update>();

    remember(runId: string, update: Update): void {
        this.awaitingPong.delete(runId);
        this.sincePing.set(runId, update);
    }

    onHeartbeat(connection: object): void {
        if (connection !== this.connection) return;

        // Engine.IO queues a pong behind earlier writes, then Home schedules
        // its next ping after receiving that pong. One ping only moves the
        // cohort forward; the next confirms its receipt at the transport.
        const confirmed = this.awaitingPong;
        confirmed.clear();
        this.awaitingPong = this.sincePing;
        this.sincePing = confirmed;
    }

    replay(connection: object, send: (update: Update) => void): void {
        this.connection = connection;
        // A newer publication already removed its previous version from this
        // cohort. Re-sent updates need a fresh heartbeat on this connection.
        for (const [runId, update] of this.awaitingPong) {
            this.sincePing.set(runId, update);
        }
        this.awaitingPong.clear();
        for (const update of this.sincePing.values()) send(update);
    }

    clear(): void {
        this.connection = undefined;
        this.sincePing.clear();
        this.awaitingPong.clear();
    }
}
