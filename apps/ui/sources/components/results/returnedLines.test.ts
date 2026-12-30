import { describe, expect, it } from 'vitest';
import { readReturnedFiles, readReturnedLines } from './returnedLines';

const id = '3031dd55-f18f-50de-a9ba-23c9adc4ffdf';

describe('The words of a stored answer that names what came back', () => {
    it('leaves out only the ids, and only the files the place shows itself', () => {
        const words = `Two lists.\nStock list, version 1 (Artifact ${id})\nprices.md: Not kept. The file wasn’t there.\nNext step: read (Artifact 7) first`;
        expect(readReturnedLines(words)).toBe('Two lists.\nStock list, version 1\nprices.md: Not kept. The file wasn’t there.\nNext step: read (Artifact 7) first');
        expect(readReturnedLines(words, new Set([id]))).toBe('Two lists.\nprices.md: Not kept. The file wasn’t there.\nNext step: read (Artifact 7) first');
        expect(readReturnedLines(words, 'all')).toBe('Two lists.\nprices.md: Not kept. The file wasn’t there.\nNext step: read (Artifact 7) first');
        const refused = `Report, final (Artifact ${id}): It couldn’t be added to the results.`;
        expect(readReturnedLines(refused, 'all')).toBe('Report, final: It couldn’t be added to the results.');
        expect(readReturnedFiles(`${words}\n${refused}`)).toEqual([
            { artifactId: id, title: 'Stock list', bodyVersion: 1 }, { artifactId: id, title: 'Report, final', bodyVersion: undefined }]);
        expect(readReturnedLines('Nothing\n\ncame back.', new Set([id]))).toBe('Nothing\n\ncame back.');
    });
});
