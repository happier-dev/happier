import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { isRandomProjectSourceIdV1 } from '../projects/sources/projectSourceIdentityV1.js';
import { isRandomWorkspaceProjectKeyV1 } from '../workspaces/workspaceRefResolutionV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '../storage/artifactStoredContent.js';
import { preservedBoundedNfcString } from '../strings/preservedBoundedNfcString.js';
import { z } from '../zodRuntimePolicy.js';
import { ArtifactRevisionProvenanceV1Schema, readArtifactBodyEditionFactsV1, type ArtifactBodyEditionFactsV1 } from './artifactBinaryV1.js';
import { ArtifactWorkspaceSourceV1Schema, type ArtifactRevisionProvenanceV1 } from './artifactBinaryV1.js';
import { ArtifactReaderSavedByV1Schema, type ArtifactSavedByV1 } from './artifactSavedByV1.js';
import type { ArtifactOwnerV1 } from './artifactOwnerV1.js';
import { ArtifactReturnedV1Schema, ReturnedCheckV1Schema } from './artifactReturnedV1.js';

const filingFields = {
  projectKey: z.optional(z.string().check(z.minLength(1))),
  projectSourceId: z.optional(z.string().check(z.minLength(1))),
};
export const ArtifactProjectFilingV1Schema = lazyZodSchema(() => z.strictObject(filingFields));
export type ArtifactProjectFilingV1 = z.infer<typeof ArtifactProjectFilingV1Schema>;

export type ArtifactVersionLocationWriteV1 = Readonly<{
  filing?: ArtifactProjectFilingV1 | null;
  returned?: ArtifactRevisionProvenanceV1['returned'];
}>;

/** Carry the current location into a new version, or apply an explicit filing or return. */
export function writeArtifactVersionLocationV1(provenance: ArtifactRevisionProvenanceV1 | undefined,
  current: ArtifactRevisionProvenanceV1 | undefined, write: ArtifactVersionLocationWriteV1): ArtifactRevisionProvenanceV1 | undefined {
  const { projectKey, projectSourceId } = current ?? {};
  const filing = write.filing === undefined ? { projectKey, projectSourceId } : write.filing;
  const returned = write.returned ?? current?.returned;
  const { projectKey: _key, projectSourceId: _source, returned: _returned, ...facts } = provenance ?? {};
  const next = {
    ...facts,
    ...(filing?.projectKey === undefined ? {} : { projectKey: filing.projectKey }),
    ...(filing?.projectSourceId === undefined ? {} : { projectSourceId: filing.projectSourceId }),
    ...(returned === undefined ? {} : { returned }),
  };
  // Taking the document out of its Project is a write even when nothing else is known about the version.
  return Object.keys(next).length || write.filing !== undefined ? next : undefined;
}

const sessionId = preservedBoundedNfcString(191, 'Session ids');
const managerFacts = lazyZodSchema(() => z.strictObject({
  ...filingFields,
  source: z.optional(ArtifactWorkspaceSourceV1Schema),
  savedBySessionId: z.optional(sessionId),
  skillCreatorSession: z.optional(z.strictObject({ sessionId, accountId: ArtifactReaderSavedByV1Schema.shape.accountId })),
  checksSession: z.optional(z.strictObject({ sessionId, accountId: ArtifactReaderSavedByV1Schema.shape.accountId,
    at: z.int().check(z.nonnegative()) })),
}));
const readerFacts = lazyZodSchema(() => z.strictObject({
  ...filingFields,
  savedBy: z.optional(ArtifactReaderSavedByV1Schema),
  skillCreator: z.optional(ArtifactReaderSavedByV1Schema),
  previousPictureMayRemain: ArtifactRevisionProvenanceV1Schema.shape.previousPictureMayRemain,
  restoredFromBodyVersion: z.optional(z.int().check(z.positive())),
  checks: z.optional(z.strictObject({
    by: ArtifactReaderSavedByV1Schema,
    at: z.int().check(z.nonnegative()),
    items: z.array(ReturnedCheckV1Schema),
  })),
  returned: z.optional(ArtifactReturnedV1Schema),
}));

