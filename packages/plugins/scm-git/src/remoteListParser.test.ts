import { describe, expect, it } from 'vitest';
import { parseGitRemoteVerbose } from './remoteListParser.js';

describe('remote listing output', () => {
    it('masks stored URL passwords while preserving the remote address', () => {
        expect(parseGitRemoteVerbose([
            'origin https://fixture:made-up-password@host.test/Repo.git (fetch)',
            'origin ssh://fixture:made-up-password@host.test:2222/Repo.git (push)',
        ].join('\n'))).toEqual([{ name: 'origin',
            fetchUrl: 'https://fixture:***@host.test/Repo.git',
            pushUrl: 'ssh://fixture:***@host.test:2222/Repo.git' }]);
    });

    it.each(['git@host.test:Repo.git', 'https://fixture@host.test/Repo.git',
        'https://fixture:@host.test/Repo.git', 'https://HOST.test:443/Repo.git', '/local/repo'])
    ('preserves password-free remote bytes: %s', url => {
        expect(parseGitRemoteVerbose(`origin ${url} (fetch)`)).toEqual([{ name: 'origin', fetchUrl: url }]);
    });
});
