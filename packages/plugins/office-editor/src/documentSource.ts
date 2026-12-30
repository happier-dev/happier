import {
    defineProtocolLiteral as literal,
    defineProtocolObject as object,
    defineProtocolString as string,
    defineProtocolUnion as union,
} from '@happier-dev/plugin-sdk/protocol';

const closed = { policy: 'closed' } as const;
const nonempty = string({ minLength: 1 });
export const OfficeHashSchema = string({ pattern: '^[0-9a-f]{64}$' });

export const OfficeEditorSourceSchema = union([
    object({ kind: literal('workspaceFile'), workspaceId: nonempty, machineId: nonempty, path: nonempty,
        keptFrom: object({ artifactId: nonempty, revision: nonempty, sha256: OfficeHashSchema }, closed).optional(),
    }, closed),
    object({ kind: literal('artifact'), artifactId: nonempty, revision: nonempty }, closed),
]);

export type OfficeEditorSource = ReturnType<typeof OfficeEditorSourceSchema.parse>;
export type OfficeEditorWorkspaceSource = Extract<OfficeEditorSource, { kind: 'workspaceFile' }>;
