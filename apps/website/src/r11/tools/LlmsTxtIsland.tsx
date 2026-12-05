import { useMemo, useState } from 'react';

import {
  CodeOutput,
  CopyButton,
  DownloadButton,
  Segmented,
  TextArea,
  TextInput,
} from './controls';
import {
  AI_BOTS,
  buildLlmsTxt,
  buildRobotsTxt,
  parseLinkLines,
  type BotPolicy,
  type BotToken,
} from './llmsTxt';

type Bots = Record<BotToken, BotPolicy>;

const ALLOW_ALL: Bots = {
  GPTBot: 'allow',
  'OAI-SearchBot': 'allow',
  ClaudeBot: 'allow',
  PerplexityBot: 'allow',
  'Google-Extended': 'allow',
};
/** Stay citable in AI search and answers, opt out of model training. */
const ANSWERS_ONLY: Bots = {
  GPTBot: 'block',
  'OAI-SearchBot': 'allow',
  ClaudeBot: 'block',
  PerplexityBot: 'allow',
  'Google-Extended': 'block',
};
const BLOCK_ALL: Bots = {
  GPTBot: 'block',
  'OAI-SearchBot': 'block',
  ClaudeBot: 'block',
  PerplexityBot: 'block',
  'Google-Extended': 'block',
};

const PRESETS = [
  { label: 'Allow all', bots: ALLOW_ALL },
  { label: 'Answers, no training', bots: ANSWERS_ONLY },
  { label: 'Block all', bots: BLOCK_ALL },
] as const;

const POLICY_OPTIONS = [
  { value: 'allow', label: 'Allow' },
  { value: 'block', label: 'Block' },
] as const;

const EXAMPLE = {
  name: 'Acme',
  summary:
    'Acme is an open-source build tool that makes monorepo builds fast and cacheable.',
  details:
    'Start with the quickstart. The CLI reference lists every command and flag.',
  sectionTitle: 'Docs',
  links:
    'Quickstart | https://acme.dev/docs/quickstart | Install Acme and run a first build\nCLI reference | https://acme.dev/docs/cli\nConfiguration | https://acme.dev/docs/config | Every acme.json option',
  optional:
    'Changelog | https://acme.dev/changelog\nBlog | https://acme.dev/blog',
  privatePaths: '/admin\n/api/',
  sitemapUrl: 'https://acme.dev/sitemap.xml',
};

const BLANK = {
  name: '',
  summary: '',
  details: '',
  sectionTitle: 'Docs',
  links: '',
  optional: '',
  privatePaths: '',
  sitemapUrl: '',
};

export function LlmsTxtIsland() {
  const [form, setForm] = useState(EXAMPLE);
  const [bots, setBots] = useState<Bots>(ALLOW_ALL);
  const [file, setFile] = useState<'llms' | 'robots'>('llms');
  const set = (key: keyof typeof EXAMPLE) => (value: string) =>
    setForm((current) => ({ ...current, [key]: value }));

  const llms = useMemo(
    () =>
      buildLlmsTxt({
        name: form.name,
        summary: form.summary,
        details: form.details,
        sections: [
          {
            title: form.sectionTitle.trim() || 'Docs',
            links: parseLinkLines(form.links),
          },
          { title: 'Optional', links: parseLinkLines(form.optional) },
        ],
      }),
    [form],
  );
  const robots = useMemo(
    () =>
      buildRobotsTxt({
        bots,
        privatePaths: form.privatePaths.split('\n'),
        sitemapUrl: form.sitemapUrl,
      }),
    [bots, form.privatePaths, form.sitemapUrl],
  );
  const text = file === 'llms' ? llms : robots;
  const filename = file === 'llms' ? 'llms.txt' : 'robots.txt';

  return (
    <div className="tl-split">
      <div className="tl-form">
        <div className="tl-group">
          <div className="tl-group__head">
            <h2>llms.txt</h2>
            <button
              type="button"
              className="tl-link"
              onClick={() => setForm(form === BLANK ? EXAMPLE : BLANK)}
            >
              {form === BLANK ? 'Show the example' : 'Start blank'}
            </button>
          </div>
          <TextInput
            label="Site or project name"
            value={form.name}
            onChange={set('name')}
            placeholder="Acme"
          />
          <TextArea
            label="One-sentence summary"
            value={form.summary}
            onChange={set('summary')}
            rows={2}
            placeholder="What it is and who it is for, in one sentence."
          />
          <TextArea
            label="Details (optional)"
            value={form.details}
            onChange={set('details')}
            rows={2}
            placeholder="Anything an assistant should know before reading the links."
          />
          <TextInput
            label="Section title"
            value={form.sectionTitle}
            onChange={set('sectionTitle')}
            placeholder="Docs"
          />
          <TextArea
            label="Key pages"
            value={form.links}
            onChange={set('links')}
            rows={4}
            mono
            placeholder="Title | https://example.com/page | optional note"
            hint={
              <>
                One per line: <code>Title | URL | note</code>. The note is
                optional.
              </>
            }
          />
          <TextArea
            label="Optional pages"
            value={form.optional}
            onChange={set('optional')}
            rows={2}
            mono
            placeholder="Title | https://example.com/blog"
            hint="Listed under “Optional”: pages an assistant can skip when it is short on context."
          />
        </div>

        <div className="tl-group">
          <div className="tl-group__head">
            <h2>AI crawlers in robots.txt</h2>
          </div>
          <div className="tl-presets" role="group" aria-label="Presets">
            {PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className="tl-chip"
                aria-pressed={AI_BOTS.every(
                  ({ token }) => bots[token] === preset.bots[token],
                )}
                onClick={() => setBots(preset.bots)}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <ul className="tl-bots">
            {AI_BOTS.map((bot) => (
              <li key={bot.token} className="tl-bot">
                <div className="tl-bot__words">
                  <span className="tl-bot__name mono">{bot.token}</span>
                  <span className="tl-bot__owner">{bot.owner}</span>
                  <p>{bot.purpose}</p>
                </div>
                <Segmented
                  label={`${bot.token} access`}
                  hideLabel
                  options={POLICY_OPTIONS}
                  value={bots[bot.token]}
                  onChange={(policy) =>
                    setBots((current) => ({ ...current, [bot.token]: policy }))
                  }
                />
              </li>
            ))}
          </ul>
          <TextArea
            label="Private paths (every crawler)"
            value={form.privatePaths}
            onChange={set('privatePaths')}
            rows={2}
            mono
            placeholder={'/admin\n/api/'}
            hint="One path per line. robots.txt is a request, not access control."
          />
          <TextInput
            label="Sitemap URL"
            type="url"
            value={form.sitemapUrl}
            onChange={set('sitemapUrl')}
            placeholder="https://example.com/sitemap.xml"
          />
        </div>
      </div>

      <div className="tl-side">
        <CodeOutput
          label={filename}
          text={text}
          tabs={
            <Segmented
              label="File"
              hideLabel
              options={[
                { value: 'llms', label: 'llms.txt' },
                { value: 'robots', label: 'robots.txt' },
              ]}
              value={file}
              onChange={setFile}
            />
          }
          actions={
            <>
              <CopyButton text={text} />
              <DownloadButton text={text} filename={filename} />
            </>
          }
        />
        <p className="tl-side__note">
          Serve both from the root of your domain: <code>/{filename}</code>.
        </p>
      </div>
    </div>
  );
}
