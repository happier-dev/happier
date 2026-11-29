import { describe, expect, it } from 'vitest';

import { t } from '@/text';

describe('Remote workspaces & project workers copy polish (Scenes 1, 2, 5, 6)', () => {
    it('Scene 1: includes Coder workspaces and SSH hosts subtitle and remote-host actions', () => {
        expect(t('projects.identity.addServerFolderSubtitle')).toBe(
            'Coder workspaces and SSH hosts, without installing Happier',
        );
        expect(t('projects.identity.serverFolderAddRemoteHost')).toBe('Add a remote host…');
        expect(t('projects.identity.serverFolderRemoteHostsCategory')).toBe('Remote hosts');
        expect(t('projects.identity.serverFolderListFailedTitle')).toBe('Couldn’t list workspaces');
    });

    it('Scene 2: omits trailing ellipsis from folder chooser modal titles and labels existing projects', () => {
        expect(t('projects.open.aFolder')).toBe('A folder on a machine');
        expect(t('files.pane.serverFolderTitle')).toBe('A folder on a server');
        expect(t('projects.open.alreadyAProject')).toBe('Already a project');
    });

    it('Scene 5: mentions using folders on SSH hosts in Remote Hosts descriptions', () => {
        expect(t('settingsRemoteHostsPage.pageDescription')).toContain('use folders on');
        expect(t('settings.remoteHostsDesktopOnlySubtitle')).toContain('use folders on');
    });

    it('Scene 6: labels ad-hoc guidance and ends destinationDetail with a period', () => {
        expect(t('projectWorkers.guideAdHocLabel')).toBe('Ad-hoc commands');
        expect(t('projectWorkers.destinationDetail')).toBe(
            'A pool or one machine you may run project work on.',
        );
    });
});