const binding = {
  v: z.literal(1),
  artifactId: preservedBoundedNfcString(191, 'Artifact ids'),
  bodyVersion: z.int().check(z.nonnegative()),
};
const managerPart = lazyZodSchema(() => z.strictObject({ ...binding, part: z.literal('managers'), facts: managerFacts }));
const readerPart = lazyZodSchema(() => z.strictObject({ ...binding, part: z.literal('readers'), facts: readerFacts }));
type ManagerPart = z.infer<typeof managerPart>;
type ReaderPart = z.infer<typeof readerPart>;
type DetailsPart = ManagerPart | ReaderPart;
type DetailsBinding = Readonly<{ artifactId: string; bodyVersion: number }>;
type DetailsMode = 'plain' | 'e2ee';

const encryptedPart = lazyZodSchema(() => z.strictObject({
  t: z.literal('encrypted'), c: z.string().check(z.minLength(1)),
}));

/** `from`: the version whose save sealed this part, when a later version still stands on it. Only the Home writes it. */
const from = z.optional(z.int().check(z.positive()));

export const ArtifactRevisionDetailsFrameV1Schema = lazyZodSchema(() => z.strictObject({
  managers: z.optional(z.discriminatedUnion('t', [
    z.strictObject({ t: z.literal('encrypted'), c: z.string().check(z.minLength(1)), from }),
    z.strictObject({ t: z.literal('plain'), v: managerPart, from }),
  ])),
  readers: z.optional(z.discriminatedUnion('t', [encryptedPart, z.strictObject({ t: z.literal('plain'), v: readerPart })])),
}).check(z.refine(frame => frame.managers !== undefined || frame.readers !== undefined)));

export type ArtifactRevisionDetailsFrameV1 = z.infer<typeof ArtifactRevisionDetailsFrameV1Schema>;
type StoredFrame = Readonly<{ mode: DetailsMode; provenance?: string | Uint8Array | null }>;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function readArtifactRevisionDetailsFrameV1({ mode, provenance }: StoredFrame): ArtifactRevisionDetailsFrameV1 | undefined {
  if (provenance == null) return;
  try {
    const raw: unknown = mode === 'plain' ? decodePlainArtifactStoredContent(provenance)
      : JSON.parse(decoder.decode(typeof provenance === 'string' ? decodeBase64(provenance, 'base64') : provenance));
    const result = ArtifactRevisionDetailsFrameV1Schema.safeParse(raw);
    if (result.success) return result.data;
  } catch {
    // Invalid details do not prevent opening the document.
  }
}

export function encodeArtifactRevisionDetailsFrameV1(mode: DetailsMode, frame: ArtifactRevisionDetailsFrameV1): string {
  return mode === 'plain' ? encodePlainArtifactStoredContent(frame)
    : encodeBase64(encoder.encode(JSON.stringify(frame)), 'base64');
}

function withoutSession({ kind, accountId }: ArtifactSavedByV1) {
  return { kind, accountId };
}

function withSession(author: ArtifactSavedByV1, sessionId?: string): ArtifactSavedByV1 {
  return author.kind === 'agent' && sessionId !== undefined ? { ...author, sessionId } : author;
}

function readSession(author: ArtifactSavedByV1 | undefined): string | undefined {
  return author?.kind === 'agent' ? author.sessionId : undefined;
}

function splitDetails(provenance: ArtifactRevisionProvenanceV1) {
  const { source, savedBy, skillCreator, checks, restoredFromBodyVersion, returned, projectKey, projectSourceId } = provenance;
  const savedBySessionId = readSession(savedBy);
  const skillCreatorSessionId = readSession(skillCreator);
  const checksSessionId = readSession(checks?.by);
  const publicProject = projectKey !== undefined && isRandomWorkspaceProjectKeyV1(projectKey);
  const publicSource = projectSourceId !== undefined && isRandomProjectSourceIdV1(projectSourceId);
  const managers = {
    ...(source ? { source } : {}),
    ...(savedBySessionId === undefined ? {} : { savedBySessionId }),
    ...(skillCreator && skillCreatorSessionId !== undefined ? { skillCreatorSession: {
      sessionId: skillCreatorSessionId, accountId: skillCreator.accountId } } : {}),
    ...(checks && checksSessionId !== undefined ? { checksSession: { sessionId: checksSessionId,
      accountId: checks.by.accountId, at: checks.at } } : {}),
    // A private source keeps its random Project beside it: after a move by somebody else both are out of date.
    ...(projectKey === undefined || (publicProject && (projectSourceId === undefined || publicSource)) ? {} : { projectKey }),
    ...(projectSourceId === undefined || publicSource ? {} : { projectSourceId }),
  };
  const readers = {
    ...readArtifactBodyEditionFactsV1(provenance),
    ...(savedBy ? { savedBy: withoutSession(savedBy) } : {}),
    ...(skillCreator ? { skillCreator: withoutSession(skillCreator) } : {}),
    ...(checks ? { checks: { ...checks, by: withoutSession(checks.by) } } : {}),
    ...(restoredFromBodyVersion === undefined ? {} : { restoredFromBodyVersion }),
    ...(returned ? { returned } : {}),
    ...(publicProject ? { projectKey } : {}),
    ...(publicSource ? { projectSourceId } : {}),
  };
  return {
    managers: Object.keys(managers).length ? managers : undefined,
    readers: Object.keys(readers).length ? readers : undefined,
  };
}

