import type { ReactNode } from 'react';

import { Island } from '../../islands';
import { R11Layout } from '../components/R11Layout';
import { R11PageBootIsland } from '../components/R11PageBootIsland';
import { ZERO_TWO } from '../engines/alpha-shim.js';
import { TOOLS, toolFor, type ToolSlug } from './catalog';
import { ChecklistIsland } from './ChecklistIsland';
import { LlmsTxtIsland } from './LlmsTxtIsland';
import { SchemaGeneratorIsland } from './SchemaGeneratorIsland';
import { SerpPreviewIsland } from './SerpPreviewIsland';

/**
 * /tools and its four pages. Each page is prerendered in the R11 shell; only the tool itself is an island, so the
 * words around it ship as HTML and cost no JavaScript. Page styles live in public/r11/styles/tools.css, off the global
 * stylesheet like every other page's.
 */

const GITHUB_URL = 'https://github.com/happier-dev/happier';

type Note = { q: string; a: ReactNode };

function ToolsCta() {
  return (
    <section className="wrap tl-cta" aria-labelledby="tl-cta-h">
      <div className="tl-cta__sheet">
        <div className="tl-cta__words">
          <h2 id="tl-cta-h">
            Want an AI agent to audit and fix these directly in your repo?
          </h2>
          <p>
            Try Happier — a free, open-source app. Run Claude Code, Codex and other
            coding agents on your own machine, and follow the work from your
            phone, browser or desktop.
          </p>
        </div>
        <div className="tl-cta__acts">
          <button
            type="button"
            className="btn btn--solid"
            data-open-waitlist="tools-cta"
          >
            Join 0.3 Alpha
          </button>
          <a
            className="tl-quiet"
            href={GITHUB_URL}
            target="_blank"
            rel="noopener"
          >
            Source on GitHub →
          </a>
          <a
            className="tl-quiet"
            href={ZERO_TWO.href}
            target="_blank"
            rel="noopener"
          >
            <span>{ZERO_TWO.ask}</span> {ZERO_TWO.go} →
          </a>
        </div>
      </div>
    </section>
  );
}

function ToolsShell({ children }: { children: ReactNode }) {
  return (
    <R11Layout mood="daybreak">
      <link rel="stylesheet" href="/r11/styles/tools.css" />
      <div className="tl" id="main">
        {children}
        <ToolsCta />
      </div>
    </R11Layout>
  );
}

function ToolPage({
  slug,
  notes,
  children,
}: {
  slug: ToolSlug;
  notes: Note[];
  children: ReactNode;
}) {
  const tool = toolFor(slug);
  const others = TOOLS.filter((candidate) => candidate.slug !== slug);
  return (
    <ToolsShell>
      <header className="wrap tl-hero">
        <nav className="tl-crumb" aria-label="Breadcrumb">
          <a href="/tools">Free tools</a>
          <span aria-hidden="true">/</span>
        </nav>
        <h1>{tool.h1}</h1>
        <p className="tl-lede">{tool.lede}</p>
      </header>
      <section className="wrap tl-work" aria-label={tool.name}>
        {children}
      </section>
      <section className="wrap tl-notes" aria-labelledby="tl-notes-h">
        <h2 id="tl-notes-h">Good to know</h2>
        <dl>
          {notes.map((note) => (
            <div key={note.q}>
              <dt>{note.q}</dt>
              <dd>{note.a}</dd>
            </div>
          ))}
        </dl>
      </section>
      <nav className="wrap tl-more" aria-labelledby="tl-more-h">
        <h2 id="tl-more-h">More free tools</h2>
        <ul>
          {others.map((other) => (
            <li key={other.slug}>
              <a href={`/tools/${other.slug}`}>
                <strong>{other.name}</strong>
                <span>{other.short}</span>
              </a>
            </li>
          ))}
        </ul>
      </nav>
    </ToolsShell>
  );
}

