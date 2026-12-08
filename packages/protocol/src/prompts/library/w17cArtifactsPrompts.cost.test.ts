import { describe, expect, it, vi } from 'vitest';
import { encodeBase64 } from '../../crypto/base64.js';
import { buildArtifactHtmlDocumentV1 } from '../../artifacts/artifactHtmlDocumentV1.js';
import { readReadOnlySkillContentV1 } from './promptBundleSchemas.js';
import { createSkillActionExecuteV1 } from './skills/skillActionOperations.js';
import { findHeldSkillV1, type SkillProvenanceV1 } from './skills/skillLibraryItemV1.js';
import type { ReachRuleV1 } from '../../reach/reachRuleV1.js';

describe('W17-C Protocol Artifacts & Prompt Library cost contracts', () => {
    it('caches readReadOnlySkillContentV1 for immutable first-party skills without repeated JSON.stringify', () => {
        const first = readReadOnlySkillContentV1('happier:hatch-pet');
        expect(first).not.toBeNull();

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        try {
            for (let i = 0; i < 20; i += 1) {
                const hit = readReadOnlySkillContentV1('happier:hatch-pet');
                expect(hit?.digest).toBe(first?.digest);
                expect(hit?.frontmatter.name).toBe(first?.frontmatter.name);
            }
            expect(stringifySpy.mock.calls.length).toBe(0);
        } finally {
            stringifySpy.mockRestore();
        }
    });

    it('indexes findHeldSkillV1 in O(P + H) instead of O(P * H) JSON.stringify calls', () => {
        const held = Array.from({ length: 400 }, (_, i) => ({
            skillId: `skill-${i}`,
            name: `Skill ${i}`,
            digest: `sha256:${String(i).padStart(64, '0')}`,
            provenance: {
                kind: 'link' as const,
                url: `https://example.com/repo-${i}`,
                ref: { kind: 'gitTree' as const, repo: `org/repo-${i}`, path: `skills/s-${i}`, commit: 'a'.repeat(40) },
            } satisfies SkillProvenanceV1,
        }));
        const candidates = Array.from({ length: 150 }, (_, i) => ({
            name: `Skill ${i + 200}`,
            digest: `sha256:${String(i + 200).padStart(64, '0')}`,
            provenance: held[i + 200]!.provenance,
        }));

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        try {
            for (const candidate of candidates) {
                const found = findHeldSkillV1(held, candidate);
                expect(found?.skillId).toBe(`skill-${candidates.indexOf(candidate) + 200}`);
            }
            // O(P + H) = <= 400 held + 150 candidates = 550 JSON.stringify calls (old code: > 30,000)
            expect(stringifySpy.mock.calls.length).toBeLessThanOrEqual(700);
        } finally {
            stringifySpy.mockRestore();
        }
    });

    it('groups rules in O(N + R) in skills.list instead of O(N * R) filter scans', async () => {
        const skillCount = 120;
        const ruleCount = 240;
        let skillIdReads = 0;

        const rules: Array<ReachRuleV1 & { skillId: string }> = Array.from({ length: ruleCount }, (_, i) => {
            const targetId = `skill-${i % skillCount}`;
            const rule: ReachRuleV1 & { skillId: string } = {
                id: `rule-${i}`,
                skillId: targetId,
                target: { t: 'allMachines' },
                enabled: true,
                createdAt: 1000,
                updatedAt: 1000,
            };
            Object.defineProperty(rule, 'skillId', {
                enumerable: true,
                get() {
                    skillIdReads += 1;
                    return targetId;
                },
            });
            return rule;
        });

        const skillMd = encodeBase64(new TextEncoder().encode('---\nname: sample-skill\ndescription: Desc\n---\nBody\n'));
        const bodyJson = JSON.stringify({
            v: 1,
            entries: [{ path: 'SKILL.md', contentBase64: skillMd, contentKind: 'utf8' }],
            createdAtMs: 1000,
            updatedAtMs: 1000,
        });
        const headers = Array.from({ length: skillCount }, (_, i) => ({
            id: `skill-${i}`,
            header: { v: 1, kind: 'prompt_bundle.v2', title: `Sample ${i}`, bundleSchemaId: 'skills.skill_md_v1' },
            body: bodyJson,
            revision: { headerVersion: 1, bodyVersion: 1 },
            owned: true,
            updatedAt: 1000,
        }));

        const execute = createSkillActionExecuteV1({
            store: {
                list: async () => ({ items: headers, coverage: 'complete' as const }),
                read: async id => headers.find(h => h.id === id) ?? null,
                readMany: async ids => ids.map(id => ({ status: 'fulfilled' as const, value: headers.find(h => h.id === id) ?? null })),
            },
            skillRules: {
                assertCurrent: () => {},
                readCatalog: async () => ({
                    catalog: {
                        status: 'ready',
                        rows: [{ revision: 1, record: { key: 'skill-rules', value: { v: 1, rules } } }],
                        tombstones: [],
                        diagnostics: [],
                    },
                    rawSettings: {},
                    sourceSettingsVersion: 0,
                }),
                writeRecord: async () => ({ status: 'updated', revision: 2, cursor: 2 }),
            },
            includeInSession: async () => ({ ok: true, applied: true, skills: [] }),
            randomId: () => 'id-1',
            nowMs: () => 2000,
        });

        const result = await execute('skills.list', {}, { surface: 'ui' });
        expect((result as { items: unknown[] }).items.length).toBeGreaterThanOrEqual(skillCount);
        // O(N + R) grouping reads each rule.skillId ~1-3x (<= 1,000); old O(N * R) did > 28,800 reads.
        expect(skillIdReads).toBeLessThanOrEqual(1_000);
    });

    it('caches acyclic diamond CSS @import DAGs in O(V + E) in buildArtifactHtmlDocumentV1 while preserving cycles', () => {
        const depth = 10;
        const files: Record<string, { mime: string; contentBase64: string }> = {
            'index.html': {
                mime: 'text/html',
                contentBase64: encodeBase64(new TextEncoder().encode('<!doctype html><html><head><link rel="stylesheet" href="./l0.css"></head><body>hi</body></html>')),
            },
        };
        let cssContentReads = 0;
        for (let level = 0; level < depth; level += 1) {
            const left = `a${level + 1}.css`;
            const right = `b${level + 1}.css`;
            const sources = level === 0 ? ['l0.css'] : [`a${level}.css`, `b${level}.css`];
            for (const name of sources) {
                const css = `@import "./${left}";\n@import "./${right}";\n.${name.replace('.', '_')}{color:red}`;
                const b64 = encodeBase64(new TextEncoder().encode(css));
                const entry = { mime: 'text/css', contentBase64: b64 };
                Object.defineProperty(entry, 'contentBase64', {
                    enumerable: true,
                    get() {
                        cssContentReads += 1;
                        return b64;
                    },
                });
                files[name] = entry;
            }
        }
        for (const leaf of [`a${depth}.css`, `b${depth}.css`]) {
            const b64 = encodeBase64(new TextEncoder().encode(`.leaf{color:blue}`));
            const entry = { mime: 'text/css', contentBase64: b64 };
            Object.defineProperty(entry, 'contentBase64', {
                enumerable: true,
                get() {
                    cssContentReads += 1;
                    return b64;
                },
            });
            files[leaf] = entry;
        }

        const decodeSpy = vi.spyOn(TextDecoder.prototype, 'decode');
        try {
            const html = buildArtifactHtmlDocumentV1({ v: 1, entrypoint: 'index.html', files });
            expect(html).toContain('data:text/css;base64,');
            // 21 CSS files + 1 HTML entrypoint = 22 decodes; old uncached nested CSS did > 2,000 exponential decodes!
            expect(decodeSpy.mock.calls.length).toBeLessThanOrEqual(40);
        } finally {
            decodeSpy.mockRestore();
        }

        // Cyclic CSS imports must still terminate and resolve identically for both entrypoints.
        const cyclic = buildArtifactHtmlDocumentV1({
            v: 1,
            entrypoint: 'index.html',
            files: {
                'index.html': {
                    mime: 'text/html',
                    contentBase64: encodeBase64(new TextEncoder().encode('<!doctype html><html><head><link rel="stylesheet" href="./a.css"><link rel="stylesheet" href="./b.css"></head><body></body></html>')),
                },
                'a.css': { mime: 'text/css', contentBase64: encodeBase64(new TextEncoder().encode('@import "./b.css"; .a{color:red}')) },
                'b.css': { mime: 'text/css', contentBase64: encodeBase64(new TextEncoder().encode('@import "./a.css"; .b{color:blue}')) },
            },
        });
        expect(cyclic).toContain('data:text/css;base64,');
    });
});
