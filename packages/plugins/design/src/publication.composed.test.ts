import { describe, expect, it } from 'vitest';
import { projectPluginAuthorModule } from '../../../../apps/cli/src/plugins/authoring/sourceModule.js';
import * as entry from './index.js';

describe('Design publication', () => {
    it('admits the package entry with executable callbacks for every declared Collection migration', async () => {
        const published = projectPluginAuthorModule(entry);
        const migrations = published.module.collectionMigrations['preview-sources'];
        expect(migrations?.map(({ fromSchemaVersion, toSchemaVersion }) => [fromSchemaVersion, toSchemaVersion]))
            .toEqual([[1, 2], [2, 3]]);
        const source = { id: 'preview-source', workArtifactId: 'work' };
        expect(await migrations?.[0]?.migrate(source, { currentRevision: 1 })).toEqual(source);
        expect(await migrations?.[1]?.migrate(source, { currentRevision: 1 })).toEqual(source);
    });
});