/** Record the fact for newly written bytes, or carry the selected edition's fact on restore. */
export function writeArtifactVersionPictureFactV1(
  provenance: ArtifactRevisionProvenanceV1 | undefined,
  edition: ArtifactBodyEditionFactsV1,
): ArtifactRevisionProvenanceV1 | undefined {
  if (edition.previousPictureMayRemain) return { ...provenance, previousPictureMayRemain: true };
  if (!provenance?.previousPictureMayRemain) return provenance;
  const { previousPictureMayRemain: _previousPictureMayRemain, ...remaining } = provenance;
  return remaining;
}

export function hasArtifactManagerRevisionFactsV1(provenance: ArtifactRevisionProvenanceV1): boolean {
  return splitDetails(provenance).managers !== undefined;
}

/**
 * What a managers' part says about the version it stands on. A carried part keeps only what belongs to the document:
 * its filing and the Session that made the skill. The rest describes the version it was saved with.
 */
export function readArtifactManagerFactsV1({ v: { facts }, from }: Readonly<{ v: ManagerPart; from?: number }>): ManagerPart['facts'] {
  if (from === undefined) return facts;
  const { projectKey, projectSourceId, skillCreatorSession } = facts;
  return {
    ...(projectKey === undefined ? {} : { projectKey }),
    ...(projectSourceId === undefined ? {} : { projectSourceId }),
    ...(skillCreatorSession === undefined ? {} : { skillCreatorSession }),
  };
}

function joinArtifactRevisionDetailsV1(manager: Readonly<{ v: ManagerPart; from?: number }> | undefined,
  reader: ReaderPart | undefined): ArtifactRevisionProvenanceV1 | undefined {
  if (!manager && !reader) return;
  const { source, savedBySessionId, skillCreatorSession, checksSession, ...filing } = manager ? readArtifactManagerFactsV1(manager) : {};
  const { savedBy, skillCreator, checks, ...readers } = reader?.facts ?? {};
  const checksSessionId = checks && checksSession && checks.at === checksSession.at
    && checks.by.accountId === checksSession.accountId ? checksSession.sessionId : undefined;
  const creatorSessionId = skillCreator && skillCreatorSession?.accountId === skillCreator.accountId
    ? skillCreatorSession.sessionId : undefined;
  // Somebody who can't see the private filing may have moved the document since: then the readers' part is right.
  const filedUnder = filing.projectKey !== undefined && isRandomWorkspaceProjectKeyV1(filing.projectKey) ? filing.projectKey : undefined;
  return {
    ...(source ? { source } : {}),
    ...(reader && readers.projectKey !== filedUnder ? {} : filing),
    ...readers,
    ...(savedBy ? { savedBy: withSession(savedBy, savedBySessionId) } : {}),
    ...(skillCreator ? { skillCreator: withSession(skillCreator, creatorSessionId) } : {}),
    ...(checks ? { checks: { ...checks, by: withSession(checks.by, checksSessionId) } } : {}),
  };
}

type Seal = (value: DetailsPart) => string | Promise<string>;
type Open = (value: string) => unknown | Promise<unknown>;

export function projectArtifactReaderRevisionFactsV1(provenance: ArtifactRevisionProvenanceV1): ArtifactRevisionProvenanceV1 | undefined {
  return splitDetails(provenance).readers;
}

type DetailsToSeal = DetailsBinding & Readonly<{
  provenance: ArtifactRevisionProvenanceV1;
  writeManagers?: boolean;
}>;

