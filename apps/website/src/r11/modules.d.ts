// Ambient module declarations for ported vanilla JS/MJS R10/R11 engines, data, and page scripts.
declare module '*.js' {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const mod: any;
    export default mod;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export const DOT_ICONS: Record<string, string>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export const FEATURES: Record<string, any>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export const GROUPS: any[];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export const MARKS: Record<string, any>;
    export const TOTAL: number;
    /** /studies (scenes/studies): the chapters by group, every study, and the parts the page is filled with. */
    export const MANY: Record<string, string>;
    export const SECOND: Record<string, string>;
    export const YOU: Record<string, string>;
    export const ONE: Record<string, string>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export const LIBRARY: any[][];
    export const untested: string;
    export function overview(groups: [string, string[][]][]): string;
    export function shelf(library: unknown[][], questions: Record<string, [string, string]>, take: (id: string) => string): string;
    export function tips(id: string): string;
    export function choices(id: string): string;
    export function take(id: string): string;
    export const sprite: string;
    export function share(count: number): string;
    export function hall(library: unknown[][], questions: Record<string, [string, string]>): string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export const castReady: Promise<any>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function groupOf(slug: string): any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function paintDotIcon(...args: any[]): any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function dotIconDots(...args: any[]): any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function liveBadge(...args: any[]): any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function paintMarks(...args: any[]): any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function paintPlate(...args: any[]): any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function armR11IconMorphs(...args: any[]): any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function createSky(...args: any[]): any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function createField(...args: any[]): any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function createStage(...args: any[]): any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function attachDots(...args: any[]): any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function createMarks(...args: any[]): any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function attachStepMorph(...args: any[]): any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function armLook(...args: any[]): any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function resetLook(...args: any[]): any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function screenOf(...args: any[]): any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function deviceHTML(...args: any[]): any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function deviceAr(...args: any[]): any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function cropStyle(...args: any[]): any;
    export const SCREEN_PX: [number, number];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function paintFig(...args: any[]): any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function createDiagram(...args: any[]): any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function boardStyle(model: Record<string, any>, variant?: string): string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function cropAt(model: Record<string, any>, w: number, variant?: string): { top: number; h: number; bh: number };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function mountPlanetStage(...args: any[]): any;
    // engines/compute-topology.js: the compute map's markup and its client mount.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function computeTopologyHTML(opts?: Record<string, any>): string;
    export function mountComputeTopology(scope: Element): void;
    // engines/worker-pool.js: the sync and compute pool's markup and its client mount.
    export function workerPoolHTML(opts?: { id?: string }): string;
    export function mountWorkerPool(scope: Element): void;
    // engines/supporter-planet.js: the supporter planet's markup (shared by /supporters and /open) and its client mount.
    export function litSupporterNumbers(file: import('./engines/publicWalls').Supporters, capacity: number): Set<number>;
    export function supporterPlanetHTML(opts?: { id?: string; className?: string; label?: string }): string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function mountSupporterPlanet(figure: Element, opts?: { caption?: (file: any) => string }): any;
    // engines/publicFinances.js: the one parser of the public finance document; null when any part is invalid.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function parseFinances(raw: unknown): any;
    export const FINANCES_PUBLISHED: boolean;
    export const OPEN_PAGE_PROMISE: string;
    // engines/machine-providers.js: the one list of machine providers; its count for copy.
    export const PROVIDER_COUNT: number;
    // data/agents.js: the one-thread agent-switch demo's markup and its client mount (reused by AgentSwitchIsland).
    export function switchHTML(): string;
    export function mountSwitch(scope: Element): void;
    // engines/lab-shim.js: copy controls shared by editorial pages and store listings.
    export function armCopy(root?: ParentNode): void;
    // engines/step-rail.js: the site's one step rail (markup, ids and client arming).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function stepRailHTML(opts: { id: string; stops: Array<Record<string, any>>; label: string; selected?: number; panel?: string }): string;
    export function modularFigHTML(opts?: { off?: string[] }): string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function stepTabIds(id: string, stop: Record<string, any> | undefined, i: number): { tab: string; panel: string };
    export function armStepRail(
        rail: Element,
        opts?: { onPick?: (i: number, how: 'click' | 'key') => void },
    ): { select(i: number, o?: { focus?: boolean }): void; walk(i: number, o?: { jump?: boolean }): void; gate(i: number, on: boolean, note?: string): void; destroy(): void; readonly count: number };
    export const WAITS_FOR_YOU: string;
    export function armWalk(el: Element): () => void;
    // engines/reserve.js: invisible copies of every state, so a changing caption or slot keeps its largest height.
    export function reserveHTML(htmls: string[], tag?: string): string;
    // engines/alpha-shim.js: the quiet link to the 0.2 site under every 0.3 call to action.
    export const ZERO_TWO: { href: string; ask: string; go: string };
    export const ALPHA_MODE: boolean;
    // engines/alpha-shim.js: the alpha call to action, rendered on the server so it holds its space from first paint.
    export function alphaCtaHTML(place: string): string;
    // engines/work-loop.js: one incident all the way round, whole or as the small track (Software factory, /why, use cases).
    export function workLoopHTML(opts?: { compact?: boolean; id?: string }): string;
    export function mountWorkLoop(host: Element): void;
    // engines/home-tree-html.js and engines/tree-mark.js: the home page's tree, its rows of logos and the sprite they point into.
    export const WORKS_WITH: { href: string; items: { name: string; mark: string }[] }[];
    export const TREE_MARKS_URL: string;
    export function treeMarksSVG(): string;
    export function homeTreeHTML(): string;
    // home/html.js and home/mount.js: Home's scenes, prerendered, then started when they come near.
    export function scenesHTML(): string;
    export function stampsHTML(): string;
    export function mountScenes(root?: ParentNode): void;
    // engines/stamp-planet.js: Happier's planet as printed dots, [x, y, size, colour].
    export function planetDots(r?: number, pitch?: number): [number, number, number, string][];
    export function draw(section: Element, html: (words: { id: string; more: string }) => string): void;
    // A live scene (home/scenes, scenes/<page>): its settled markup, and what moves it in its section.
    export const html: string;
    export function mount(section: Element): void;
    // scenes/scene.js: a scene made of plain HTML, and the loop that moves it.
    export function timeline(scene: { el: Element; len?: number; still?: number; frame: (t: number, dt: number) => void }): { t: number; redraw: () => void };
    // engines/machine-providers.js (`where`) and engines/model-providers.js (`kind`) name their lists alike.
    export const PROVIDERS: { id: string; name: string; mark: string; where: 'local' | 'server' | 'cloud'; kind: 'frontier' | 'aggregator' | 'local' }[];
    export const OWN_COMPUTERS: { id: string; name: string; mark: string }[];
    export const SUBSCRIPTIONS: { id: string; name: string; mark: string }[];
    export const CUSTOM: { id: string; name: string; mark?: string; icon?: string };
    // engines/works-with.js: the services Happier works with, one list per job.
    type WorksWithItem = { id: string; name: string; mark?: string; icon?: string; does: string; href: string };
    export const CHANNELS: WorksWithItem[];
    export const ALERTS: WorksWithItem[];
    export const CODE_HOSTS: WorksWithItem[];
    export const TRACKERS: WorksWithItem[];
    export const ERROR_SOURCES: WorksWithItem[];
    export const CODE_TOOLS: WorksWithItem[];
    export const DEPLOY_TARGETS: WorksWithItem[];
    export const NETWORK: WorksWithItem[];
    export const DATABASES: WorksWithItem[];
    export const DATA_SOURCES: WorksWithItem[];
    export const BACKUPS: WorksWithItem[];
    export const ASSISTANTS: WorksWithItem[];
    export const SIGN_IN_PROVIDERS: WorksWithItem[];
    export const VAULTS: WorksWithItem[];
    export const MONITORING: WorksWithItem[];
    export const VOICES: WorksWithItem[];
    export const BROWSERS: WorksWithItem[];
    export const SOCIAL: WorksWithItem[];
    export const ANY_ASSISTANT: WorksWithItem;
    export const ANY_SPEECH: WorksWithItem;
    export const HOME_HOSTS: WorksWithItem[];
    export const HOME_MONITORING: WorksWithItem[];
    export const PICTURES: WorksWithItem[];
    export const TERMINALS: WorksWithItem[];
    // engines/model-providers.js, engines/home-tree-html.js, engines/tree-mark.js: more models and the second sheet of logos
    export const ALSO_MODELS: WorksWithItem[];
    export const MORE_MARKS_URL: string;
    export function moreMarksSVG(): string;
    export function markURL(id: string): string | undefined;
    // scenes/features-hub: one small drawing per feature page, and the words that find it
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export const EMBLEMS: Record<string, any>;
    export function emblemHTML(slug: string): string;
    export function symbolsHTML(slugs: string[]): string;
    export function spyHTML(items: readonly { slug: string; label: string; hint: string }[]): string;
    // scenes/integrations/choir.js: one singer for every name on /integrations
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function choirHTML(groups: readonly any[], urlOf: (id: string) => string | undefined): string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function fits(...args: any[]): any;
    // scenes/stories/cards.js: a use case's world as a small picture
    export const CARD: number;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export const MOMENTS: Record<string, any>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function cardBox(story: any, moment?: any): number[];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function cardSay(story: any, moment?: any): any;
    export function cardURL(slug: string): string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function cardSVG(card: any): string;
}
