-- Key bounds restrict the index to hosted analytics claims.
CREATE INDEX "SimpleCache_hosted_analytics_payer_createdAt_idx"
    ON "SimpleCache" (split_part(substr("value", strpos("value", ':') + 38), ':"', 1), "createdAt")
    WHERE "key" >= 'hosted-analytics.inflight.v1:' AND "key" < 'hosted-analytics.inflight.v2:';
