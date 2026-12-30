import { describe, expect, it } from 'vitest';

import {
    resolveToolViewDetailLevelDefaultForChromeMode,
    resolveToolViewExpandedDetailLevelDefaultForChromeMode,
} from './resolveToolViewDetailDefaultsForChromeMode';

describe('resolveToolViewDetailDefaultsForChromeMode', () => {
    it('maps detail level default=default based on chrome mode', () => {
        expect(resolveToolViewDetailLevelDefaultForChromeMode({ chromeMode: 'cards', setting: 'default' })).toBe('summary');
        expect(resolveToolViewDetailLevelDefaultForChromeMode({ chromeMode: 'activity_feed', setting: 'default' })).toBe('compact');
    });

    it('passes through explicit detail level defaults', () => {
        expect(resolveToolViewDetailLevelDefaultForChromeMode({ chromeMode: 'cards', setting: 'full' })).toBe('full');
        expect(resolveToolViewDetailLevelDefaultForChromeMode({ chromeMode: 'activity_feed', setting: 'summary' })).toBe('summary');
    });

    it('maps expanded detail default=default based on chrome mode', () => {
        expect(resolveToolViewExpandedDetailLevelDefaultForChromeMode({ chromeMode: 'cards', setting: 'default' })).toBe('full');
        expect(resolveToolViewExpandedDetailLevelDefaultForChromeMode({ chromeMode: 'activity_feed', setting: 'default' })).toBe('summary');
    });

    it('passes through explicit expanded detail defaults', () => {
        expect(resolveToolViewExpandedDetailLevelDefaultForChromeMode({ chromeMode: 'cards', setting: 'summary' })).toBe('summary');
        expect(resolveToolViewExpandedDetailLevelDefaultForChromeMode({ chromeMode: 'activity_feed', setting: 'full' })).toBe('full');
    });

    it('shows files the agent hands over without a press in every chrome, also when tool calls read as titles (Compact density)', () => {
        for (const chromeMode of ['cards', 'activity_feed'] as const) {
            expect(resolveToolViewDetailLevelDefaultForChromeMode({ chromeMode, setting: 'default', toolName: 'SendUserFile' })).toBe('summary');
            expect(resolveToolViewDetailLevelDefaultForChromeMode({ chromeMode, setting: 'title', toolName: 'SendUserFile' })).toBe('summary');
            expect(resolveToolViewDetailLevelDefaultForChromeMode({ chromeMode, setting: 'title', toolName: 'Read' })).toBe('title');
        }
    });

    it('shows a plan without a press in every chrome, also in Compact density', () => {
        for (const chromeMode of ['cards', 'activity_feed'] as const) {
            for (const setting of ['default', 'title'] as const) {
                expect(resolveToolViewDetailLevelDefaultForChromeMode({ chromeMode, setting, toolName: 'ExitPlanMode' })).toBe('summary');
            }
        }
    });

    it('shows a question and its answer without a press in every chrome, also in Compact density', () => {
        for (const chromeMode of ['cards', 'activity_feed'] as const) {
            expect(resolveToolViewDetailLevelDefaultForChromeMode({ chromeMode, setting: 'default', toolName: 'AskUserQuestion' })).toBe('summary');
            expect(resolveToolViewDetailLevelDefaultForChromeMode({ chromeMode, setting: 'title', toolName: 'AskUserQuestion' })).toBe('summary');
        }
    });
});
