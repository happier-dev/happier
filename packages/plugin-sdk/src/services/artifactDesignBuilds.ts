import type { ArtifactBlobReferenceV1, ArtifactSavedByV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import type { SessionImageMediaReferenceV1 } from '@happier-dev/protocol/sessions/media/imageReferenceV1';
import type { JsonValue } from '../identity.js';

export {
    DesignBuildDecisionsV1Schema,
    DesignBuildFailedLookV1Schema,
    DesignBuildRepairV1Schema,
    DesignBuildChangeV1Schema,
    type DesignBuildDecisionsV1,
    type DesignBuildFailedLookV1,
    type DesignBuildRepairV1,
    type DesignBuildChangeV1,
} from '@happier-dev/protocol/artifacts/artifactDesignBuildV1';

export type ArtifactDesignBuildAddress = Readonly<{ serverId: string; artifactId: string }>;
export type ArtifactDesignBuildImageSource = SessionImageMediaReferenceV1 &
    Readonly<{ file: NonNullable<SessionImageMediaReferenceV1['file']> }>;
export type ArtifactDesignBuildImage = ArtifactBlobReferenceV1 & Readonly<{ width: number; height: number }>;
export type ArtifactDesignBuildPickedImage = Readonly<{ bytes: Uint8Array; width: number; height: number; mime: string }>;
export type ArtifactDesignBuildReferenceFailure = Readonly<{ index: number; title: string; reason: string }>;
export type OpenedArtifactDesignBuild = Readonly<{
    number: number;
    createdAt: number;
    bytes: number;
    manifest: unknown;
    decisionSnapshot?: Readonly<{ version: number; decisions?: unknown }>;
    laterBuilds?: Readonly<{
        incomplete: boolean;
        entries: readonly Readonly<{ number: number; createdAt: number; manifest: unknown }>[];
    }>;
    decisionHistory?: Readonly<{
        incomplete: boolean;
        earlier: readonly Readonly<{ number: number; manifest: unknown; decisions: unknown }>[];
    }>;
}>;

/** The requesting Account's Artifact codec and Session media reader open and seal retained Build pictures. */
export type ArtifactDesignBuildsService = Readonly<{
    /** Whether the admitted Session save can draw references for this checkout. */
    renderMissingReferences?(repoMachineId?: string): boolean;
    save?(input: Readonly<{
        design: ArtifactDesignBuildAddress;
        requestId: string;
        sessionId: string;
        images: readonly ArtifactDesignBuildImageSource[];
        renderReferences?: readonly Readonly<{
            /** Final picture slot, interleaved with the retained Session sources. */
            index: number;
            screenshotInput: () => JsonValue;
            openScreenshot(result: unknown): ArtifactDesignBuildPickedImage;
        }>[];
        /** A complete pair already in the Session images, before drawing any references. */
        hasCompletePair?: true;
        sizeNames?: readonly string[];
        reusableReferences?: (manifest: unknown) => readonly (ArtifactDesignBuildImage | undefined)[];
        manifest: (author: ArtifactSavedByV1, pictures: readonly ArtifactDesignBuildImage[],
            referenceFailures?: readonly ArtifactDesignBuildReferenceFailure[]) => JsonValue;
    }>): Promise<Readonly<{
        number: number;
        /** The admission found an existing Build for this Save. No pictures were saved in this call. */
        alreadySaved?: true;
        referenceFailures?: readonly ArtifactDesignBuildReferenceFailure[];
    }>>;
    savePicked?(input: Readonly<{
        design: ArtifactDesignBuildAddress;
        requestId: string;
        images: readonly (ArtifactDesignBuildImage | ArtifactDesignBuildPickedImage)[];
        manifest: (author: ArtifactSavedByV1, pictures: readonly ArtifactDesignBuildImage[]) => JsonValue;
    }>): Promise<Readonly<{ number: number }>>;
    newestNumber?(design: ArtifactDesignBuildAddress): Promise<number | undefined>;
    list(design: ArtifactDesignBuildAddress): Promise<readonly OpenedArtifactDesignBuild[]>;
    read(design: ArtifactDesignBuildAddress, number: number,
        selectPicture?: (manifest: unknown) => ArtifactBlobReferenceV1,
        options?: Readonly<{ includeDecisions?: boolean; includeLaterBuilds?: boolean }>): Promise<OpenedArtifactDesignBuild & Readonly<{ picture?: Uint8Array }>>;
    putDecisions(input: Readonly<{
        design: ArtifactDesignBuildAddress;
        number: number;
        expectedVersion: number;
        decisions: JsonValue;
    }>): Promise<void>;
    delete(design: ArtifactDesignBuildAddress, number: number): Promise<Readonly<{ number: number }>>;
}>;
