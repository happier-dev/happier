import type { JsonValue } from '@happier-dev/plugin-sdk';
import { DesignBuildFailedLookV1Schema, isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { ArtifactBlobReferenceV1Schema, type ArtifactRevisionV1, type CanvasNodeRefV1 } from '@happier-dev/plugin-sdk/resources';
import { z } from 'zod';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';

import { failedLookViewIds } from '../../actions/savedDesignBuildHandoff.js';
import type { DesignBuildChangeSource } from '../../actions/designBuildActions.js';
import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import { readBuildRepairState, savedDesignBuildOrigin } from '../../artifacts/designBuildDecisionsV1.js';
import { DesignBuildManifestV1Schema } from '../../artifacts/designBuildManifestV1.js';
import type { DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import { say } from '../designText.js';
import type { SavedDesignBuildRequest } from './savedDesignBuildHandoff.js';
import { designBuiltScreen, designBuiltTop, designDrawingPlace, type DesignBuiltControls, type DesignBuiltDrawing, type DesignBuiltObservation, type DesignBuiltOpened, type DesignBuiltPair, type DesignBuiltPictureReference, type DesignBuiltSide, type DesignBuiltVersion } from './designBuiltView.js';

const ListedSchema = z.object({ builds: z.array(z.object({
    number: z.number(), createdAt: z.number(), bytes: z.number(),
    author: z.object({ kind: z.enum(['person', 'agent']), accountId: z.string(), sessionId: z.string().optional() }).optional(), pictureBy: z.literal('person').optional(),
})) });
const RepairSchema = z.object({
    kind: z.literal('repair'), sessionId: z.string(), at: z.number(), observationId: z.string().optional(), rightSinceBuild: z.number().optional(),
    drawing: z.object({
        viewId: z.string().optional(), strokes: z.array(z.array(z.object({ x: z.number(), y: z.number() }))),
        place: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }), words: z.string(),
    }).optional(),
});
const ReadSchema = z.object({
    manifest: DesignBuildManifestV1Schema,
    decisions: z.record(z.string(), z.object({ state: z.enum(['accepted', 'to_confirm']), fromBuild: z.number(), note: z.string().optional() })).optional(),
    repairs: z.array(RepairSchema).optional(),
    failedLook: z.optional(DesignBuildFailedLookV1Schema),
    rightSinceByObservation: z.record(z.string(), z.number()).optional(),
    decisionsIncomplete: z.literal(true).optional(),
    rightSinceIncomplete: z.literal(true).optional(),
});
const MatchedChangeSchema = z.object({ change: z.object({ number: z.number(), observationId: z.string() }).optional() });
const PictureSchema = z.object({ picture: z.object({ data: z.string(), mime: z.string() }) });
const PictureReferenceSchema = z.object(ArtifactBlobReferenceV1Schema.shape);

type Size = Readonly<{ width: number; height: number }>;
type Author = Readonly<{ kind: 'person' | 'agent'; accountId: string; sessionId?: string }>;

