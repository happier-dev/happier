import { z } from 'zod/v4';
import { computeSha256HexDigest, isRecord, PluginError } from '@happier-dev/plugin-sdk';
import { ArtifactRevisionV1Schema } from '@happier-dev/plugin-sdk/resources';
import { DesignBuildAddressV1Schema } from './designBuildManifestV1.js';
import { DesignWorkV1Schema } from './designWorkV1.js';
import { DesignRepoRefSchema, type DesignRepoRef } from '../actions/designRepoContracts.js';

const sourceSchema = z.strictObject({
    ref: DesignRepoRefSchema,
    snapshotHash: z.string().regex(/^[a-f0-9]{64}$/u),
});

export const PreparedDesignRepoBuildSchema = z.strictObject({
    ref: DesignBuildAddressV1Schema.shape.designArtifactRef, revision: ArtifactRevisionV1Schema, work: DesignWorkV1Schema,
});

export function readDesignRepoBuildSource(header: Readonly<Record<string, unknown>>) {
    return sourceSchema.safeParse(header.repoBuildSource).data;
}

export function requireEditableDesignArtifact(header: Readonly<Record<string, unknown>>): void {
    const source = readDesignRepoBuildSource(header);
    if (source) {
        throw new PluginError({ code: 'design_invalid_edit', message: `Edit the repository Design at ${source.ref.path}.`,
            details: { ref: source.ref } });
    }
}

/** A history copy belongs to its repository Design. Keep the host cursor for the remaining ordinary Designs. */
export function withoutRepoBuildHistory<T>(page: T): T {
    if (!isRecord(page) || !Array.isArray(page.items)) return page;
    const items = page.items.filter(row => !isRecord(row) || !isRecord(row.header) || !readDesignRepoBuildSource(row.header));
    return items.length === page.items.length ? page : { ...page, items };
}

export function designRepoBuildArtifactId(accountId: string, { workspaceId, machineId, path }: DesignRepoRef): string {
    const hex = computeSha256HexDigest(JSON.stringify(['design.repo.build-history.v1', accountId, workspaceId, machineId, path]));
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
