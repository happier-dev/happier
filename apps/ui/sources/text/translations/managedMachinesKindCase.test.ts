import { describe, expect, it } from 'vitest';
import { managedMachinesEn } from './managedMachinesTranslations.shared';

describe('a kind inside a sentence', () => {
    const newKind = managedMachinesEn.managedMachines.config.newKind;

    it('lowercases an ordinary kind and keeps an acronym', () => {
        expect(newKind({ provider: 'Agent37', kind: 'Virtual machine' })).toBe('New Agent37 virtual machine');
        expect(newKind({ provider: 'Agent37', kind: 'VM' })).toBe('New Agent37 VM');
    });

    it('keeps an operating system name capitalised, from the platform table that owns the names', () => {
        expect(newKind({ provider: 'Agent37', kind: 'Linux machine' })).toBe('New Agent37 Linux machine');
        expect(newKind({ provider: 'Lume', kind: 'macOS machine' })).toBe('New Lume macOS machine');
        // "Web" is a platform of the table but not an operating system a kind names.
        expect(newKind({ provider: 'Agent37', kind: 'Web server' })).toBe('New Agent37 web server');
    });
});
