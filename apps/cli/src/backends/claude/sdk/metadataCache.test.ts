import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resolveSDKMetadataCacheKey } from './metadataCache'

let root: string
let pluginsDir: string
let installPath: string
let claudePath: string

function put(path: string, content: string | Buffer): void {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
}

function writeRegistry(version = '1.0.0'): void {
    put(join(pluginsDir, 'installed_plugins.json'), JSON.stringify({
        version: 2,
        plugins: { 'demo@market': [{ scope: 'user', installPath, version }] },
    }))
}

function key() {
    return resolveSDKMetadataCacheKey({ claudePath, runtimeExecutable: process.execPath })
}

describe('resolveSDKMetadataCacheKey plugins', () => {
    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), 'happier-claude-metadata-key-'))
        pluginsDir = join(root, 'claude', 'plugins')
        installPath = join(pluginsDir, 'cache', 'market', 'demo', '1.0.0')
        claudePath = join(root, 'claude.cjs')
        put(claudePath, "process.stdout.write('claude fixture')")
        put(join(installPath, 'commands', 'hello.md'), 'hello')
        writeRegistry()
        vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'claude'))
    })

    afterEach(() => {
        vi.unstubAllEnvs()
        rmSync(root, { recursive: true, force: true })
    })

    it.each([
        ['discarded versions', '.trash/old/demo/commands/old.md'],
        ['marketplace clones', 'marketplaces/market/.git/objects/pack/a.pack'],
        ['download caches', 'plugin-directory-cache-v2.json'],
        ['running-session markers', 'cache/market/demo/1.0.0/.in_use/123'],
    ])('ignores %s, whatever their size', (_label, file) => {
        const before = key()
        expect(before).not.toBeNull()
        put(join(pluginsDir, file), Buffer.alloc(3 * 1024 * 1024))
        expect(key()).toEqual(before)
    })

    it('changes when an installed plugin changes', () => {
        const before = key()
        put(join(installPath, 'commands', 'added.md'), 'added')
        const afterFile = key()
        expect(afterFile).not.toBeNull()
        expect(afterFile).not.toEqual(before)
        writeRegistry('1.0.1')
        expect(key()).not.toEqual(afterFile)
    })

    it('changes when an organization-synced plugin changes', () => {
        const manifest = join(pluginsDir, 'synced', 'org_account', 'manifest.json')
        put(manifest, '{"plugins":[{"name":"a","version":"1"}]}')
        const before = key()
        expect(before).not.toBeNull()
        put(manifest, '{"plugins":[{"name":"a","version":"2"}]}')
        expect(key()).not.toEqual(before)
    })

    it('still produces a key when Claude has no plugins directory', () => {
        rmSync(pluginsDir, { recursive: true })
        expect(key()).not.toBeNull()
    })

    it.each([
        ['missing', null],
        ['malformed', '{'],
        ['an unknown version', '{"version":3,"plugins":{}}'],
        ['missing an install path', '{"version":2,"plugins":{"demo@market":[{}]}}'],
    ])('disables the cache when the plugin registry is %s', (_label, content) => {
        const registry = join(pluginsDir, 'installed_plugins.json')
        if (content === null) rmSync(registry)
        else put(registry, content)
        expect(key()).toBeNull()
    })
})
