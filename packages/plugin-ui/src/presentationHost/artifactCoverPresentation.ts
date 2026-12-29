import type { ComponentType, ReactNode } from 'react';

export type ArtifactCoverFrame = Readonly<{ svg: string; width: number; height: number }>;
export type ArtifactCoverAddress = Readonly<{ artifactId: string; revision: string; theme: 'light' | 'dark' }>;
export type ArtifactCoverRequest = ArtifactCoverAddress & Readonly<{
    /** Prepare the authorized list revision when no kept picture is available. */
    prepare(signal: AbortSignal): Promise<readonly ArtifactCoverFrame[] | (() => readonly ArtifactCoverFrame[]) | null>;
}>;

export type ArtifactCoverPresenter = Readonly<{
    renderList(props: Readonly<{ active: boolean; children: ReactNode }>): ReactNode;
    Picture: ComponentType<ArtifactCoverRequest & Readonly<{ backgroundColor: string }>>;
}>;