/** What the page needs of a saved build; the Action's own schema has checked it. */
export type SavedDesignBuild = Readonly<{
    author: Author;
    sessionId?: string;
    pictureBy?: 'person';
    selection: Readonly<{ kind: 'revision'; revision: Readonly<{ bodyVersion: number }> }> | Readonly<{ kind: 'mix' | 'repo' }>;
    views: readonly Readonly<{
        id: string; frameId: string; viewportId: string; modeId: string; frameTitle?: string; label?: string;
        reference?: Size;
        built?: Size & Readonly<{
            wholePage?: boolean; seen?: Size & Readonly<{ x: number; y: number }>; measuredViewport?: Size;
            capture?: Readonly<{ kind: 'browser' }> | Readonly<{ kind: 'desktop'; targetLabel?: string }> | Readonly<{ kind: 'simulator'; targetLabel?: string }>;
        }>;
        missing?: Readonly<{ reference?: string; built?: string }>;
    }>[];
    observations?: readonly (Readonly<{ id: string; number: number; viewId: string; text: string; reason?: string; next?: 'repair' }> & Pick<DesignBuiltObservation, 'place' | 'at' | 'look' | 'designLook' | 'also'>)[];
    /** By observation; one without an entry is open. */
    decisions?: Readonly<Record<string, Readonly<{ state: 'accepted' | 'to_confirm'; fromBuild: number; note?: string }>>>;
    /** What was sent to an agent from this build, an observation or something drawn on it. */
    repairs?: readonly z.infer<typeof RepairSchema>[];
    /** The look after this build that gave no picture. */
    failedLook?: z.infer<typeof DesignBuildFailedLookV1Schema>;
    rightSinceByObservation?: Readonly<Record<string, number>>;
    /** Not every earlier, or later, build could be read for these. */
    decisionsIncomplete?: true;
    rightSinceIncomplete?: true;
}>;

type Strokes = readonly (readonly Readonly<{ x: number; y: number }>[])[];

/** A discussion about one picture of a saved build. */
export type DesignBuiltThread = Readonly<{ id: string; number: number; viewId: string; side: DesignBuiltSide; strokes: Strokes; text: string; mine: boolean; cleared: boolean; canClear?: boolean }>;

type WithoutDesign<T> = T extends unknown ? Omit<T, 'designArtifactRef'> : never;
/** What the agent that built it is asked: to repair, to look or build again, or what a person drew and said. */
export type DesignBuiltRequest = WithoutDesign<SavedDesignBuildRequest>;

/** The saved builds of one Design, as its Actions give them. */
export type DesignBuiltActions = Readonly<{
    list(signal: AbortSignal, options?: { includeAuthors: true }): Promise<z.infer<typeof ListedSchema>['builds']>;
    read(number: number, signal: AbortSignal): Promise<SavedDesignBuild>;
    picture(number: number, viewId: string, kind: 'reference' | 'built', signal: AbortSignal, reference?: DesignBuiltPictureReference): Promise<Readonly<{ data: string; mime: string }>>;
    delete?(number: number): Promise<void>;
    accept?(number: number, observationId: string, accepted: boolean): Promise<void>;
    recordChange?(number: number, observationId: string, sessionId: string, inputId: string): Promise<void>;
    findChange?(number: number, sourceInput: DesignBuildChangeSource, signal: AbortSignal): Promise<z.output<typeof MatchedChangeSchema>['change']>;
    prepareComment?(number: number, viewId: string, strokes: Strokes, text: string): () => Promise<void>;
    clear?(threadId: string, cleared: boolean): Promise<void>;
    /** Names the Session that took it; nothing when it still waits for the person. */
    ask?(request: DesignBuiltRequest): Promise<string | undefined>;
}>;

type Execute = (id: string, input: JsonValue, options: { signal: AbortSignal }) => Promise<unknown>;

