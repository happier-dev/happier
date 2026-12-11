import { describe, expect, it } from 'vitest';
import { projectFilesOption, projectFilesOptionId, projectFilesValueForOption } from './projectFilesOptions';

describe('Project files transfer choices', () => {
    it('keeps No folder out of the preset transfer menu and permits choosing Copy once', () => {
        const none = { kind: 'none' } as const;
        expect(projectFilesOptionId(none)).toBe('copy_once');
        expect(projectFilesOption(none).id).toBe('copy_once');
        expect(projectFilesValueForOption('copy_once', none)).toEqual({ kind: 'copy_once' });
    });
});
