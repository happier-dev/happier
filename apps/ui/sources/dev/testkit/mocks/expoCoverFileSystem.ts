import { afterAll } from 'vitest';

/** Run the real cache owner against a temporary directory through the Expo file API boundary. */
export async function createExpoCoverFileSystemBoundary() {
    const { mkdtempSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    class Directory {
        readonly uri: string;
        constructor(parent: string | Directory, name?: string) {
            const uri = typeof parent === 'string' ? parent : parent.uri;
            this.uri = name === undefined ? uri : path.join(uri, name);
        }
        get exists() { return existsSync(this.uri); }
        get name() { return path.basename(this.uri); }
        create() { mkdirSync(this.uri, { recursive: true }); }
        delete() { rmSync(this.uri, { recursive: true }); }
        list() { return readdirSync(this.uri).map(name => new Directory(this, name)); }
    }
    class File extends Directory {
        override create() { writeFileSync(this.uri, new Uint8Array()); }
        async bytes() { return new Uint8Array(readFileSync(this.uri)); }
        writeSync(value: string | Uint8Array) { writeFileSync(this.uri, value, 'base64'); }
        moveSync(to: File) { renameSync(this.uri, to.uri); }
        override delete() { rmSync(this.uri); }
    }
    const cache = mkdtempSync(path.join(tmpdir(), 'happier-native-covers-'));
    afterAll(() => rmSync(cache, { force: true, recursive: true }));
    return { Directory, File, Paths: { cache: path.join(cache, 'cache'), document: path.join(cache, 'document') } };
}
