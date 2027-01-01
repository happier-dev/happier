import {
    defineProtocolLiteral as literal,
    defineProtocolNumber as number,
    defineProtocolObject as object,
    defineProtocolString as string,
    defineProtocolUnion as union,
} from '@happier-dev/plugin-sdk/protocol';

const closed = { policy: 'closed' } as const;
const nonempty = string({ minLength: 1 });
export const OfficeHashSchema = string({ pattern: '^[0-9a-f]{64}$' });

export const WorkspaceOfficeSourceSchema = object({
    kind: literal('workspaceFile'), workspaceId: nonempty, machineId: nonempty, path: nonempty,
    keptFrom: object({ artifactId: nonempty, revision: nonempty, sha256: OfficeHashSchema }, closed).optional(),
}, closed);

export const OfficeSourceSchema = union([
    WorkspaceOfficeSourceSchema,
    object({ kind: literal('artifact'), artifactId: nonempty, revision: nonempty }, closed),
]);

export const XlsxPlaceSchema = object({ format: literal('xlsx'), sheet: nonempty, range: nonempty }, closed);
export const OfficePlaceSchema = union([
    XlsxPlaceSchema,
    object({ format: literal('docx'), paragraph: number({ integer: true, minimum: 0 }), text: string() }, closed),
    object({ format: literal('pptx'), slide: number({ integer: true, minimum: 0 }), shapeId: nonempty.optional(), text: string().optional() }, closed),
]);

export const OfficeAddressSchema = object({
    v: literal(1),
    source: OfficeSourceSchema,
    sha256: OfficeHashSchema,
    place: OfficePlaceSchema,
    label: nonempty,
}, closed);
/** Without sha256 the place is read as it is now; the answer's address then names the hash that belongs to that content. */
export const OfficeReadAddressSchema = object({
    v: literal(1), source: OfficeSourceSchema, sha256: OfficeHashSchema.optional(), place: OfficePlaceSchema, label: nonempty,
}, closed);

/** Where the row of an edit opens the file: the changed place, and the version the edit made. */
const OfficeEditedPlaceSchema = object({ place: OfficePlaceSchema, sha256: OfficeHashSchema }, closed);

export type OfficeSource = ReturnType<typeof OfficeSourceSchema.parse>;
export type OfficePlace = ReturnType<typeof OfficePlaceSchema.parse>;
export type OfficeAddress = ReturnType<typeof OfficeAddressSchema.parse>;

/** The place a file was opened at; `sha256` names the one version in which that place is what the opener meant. */
export function readOfficeOpening(launchInput: unknown): Readonly<{ place: OfficePlace; sha256?: string }> | null {
    if (!launchInput || typeof launchInput !== 'object' || !('fileViewerPosition' in launchInput)) return null;
    const edited = OfficeEditedPlaceSchema.safeParse(launchInput.fileViewerPosition);
    if (edited.success) return edited.data;
    const place = OfficePlaceSchema.safeParse(launchInput.fileViewerPosition);
    return place.success ? { place: place.data } : null;
}

/** Which place this is, whatever its words say by now. */
export function officePlaceKey(place: OfficePlace): string {
    switch (place.format) {
        case 'xlsx': return JSON.stringify([place.format, place.sheet, place.range]);
        case 'docx': return JSON.stringify([place.format, place.paragraph]);
        case 'pptx': return JSON.stringify([place.format, place.slide, place.shapeId]);
    }
}