export function buildPlainArtifactRevisionFrameV1({ artifactId, bodyVersion, provenance, writeManagers }: DetailsToSeal): PlainArtifactRevisionFrameV1 {
  const { managers, readers } = splitDetails(provenance);
  const binding = { v: 1, artifactId, bodyVersion };
  return {
    ...(writeManagers === true || (managers && writeManagers !== false)
      ? { managers: { t: 'plain', v: managerPart.parse({ ...binding, part: 'managers', facts: managers ?? {} }) } } : {}),
    ...(readers ? { readers: { t: 'plain', v: readerPart.parse({ ...binding, part: 'readers', facts: readers }) } } : {}),
  };
}

export type PlainArtifactRevisionFrameV1 = {
  managers?: { t: 'plain'; v: ManagerPart; from?: number };
  readers?: { t: 'plain'; v: ReaderPart };
};

type DetailsSealing = Readonly<{ mode: DetailsMode; sealManagers?: Seal; sealReaders?: Seal }>;

export async function sealArtifactPrivateRevisionMetadata(input: DetailsToSeal & DetailsSealing): Promise<string | null> {
  return sealArtifactRevisionFrameV1({ ...input, frame: buildPlainArtifactRevisionFrameV1(input) });
}

/** Seal the parts as they are, a carried one with the version that saved it. */
export async function sealArtifactRevisionFrameV1({ mode, frame, sealManagers, sealReaders }:
  DetailsSealing & Readonly<{ frame: PlainArtifactRevisionFrameV1 }>): Promise<string | null> {
  const { managers, readers } = frame;
  if (!managers && !readers) return null;
  if (mode === 'plain') return encodeArtifactRevisionDetailsFrameV1(mode, frame);
  if (managers && !sealManagers) throw new Error('Artifact manager details key is unavailable');
  if (readers && !sealReaders) throw new Error('Artifact reader details key is unavailable');
  return encodeArtifactRevisionDetailsFrameV1(mode, {
    ...(managers && sealManagers ? { managers: { t: 'encrypted', c: await sealManagers(managers.v),
      ...(managers.from === undefined ? {} : { from: managers.from }) } } : {}),
    ...(readers && sealReaders ? { readers: { t: 'encrypted', c: await sealReaders(readers.v) } } : {}),
  });
}

function readBoundDetailsPart<T extends DetailsPart>(schema: { safeParse: (input: unknown) =>
  { success: true; data: T } | { success: false } }, binding: DetailsBinding, opened: unknown, from?: number): T | undefined {
  const result = schema.safeParse(opened);
  return result.success && result.data.artifactId === binding.artifactId && result.data.bodyVersion === (from ?? binding.bodyVersion)
    ? result.data : undefined;
}

export function readBoundPlainArtifactRevisionFrameV1(input: DetailsBinding, frame: ArtifactRevisionDetailsFrameV1): PlainArtifactRevisionFrameV1 | undefined {
  const manager = frame.managers?.t === 'plain' ? readBoundDetailsPart(managerPart, input, frame.managers.v, frame.managers.from) : undefined;
  const reader = frame.readers?.t === 'plain' ? readBoundDetailsPart(readerPart, input, frame.readers.v) : undefined;
  if ((frame.managers && !manager) || (frame.readers && !reader)) return;
  return {
    ...(manager ? { managers: { t: 'plain', v: manager, ...(frame.managers?.from === undefined ? {} : { from: frame.managers.from }) } } : {}),
    ...(reader ? { readers: { t: 'plain', v: reader } } : {}),
  };
}

export function joinPlainArtifactRevisionFrameV1(frame: PlainArtifactRevisionFrameV1): ArtifactRevisionProvenanceV1 | undefined {
  return joinArtifactRevisionDetailsV1(frame.managers, frame.readers?.v);
}

export function openPlainArtifactRevisionDetailsV1(input: DetailsBinding & Pick<StoredFrame, 'provenance'>): ArtifactRevisionProvenanceV1 | undefined {
  return readPlainArtifactDetailsV1(input).provenance;
}

export type ArtifactReadDetailsV1 = Readonly<{
  provenance: ArtifactRevisionProvenanceV1 | undefined;
  /** Every part the document has for this reader came and opened, so a fact it doesn't name isn't there. */
  detailsOpened: true | undefined;
}>;

