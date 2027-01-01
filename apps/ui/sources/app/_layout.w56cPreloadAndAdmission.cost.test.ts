import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as cliCommonRegistration from '@happier-dev/cli-common/plugins/registration';
import type { TargetedContributionManifestDeclaration } from '@happier-dev/cli-common/plugins/registration';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import type { PluginSourceCustodyV1 } from '@happier-dev/protocol/plugins/runtime/sourceCustody';

vi.mock('@/sync/domains/plugins/availability/projection', () => ({
    readPluginAccountAvailability: vi.fn(),
}));
vi.mock('@/components/plugins/surfaces/pluginSurfaceTargetedDeclarations', () => ({
    createPluginSurfaceTargetedDeclarationSource: vi.fn(),
}));

import {
    resolveCachedManifestTargetedContributions,
    resolveCachedPointTargetedContribution,
} from '@/components/plugins/surfaces/accountTargetedContributionSnapshot';

const UI_ROOT = path.resolve(__dirname, '../..');
const UI_SRC = path.resolve(UI_ROOT, 'sources');
const EXTS = [
    '.web.tsx', '.web.ts', '.tsx', '.ts', '.web.jsx', '.web.js', '.jsx', '.js',
    '/index.web.tsx', '/index.web.ts', '/index.tsx', '/index.ts', '/index.js',
];

function resolveImport(fromFile: string, spec: string): string | null {
    if (!spec.startsWith('@/') && !spec.startsWith('.')) return `PKG:${spec}`;
    const base = spec.startsWith('@/')
        ? path.join(UI_SRC, spec.slice(2))
        : path.resolve(path.dirname(fromFile), spec);
    for (const candidate of [base, ...EXTS.map((ext) => `${base}${ext}`)]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            return path.relative(UI_ROOT, candidate).replace(/\\/g, '/');
        }
    }
    return null;
}

function readStaticImports(relFile: string): string[] {
    const abs = path.join(UI_ROOT, relFile);
    let src = fs.readFileSync(abs, 'utf8');
    src = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const out = new Set<string>();
    const re = /(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[\s\S]*?\bfrom\s+)?["']([^"']+)["']/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(src)) !== null) {
        const stmt = match[0];
        const brace = stmt.match(/\{([\s\S]*?)\}/);
        if (brace && !/import\s+[A-Za-z_$*]/.test(stmt) && !/export\s+\*/.test(stmt)) {
            const items = brace[1]!.split(',').map((item) => item.trim()).filter(Boolean);
            if (items.length > 0 && items.every((item) => item.startsWith('type '))) continue;
        }
        const resolved = resolveImport(abs, match[1]!);
        if (resolved) out.add(resolved);
    }
    return [...out];
}

function walkReachable(roots: readonly string[]): Set<string> {
    const visited = new Set<string>(roots);
    const queue = [...roots];
    for (let i = 0; i < queue.length; i += 1) {
        const cur = queue[i]!;
        if (cur.startsWith('PKG:')) continue;
        for (const next of readStaticImports(cur)) {
            if (!visited.has(next)) {
                visited.add(next);
                queue.push(next);
            }
        }
    }
    return visited;
}

const DESCRIPTOR_SCHEMA = defineProtocolObject(
    { label: defineProtocolString({ minLength: 1 }) },
    { policy: 'closed' },
).jsonSchema;
const RESULT_SCHEMA = defineProtocolObject(
    { ok: defineProtocolLiteral(true) },
    { policy: 'closed' },
).jsonSchema;

function makeSourceCustody(pluginId: string): PluginSourceCustodyV1 {
    return Object.freeze({
        kind: 'bundled_first_party',
        packagedRuntime: Object.freeze({
            kind: 'source_declaration',
            packageName: `@happier-dev/plugin-${pluginId}`,
        }),
    });
}

function makeTargetDeclaration(pluginId: string, pointIds: readonly string[]): TargetedContributionManifestDeclaration {
    const manifest = PluginPortableReleaseManifestV1Schema.parse({
        schemaVersion: 2,
        version: '1.0.0',
        id: pluginId,
        displayName: pluginId,
        runtime: { apiVersion: 1 },
        contributes: {
            pluginContributionPoints: pointIds.map((pointId) => ({
                id: pointId,
                protocols: [{
                    id: `${pluginId}/${pointId}`,
                    version: 1,
                    descriptor: DESCRIPTOR_SCHEMA,
                    operations: {
                        run: {
                            required: true,
                            input: { kind: 'contributorDefined' },
                            resultSchema: RESULT_SCHEMA,
                            action: { surfaces: ['plugin', 'ui'], dangerLevel: 'safe' },
                        },
                    },
                }],
            })),
        },
    });
    return {
        manifest,
        occurrenceId: `occ:${pluginId}`,
        sourceCustody: makeSourceCustody(pluginId),
    };
}

function makeContributorDeclaration(
    pluginId: string,
    targetPluginId: string,
    contributions: readonly Readonly<{ id: string; pointId: string; descriptor: Record<string, unknown> }>[],
): TargetedContributionManifestDeclaration {
    const manifest = PluginPortableReleaseManifestV1Schema.parse({
        schemaVersion: 2,
        version: '1.0.0',
        id: pluginId,
        displayName: pluginId,
        runtime: { apiVersion: 1 },
        contributes: {
            actions: [{
                id: 'do-run',
                title: 'Run',
                scopes: ['global'],
                surfaces: ['plugin', 'ui'],
                dangerLevel: 'safe',
                placementBindings: [],
                execution: { target: 'daemon' },
                inputSchema: { type: 'object' },
                resultSchema: RESULT_SCHEMA,
            }],
            targetedPluginContributions: contributions.map((entry) => ({
                id: entry.id,
                target: { pluginId: targetPluginId, pointId: entry.pointId },
                protocol: { id: `${targetPluginId}/${entry.pointId}`, version: 1 },
                descriptor: entry.descriptor,
                operations: { run: 'do-run' },
            })),
        },
    });
    return {
        manifest,
        occurrenceId: `occ:${pluginId}`,
        sourceCustody: makeSourceCustody(pluginId),
    };
}

