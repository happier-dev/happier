import { expect, it } from 'vitest';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { importDesignHtml } from './designMarkup.js';
import { projectDesignPromptText } from './projectDesignPrompt.js';

it('projects block metadata and brand asset addresses without serializing layer content', () => {
    const system = {
        v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: 'Use warm neutrals.', tokenModes: [],
        provenance: [], specimens: [], assets: ['logo'], assetRoles: { logo: { role: 'logo-dark', label: 'Ink logo' } },
        blocks: [{ id: 'masthead', title: 'Masthead', category: 'Navigation', description: 'Primary header.', revision: 1,
            layerTree: importDesignHtml('<header>Internal layer text</header>') }],
    };
    const prompt = projectDesignPromptText(JSON.stringify(system));
    for (const value of ['Use warm neutrals.', 'masthead', 'Masthead', 'Navigation', 'Primary header.', 'logo-dark', 'Ink logo']) {
        expect(prompt).toContain(value);
    }
    expect(prompt).not.toContain('Internal layer text');
});
