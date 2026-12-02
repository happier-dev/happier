import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { compositeThemeColor, parseThemeColorValue, themeContrastRatio } from '@happier-dev/protocol/account/settings/themeColor';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { DesignSystemV1Schema, projectDesignMarkdown, projectDesignTokensCss, type DesignSystemV1, type DesignTokenModeV1 } from '../artifacts/designSystemV1.js';
import { DESIGN_ASPECTS, type DesignAspectV1, type DesignEvidenceV1 } from './designEvidenceV1.js';

const evidenceOrder = { declared: 0, observed: 1, inferred: 2 } as const;
const contrastPairs = [
    ['--sc-foreground', '--sc-background'],
    ['--sc-text', '--sc-surface'],
    ['--sc-primary-foreground', '--sc-primary'],
] as const;

function readContrast(modes: readonly DesignTokenModeV1[]) {
    return modes.flatMap(mode => contrastPairs.flatMap(([foreground, background]) => {
        const fg = parseThemeColorValue(mode.tokens[foreground] ?? '');
        const bg = parseThemeColorValue(mode.tokens[background] ?? '');
        if (!fg || !bg || bg.alpha !== 1) return [];
        return [{ modeId: mode.id, foreground, background, ratio: themeContrastRatio(compositeThemeColor(fg, bg.rgb), bg.rgb) }];
    }));
}

function contextualSpecimen(modes: readonly DesignTokenModeV1[]): DesignSystemV1['specimens'] {
    const mode = modes.find(item => item.kind === 'light') ?? modes[0];
    if (!mode) return [];
    const role = (fallback: string, ...keys: string[]) => {
        const key = keys.find(candidate => mode.tokens[candidate] !== undefined);
        return key ? `var(${key})` : fallback;
    };
    return [{ id: 'soul-specimen', title: 'Interface specimen', layerTree: { roots: ['surface'], nodes: {
        surface: { kind: 'element', namespace: 'html', tag: 'section', attributes: {}, children: ['heading', 'action'],
            styles: { 'background-color': role('transparent', '--sc-background', '--sc-surface'),
                color: role('inherit', '--sc-foreground', '--sc-text'), 'font-family': role('inherit', '--sc-font-body'),
                padding: role('1rem', '--sc-spacing-md'), 'border-radius': role('0', '--sc-radius-md') } },
        heading: { kind: 'element', namespace: 'html', tag: 'h2', attributes: {}, children: ['heading-copy'], styles: {} },
        'heading-copy': { kind: 'text', text: 'Project overview' },
        action: { kind: 'element', namespace: 'html', tag: 'button', attributes: {}, children: ['action-copy'],
            styles: { 'background-color': role('transparent', '--sc-primary'), color: role('inherit', '--sc-primary-foreground') } },
        'action-copy': { kind: 'text', text: 'Continue' },
    } } }];
}

export function blendDesignSystem(input: Readonly<{
    evidence: readonly DesignEvidenceV1[];
    choices?: Partial<Record<DesignAspectV1, string>>;
}>) {
    const choices: Partial<Record<DesignAspectV1, string>> = {};
    const modes = new Map<string, DesignTokenModeV1>();
    const sources = new Map<string, DesignSystemV1['provenance'][number]>();
    const prose: string[] = [];
    for (const aspect of DESIGN_ASPECTS) {
        const requested = input.choices?.[aspect];
        const available = input.evidence.filter(item => item.aspects[aspect]);
        const selected = requested === undefined
            ? available.sort((a, b) => evidenceOrder[a.aspects[aspect]!.origin] - evidenceOrder[b.aspects[aspect]!.origin])[0]
            : available.find(item => item.id === requested);
        if (!selected) {
            if (requested !== undefined) throw new PluginError({ code: 'design_evidence_unavailable', message: 'The chosen source has no evidence for that aspect.' });
            continue;
        }
        choices[aspect] = selected.id;
        const data = selected.aspects[aspect]!;
        if (data.markdown) prose.push(data.markdown);
        for (const mode of data.modes) {
            const current = modes.get(mode.id);
            modes.set(mode.id, current ? { ...current, tokens: { ...current.tokens, ...mode.tokens } } : mode);
        }
        const source = sources.get(selected.id) ?? { source: selected.locator, revision: selected.revision, attributes: [] };
        source.attributes.push(aspect);
        sources.set(selected.id, source);
    }
    if (!sources.size) throw new PluginError({ code: 'design_evidence_unavailable', message: 'Capture evidence before proposing a blend.' });
    const tokenModes = [...modes.values()];
    const system = DesignSystemV1Schema.parse({
        v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: prose.join('\n\n'),
        tokenModes, provenance: [...sources.values()], specimens: contextualSpecimen(tokenModes), assets: [],
    });
    return { plan: { choices, missing: DESIGN_ASPECTS.filter(aspect => choices[aspect] === undefined) }, system,
        contrast: readContrast(tokenModes), designMarkdown: projectDesignMarkdown(system), tokensCss: projectDesignTokensCss(tokenModes) };
}
