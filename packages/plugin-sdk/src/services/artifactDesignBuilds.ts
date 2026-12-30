import type { ArtifactBlobReferenceV1, ArtifactSavedByV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import type { SessionImageMediaReferenceV1 } from '@happier-dev/protocol/sessions/media/imageReferenceV1';
import type { JsonValue } from '../identity.js';

export type ArtifactDesignBuildAddress = Readonly<{ serverId: string; artifactId: string }>;
export type ArtifactDesignBuildImageSource = SessionImageMediaReferenceV1 &
    Readonly<{ file: NonNullable<SessionImageMediaReferenceV1['file']> }>;
export type ArtifactDesignBuildImage = ArtifactBlobReferenceV1 & Readonly<{ width: number; height: number }>;
export type OpenedArtifactDesignBuild = Readonly<{ number: number; createdAt: number; bytes: number; manifest: unknown }>;

/** The requesting Account's Artifact codec and Session media reader open and seal retained Build pictures. */
export type ArtifactDesignBuildsService = Readonly<{
    save?(input: Readonly<{
        design: ArtifactDesignBuildAddress;
        requestId: string;
        sessionId: string;
        images: readonly ArtifactDesignBuildImageSource[];
        reusableReferences?: (manifest: unknown) => readonly (ArtifactDesignBuildImage | undefined)[];
        manifest: (author: ArtifactSavedByV1, pictures: readonly ArtifactDesignBuildImage[]) => JsonValue;
    }>): Promise<Readonly<{ number: number }>>;
    list(design: ArtifactDesignBuildAddress): Promise<readonly OpenedArtifactDesignBuild[]>;
    read(design: ArtifactDesignBuildAddress, number: number,
        selectPicture?: (manifest: unknown) => ArtifactBlobReferenceV1): Promise<OpenedArtifactDesignBuild & Readonly<{ picture?: Uint8Array }>>;
    delete(design: ArtifactDesignBuildAddress, number: number): Promise<Readonly<{ number: number }>>;
}>;