export function designBuiltActions(execute: Execute, ref: CanvasNodeRefV1['ref'], may: Readonly<{
    mayDelete: boolean; mayAnswer: boolean;
    readList?: (signal: AbortSignal) => Promise<unknown>;
    ask?: (request: SavedDesignBuildRequest) => Promise<string | undefined>;
    comment?: Readonly<{ revision: () => ArtifactRevisionV1; posted: () => Promise<void> }>;
    clear?: DesignBuiltActions['clear'];
}>): DesignBuiltActions {
    const { comment } = may;
    // What a person decided is carried out, also when the page closes.
    const carry = async (id: string, input: JsonValue, waiting?: string) => {
        const result = await execute(id, input, { signal: new AbortController().signal });
        if (waiting && isPluginActionApprovalRequestCreated(result)) throw new Error(waiting);
    };
    const designArtifactRef = { kind: 'artifact' as const, serverId: ref.serverId, artifactId: ref.artifactId };
    const decide = async (input: { number: number } & Record<string, JsonValue>, waiting?: string) => {
        const answer = () => carry(DESIGN_ACTION_IDS.builtAccept, { designArtifactRef, ...input }, waiting);
        // Somebody answered another observation in between; the Action reads their answer first.
        try { await answer(); } catch (error) { if (!isConflict(error)) throw error; await answer(); }
    };
    return {
        list: async (signal, options) => ListedSchema.parse(await (may.readList && !options?.includeAuthors
            ? may.readList(signal)
            : execute(DESIGN_ACTION_IDS.builtList, { designArtifactRef }, { signal }))).builds,
        read: async (number, signal) => {
            const { manifest, ...said } = ReadSchema.parse(await execute(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number }, { signal }));
            return { ...manifest, ...said };
        },
        picture: async (number, viewId, kind, signal, reference) => PictureSchema.parse(await execute(DESIGN_ACTION_IDS.builtRead,
            { designArtifactRef, number, picture: { viewId, kind, ...(reference ? { reference } : {}) } }, { signal })).picture,
        ...(may.mayDelete ? { delete: (number) => carry(DESIGN_ACTION_IDS.builtDelete, { designArtifactRef, number }) } : {}),
        ...(may.mayAnswer ? {
            accept: (number, observationId, accepted) => decide({ number, observationId, accepted }),
            recordChange: (number, observationId, sessionId, inputId) =>
                decide({ number, update: { kind: 'change', observationId, sessionId, inputId, at: Date.now() } },
                    say('plugins.design.ui.theRequestCouldNotBe', 'The request could not be sent.')),
            findChange: async (number, sourceInput, signal) =>
                MatchedChangeSchema.parse(await execute(DESIGN_ACTION_IDS.builtRead, { designArtifactRef, number, sourceInput }, { signal })).change,
        } : {}),
        ...(may.ask ? { ask: (request) => may.ask!({ ...request, designArtifactRef }) } : {}),
        ...(comment ? {
            prepareComment: (number, viewId, strokes, text) => {
                const input: JsonValue = {
                    target: { v: 1, ref, baseRevision: comment.revision() },
                    build: { number, viewId, picture: 'built', strokes: strokes.map((line) => line.map(({ x, y }) => ({ x, y }))) },
                    localId: globalThis.crypto.randomUUID(), content: { v: 1, parts: [{ t: 'text', text }] },
                };
                return async () => {
                    await carry(DESIGN_ACTION_IDS.commentsReply, input, say('plugins.design.ui.approveTheRequestToPost', 'Approve the request to post this comment.'));
                    await comment.posted();
                };
            },
        } : {}),
        ...(may.clear ? { clear: may.clear } : {}),
    };
}

