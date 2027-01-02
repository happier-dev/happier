import { APP_FEATURE_PAGE_FOLDER, writeAppFeaturePageV1, type AppFeaturePageV1, type ReadAppFeaturePageV1 } from '@happier-dev/protocol/qa/appFeaturePageV1';

import type { AppFeaturePictureChoice, AppMapEdit } from './appMapDraft';

export type ExistingAppFeaturePage = ReadAppFeaturePageV1;
type Candidate = Readonly<{ page: AppFeaturePageV1; cover?: AppFeaturePictureChoice }>;
type Draft = Candidate & {
    /** Originals carry their own evidence and cover when the person separates them again. */
    originals?: readonly Draft[];
};

/** A feature as the person sees it now, and the names it holds when it was joined. */
export type AppMapFeature = Readonly<{ page: AppFeaturePageV1; cover?: AppFeaturePictureChoice; joined?: readonly string[] }>;

/** The edits that still stand: every undo takes back the last one before it. */
export function effectiveAppMapEdits(edits: readonly AppMapEdit[]): Exclude<AppMapEdit, { kind: 'undo' }>[] {
    const effective: Exclude<AppMapEdit, { kind: 'undo' }>[] = [];
    for (const edit of edits) {
        if (edit.kind === 'undo') effective.pop();
        else effective.push(edit);
    }
    return effective;
}

/** The groups in the order of their first feature, each feature in its own order; what wasn't reached stands apart. */
export function groupAppFeatures<T extends Readonly<{ page: AppFeaturePageV1 }>>(features: readonly T[]): Readonly<{
    groups: readonly Readonly<{ name: string | undefined; features: readonly T[] }>[]; notReached: readonly T[];
}> {
    const orderOf = ({ page }: T) => page.order ?? Number.MAX_VALUE;
    const sorted = [...features].sort((a, b) => orderOf(a) - orderOf(b));
    const groups = new Map<string | undefined, T[]>();
    for (const feature of sorted) {
        if (feature.page.notReached !== undefined) continue;
        const group = groups.get(feature.page.group);
        if (group) group.push(feature);
        else groups.set(feature.page.group, [feature]);
    }
    return { groups: [...groups].map(([name, members]) => ({ name, features: members })), notReached: sorted.filter(({ page }) => page.notReached !== undefined) };
}

function combineTests(first: AppFeaturePageV1['tests'], second: AppFeaturePageV1['tests']): AppFeaturePageV1['tests'] {
    const byPath = new Map(first.map(test => [test.path, test]));
    for (const test of second) if (!byPath.has(test.path)) byPath.set(test.path, test);
    return [...byPath.values()];
}

export function createAppMapProposal(input: Readonly<{
    existing: readonly ExistingAppFeaturePage[];
    discoveries: readonly Candidate[];
    edits: readonly AppMapEdit[];
    /** The day the pictures were taken; it stands beside each new one in its page. */
    pictureDate?: string;
}>) {
    const existing = new Map(input.existing.map(entry => [entry.page.name, entry]));
    const drafts = new Map<string, Draft>(input.existing.map(({ page }) => [page.name, { page }]));
    const latest = new Map(input.discoveries.map(discovery => [discovery.page.name, discovery]));
    for (const [name, candidate] of latest) {
        const old = existing.get(name)?.page;
        if (!old) {
            drafts.set(name, candidate);
        } else if (candidate.page.notReached === undefined) {
            const observed = candidate.page;
            const page = {
                ...old, ...observed,
                group: old.group ?? observed.group,
                order: old.order ?? observed.order,
                notReached: undefined,
                way: observed.way.length ? observed.way : old.way,
                tests: combineTests(old.tests, observed.tests),
                picture: old.picture,
                // A stopped exploration may have a useful update without a joined report.
                recording: observed.recording ?? old.recording,
            };
            drafts.set(name, old.picture ? { page } : { ...candidate, page });
        }
    }

    for (const edit of effectiveAppMapEdits(input.edits)) {
        const current = drafts.get(edit.name);
        if (!current) continue;
        const { page } = current;
        switch (edit.kind) {
            case 'rename': {
                const title = edit.title.trim();
                if (title) drafts.set(edit.name, { ...current, page: { ...page, title } });
                break;
            }
            case 'group':
                drafts.set(edit.name, { ...current, page: { ...page, group: edit.group?.trim() || undefined } });
                break;
            case 'order':
                drafts.set(edit.name, { ...current, page: { ...page, order: edit.order } });
                break;
            case 'picture':
                drafts.set(edit.name, edit.cover === null
                    ? { page: { ...page, picture: undefined }, originals: current.originals }
                    : { ...current, cover: edit.cover });
                break;
            case 'join': {
                const from = drafts.get(edit.from);
                if (!from || edit.from === edit.name) break;
                drafts.set(edit.name, {
                    ...current,
                    page: {
                        ...page,
                        way: [...page.way, ...from.page.way],
                        tests: combineTests(page.tests, from.page.tests),
                        recording: page.recording ?? from.page.recording,
                    },
                    originals: [...current.originals ?? [current], ...from.originals ?? [from]],
                });
                drafts.delete(edit.from);
                break;
            }
            case 'separate':
                for (const original of current.originals ?? []) drafts.set(original.page.name, original);
                break;
            case 'take_out':
                for (const original of current.originals ?? [current]) {
                    const saved = existing.get(original.page.name)?.page;
                    if (saved) drafts.set(saved.name, { page: saved });
                    else drafts.delete(original.page.name);
                }
                break;
        }
    }

    const pagesToWrite: (Candidate & Readonly<{ text: string; previousText?: string }>)[] = [];
    const unchangedPages: AppFeaturePageV1[] = [];
    const filesToRemove: string[] = [];
    const features: AppMapFeature[] = [];
    for (const [name, { page: draft, cover, originals }] of drafts) {
        // The page names the picture that is written beside it.
        const page = cover === undefined ? draft
            : { ...draft, picture: { file: `${name}.png`, ...(input.pictureDate ? { date: input.pictureDate } : {}) } };
        features.push({ page, cover, ...(originals ? { joined: originals.map(({ page: { name: original } }) => original) } : {}) });
        const old = existing.get(name);
        // Its steps and tests are in the page by now; the rest of what it says comes along as it stands.
        const joined = (originals ?? []).filter(original => original.page.name !== name)
            .map(({ page: other }) => ({ page: other, text: writeAppFeaturePageV1(other, existing.get(other.name)?.text) }));
        if (old && cover === undefined && !joined.length && writeAppFeaturePageV1(old.page) === writeAppFeaturePageV1(page)) {
            unchangedPages.push(old.page);
        } else {
            const text = writeAppFeaturePageV1(page, old?.text, joined);
            if (old && cover === undefined && text === old.text) unchangedPages.push(old.page);
            else pagesToWrite.push({ page, text, previousText: old?.text, cover });
        }
    }
    for (const [name, { page: old }] of existing) {
        const current = drafts.get(name);
        if (!current) filesToRemove.push(`${APP_FEATURE_PAGE_FOLDER}/${name}.md`);
        if (old.picture?.file === `${name}.png` && !current?.page.picture && current?.cover === undefined) {
            filesToRemove.push(`${APP_FEATURE_PAGE_FOLDER}/${old.picture.file}`);
        }
    }
    return { features, pagesToWrite, unchangedPages, filesToRemove };
}
