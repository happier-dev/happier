import { describe, expect, it } from 'vitest';

import { flattenTranslationLeaves } from '../../../tools/i18n/translationAudit';

import { teamsTranslations } from './teamsTranslations';

describe('teamsTranslations', () => {
    it('uses cardinal forms for a single member, person, Group and Account', () => {
        const { en } = teamsTranslations;
        expect(en.teams.groups.memberCount({ count: 1 })).toBe('1 member');
        expect(en.teams.groups.memberCount({ count: 2 })).toBe('2 members');
        expect(en.teams.credentials.audience.memberCount({ count: 1 })).toBe('1 person');
        expect(en.teams.credentials.audience.groupCount({ count: 1 })).toBe('1 Group');
        expect(en.teams.credentials.create.poolAccounts({ count: 1 })).toBe('1 account');
        expect(en.teams.directory.namesAndOthers({ names: 'Ada', count: 1 })).toBe('Ada and 1 other');
        expect(en.teams.credentials.usage.sliceSummary({ requests: '1', tokens: '1', requestCount: 1, tokenCount: 1 })).toBe('1 request · 1 token');
    });
    it('keeps every Team surface complete in every supported locale', () => {
        const { en, ...localesByCode } = teamsTranslations;
        const locales = Object.entries(localesByCode).map(([code, root]) => ({ code, root }));
        const expectedLeaves = flattenTranslationLeaves(en.teams)
            .map((leaf) => `${leaf.key}:${leaf.kind}`)
            .sort();

        const shapeMismatches = locales.flatMap(({ code, root }) => {
            const actualLeaves = flattenTranslationLeaves(root.teams)
                .map((leaf) => `${leaf.key}:${leaf.kind}`)
                .sort();
            return JSON.stringify(actualLeaves) === JSON.stringify(expectedLeaves)
                ? []
                : [`${code}: Teams translation shape differs from English`];
        });

        expect(shapeMismatches).toEqual([]);
    });

    it('localizes the interpolated Team copy instead of falling back to English', () => {
        const { en, ...localesByCode } = teamsTranslations;
        const sample = { name: 'TEAM_NAME', team: 'TEAM_NAME', home: 'HOME_NAME', count: 3, source: 'SOURCE_NAME' };

        const inherited = Object.entries(localesByCode).flatMap(([code, root]) => [
            root.teams.archive.confirmTitle({ name: sample.name }) === en.teams.archive.confirmTitle({ name: sample.name })
                ? `${code}: teams.archive.confirmTitle falls back to English`
                : null,
            root.teams.join.joinAction({ team: sample.team }) === en.teams.join.joinAction({ team: sample.team })
                ? `${code}: teams.join.joinAction falls back to English`
                : null,
            root.teams.groups.memberCount({ count: sample.count }) === en.teams.groups.memberCount({ count: sample.count })
                ? `${code}: teams.groups.memberCount falls back to English`
                : null,
            root.teams.members.managedBy({ source: sample.source }) === en.teams.members.managedBy({ source: sample.source })
                ? `${code}: teams.members.managedBy falls back to English`
                : null,
        ].filter((failure): failure is string => failure !== null));

        expect(inherited).toEqual([]);
        expect(teamsTranslations.de.teams.authentication.directory.setup.confirmTitle({ source: sample.source }))
            .not.toBe(en.teams.authentication.directory.setup.confirmTitle({ source: sample.source }));
    });

    it('never presents a Team name as an identity key or promises unavailable recovery', () => {
        const { en } = teamsTranslations;

        // Archive copy must state retention and the conditional nature of restore.
        expect(en.teams.archive.confirm.kept).toContain('kept');
        expect(en.teams.archive.confirm.restore).toContain('where it still applies');
        expect(en.teams.archive.restoreBody()).toContain('Revoked invitation links');

        // A lost transferable bearer is never recoverable; only reissue is offered.
        expect(en.teams.invitations.reissueNotice).toContain('stop working');
        expect(en.teams.invitations.bearerUnavailable).not.toContain('Copy');

        // Guest admission must not imply Team-default Session access.
        expect(en.teams.join.guestNotice({ team: 'Acme' })).toContain('does not give access');
    });
});
