CREATE INDEX "review_comments_account_session_run_updated_rev_id_idx"
    ON "review_comments"("account_id", "session_id", "run_id", "updated_at" DESC, "server_revision" DESC, "id" DESC);

CREATE INDEX "review_comments_finding_identity_review_idx"
    ON "review_comments"("finding_identity", "review_id");
