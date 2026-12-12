export type LocalInferenceProgress = Readonly<{
    phase: 'needs_runtime' | 'needs_download';
    modelName?: string;
    current?: number;
    total?: number;
}>;

export type LocalInferenceModel = Readonly<{
    packId: string;
    displayName: string;
    sizeBytes: number | null;
}>;

export type LocalInferenceStatus = Readonly<{
    state: 'ready' | 'needs_runtime' | 'needs_download' | 'needs_license';
    model: LocalInferenceModel;
}> | Readonly<{ state: 'unavailable' }>;

export type LocalInferenceRequest = Readonly<{
    task: 'background-removal';
    model?: string;
    input: Readonly<{ image: Readonly<{ mimeType: string; bytes: Uint8Array }> }>;
}>;

export type LocalInferenceResult = Readonly<{
    image: Readonly<{ mimeType: 'image/png'; bytes: Uint8Array }>;
}>;

export type LocalInferenceService = Readonly<{
    status(options: Pick<LocalInferenceRequest, 'task' | 'model'>): Promise<LocalInferenceStatus>;
    run(input: LocalInferenceRequest, options?: Readonly<{
        signal?: AbortSignal;
        onProgress?: (progress: LocalInferenceProgress) => void;
    }>): Promise<LocalInferenceResult>;
}>;
