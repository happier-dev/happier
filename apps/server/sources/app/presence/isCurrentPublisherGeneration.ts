/** A heartbeat advances both timestamps without changing the registered publisher. */
export function isCurrentPublisherGeneration(
    session: Readonly<{ publisherGeneration: bigint; lastActiveAt: Date; publisherGenerationLastActiveAt: Date | null }>,
    publisherGeneration: bigint,
): boolean {
    return session.publisherGeneration === publisherGeneration
        && session.publisherGenerationLastActiveAt?.getTime() === session.lastActiveAt.getTime();
}
