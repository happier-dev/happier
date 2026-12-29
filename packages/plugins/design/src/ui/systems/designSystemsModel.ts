/**
 * The Lab 4 surfaces' view model: what a dropped or pasted item becomes, how the 3-level breakpoint chain reads on
 * the Project's Design tab, what each checklist row says while references are read, and the Blend plan
 * `system/blend` returns after reading. Pure: every decision here comes from an owner's result (`projectDesignBreakpoints`,
 * `sources/extract`, `system/blend`); the hosted page only executes the owners' Actions.
 */
import type { ActionSessionAddressV1 } from '@happier-dev/plugin-sdk/sessions';
import { compositeThemeColor, parseThemeColorValue, themeContrastRatio, themeRelativeLuminance } from '@happier-dev/plugin-sdk/ui';

import { DEFAULT_DESIGN_BREAKPOINTS, projectDesignBreakpoints, type DesignSystemV1, type DesignTokenModeV1 } from '../../artifacts/designSystemV1.js';
import { DESIGN_ASPECTS, type DesignAspectV1, type DesignEvidenceV1 } from '../../sources/designEvidenceV1.js';
import type { DesignBlendOutcome } from './DesignSystemCreate.js';
import { say, sayCount } from '../designText.js';

/* ───────── references: what is attached before anything is read ───────── */

export type DesignSourceKind = DesignEvidenceV1['source'];
/** The `sources/extract` input for one reference (the owner's discriminated union, as JSON). */
export type DesignExtractInput = Readonly<Record<string, string | number | Readonly<Record<string, unknown>>>> & { kind: DesignSourceKind };

export type DesignReference = Readonly<{
    id: string;
    kind: DesignSourceKind;
    name: string;
    detail: string;
    /** Absent when the hosted page cannot form the owner's input; `missing` then says what is needed. */
    input?: DesignExtractInput;
    /** A window is read through the Session that listed it. */
    sourceSession?: ActionSessionAddressV1;
    missing?: string;
    /** Colours already read (sampled when the reference landed), in reading order. */
    colours?: readonly string[];
    /** A local picture of the reference. */
    previewUrl?: string;
}>;

