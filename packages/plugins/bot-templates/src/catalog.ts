import {
    readBotTemplateReleaseV1,
    type BotTemplateReleaseSourceV1,
    type ResolvedBotTemplateReleaseV1,
} from '@happier-dev/plugin-sdk/manifest';
import customerHelp from '../resources/bots/customer-help.json' with { type: 'json' };
import morningSummary from '../resources/bots/morning-summary.json' with { type: 'json' };
import shopWatch from '../resources/bots/shop-watch.json' with { type: 'json' };
import notes from '../resources/bots/notes.json' with { type: 'json' };
import releaseCaptain from '../resources/bots/release-captain.json' with { type: 'json' };
import prReviewer from '../resources/bots/pr-reviewer.json' with { type: 'json' };
import ciFixer from '../resources/bots/ci-fixer.json' with { type: 'json' };
import dependencyGardener from '../resources/bots/dependency-gardener.json' with { type: 'json' };
import issueSorter from '../resources/bots/issue-sorter.json' with { type: 'json' };
import docsKeeper from '../resources/bots/docs-keeper.json' with { type: 'json' };
import specDrafter from '../resources/bots/spec-drafter.json' with { type: 'json' };
import supportDesk from '../resources/bots/support-desk.json' with { type: 'json' };
import standupWriter from '../resources/bots/standup-writer.json' with { type: 'json' };
import machineCaretaker from '../resources/bots/machine-caretaker.json' with { type: 'json' };

export { bundledCrewContributions } from './crewStarters.js';

export const BOT_TEMPLATES_BUNDLE_ID = 'happier.bot.templates';
const sourceId = `${BOT_TEMPLATES_BUNDLE_ID}/bundled`;
type PluginTemplateSource = Extract<BotTemplateReleaseSourceV1, { kind: 'plugin' }>;
/** For everybody's day: they lead every list, before the ones for software work. */
const everydayReleases = {
    'customer-help': customerHelp, 'morning-summary': morningSummary, 'shop-watch': shopWatch, notes,
};
const releases = {
    ...everydayReleases,
    'release-captain': releaseCaptain, 'pr-reviewer': prReviewer, 'ci-fixer': ciFixer,
    'dependency-gardener': dependencyGardener, 'issue-sorter': issueSorter, 'docs-keeper': docsKeeper,
    'spec-drafter': specDrafter, 'support-desk': supportDesk, 'standup-writer': standupWriter,
    'machine-caretaker': machineCaretaker,
};
/** How a template reads in a list, where its whole job would be cut off: what the Bot does, in a few words. */
const listRows: Record<keyof typeof releases, Readonly<{ title?: string; line: string }>> = {
    'customer-help': { title: 'Answers customers', line: 'Writes the answers, you send them' },
    'morning-summary': { line: 'Yesterday in a few lines' },
    'shop-watch': { title: 'Keeps an eye on my shop', line: 'Sold out, dead links, wrong prices' },
    notes: { title: 'Tidies my notes', line: 'Sorted, with one list of what’s left' },
    'release-captain': { line: 'Prepares a release' },
    'pr-reviewer': { line: 'Comments on what matters' },
    'ci-fixer': { line: 'Looks into failed checks' },
    'dependency-gardener': { line: 'Updates a few at a time' },
    'issue-sorter': { line: 'Sorts new issues, finds doubles' },
    'docs-keeper': { line: 'Keeps the docs true' },
    'spec-drafter': { line: 'A rough idea, written down' },
    'support-desk': { line: 'Answers from your docs' },
    'standup-writer': { line: 'What everybody did yesterday' },
    'machine-caretaker': { line: 'Disk space and updates' },
};

export const bundledBotTemplateContributions = Object.fromEntries(
    Object.keys(releases).map(id => [id, { path: `resources/bots/${id}.json` }]),
);

type TemplateContent = ResolvedBotTemplateReleaseV1['release']['content'];

export function listBundledBotTemplates(): {
    source: PluginTemplateSource;
    identity: TemplateContent['identity'];
    content: TemplateContent;
    everyday: boolean;
    row: Readonly<{ title: string; line: string }>;
}[] {
    return Object.entries(releases).map(([contributionId, release]) => {
        const content = readBotTemplateReleaseV1(release).content;
        return {
            source: {
                kind: 'plugin', contributionId,
                registryItem: { sourceId, itemId: BOT_TEMPLATES_BUNDLE_ID, version: release.version },
            } satisfies PluginTemplateSource,
            identity: content.identity,
            content,
            everyday: Object.hasOwn(everydayReleases, contributionId),
            row: { title: content.identity.name, ...listRows[contributionId as keyof typeof releases] },
        };
    });
}

export function isBundledBotTemplateSource(source: BotTemplateReleaseSourceV1): boolean {
    return source.kind === 'plugin' && source.registryItem.sourceId === sourceId;
}

/** Shipped assets supply their own provenance. The ordinary Store registry may never back this source. */
export function readBundledBotTemplate(source: PluginTemplateSource, purpose?: 'update'): ResolvedBotTemplateReleaseV1 | null {
    if (!isBundledBotTemplateSource(source) || source.registryItem.itemId !== BOT_TEMPLATES_BUNDLE_ID
        || !Object.hasOwn(releases, source.contributionId)) return null;
    const release = releases[source.contributionId as keyof typeof releases];
    if (purpose !== 'update' && release.version !== source.registryItem.version) return null;
    return readBotTemplateReleaseV1(release, { ...source, registryItem: { ...source.registryItem, version: release.version } });
}