/** The details of an unencrypted version. The Home already left out what this reader may not see. */
export function readPlainArtifactDetailsV1(input: DetailsBinding & Pick<StoredFrame, 'provenance'>): ArtifactReadDetailsV1 {
  if (input.provenance === null) return { provenance: undefined, detailsOpened: true };
  const frame = readArtifactRevisionDetailsFrameV1({ ...input, mode: 'plain' });
  const bound = frame && readBoundPlainArtifactRevisionFrameV1(input, frame);
  return { provenance: bound && joinPlainArtifactRevisionFrameV1(bound), detailsOpened: bound && true };
}

async function decryptDetailsPart(open: Open | undefined, part: { t: string; c?: string } | undefined): Promise<unknown> {
  if (!open || part?.t !== 'encrypted' || part.c === undefined) return;
  try { return await open(part.c); } catch { return undefined; }
}

export function artifactManagerRevisionPartNamesItemV1(opened: unknown, artifactId: string): boolean {
  const parsed = managerPart.safeParse(opened);
  return parsed.success && parsed.data.artifactId === artifactId;
}

export async function openArtifactManagerRevisionPartV1(input: DetailsBinding & StoredFrame & Readonly<{
  openManagers: Open;
}>): Promise<ManagerPart | undefined> {
  const frame = readArtifactRevisionDetailsFrameV1(input);
  const opened = await decryptDetailsPart(input.openManagers, frame?.managers);
  return readBoundDetailsPart(managerPart, input, opened, frame?.managers?.from);
}

type DetailsOpening = DetailsBinding & StoredFrame & Readonly<{ openManagers?: Open; openReaders?: Open }>;

async function openBoundParts(input: DetailsOpening) {
  const frame = readArtifactRevisionDetailsFrameV1(input);
  const [manager, reader] = input.mode === 'plain'
    ? [frame?.managers?.t === 'plain' ? frame.managers.v : undefined, frame?.readers?.t === 'plain' ? frame.readers.v : undefined]
    : await Promise.all([
      decryptDetailsPart(input.openManagers, frame?.managers),
      decryptDetailsPart(input.openReaders, frame?.readers),
    ]);
  const from = frame?.managers?.from;
  const boundManager = readBoundDetailsPart(managerPart, input, manager, from);
  const boundReader = readBoundDetailsPart(readerPart, input, reader);
  const opened: PlainArtifactRevisionFrameV1 = {
    ...(boundManager ? { managers: { t: 'plain', v: boundManager, ...(from === undefined ? {} : { from }) } } : {}),
    ...(boundReader ? { readers: { t: 'plain', v: boundReader } } : {}),
  };
  return { frame, opened };
}

export async function openArtifactPrivateRevisionMetadata(input: DetailsOpening): Promise<ArtifactRevisionProvenanceV1 | undefined> {
  if (input.provenance == null) return;
  return joinPlainArtifactRevisionFrameV1((await openBoundParts(input)).opened);
}

/** The details of the current version for its reader, and whether all of them could be opened here. */
export async function openArtifactReadDetailsV1({ reader, ...input }: DetailsOpening & Readonly<{ reader: Readonly<{
  owner?: ArtifactOwnerV1; access?: string; provenanceDataEncryptionKey?: string | null;
}> }>): Promise<ArtifactReadDetailsV1> {
  // The Home leaves the managers' part out while its key hasn't reached this reader, and doesn't say so. The owner gets it with the part.
  const heldBack = input.mode === 'e2ee' && !reader.provenanceDataEncryptionKey && (reader.access !== 'owner' || reader.owner?.kind === 'team');
  if (input.provenance == null) return { provenance: undefined, detailsOpened: input.provenance === null && !heldBack || undefined };
  const { frame, opened } = await openBoundParts(input);
  const complete = frame && !(frame.managers && !opened.managers) && !(frame.readers && !opened.readers);
  return { provenance: joinPlainArtifactRevisionFrameV1(opened), detailsOpened: complete && !heldBack || undefined };
}

/** Every stored part, to seal it again elsewhere. Details that don't read as parts count as none; one that doesn't open stops the caller. */
export async function openArtifactRevisionFrameV1(input: DetailsOpening): Promise<PlainArtifactRevisionFrameV1 | undefined> {
  const { frame, opened } = await openBoundParts(input);
  if ((frame?.managers && !opened.managers) || (frame?.readers && !opened.readers)) {
    throw new Error('Artifact version details could not be opened or their identity mismatches');
  }
  return frame && opened;
}