const isConflict = (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === 'artifact_design_build_decisions_conflict';

type SourceInput = Readonly<{
    initialNumber?: number;
    actions: DesignBuiltActions;
    work: () => DesignWorkV1;
    /** The discussions about pictures, of every build. */
    threads?: () => readonly DesignBuiltThread[];
    accountId?: string;
    /** The Sessions that build and repair, as this person sees them. */
    session?: Readonly<{
        findFirstBuild?(signal: AbortSignal): Promise<string | undefined>;
        read(id: string, signal: AbortSignal): Promise<Readonly<{ agent?: string; working: boolean }> | null>;
        watch(id: string, changed: () => void): void;
        open?(id: string): void;
    }>;
    /** The design as it is saved now, for a build from it; nothing when it can't be saved. */
    pin?: (frameId: string) => Promise<Extract<SavedDesignBuildRequest, { intent: 'build_again' }>['nextSelection'] | undefined>;
    /** The version of the design on the page. */
    designVersion?: () => number | undefined;
    /** Asks for the design to take over what was built; it comes as a proposal. */
    changeDesign?: (asked: Readonly<{ number: number; observationId: string; frameId: string; text: string; sessionId?: string }>) => Promise<void>;
    signal: AbortSignal;
    /** The page draws again with `controls()`. */
    onChange: () => void;
}>;

export type DesignBuiltSource = Readonly<{
    /** Nothing until the saved builds are known, or on a Home that keeps none. */
    controls(build?: (frameId: string) => Promise<void>, onlyLook?: boolean,
        picture?: Pick<DesignBuiltControls, 'onAddPicture' | 'canAddCurrentPicture'>): DesignBuiltControls | undefined;
    refresh(): Promise<void>;
    /** Recheck a first build when the person returns from the Composer or Session. */
    findFirstBuild(): Promise<void>;
    followFirstBuild(sessionId: string): void;
    /** The discussions about pictures changed. */
    commented(): void;
    /** Reserve the source input on the Built before requesting a change. */
    recordChange(number: number, observationId: string, sessionId: string, inputId: string): Promise<void>;
    /** Answer the observation belonging to the accepted proposal's source input. */
    takenOver(sourceInput: DesignBuildChangeSource, designVersion: number): Promise<boolean>;
}>;

export async function answerDesignBuildChange(actions: DesignBuiltActions, source: DesignBuildChangeSource,
    signal: AbortSignal, newestNumber?: number): Promise<boolean> {
    const { findChange, accept } = actions;
    if (!findChange || !accept) return false;
    const listed = newestNumber === undefined ? await actions.list(signal).catch(() => undefined) : undefined;
    const number = newestNumber ?? listed?.reduce<number | undefined>((latest, build) =>
        latest === undefined || build.number > latest ? build.number : latest, undefined);
    if (number === undefined) return false;
    const change = await findChange(number, source, signal).catch(() => undefined);
    if (!change) return false;
    // Unsaved, the observation stays open and can be answered again.
    return accept(change.number, change.observationId, true).then(() => true, () => false);
}

const linePoints = (line: Strokes[number]): DesignBuiltDrawing[number] => line.map(({ x, y }) => [x, y] as const);

/** Said about the whole picture, without a line of one's own. */
const AROUND_IT: DesignBuiltDrawing = [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]];

/** A picture as an address the page can show. */
export function designBuiltPictures(actions: DesignBuiltActions): DesignBuiltControls['picture'] {
    return async (number, viewId, side, stop, reference) => {
        const kind = side === 'design' ? 'reference' : 'built';
        const { data, mime } = await (reference
            ? actions.picture(number, viewId, kind, stop, reference)
            : actions.picture(number, viewId, kind, stop));
        return `data:${mime};base64,${data}`;
    };
}

