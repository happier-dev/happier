type DataTransferItemLike = Readonly<{
    kind?: string;
    getAsFile?: () => File | null;
}>;

type DataTransferFileListLike = Iterable<File> | ArrayLike<File>;

type DataTransferLike = Readonly<{
    items?: Iterable<DataTransferItemLike> | ArrayLike<DataTransferItemLike> | null;
    files?: DataTransferFileListLike | null;
}> | null | undefined;

function arrayFromMaybeArrayLike<T>(value: Iterable<T> | ArrayLike<T> | null | undefined): T[] {
    if (!value) return [];
    return Array.from(value as Iterable<T> | ArrayLike<T>);
}

export function extractWebAttachmentFilesFromDataTransfer(dataTransfer: DataTransferLike): readonly File[] {
    const files: File[] = [];
    for (const item of arrayFromMaybeArrayLike(dataTransfer?.items)) {
        if (item.kind !== 'file') continue;
        const file = item.getAsFile?.();
        if (file) files.push(file);
    }

    return files.length > 0 ? files : arrayFromMaybeArrayLike(dataTransfer?.files);
}
