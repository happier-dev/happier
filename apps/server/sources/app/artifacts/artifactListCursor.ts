export function parseArtifactListCursor(value: string | undefined): { updatedAt: Date; id: string } | null {
    if (!value) return null;
    try {
        const decoded = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as unknown;
        if (!decoded || typeof decoded !== "object") return null;
        const record = decoded as Record<string, unknown>;
        const updatedAt = new Date(Number(record.updatedAt));
        return typeof record.id === "string" && Number.isFinite(updatedAt.getTime())
            ? { updatedAt, id: record.id }
            : null;
    } catch {
        return null;
    }
}

export function encodeArtifactListCursor(updatedAt: number, id: string): string {
    return Buffer.from(JSON.stringify({ updatedAt, id }), "utf8").toString("base64url");
}