/** Reads the saved builds of one Design: the list once, a build when it is opened, a picture when it is shown. */
export function createDesignBuiltSource(input: SourceInput): DesignBuiltSource {
    const { actions, signal } = input;
    let controls: DesignBuiltControls | undefined;
    const known = new Map<number, Pick<DesignBuiltVersion, 'designVersion' | 'added'> & Readonly<{ author: Author }>>();
    let authorLookup: Promise<void> | undefined;
    let highest = 0;
    let requested = input.initialNumber;
    /** The Sessions that built, read once somebody looks at what was built. */
    let builders: readonly string[] = [];
    /** The newest build's records, and the Sessions they name. */
    let latest: Readonly<{ number: number; build: SavedDesignBuild }> | undefined;
    /** The first builder, or what this page just asked of a Session on a numbered build. */
    let asking: Readonly<{ sessionId: string; request?: DesignBuiltRequest }> | undefined;
    let firstBuildLookup: Promise<void> | undefined;
    let own: Readonly<{ version: number; at: number }> | undefined;
    const sessions = new Map<string, Awaited<ReturnType<NonNullable<SourceInput['session']>['read']>>>();
    const working = (id: string) => sessions.get(id)?.working;
    const works = (id: string | undefined) => id !== undefined && working(id) === true;
    const follow = async (id: string) => {
        const session = input.session;
        if (!session || sessions.has(id)) return;
        const look = async () => {
            const next = await session.read(id, signal).catch(() => null);
            if (signal.aborted) return;
            const before = sessions.get(id);
            const wasAsking = asking;
            sessions.set(id, next);
            if (asking?.request && asking.sessionId === id && !works(id)) asking = undefined;
            if (before?.working !== next?.working || wasAsking !== asking) again();
            else if (controls && before?.agent !== next?.agent) publish(controls.versions);
        };
        sessions.set(id, null);
        session.watch(id, () => { void look(); });
        await look();
    };

    const followFirstBuild = (sessionId: string) => {
        if (highest || signal.aborted) return;
        asking = { sessionId };
        void follow(sessionId);
        again();
    };

    const findFirstBuild = async () => {
        const find = input.session?.findFirstBuild;
        if (!find || !controls || highest || works(asking?.sessionId) || signal.aborted) return;
        firstBuildLookup ??= find(signal).then(sessionId => {
            if (sessionId && sessionId !== asking?.sessionId && !works(asking?.sessionId)) followFirstBuild(sessionId);
        }, () => {}).finally(() => { firstBuildLookup = undefined; });
        await firstBuildLookup;
    };

    const savedBy = (author: Author): Pick<DesignBuiltVersion, 'by'> => author.kind === 'agent'
        ? { by: { name: (author.sessionId !== undefined && sessions.get(author.sessionId)?.agent) || say('plugins.design.built.anAgent', 'An agent') } }
        : author.accountId === input.accountId ? { by: { name: '', you: true } } : {};

    const read = async (number: number, stop: AbortSignal): Promise<DesignBuiltOpened> => {
        const build = await actions.read(number, stop);
        const { author, selection } = build;
        for (const id of [...builders, ...repairSessions(build), author.sessionId]) if (id !== undefined) void follow(id);
        if (number === controls?.versions[0]?.number) latest = { number, build };
        known.set(number, {
            ...known.get(number), author,
            ...(selection.kind === 'revision' ? { designVersion: selection.revision.bodyVersion } : {}),
            // An agent's pictures all come from a look at the running work.
            ...(build.pictureBy || author.kind === 'person' && build.views.some(({ built }) => built && !built.capture) ? { added: true } : {}),
        });
        publish(controls?.versions ?? []);
        return projectSavedDesignBuild(build, input.threads?.().filter((thread) => thread.number === number), working);
    };
    const picture = designBuiltPictures(actions);
    /** The page follows `open`: a new one makes it read the version in view again. */
    let open: DesignBuiltControls['open'] = (number, stop) => read(number, stop);
    const again = () => {
        open = (number, stop) => read(number, stop);
        if (controls) publish(controls.versions);
    };
    const onFine = actions.accept && (async (number: number, observationId: string, fine: boolean) => { await actions.accept!(number, observationId, fine); again(); });
    const ask = async (request: DesignBuiltRequest) => {
        const sessionId = await actions.ask!(request);
        if (sessionId !== undefined) {
            await follow(sessionId);
            // It says so itself as soon as it starts.
            sessions.set(sessionId, { ...sessions.get(sessionId), working: true });
            asking = { sessionId, request };
        }
        again();
        return sessionId;
    };
    const drawn = (drawing: DesignBuiltDrawing, text: string) => ({ kind: 'drawing' as const, side: 'built' as const, drawing: drawing.map((line) => line.map(([x, y]) => [x, y] as const)), text });
    const observed = async (number: number, id: string) => {
        const build = latest?.number === number ? latest.build : await actions.read(number, signal);
        const item = projectSavedDesignBuild(build).observations.find((observation) => observation.id === id);
        return { build, item };
    };
    const onRepair = actions.ask && (async (number: number, observationId: string) => {
        const { item } = await observed(number, observationId);
        if (!item) return;
        const { viewId, drawing } = item;
        // What was drawn is already kept with this build; it is only sent again.
        await ask(drawing ? { intent: 'try_again', number, viewId, feedback: drawn(drawing, item.text) } : { intent: 'repair', number, viewId, feedback: { kind: 'observation', observationId } });
    });
    const onChangeDesign = input.changeDesign && (async (number: number, observationId: string) => {
        const { build, item } = await observed(number, observationId);
        const view = item && build.views.find(({ id }) => id === item.viewId);
        if (!item || !view) return;
        const sessionId = build.author.sessionId;
        await input.changeDesign!({ number, observationId, frameId: view.frameId, text: [item.text, item.reason].filter(Boolean).join('. '), ...(sessionId === undefined ? {} : { sessionId }) });
    });
    const prepareSay: DesignBuiltControls['prepareSay'] = (actions.prepareComment || actions.ask) && ((number, { viewId, drawing, text, to }) => {
        if (to === 'agent') return async () => {
            await ask({ intent: 'tell_agent', number, viewId, feedback: drawn(drawing, text) });
        };
        const post = actions.prepareComment!(number, viewId, (drawing.length ? drawing : AROUND_IT).map((line) => line.map(([x, y]) => ({ x, y }))), text);
        return async () => { await post(); again(); };
    });
    const onClearComment = actions.clear && (async (id: string, cleared: boolean) => { await actions.clear!(id, cleared); again(); });
    const onDelete = actions.delete && (async (number: number) => {
        await actions.delete!(number);
        publish(controls?.versions.filter((version) => version.number !== number) ?? []);
    });
    const rememberAuthors = (listed: Awaited<ReturnType<DesignBuiltActions['list']>>) => {
        for (const { number, author, pictureBy } of listed) {
            if (author) known.set(number, { ...known.get(number), author, ...(pictureBy ? { added: true } : {}) });
        }
    };
    const onListOpen = async () => {
        if (signal.aborted || !controls?.versions.some(({ number }) => !known.has(number))) return;
        authorLookup ??= actions.list(signal, { includeAuthors: true }).then(listed => {
            if (signal.aborted || !controls) return;
            rememberAuthors(listed);
            publish(controls.versions);
            for (const { number } of controls.versions) {
                const sessionId = known.get(number)?.author.sessionId;
                if (sessionId !== undefined) void follow(sessionId);
            }
        }, () => {}).finally(() => { authorLookup = undefined; });
        await authorLookup;
    };
    function publish(versions: readonly DesignBuiltVersion[]) {
        const newest = latest?.number === versions[0]?.number ? latest?.build : undefined;
        highest = Math.max(highest, ...versions.map(({ number }) => number));
        const asked = newest ? [...(asking ? [asking.sessionId] : []), ...repairSessions(newest)].find(works)
            : !highest && works(asking?.sessionId) ? asking?.sessionId : undefined;
        const activeRequest = asking?.sessionId === asked ? asking?.request : undefined;
        const feedback = activeRequest?.intent === 'repair' ? activeRequest.feedback : undefined;
        const repair = feedback?.kind === 'observation' && activeRequest
            ? { number: activeRequest.number, observationId: feedback.observationId } : undefined;
        const failedLook = newest?.failedLook;
        const retryViewId = newest?.failedLook && failedLookViewIds(newest.failedLook, newest.views)[0];
        const onTryAgain = actions.ask && failedLook && retryViewId !== undefined && (async () => {
            await ask({ intent: 'try_again', number: versions[0]!.number, viewId: retryViewId, failedLookAt: failedLook.at });
        });
        const { open: onOpen } = input.session ?? {};
        controls = {
            versions: versions.map((version) => {
                const { author, ...said } = known.get(version.number) ?? {};
                return { ...version, ...said, ...(author ? savedBy(author) : {}) };
            }), lastNumber: highest,
            open, picture, onListOpen, ...(onDelete ? { onDelete } : {}), ...(onFine ? { onFine } : {}), ...(onClearComment ? { onClearComment } : {}),
            ...(onRepair ? { onRepair } : {}), ...(onChangeDesign ? { onChangeDesign } : {}), ...(onTryAgain ? { onTryAgain } : {}),
            ...(prepareSay ? { prepareSay, audiences: [...(actions.ask ? ['agent' as const] : []), ...(actions.prepareComment ? ['design' as const] : [])] } : {}),
            ...(asked ? { working: {
                agent: sessions.get(asked)?.agent ?? say('plugins.design.built.anAgent', 'An agent'),
                ...(activeRequest?.intent === 'build_again' ? { anew: true } : {}),
                ...(repair ? { repair } : {}),
                ...(onOpen ? { onOpen: () => onOpen(asked) } : {}),
            } }
                : failedLook ? { missed: { title: failedLook.title, reason: failedLook.reason } } : {}),
        };
        if (!signal.aborted) input.onChange();
    }
    return {
        controls(build, onlyLook, picture) {
            const { frames } = input.work();
            const frameId = Object.keys(frames)[0];
            const anew = actions.ask && input.pin && latest && latest.number === controls?.versions[0]?.number ? latest : undefined;
            const view = anew?.build.views.find((item) => frames[item.frameId]) ?? anew?.build.views[0];
            const again = anew && view && (async () => {
                const nextSelection = await input.pin!(frames[view.frameId] ? view.frameId : frameId!);
                const sessionId = nextSelection && await ask({ intent: 'build_again', number: anew.number, viewId: view.id, nextSelection });
                if (sessionId) input.session?.open?.(sessionId);
            });
            // Nothing was built and nothing can be: there is no other side to turn to.
            if (!controls || !controls.versions.length && !controls.lastNumber && !build && !picture?.canAddCurrentPicture && !controls.working) return;
            return {
                ...controls, ...picture, ...(onlyLook ? { onlyLook } : {}), ...(build && frameId ? { onBuild: again ?? (() => build(frameId)) } : {}),
                ...(own && own.version === input.designVersion?.() ? { designChanged: { at: own.at, by: { name: '', you: true }, takenOver: true as const } } : {}),
            };
        },
        async refresh() {
            const listed = await actions.list(signal);
            const number = requested;
            requested = undefined;
            // The kept list can omit the last build. Its exact read tells a deleted link from a number that never existed.
            if (number !== undefined && number > highest && !listed.some(build => build.number >= number)) {
                try {
                    await actions.read(number, signal);
                } catch (error) {
                    if (isPluginError(error) && error.code === 'artifact_design_build_deleted') highest = Math.max(highest, number);
                }
            }
            builders = listed.flatMap(({ author }) => author?.sessionId ?? []);
            rememberAuthors(listed);
            if (asking && listed[0] && listed[0].number !== controls?.versions[0]?.number) asking = undefined;
            const firstRead = !controls;
            publish(listed.map(({ number, createdAt, bytes }) => ({ number, createdAt, bytes })));
            if (firstRead) await findFirstBuild();
        },
        findFirstBuild,
        followFirstBuild,
        commented() {
            // Retiring a build leaves its Discussion as evidence that the number was assigned.
            for (const { number } of input.threads?.() ?? []) highest = Math.max(highest, number);
            again();
        },
        async recordChange(number, observationId, sessionId, inputId) {
            if (!actions.recordChange) throw new PluginError({ code: 'artifact_content_unavailable' });
            await actions.recordChange(number, observationId, sessionId, inputId);
        },
        async takenOver(sourceInput, version) {
            if (!await answerDesignBuildChange(actions, sourceInput, signal, controls?.versions[0]?.number)) return false;
            own = { version, at: Date.now() };
            again();
            return true;
        },
    };
}

