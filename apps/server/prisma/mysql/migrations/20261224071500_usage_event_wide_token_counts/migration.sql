-- A Session's running token total can pass 2,147,483,647, the largest INTEGER.
ALTER TABLE `UsageEvent` MODIFY `inputTokens` DOUBLE NULL,
    MODIFY `outputTokens` DOUBLE NULL,
    MODIFY `reasoningTokens` DOUBLE NULL,
    MODIFY `cacheReadTokens` DOUBLE NULL,
    MODIFY `cacheWriteTokens` DOUBLE NULL,
    MODIFY `totalTokens` DOUBLE NULL,
    MODIFY `contextUsedTokens` DOUBLE NULL,
    MODIFY `contextWindowTokens` DOUBLE NULL;