describe('W56-C root preload graph detachment and targeted admission reuse cost contracts', () => {
    it('detaches clientInvocationV1, prepareThemeCss, ShortcutsSheet, teamSetupPlan, and useUpdatesSummary runtime from root layouts', () => {
        const rootImports = new Set(readStaticImports('sources/app/_layout.tsx'));
        expect(rootImports.has('sources/components/appShell/currentUiContext/currentUiContextVoiceToolPort.ts')).toBe(false);
        expect(rootImports.has('sources/updates/useUpdatesSummary.ts')).toBe(false);

        const reachable = walkReachable([
            'sources/app/_layout.tsx',
            'sources/app/(app)/_layout.tsx',
        ]);
        expect(reachable.has('sources/components/appShell/currentUiContext/currentUiContextVoiceToolPort.ts')).toBe(false);
        expect(reachable.has('PKG:@happier-dev/protocol/plugins/actions/clientInvocationV1')).toBe(false);
        expect(reachable.has('sources/theme/css/prepareThemeCss.ts')).toBe(false);
        expect(reachable.has('sources/keyboard/shortcutsSheet/ShortcutsSheet.tsx')).toBe(false);
        expect(reachable.has('PKG:@happier-dev/protocol/actions/settings/keyboardPreferenceMutations')).toBe(false);
        expect(reachable.has('sources/components/teams/setup/teamSetupPlan.ts')).toBe(false);
        expect(reachable.has('PKG:@happier-dev/protocol/machines/setup/machineRecipeV1')).toBe(false);
        expect(reachable.has('sources/updates/useUpdatesSummary.ts')).toBe(false);
        expect(reachable.has('sources/updates/buildMachineUpdateGroups.ts')).toBe(false);
        expect(reachable.has('PKG:@happier-dev/protocol/bots/templates/botTemplateActionsV1')).toBe(false);
        expect(reachable.has('PKG:@happier-dev/protocol/bots/templates/botTemplateV1')).toBe(false);
        expect(reachable.has('sources/components/sessions/bots/templates/botTemplateDraftActions.ts')).toBe(false);
        expect(reachable.has('sources/components/sessions/bots/templates/botTemplateUpdateCopy.ts')).toBe(false);
        expect(reachable.has('sources/components/sessions/bots/templates/BotSetupInConversationBody.tsx')).toBe(false);
    });

    it('keeps Bot template setup out of the shared transcript footer and head until an eligible conversation shows it', () => {
        const reachable = walkReachable(['sources/components/sessions/transcript/ChatListFrameSlots.tsx',
            'sources/components/sessions/bots/templates/BotForLaterInHead.tsx']);
        expect(reachable.has('sources/components/sessions/bots/templates/BotTemplateFinishSetup.tsx')).toBe(false);
        expect(reachable.has('sources/components/sessions/bots/templates/BotSetupInConversationBody.tsx')).toBe(false);
    });

    it('reuses already-admitted target-scoped snapshots on point queries instead of re-admitting each point', () => {
        const declarations: TargetedContributionManifestDeclaration[] = [
            makeTargetDeclaration('w56c.target', ['point-a', 'point-b']),
            makeContributorDeclaration('w56c.contrib-valid', 'w56c.target', [
                { id: 'contrib-a', pointId: 'point-a', descriptor: { label: 'valid-a' } },
                { id: 'contrib-b', pointId: 'point-b', descriptor: { label: 'valid-b' } },
            ]),
            makeContributorDeclaration('w56c.contrib-invalid', 'w56c.target', [
                { id: 'contrib-bad', pointId: 'point-a', descriptor: { wrong: 123 } },
            ]),
        ];

        const admitSpy = vi.spyOn(cliCommonRegistration, 'resolveManifestTargetedContributions');
        try {
            const targetAdmitted = resolveCachedManifestTargetedContributions(declarations, undefined, { targetPluginId: 'w56c.target' });
            const pointA = resolveCachedPointTargetedContribution(declarations, {
                targetPluginId: 'w56c.target',
                pointId: 'point-a',
                protocol: { id: 'w56c.target/point-a', version: 1 },
            });
            const pointB = resolveCachedPointTargetedContribution(declarations, {
                targetPluginId: 'w56c.target',
                pointId: 'point-b',
                protocol: { id: 'w56c.target/point-b', version: 1 },
            });

            expect(admitSpy).toHaveBeenCalledTimes(1);
            expect(pointA).toBe(targetAdmitted.read({ targetPluginId: 'w56c.target', pointId: 'point-a', protocol: { id: 'w56c.target/point-a', version: 1 } }));
            expect(pointB).toBe(targetAdmitted.read({ targetPluginId: 'w56c.target', pointId: 'point-b', protocol: { id: 'w56c.target/point-b', version: 1 } }));
            expect(pointA?.contributions.map((c) => c.contributor.pluginId)).toEqual(['w56c.contrib-valid']);
            expect(pointB?.contributions.map((c) => c.contributor.pluginId)).toEqual(['w56c.contrib-valid']);
        } finally {
            admitSpy.mockRestore();
        }
    });
});