function sourceKindOf(locator: string): DesignSourceKind {
    if (locator.startsWith('workspace:') || locator.startsWith('session:')) return 'repo';
    if (locator.startsWith('computer:')) return 'window';
    if (locator.startsWith('session-media:') || locator.startsWith('uploaded-screenshot:')) return 'screenshot';
    // A registry item is `repository#path`; a website is an origin, which has no `#`.
    if (/^https?:[^#]*$/u.test(locator)) return 'website';
    return 'registry';
}

function sourceName(locator: string, kind: DesignSourceKind, projectName: string) {
    if (kind === 'repo') return projectName;
    if (kind === 'website') { try { return new URL(locator).host; } catch { return locator; } }
    if (kind === 'registry') return locator.split(/[#/]/u).filter(Boolean).at(-1) ?? locator;
    return kind === 'window' ? say('plugins.design.ui.appWindow', 'App window') : say('plugins.design.ui.screenshots', 'Screenshots');
}

export function savedDesignSystemOutcome(system: DesignSystemV1, projectName = say('plugins.design.ui.projectFiles', 'Project files')): DesignBlendOutcome {
    return {
        result: { choices: {}, system, designMarkdown: system.designMarkdown },
        evidence: [], evidenceOf: {},
        references: system.provenance.map(({ source }, index) => {
            const kind = sourceKindOf(source);
            const name = sourceName(source, kind, projectName);
            return { id: `saved-${index}`, kind, name, detail: name };
        }),
    };
}

let referenceSequence = 0;
function referenceId(kind: DesignSourceKind) {
    referenceSequence += 1;
    return `${kind}-${Date.now().toString(36)}-${referenceSequence}`;
}

/** A pasted string that names a website: a full http(s) URL, or a bare host such as `example.studio/pricing`. */
export function readWebsiteUrl(text: string): URL | null {
    const value = text.trim();
    if (!value || /\s/u.test(value)) return null;
    const candidate = /^[a-z][a-z0-9+.-]*:/iu.test(value) ? value : /^[a-z0-9-]+(\.[a-z0-9-]+)+(?:[/?#].*)?$/iu.test(value) ? `https://${value}` : null;
    if (!candidate) return null;
    try {
        const url = new URL(candidate);
        return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? url : null;
    } catch { return null; }
}

export function websiteReference(url: URL, pages: readonly string[] = [say('plugins.design.ui.home', 'Home')]): DesignReference {
    const id = referenceId('website');
    return {
        id, kind: 'website', name: url.host, detail: say('plugins.design.ui.managedBrowser', '{join} · Managed Browser', { join: pages.join(', ') }),
        input: { kind: 'website', url: url.href, viewId: `design-view-${id}` },
    };
}

export type DesignDrop = Readonly<{ text?: string; files?: readonly Readonly<{ name: string; imageDataUrl?: string }>[] }>;
export type DesignDropRouting = Readonly<{ added: readonly DesignReference[]; refused?: string }>;

/**
 * Route one drop or paste to its source: a link reads as a Website, images as Screenshots. Anything else is refused
 * with the reason, never silently dropped.
 */
export function routeDesignDrop(drop: DesignDrop): DesignDropRouting {
    const added: DesignReference[] = [];
    for (const { name, imageDataUrl } of drop.files ?? []) {
        if (imageDataUrl) added.push({
            id: referenceId('screenshot'), kind: 'screenshot',
            name, detail: say('plugins.design.ui.images1Image', 'Images · 1 image'), previewUrl: imageDataUrl,
            input: { kind: 'screenshot', imageDataUrl },
        });
    }
    const text = drop.text?.trim();
    if (text) {
        const url = readWebsiteUrl(text);
        if (url) added.push(websiteReference(url));
        else if (!added.length) return { added, refused: say('plugins.design.ui.pasteAWebsiteAddressOr', 'Paste a website address, or drop screenshots.') };
    }
    if (drop.files?.some(file => !file.imageDataUrl)) {
        return { added, refused: say('plugins.design.ui.someFilesCouldNotBe', 'Some files could not be read as screenshots. Choose a PNG, JPEG, WebP or GIF image.') };
    }
    return { added };
}

/* ───────── default breakpoints: work → Project → Account → Happier ───────── */

const BREAKPOINT_LABELS = {
    desktop: ['plugins.design.ui.desktop', 'Desktop'],
    tablet: ['plugins.design.ui.tablet', 'Tablet'],
    phone: ['plugins.design.ui.phone', 'Phone'],
} as const;

export type DesignBreakpointLevel = 'work' | 'project' | 'account' | 'default';
export type DesignBreakpointDevice = keyof typeof BREAKPOINT_LABELS;
export type DesignBreakpointChip = Readonly<{ width: number; device: DesignBreakpointDevice; label: string; personal: boolean }>;
export type DesignBreakpointView = Readonly<{ level: DesignBreakpointLevel; chips: readonly DesignBreakpointChip[] }>;

function breakpointChip(width: number, personal: boolean): DesignBreakpointChip {
    const device = width >= 1024 ? 'desktop' : width >= 600 ? 'tablet' : 'phone';
    const [key, fallback] = BREAKPOINT_LABELS[device];
    return { width, device, label: say(key, fallback), personal };
}

/** The widths a viewer sees, read through the one breakpoint owner, plus their personal widths when they asked. */
export function resolveBreakpointView(input: Readonly<{
    work?: readonly number[]; project?: readonly number[]; account?: readonly number[]; alwaysIncludePersonal?: boolean;
}>): DesignBreakpointView {
    const { breakpoints, personalBreakpoints } = projectDesignBreakpoints(input);
    const level: DesignBreakpointLevel = input.work ? 'work' : input.project ? 'project' : input.account ? 'account' : 'default';
    return {
        level,
        chips: [...breakpoints.map(width => breakpointChip(width, false)),
            ...personalBreakpoints.filter(width => !breakpoints.includes(width))
                .map(width => breakpointChip(width, true))],
    };
}

export const breakpointLevelNote = (level: DesignBreakpointLevel): string => ({
    work: say('plugins.design.ui.setOnThisWork', 'Set on this design.'),
    project: say('plugins.design.ui.setForThisProjectEveryone', 'Set for this Project; everyone here uses them.'),
    account: say('plugins.design.ui.fromYourDesignSettingsUntil', 'From your Design settings, until this Project sets its own.'),
    default: say('plugins.design.ui.happiersDefaultUntilThisProjectSets', 'Happier\'s default, {widths}, until this Project sets its own.', { widths: say('plugins.design.ui.and', '{list} and {last}',
        { list: DEFAULT_DESIGN_BREAKPOINTS.slice(0, -1).join(', '), last: DEFAULT_DESIGN_BREAKPOINTS.at(-1)! }) }),
})[level];

/* ───────── the run: one calm checklist row per reference, then the synthesis ───────── */

export type DesignReadState =
    | Readonly<{ status: 'pending' }>
    | Readonly<{ status: 'running' }>
    | Readonly<{ status: 'done'; evidence: DesignEvidenceV1; order: number }>
    | Readonly<{ status: 'failed'; message: string }>;

export type DesignChecklistRow = Readonly<{
    id: string; state: 'done' | 'run' | 'todo' | 'warn'; kind?: DesignSourceKind; title: string; meta: string; message?: string;
}>;

export const DESIGN_SYNTHESIS_ID = 'synthesis';

function modeTokens(modes: readonly DesignTokenModeV1[]) {
    return new Set(modes.flatMap(mode => Object.keys(mode.tokens)));
}

/** What a finished read found, in the reader's words: tokens for declared sources, colours for observed ones. */
export function evidenceSummary(evidence: DesignEvidenceV1): string {
    const tokens = new Set<string>();
    for (const aspect of Object.values(evidence.aspects)) for (const name of modeTokens(aspect?.modes ?? [])) tokens.add(name);
    const sampled = [...tokens].filter(name => name.startsWith('--sc-sampled-color-')).length;
    const parts = [sampled ? sayCount(sampled, ['plugins.design.ui.1Colour', '1 colour'], ['plugins.design.ui.colours', '{count} colours']) : sayCount(tokens.size, ['plugins.design.ui.1Token', '1 token'], ['plugins.design.ui.tokens3', '{count} tokens'])];
    if (evidence.source === 'window') parts.unshift(say('plugins.design.ui.windowSeen', 'window seen'));
    return parts.join(' · ');
}

export function checklistRows(input: Readonly<{
    references: readonly DesignReference[];
    reads: Readonly<Record<string, DesignReadState>>;
    synthesis: 'waiting' | 'running' | 'done' | 'blocked';
}>): DesignChecklistRow[] {
    const done = input.references.flatMap(reference => {
        const read = input.reads[reference.id];
        return read?.status === 'done' ? [{ reference, order: read.order, evidence: read.evidence }] : [];
    }).sort((a, b) => a.order - b.order);
    const rows: DesignChecklistRow[] = done.map(({ reference, evidence }) => ({
        id: reference.id, state: 'done', kind: reference.kind, title: reference.name, meta: evidenceSummary(evidence),
    }));
    for (const reference of input.references) {
        const read = input.reads[reference.id] ?? { status: 'pending' };
        if (read.status === 'done') continue;
        if (read.status === 'failed') {
            rows.push({ id: reference.id, state: 'warn', kind: reference.kind, title: say('plugins.design.ui.needsYou', '{name} needs you', { name: reference.name }), meta: read.message, message: read.message });
        } else {
            rows.push({ id: reference.id, state: read.status === 'running' ? 'run' : 'todo', kind: reference.kind,
                title: read.status === 'running' ? say('plugins.design.ui.reading2', 'Reading {name}', { name: reference.name }) : reference.name, meta: reference.detail });
        }
    }
    rows.push({
        id: DESIGN_SYNTHESIS_ID, state: input.synthesis === 'done' ? 'done' : input.synthesis === 'running' ? 'run' : 'todo',
        title: say('plugins.design.ui.synthesizingDesignMdLivePreview', 'Synthesizing DESIGN.md & live preview'), meta: input.synthesis === 'blocked' ? say('plugins.design.ui.waitsForYourChoice', 'waits for your choice') : '',
    });
    return rows;
}

/* ───────── the Blend plan, proposed after reading: one source per aspect, swappable ───────── */

export const DESIGN_ASPECT_LABEL: Readonly<Record<DesignAspectV1, string>> = {
    voice: say('plugins.design.ui.voice', 'Voice'), colors: say('plugins.design.ui.colour2', 'Colour'), typography: say('plugins.design.ui.type', 'Type'), spacing: say('plugins.design.ui.density', 'Density'), shape: say('plugins.design.ui.shape', 'Shape'), components: say('plugins.design.ui.components', 'Components'),
};

/** One source's answer for an aspect: `value` leads (a token's name for colours), `detail` follows it (the hex). */
export type DesignBlendOffer = Readonly<{ evidenceId: string; name: string; kind: DesignSourceKind; swatch?: string; value: string; detail?: string; contrast?: string }>;
export type DesignBlendPlanRow = Readonly<{ aspect: DesignAspectV1; label: string; chosen: DesignBlendOffer; offers: readonly DesignBlendOffer[] }>;

const tokenEntry = (modes: readonly DesignTokenModeV1[], ...keys: string[]): readonly [string, string] | undefined => {
    const mode = modes.find(item => item.kind === 'light') ?? modes[0];
    for (const key of keys) {
        const value = mode?.tokens[key];
        if (value) return [key, value];
    }
    return Object.entries(mode?.tokens ?? {}).find(([key]) => keys.some(prefix => key.startsWith(prefix)));
};
const tokenValue = (modes: readonly DesignTokenModeV1[], ...keys: string[]) => tokenEntry(modes, ...keys)?.[1];
/** `--sc-sampled-color-3` → `Sampled color 3`: a token read as a name. */
const tokenName = (token: string) => token.replace(/^--sc-/u, '').replace(/-/gu, ' ').replace(/^./u, letter => letter.toUpperCase());

export function contrastLabel(foreground: string, background: string): string | undefined {
    const fg = parseThemeColorValue(foreground);
    const bg = parseThemeColorValue(background);
    if (!fg || !bg || bg.alpha !== 1) return undefined;
    const ratio = themeContrastRatio(compositeThemeColor(fg, bg.rgb), bg.rgb);
    const grade = ratio >= 7 ? 'AAA' : ratio >= 4.5 ? 'AA' : ratio >= 3 ? say('plugins.design.ui.aaLarge', 'AA large') : say('plugins.design.ui.fails', 'Fails');
    return `${ratio.toFixed(1)} : 1 · ${grade}`;
}

function offerFor(aspect: DesignAspectV1, evidence: DesignEvidenceV1, names: ReadonlyMap<string, DesignReference>): DesignBlendOffer {
    const data = evidence.aspects[aspect]!;
    const reference = names.get(evidence.id);
    const base = { evidenceId: evidence.id, name: reference?.name ?? evidence.locator, kind: evidence.source };
    const modes = data.modes;
    if (aspect === 'colors') {
        const entry = tokenEntry(modes, '--sc-primary', '--sc-accent', '--sc-color-primary', '--sc-sampled-color-');
        const swatch = entry?.[1];
        const background = tokenValue(modes, '--sc-background', '--sc-surface', '--sc-color-background');
        const contrast = swatch && background ? contrastLabel(swatch, background) : undefined;
        return { ...base, ...(entry ? { swatch: entry[1], value: tokenName(entry[0]), detail: entry[1].toUpperCase() } : { value: say('plugins.design.ui.colours2', 'Colours') }),
            ...(contrast ? { contrast } : {}) };
    }
    if (aspect === 'typography') {
        const family = tokenValue(modes, '--sc-font-body', '--sc-font-family-sans', '--sc-font-family', '--sc-font-');
        return { ...base, value: family?.split(',')[0]?.replace(/["']/gu, '').trim() || say('plugins.design.ui.typeScale', 'Type scale') };
    }
    if (aspect === 'spacing') return { ...base, value: tokenValue(modes, '--sc-spacing', '--sc-spacing-') ?? say('plugins.design.ui.spacingScale', 'Spacing scale') };
    if (aspect === 'shape') {
        const radius = tokenValue(modes, '--sc-radius', '--sc-radius-md', '--sc-radius-');
        return { ...base, value: radius ? say('plugins.design.ui.corners', '{radius} corners', { radius }) : say('plugins.design.ui.cornersAndBorders', 'Corners and borders') };
    }
    const prose = data.markdown?.replace(/^#+\s*/gmu, '').split('\n').find(line => line.trim())?.trim();
    return { ...base, value: prose ? (prose.length > 40 ? `${prose.slice(0, 39)}…` : prose) : aspect === 'voice' ? say('plugins.design.ui.voiceAndRules', 'Voice and rules') : say('plugins.design.ui.components', 'Components') };
}

/** One row per aspect the blend chose, in the owner's aspect order, with every reference that offered it. */
export function blendPlanRows(input: Readonly<{
    choices: Partial<Record<DesignAspectV1, string>>;
    evidence: readonly DesignEvidenceV1[];
    references: readonly DesignReference[];
    evidenceOf: Readonly<Record<string, string>>;
}>): DesignBlendPlanRow[] {
    const names = new Map<string, DesignReference>();
    for (const reference of input.references) {
        const evidenceId = input.evidenceOf[reference.id];
        if (evidenceId) names.set(evidenceId, reference);
    }
    return DESIGN_ASPECTS.flatMap(aspect => {
        const chosenId = input.choices[aspect];
        const offering = input.evidence.filter(item => item.aspects[aspect]);
        const chosen = offering.find(item => item.id === chosenId);
        if (!chosen) return [];
        return [{ aspect, label: DESIGN_ASPECT_LABEL[aspect], chosen: offerFor(aspect, chosen, names),
            offers: offering.map(item => offerFor(aspect, item, names)) }];
    });
}

/** A swap replaces one aspect's source; it never mixes two answers. */
export function swapBlendChoice(choices: Partial<Record<DesignAspectV1, string>>, aspect: DesignAspectV1, evidenceId: string) {
    return { ...choices, [aspect]: evidenceId };
}

/* ───────── a design system's tokens as the specimen palette ───────── */

const SPECIMEN_COLOUR_ROLES = {
    bg: ['background', 'surface', 'color-background', 'color-canvas', 'paper', 'color-paper'],
    panel: ['sidebar', 'panel', 'color-panel', 'muted'],
    raised: ['card', 'raised', 'color-card'],
    ink: ['foreground', 'text', 'color-foreground', 'color-ink', 'ink'],
    ink2: ['muted-foreground', 'text-secondary', 'color-muted', 'quiet', 'color-quiet'],
    ink3: ['subtle-foreground', 'text-tertiary', 'subtle', 'color-subtle'],
    line: ['border', 'line', 'color-border'],
    acc: ['primary', 'accent', 'color-primary', 'color-accent'],
    accInk: ['primary-foreground', 'on-primary', 'color-on-primary'],
    ok: ['success', 'color-success'],
    warn: ['warning', 'color-warning'],
    bad: ['destructive', 'danger', 'color-danger'],
} as const;
type SpecimenColourRole = keyof typeof SPECIMEN_COLOUR_ROLES;
export type SpecimenPalette = Readonly<Record<SpecimenColourRole | 'radius' | 'face', string> & {
    declared: Readonly<Partial<Record<SpecimenColourRole, string>>>;
}>;

export function specimenTokens(modes: readonly DesignTokenModeV1[], modeKind: 'light' | 'dark') {
    const mode = modes.find(item => item.kind === modeKind) ?? modes.find(item => item.kind === 'light') ?? modes[0];
    return mode?.tokens ?? {};
}

/**
 * The specimen paints only with the system's tokens: each role reads the first token the system declares for it,
 * and a role it does not declare is derived from the ones it does (never from Happier's own roles).
 */
export function specimenPalette(modes: readonly DesignTokenModeV1[], modeKind: 'light' | 'dark'): SpecimenPalette {
    const tokens = specimenTokens(modes, modeKind);
    const read = (...keys: string[]) => keys.map(key => tokens[`--sc-${key}`] ?? tokens[`--${key}`]).find(value => value !== undefined);
    const declared: SpecimenPalette['declared'] = Object.fromEntries(
        Object.entries(SPECIMEN_COLOUR_ROLES).map(([role, aliases]) => [role, read(...aliases)]),
    );
    const sampled = Object.keys(tokens).filter(key => key.startsWith('--sc-sampled-color-')).sort().map(key => tokens[key]!);
    const bg = declared.bg ?? sampled[0] ?? (modeKind === 'dark' ? '#141414' : '#FFFFFF');
    const ink = declared.ink ?? sampled[1] ?? (modeKind === 'dark' ? '#F2F2F2' : '#1C1C1C');
    const acc = declared.acc ?? sampled[2] ?? ink;
    const mix = (color: string, amount: number) => `color-mix(in srgb, ${color} ${amount}%, ${bg})`;
    const accentInk = readableInk(acc);
    return {
        declared, bg, ink, acc,
        panel: declared.panel ?? mix(ink, 4),
        raised: declared.raised ?? bg,
        ink2: declared.ink2 ?? mix(ink, 62),
        ink3: declared.ink3 ?? mix(ink, 40),
        line: declared.line ?? mix(ink, 12),
        // Undeclared on-primary ink is measured on the accent, so the primary button reads in both modes.
        accInk: declared.accInk ?? (accentInk === 'inherit' ? bg : accentInk),
        ok: declared.ok ?? mix(acc, 70),
        warn: declared.warn ?? mix(acc, 70),
        bad: declared.bad ?? mix(acc, 70),
        radius: read('radius', 'radius-md', 'radius-lg') ?? '6px',
        face: read('font-body', 'font-family-sans', 'font-family') ?? 'inherit',
    };
}

/** Ink that reads on a specimen step: near-black on light steps, white on dark ones (measured, not guessed). */
export function readableInk(colour: string): string {
    const parsed = parseThemeColorValue(colour);
    if (!parsed) return 'inherit';
    return themeRelativeLuminance(parsed.rgb) > 0.35 ? '#111111' : '#FFFFFF';
}

/** The DESIGN.md sections (`## …`) as the Soul body reads them. */
export function designMarkdownSections(markdown: string): { title: string; lines: string[] }[] {
    const sections: { title: string; lines: string[] }[] = [];
    for (const raw of markdown.split('\n')) {
        const line = raw.trim();
        const heading = /^#{1,3}\s+(.+)$/u.exec(line);
        if (heading) sections.push({ title: heading[1]!, lines: [] });
        else if (line) {
            if (!sections.length) sections.push({ title: say('plugins.design.ui.rules', 'Rules'), lines: [] });
            sections.at(-1)!.lines.push(line.replace(/^[-*]\s+/u, ''));
        }
    }
    return sections;
}
