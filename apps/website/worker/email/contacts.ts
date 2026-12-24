const EMAIL_ADDRESS = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

export function normalizeAlphaEmail(value: string): string | null {
    const email = value.trim();
    return email.length <= 254 && EMAIL_ADDRESS.test(email) ? email.toLowerCase() : null;
}

export type AlphaDatabase = {
    prepare(sql: string): {
        bind(...values: string[]): {
            first<T>(): Promise<T | null>;
        };
    };
};

export function admitAlphaContact(db: AlphaDatabase, email: string, source: string, now: string) {
    // A confirmed conflict makes no change and returns no row. Keep the same id
    // on retries and opt-ins so the recipient's unsubscribe links remain valid.
    return db.prepare(`
        INSERT INTO alpha_contacts (id, email, status, consent_source, created_at, updated_at)
        VALUES (?, ?, 'pending', ?, ?, ?)
        ON CONFLICT(email) DO UPDATE SET
            status = 'pending',
            consent_source = CASE WHEN status = 'unsubscribed' THEN excluded.consent_source ELSE consent_source END,
            confirmed_at = NULL,
            updated_at = excluded.updated_at
        WHERE status <> 'confirmed'
        RETURNING id
    `).bind(crypto.randomUUID(), email, source, now, now).first<{ id: string }>();
}

export function admitVerifiedAlphaContact(db: AlphaDatabase, email: string, source: string, now: string) {
    // Verified opt-ins share the email list and preserve existing unsubscribe links.
    return db.prepare(`
        INSERT INTO alpha_contacts (id, email, status, consent_source, created_at, updated_at, confirmed_at)
        VALUES (?, ?, 'confirmed', ?, ?, ?, ?)
        ON CONFLICT(email) DO UPDATE SET
            status = 'confirmed',
            consent_source = excluded.consent_source,
            confirmed_at = excluded.confirmed_at,
            updated_at = excluded.updated_at
        WHERE status <> 'confirmed'
        RETURNING id
    `).bind(crypto.randomUUID(), email, source, now, now, now).first<{ id: string }>();
}

export function confirmAlphaContact(db: AlphaDatabase, id: string, issuedAt: string, now: string) {
    // A link sent before the last unsubscribe cannot confirm a later opt-in.
    return db.prepare(`
        UPDATE alpha_contacts
        SET status = 'confirmed', confirmed_at = COALESCE(confirmed_at, ?),
            updated_at = CASE WHEN status = 'pending' THEN ? ELSE updated_at END
        WHERE id = ? AND status IN ('pending', 'confirmed')
            AND (unsubscribed_at IS NULL OR unsubscribed_at <= ?)
        RETURNING id
    `).bind(now, now, id, issuedAt).first<{ id: string }>();
}

export function unsubscribeAlphaContact(db: AlphaDatabase, id: string, now: string) {
    return db.prepare(`
        UPDATE alpha_contacts SET
            status = 'unsubscribed',
            unsubscribed_at = CASE WHEN status <> 'unsubscribed' THEN ? ELSE unsubscribed_at END,
            updated_at = CASE WHEN status <> 'unsubscribed' THEN ? ELSE updated_at END
        WHERE id = ?
        RETURNING id
    `).bind(now, now, id).first<{ id: string }>();
}
