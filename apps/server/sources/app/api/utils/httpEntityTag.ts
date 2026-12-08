import { createHash } from 'node:crypto';

export function makeHttpEntityTag(bytes: string | Uint8Array): string {
    return `"${createHash('sha256').update(bytes).digest('hex')}"`;
}

export function matchesHttpIfNoneMatch(value: string | string[] | undefined, etag: string): boolean {
    const values = Array.isArray(value) ? value : [value ?? ''];
    return values.flatMap(value => value.split(',')).some(value => value.trim() === '*'
        || value.trim().replace(/^W\//, '') === etag.replace(/^W\//, ''));
}
