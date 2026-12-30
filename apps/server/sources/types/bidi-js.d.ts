declare module 'bidi-js' {
    type Embedding = { levels: Uint8Array; paragraphs: { start: number; end: number; level: number }[] };

    export default function bidiFactory(): {
        getBidiCharTypeName(char: string): string;
        getEmbeddingLevels(text: string): Embedding;
        getReorderSegments(text: string, embedding: Embedding, start: number, end: number): [number, number][];
        getMirroredCharactersMap(text: string, levels: Uint8Array): Map<number, string>;
    };
}
