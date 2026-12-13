import * as React from 'react';
import { describe, expect, it } from 'vitest';

import type { SessionSection } from '@/sync/domains/session/organization/sections';

import {
    buildSessionSectionMoveMenuItems,
    readSessionSectionMoveMenuChoice,
} from './sessionSectionMoveMenu';

function section(sectionId: string, name: string, extra: Partial<SessionSection> = {}): SessionSection {
    return {
        address: { serverId: 'home-a', sectionId },
        display: { status: 'available', value: { name, icon: null } },
        sortKey: null,
        ...extra,
    };
}

function iconName(icon: React.ReactNode): unknown {
    return React.isValidElement<{ name?: unknown }>(icon) ? icon.props.name : null;
}

const opaqueLegacyLeads = section('legacy-leads', 'Leads', {
    project: { t: 'workspaceRef', serverId: 'home-a', workspaceRefId: 'ref-happier' },
});

describe('Move to section menu (lab clsections:menu)', () => {
    it('lists this Home’s sections under Sections, then the row’s project group, then New section… (lab fFolders-moveto)', () => {
        const items = buildSessionSectionMoveMenuItems({
            serverId: 'home-a',
            sections: [
                section('launch', 'Launch 0.3', { display: { status: 'available', value: { name: 'Launch 0.3', icon: 'rocket' } } }),
                section('reviews', 'Reviews'),
                { ...section('foreign', 'Elsewhere'), address: { serverId: 'home-b', sectionId: 'foreign' } },
                { ...section('locked', 'Hidden'), display: { status: 'locked', reason: 'account_key_unavailable' } },
            ],
            currentSectionIds: ['reviews'],
            projectTitle: 'website',
            iconColor: '#000',
            canCreate: true,
        });
        expect(items.map((item) => [item.title, item.category ?? '', item.checked ?? false, item.disabled ?? false])).toEqual([
            ['Launch 0.3', 'Sections', false, false],
            ['Reviews', 'Sections', true, false],
            ['Back to website', 'website', false, false],
            ['New section…', '', false, false],
        ]);
        expect(items.map((item) => readSessionSectionMoveMenuChoice(item.id))).toEqual([
            { kind: 'section', sectionId: 'launch' },
            { kind: 'section', sectionId: 'reviews' },
            { kind: 'project' },
            { kind: 'new' },
        ]);
    });

    it('dims Back to project when nothing chosen is in a section, and offers no New section without create', () => {
        const items = buildSessionSectionMoveMenuItems({
            serverId: 'home-a', sections: [section('launch', 'Launch 0.3')], currentSectionIds: [null, null],
            projectTitle: null, iconColor: '#000', canCreate: false,
        });
        expect(items.map((item) => [item.title, item.disabled ?? false])).toEqual([
            ['Launch 0.3', false],
            ['Back to project', true],
        ]);
    });

    it('offers the current Project branch and qualifies nested Section destinations', () => {
        const sections = [opaqueLegacyLeads, section('reviews', 'Reviews'), section('hotfixes', 'Hotfixes', { parentId: 'reviews' })];
        const move = { serverId: 'home-a', sections, currentSectionIds: [null], projectTitle: null, canCreate: false };
        expect(buildSessionSectionMoveMenuItems(move).slice(0, 2).map(item => [item.title, item.treeDepth ?? 0, iconName(item.icon)])).toEqual([
            ['Reviews', 0, 'list'], ['Hotfixes', 1, 'folder'],
        ]);
        // A Project's folder stands under its Project, one step in below Back to {project}, with the folder glyph.
        expect(buildSessionSectionMoveMenuItems({ ...move, projectTitle: 'happier',
            project: { projectKey: { serverId: 'home-a', projectKey: 'ref-happier' } },
        }).map(item => [item.title, item.category ?? '', item.treeDepth ?? 0, iconName(item.icon)])).toEqual([
            ['Reviews', 'Sections', 0, 'list'],
            ['Hotfixes', 'Sections', 1, 'folder'],
            ['Back to happier', 'happier', 0, 'folder'],
            ['Leads', 'happier', 1, 'folder'],
        ]);
    });

    it('reads no choice from another menu’s item ids', () => {
        expect(readSessionSectionMoveMenuChoice('session.rename')).toBeNull();
        expect(readSessionSectionMoveMenuChoice('session.section.move:section:')).toBeNull();
    });
});