export function ToolsIndexPage() {
  return (
    <ToolsShell>
      <header className="wrap tl-hero tl-hero--index">
        <h1>Free SEO and GEO tools for developers.</h1>
        <p className="tl-lede">
          Four small tools for getting a site ready for search engines and AI
          assistants. No sign-up. They run in your browser, and what you type
          stays there.
        </p>
      </header>
      <section className="wrap" aria-label="Tools">
        <ul className="tl-cards">
          {TOOLS.map((tool) => (
            <li key={tool.slug}>
              <a className="tl-card" href={`/tools/${tool.slug}`}>
                <canvas
                  data-dot-icon={tool.icon}
                  data-size={36}
                  aria-hidden="true"
                />
                <h2>
                  {tool.name}
                  <span className="tl-card__go" aria-hidden="true">
                    →
                  </span>
                </h2>
                <p>{tool.short}</p>
              </a>
            </li>
          ))}
        </ul>
      </section>
      <Island
        name="r11-page-boot"
        component={R11PageBootIsland}
        props={{ page: 'features' }}
      />
    </ToolsShell>
  );
}

export function LlmsTxtPage() {
  return (
    <ToolPage
      slug="llms-txt"
      notes={[
        {
          q: 'Where do the files go?',
          a: (
            <>
              At the root of your domain, as <code>/llms.txt</code> and{' '}
              <code>/robots.txt</code>. In most frameworks that is the{' '}
              <code>public/</code> or <code>static/</code> folder.
            </>
          ),
        },
        {
          q: 'Does blocking GPTBot hide my site from ChatGPT?',
          a: 'No. GPTBot collects training data; OAI-SearchBot is what ChatGPT search uses to find and link pages. You can block one and allow the other. Google-Extended works the same way and does not affect Google Search.',
        },
        {
          q: 'Is llms.txt a standard?',
          a: (
            <>
              It is a community proposal (
              <a
                href="https://llmstxt.org"
                target="_blank"
                rel="noopener noreferrer"
              >
                llmstxt.org
              </a>
              ), not an official standard, and support varies between
              assistants. It is cheap to publish and easy to keep current.
            </>
          ),
        },
        {
          q: 'Does robots.txt actually stop crawlers?',
          a: 'It is a request, not access control. The crawlers listed here say they follow it; anything private still needs authentication.',
        },
      ]}
    >
      <Island name="tool-llms-txt" component={LlmsTxtIsland} />
    </ToolPage>
  );
}

export function SerpPreviewPage() {
  return (
    <ToolPage
      slug="serp-preview"
      notes={[
        {
          q: 'Why pixels and not characters?',
          a: 'Google cuts titles by rendered width, around 600 px on desktop, so a W uses more of the budget than an i. The counts here measure your text in your browser’s Arial, which is close but not exact.',
        },
        {
          q: 'Will Google show my description?',
          a: 'Often, not always. Google rewrites the snippet when another passage on the page matches the search better.',
        },
        {
          q: 'What size should the share image be?',
          a: '1200 × 630 px (1.91:1) works for Open Graph, X, LinkedIn and Discord. Keep text away from the edges; some apps crop it.',
        },
      ]}
    >
      <Island name="tool-serp-preview" component={SerpPreviewIsland} />
    </ToolPage>
  );
}

export function SchemaGeneratorPage() {
  return (
    <ToolPage
      slug="schema-generator"
      notes={[
        {
          q: 'Where does the script go?',
          a: (
            <>
              Anywhere in the page’s HTML, usually the <code>&lt;head&gt;</code>
              . A page can carry several JSON-LD blocks.
            </>
          ),
        },
        {
          q: 'Will it get me a rich result?',
          a: 'Valid markup makes a page eligible; Google still decides what to show. Run the Rich Results Test before you ship.',
        },
        {
          q: 'Should the markup match the page?',
          a: 'Yes. Describe only what a visitor can see on the page. Markup that claims more can lose the page its rich results.',
        },
      ]}
    >
      <Island name="tool-schema-generator" component={SchemaGeneratorIsland} />
    </ToolPage>
  );
}

export function SeoGeoChecklistPage() {
  return (
    <ToolPage
      slug="seo-geo-checklist"
      notes={[
        {
          q: 'What is GEO?',
          a: 'Generative engine optimization: making pages easy for AI assistants to find, read and quote. Most of it is good SEO done carefully: crawlable HTML, clear answers and accurate structured data.',
        },
        {
          q: 'Where is my progress saved?',
          a: 'In this browser’s local storage, on this device only. It is not sent anywhere.',
        },
        {
          q: 'What does the prompt do?',
          a: 'It lists the items you have not ticked and asks a coding agent to check your repository, fix what it can and tell you what needs a person. Paste it into a Happier session on your project, or into any coding agent.',
        },
      ]}
    >
      <Island name="tool-seo-geo-checklist" component={ChecklistIsland} />
    </ToolPage>
  );
}
