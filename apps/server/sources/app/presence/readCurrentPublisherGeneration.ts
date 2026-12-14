/** A heartbeat advances both timestamps without changing the registered publisher. */
export function readCurrentPublisherGeneration(
    session: Readonly<{ publisherGeneration: bigint; lastActiveAt: Date; publisherGenerationLastActiveAt: Date | null }>,
): bigint | null {
    return session.publisherGenerationLastActiveAt?.getTime() === session.lastActiveAt.getTime()
        ? session.publisherGeneration
        : null;
}
