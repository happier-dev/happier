import { describe, expect, it } from 'vitest';

import { readBoundDesignCoverV1 } from './artifactBinaryV1.js';

describe('the private Design cover envelope', () => {
    const address = { artifactId: 'design-a', bodyVersion: 4 };
    const picture = { ...address, jpeg: 'eA==', frameCount: 4, aspects: [16 / 9, 1, 9 / 16] };

    it('keeps strip order and binds the opened content to both fields', () => {
        expect(readBoundDesignCoverV1(picture, address)).toEqual(picture);
        const later = { ...picture, caption: 'Cover' };
        expect(readBoundDesignCoverV1(later, address)).toEqual(picture);
        expect(readBoundDesignCoverV1({ ...later, bodyVersion: 5 }, address)).toBeNull();
        expect(readBoundDesignCoverV1({ ...picture, artifactId: 'design-b' }, address)).toBeNull();
        expect(readBoundDesignCoverV1({ ...picture, bodyVersion: 5 }, address)).toBeNull();
        expect(readBoundDesignCoverV1({ ...picture, aspects: [0] }, address)).toBeNull();
    });
});
