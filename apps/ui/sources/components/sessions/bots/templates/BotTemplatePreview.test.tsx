import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BotTemplateReleaseV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { UserMessageBubble } from '@/components/sessions/transcript/UserMessageBubble';
import { BotTemplateFace } from './BotTemplateFace';
import { BotTemplatePreview } from './BotTemplatePreview';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(standardCleanup);

const release: BotTemplateReleaseV1 = {
    v: 1, version: '1.0.0', releasedAtMs: 1, changelog: 'Initial',
    content: {
        v: 1, identity: { name: 'Example', description: '' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Example', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Example', instructions: roleInstructionsFromTextV1('Full instructions\nLast instruction'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [{ key: 'review', title: 'Review', bundleSchemaId: 'skills.skill_md_v1', entries: [
            { path: 'SKILL.md', contentKind: 'utf8', contentBase64: encodeBase64(new TextEncoder().encode('---\nname: review\ndescription: Review pull requests for risk\n---\nComplete skill instructions')) },
            { path: 'run.sh', contentKind: 'utf8', contentBase64: encodeBase64(new TextEncoder().encode('echo full-script')), unixMode: 0o755 },
            { path: 'reference.bin', contentKind: 'binary', contentBase64: 'AP+A' },
        ] }] },
        memoryRules: [{ key: 'memory', text: 'Remember reusable rules', topic: 'Review' }],

        needs: { software: [], connectedAccounts: [], mcpServers: [{ key: 'mcp', name: 'Review server', requirement: 'optional', purpose: 'Review changes', skipConsequence: 'Remote review unavailable',
            definition: { name: 'Review server', transport: 'stdio', env: { API_TOKEN: { kind: 'input', key: 'token' } },
                stdio: { command: { kind: 'literal', value: '/opt/review' }, args: [{ kind: 'literal', value: '--unsafe-mode=false' }] },
                inputs: [{ key: 'token', label: 'Review API token', purpose: 'Authenticate review service', secret: true, required: true }] } },
            { key: 'remote', name: 'Remote service', requirement: 'required', purpose: 'Read references', skipConsequence: 'Cannot read references',
                definition: { name: 'Remote service', transport: 'http', env: {},
                    remote: { url: { baseUrl: { kind: 'literal', value: 'https://review.example/mcp' }, query: [] }, headers: {} }, inputs: [] } },
        ] },
    },
};

/** The documents a person has open to read, in the page's order. */
function openDocuments(screen: Awaited<ReturnType<typeof renderScreen>>): string[] {
    return [...new Set(screen.findAll((node) => typeof node.props.markdown === 'string').map((node) => String(node.props.markdown).trim()))];
}

describe('BotTemplatePreview', () => {
    it('opens complete instructions on demand while keeping memory, carried files and MCP literals reviewable before creation (lab R2 / SF1)', async () => {
        const screen = await renderScreen(<BotTemplatePreview content={release.content} />);
        // A closed row shows only a small picture of its first page; the words to read come with opening it.
        expect(openDocuments(screen)).toEqual([]);
        await screen.pressByTestIdAsync('bot-template-instructions-disclosure');
        await screen.pressByTestIdAsync('bot-template-skill:review');
        await screen.pressByTestIdAsync('bot-template:file:review:run.sh');
        // What happens without a need is one press away, beside the section's title.
        expect(screen.getTextContent()).not.toContain('Remote review unavailable');
        await screen.pressByTestIdAsync('bot-template-needs-without');
        const text = screen.getTextContent();
        for (const value of ['Last instruction', 'Remember reusable rules', 'Complete skill instructions', 'echo full-script', '755', '/opt/review', '--unsafe-mode=false', 'Review API token', 'Remote review unavailable', 'https://review.example/mcp']) {
            expect(text).toContain(value);
        }
        expect(openDocuments(screen)).toEqual(['Full instructions\nLast instruction', 'Complete skill instructions']);
        await screen.pressByTestIdAsync('bot-template-instructions-disclosure');
        expect(openDocuments(screen)).toEqual(['Complete skill instructions']);
    });

    it('opens the template instructions without a Fragment prop warning', async () => {
        const errors = vi.spyOn(console, 'error');
        try {
            const screen = await renderScreen(<BotTemplatePreview content={release.content} />);
            await screen.pressByTestIdAsync('bot-template-instructions-disclosure');
            expect(screen.getTextContent()).toContain('Last instruction');
            expect(errors.mock.calls.flat().filter(value => typeof value === 'string' && value.includes('showDivider'))).toEqual([]);
        } finally {
            errors.mockRestore();
        }
    });

    it('says when a suggested Automation runs, and opens to the words it is given', async () => {
        const content: BotTemplateReleaseV1['content'] = { ...release.content, pausedWorkflows: [{ kind: 'inline', key: 'readiness', title: 'Release readiness',
            definition: { version: 1, defaults: { conversation: { kind: 'origin_session' } }, inputs: [], blocks: [{ kind: 'step', id: 'read', name: 'Read',
                document: { text: 'Say what still blocks the release.', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
                finalOutput: { kind: 'result', producer: { blockId: 'read', scope: { kind: 'current' } }, path: [] } },
            trigger: { kind: 'schedule', schedule: { kind: 'cron', scheduleExpr: '0 16 * * 5', everyMs: null, timezone: null } } }] };
        const screen = await renderScreen(<BotTemplatePreview content={content} />);
        expect(screen.getTextContent()).toContain('Friday');
        expect(screen.findByTestId('bot-template-automation:readiness:state')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('Say what still blocks the release.');
        await screen.pressByTestIdAsync('bot-template-automation:readiness');
        expect(screen.getTextContent()).toContain('Say what still blocks the release.');
    });

    it('leaves needs to the setup controls while keeping carried content openable', async () => {
        const screen = await renderScreen(<BotTemplatePreview content={release.content} showNeeds={false} />);
        expect(screen.findByTestId('bot-template-need:mcpServers:mcp')).toBeNull();
        expect(openDocuments(screen)).toEqual([]);
        await screen.pressByTestIdAsync('bot-template-skill:review');
        expect(openDocuments(screen)).toEqual(['Complete skill instructions']);
    });

    it('reads instructions and skills as documents, never as raw Markdown or front matter (F4)', async () => {
        const content = { ...release.content, startsAs: { ...release.content.startsAs, role: { ...release.content.startsAs.role,
                instructions: roleInstructionsFromTextV1('# Coffee Companion\n\nBe **curious**.') } } };
        const screen = await renderScreen(<BotTemplatePreview content={content} />);
        // A skill is one readable row: its title and what it is for, from its own front matter.
        expect(screen.getTextContent()).toContain('Review pull requests for risk');
        await screen.pressByTestIdAsync('bot-template-instructions-disclosure');
        await screen.pressByTestIdAsync('bot-template-skill:review');
        const text = screen.getTextContent();
        // Instructions render through the shared Markdown renderer rather than as plain text.
        expect(screen.findByTestId('bot-template-instructions-document')).not.toBeNull();
        expect(text).toContain('Coffee Companion');
        expect(text).toContain('Complete skill instructions');
        expect(text).not.toContain('name: review');
        // SKILL.md is the skill itself, not a carried file box beside it.
        expect(screen.findByTestId('bot-template:file:review:SKILL.md')).toBeNull();
    });

    it('keeps "Try it with" and "What it needs" in place when the template has neither (F4)', async () => {
        const empty = { ...release.content, firstTask: undefined, needs: { software: [], connectedAccounts: [], mcpServers: [] } };
        const screen = await renderScreen(<BotTemplatePreview content={empty} />);
        expect(screen.findByTestId('bot-template-first-task-empty')).not.toBeNull();
        expect(screen.findByTestId('bot-template-needs-empty')).not.toBeNull();
    });

    it('opens a carried binary companion and offers download before creating a saved skill', async () => {
        const download = vi.fn();
        const screen = await renderScreen(<BotTemplatePreview content={release.content} onDownloadFile={download} />);
        await screen.pressByTestIdAsync('bot-template-skill:review');
        expect(screen.getTextContent()).toContain('reference.bin');
        await screen.pressByTestIdAsync('bot-template:file:review:reference.bin');
        await screen.pressByTestIdAsync('bot-template:file:review:reference.bin:download');
        expect(download).toHaveBeenCalledWith('review', 'reference.bin');
    });

    it('shows the worked example as the conversation it stands for: the request in a prompt bubble, the reply beside the Bot\'s face (lab G2)', async () => {
        const content = { ...release.content, workedExample: { request: 'Review #2481 Retry reconnect with backoff', reply: '#2481 is close. I drafted the comment.' } };
        const screen = await renderScreen(<BotTemplatePreview content={content} />);
        const bubble = screen.findAll((node) => node.type === UserMessageBubble);
        expect(bubble.map((node) => node.props.testID)).toEqual(['bot-template-example-request']);
        expect(bubble[0]!.findAll((node) => node.props.children === content.workedExample.request)).not.toHaveLength(0);
        const reply = screen.findByTestId('bot-template-example-reply');
        expect(reply).not.toBeNull();
        expect(reply!.findAll((node) => node.type === BotTemplateFace)).toHaveLength(1);
        expect(reply!.findAll((node) => node.props.children === content.workedExample.reply)).not.toHaveLength(0);
    });
});