/** Who may be repairing something of this build now. */
const repairSessions = (build: SavedDesignBuild) => {
    const origin = savedDesignBuildOrigin(build);
    return [
        ...(build.repairs ?? []).map(({ sessionId }) => sessionId),
        ...(build.failedLook ? [build.failedLook.sessionId] : []),
        ...(origin !== undefined && build.observations?.some(({ next }) => next === 'repair') ? [origin] : []),
    ];
};

function projectSavedDesignBuild(build: SavedDesignBuild, threads?: readonly DesignBuiltThread[],
    working: (sessionId: string) => boolean | undefined = () => undefined): DesignBuiltOpened {
    const { failedLook } = build;
    const origin = savedDesignBuildOrigin(build);
    const titles = new Set(build.views.map(({ frameId }) => frameId));
    return {
        pairs: build.views.map((view): DesignBuiltPair => {
            const screen = designBuiltScreen(view);
            const size = `${screen.width}`;
            const { built } = view;
            const kind = built?.capture?.kind;
            return {
                id: view.id, frameId: view.frameId, viewportId: view.viewportId, modeId: view.modeId,
                label: view.label ?? (titles.size > 1 && view.frameTitle ? `${view.frameTitle}, ${size}` : size),
                screen,
                references: {
                    design: PictureReferenceSchema.safeParse(view.reference).data,
                    built: PictureReferenceSchema.safeParse(built).data,
                },
                ...(view.reference ? { design: { width: view.reference.width, height: view.reference.height } } : {}),
                ...(built ? { built: {
                    width: built.width, height: built.height, wholePage: built.wholePage ?? false,
                    top: designBuiltTop(built),
                    ...(kind || build.pictureBy || build.author.kind === 'person' ? { source: {
                        kind: kind === 'desktop' ? 'computer' : kind ?? 'added',
                        ...(built.capture && 'targetLabel' in built.capture && built.capture.targetLabel ? { name: built.capture.targetLabel } : {}),
                    } } : {}),
                } } : {}),
                ...(view.missing ? { missing: { ...(view.missing.reference ? { design: view.missing.reference } : {}), ...(view.missing.built ? { built: view.missing.built } : {}) } } : {}),
            };
        }),
        observations: [...build.observations ?? []].sort((a, b) => a.number - b.number)
            .map(({ id, number: _number, viewId, text, reason, next, ...where }): DesignBuiltObservation => {
                const decided = build.decisions?.[id];
                const rightSince = build.rightSinceByObservation?.[id];
                const repairs = (build.repairs ?? []).filter(({ observationId }) => observationId === id);
                return {
                    id, viewId, text, ...(rightSince === undefined ? {} : { rightSince }),
                    state: decided?.state === 'accepted' ? 'fine' : readBuildRepairState({
                        rightSince, repairs, announcedBy: next === 'repair' ? origin : undefined, failedLook, working,
                    }), ...(reason ? { reason } : {}), ...where,
                    ...(decided?.state === 'to_confirm' ? { fineBefore: { number: decided.fromBuild, ...(decided.note ? { note: decided.note } : {}) } } : {}),
                };
            }).concat((build.repairs ?? []).flatMap(({ at, sessionId, drawing, rightSinceBuild }): DesignBuiltObservation[] => drawing ? [{
                id: `drawing-${at}`, viewId: drawing.viewId ?? build.views[0]!.id, text: drawing.words, place: drawing.place, drawing: drawing.strokes.map(linePoints),
                state: readBuildRepairState({ rightSince: rightSinceBuild, repairs: [{ sessionId, at }], failedLook, working }), ...(rightSinceBuild === undefined ? {} : { rightSince: rightSinceBuild }),
            }] : [])),
        ...(build.decisionsIncomplete || build.rightSinceIncomplete ? { answersMissing: true as const } : {}),
        ...(threads?.length ? { comments: threads.map(({ id, viewId, strokes, text, mine, cleared, canClear }) => ({
            id, viewId, text, mine, cleared, canClear, place: designDrawingPlace(strokes.map(linePoints)),
        })) } : {}),
    };
}
