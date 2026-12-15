import { describe, expect, it } from 'vitest';
import { createPromptFolderV1, placeArtifactInPromptFolderV1 } from '@happier-dev/protocol/prompts/library/promptFoldersV1';
import { findPromptFolderById, findPromptFolderByName } from './promptFolders';

describe('prompt folder adapters', () => {
    it('preserves exact whitespace-paired folder identities and metadata through live lookup', () => {
        let current = createPromptFolderV1({ v: 1, folders: [] }, { id: 'retained', name: 'Neighbor' });
        current = createPromptFolderV1(current, { id: ' retained ', name: 'Spaced' });
        current = createPromptFolderV1(current, { id: 'child', name: 'Child', parentId: ' retained ' });
        current = placeArtifactInPromptFolderV1(current, { artifactId: 'neighbor-item', folderId: 'retained', tags: ['neighbor'] });
        current = placeArtifactInPromptFolderV1(current, { artifactId: 'spaced-item', folderId: ' retained ', tags: ['spaced'] });

        expect(findPromptFolderById(current, ' retained ')?.name).toBe('Spaced');
        expect(findPromptFolderById(current, 'retained')?.name).toBe('Neighbor');
        expect(findPromptFolderByName(current, '  SPACED  ')?.id).toBe(' retained ');
    });
});
