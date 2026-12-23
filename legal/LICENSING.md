# Licensing

Happier's source is public. Most of it is open source under the MIT License.
The server, the hosted voice bridge and a few bundled feature packs are
source-available under the Functional Source License.

## How it works

The root [`LICENCE`](../LICENCE) is the MIT License. It covers everything in
this repository unless a folder has its own `LICENSE` file. A folder with its
own `LICENSE` file is licensed under that file instead. Third-party material
keeps its original licence.

| Path | Licence | What it is |
| --- | --- | --- |
| everything not listed below | MIT | Apps (iOS, Android, web, desktop), CLI, daemon, protocol, SDKs, plugins, website, docs |
| [`apps/server`](../apps/server/LICENSE) | FSL-1.1-MIT | The Happier server |
| [`packages/relay-server`](../packages/relay-server/LICENSE) | FSL-1.1-MIT | The server runner and its packaged server |
| [`packages/voice-realtime-bridge`](../packages/voice-realtime-bridge/LICENSE) | FSL-1.1-MIT | The hosted voice bridge (added 18 December 2026) |
| [`deploy/voice-realtime-bridge`](../deploy/voice-realtime-bridge/LICENSE) | FSL-1.1-MIT | Its deployment files (added 18 December 2026) |
| [`packages/voice-visual`](../packages/voice-visual/LICENSE) | FSL-1.1-MIT | The optional voice visual assistance feature package |
| [`packages/plugins/triage`](../packages/plugins/triage/LICENSE) | FSL-1.1-MIT | Triage feature pack (added 18 December 2026) |
| [`packages/plugins/seo`](../packages/plugins/seo/LICENSE) | FSL-1.1-MIT | Search and growth feature pack (added 18 December 2026) |
| [`packages/plugins/seo-dataforseo`](../packages/plugins/seo-dataforseo/LICENSE) | FSL-1.1-MIT | DataForSEO add-on for the growth pack (added 18 December 2026) |
| [`packages/plugins/social`](../packages/plugins/social/LICENSE) | FSL-1.1-MIT | Social feature pack (added 18 December 2026) |
| [`packages/plugins/analytics-views`](../packages/plugins/analytics-views/LICENSE) | FSL-1.1-MIT | Analytics views feature pack (added 18 December 2026) |

## Feature packs

The feature packs listed above are plugins. The apps, CLI and daemon are MIT
and are meant to build and run without them. Official Happier builds include
them, and they are free to use, like everything else.

## What the Functional Source License means

[FSL-1.1-MIT](https://fsl.software) lets you read, run, change and share the
FSL parts for any purpose except a Competing Use: offering them to others as a
commercial product or service that substitutes for Happier. Two years after a
version is published, that version becomes MIT.

Self-hosting stays free for any person, team or company, with no limits. See
[`COMMERCIAL.md`](../COMMERCIAL.md) for plain examples.

The FSL is not an open source licence as the Open Source Initiative defines
the term. We call the server "source-available" or "Fair Source".

## When this started

The server folders are under the FSL from the commit that added this file
(17 December 2026), and the voice bridge folders from 18 December 2026.
Everything published before those commits was published
under the MIT License and stays available under it.

## Contributions

A contribution is licensed under the licence of the folder it changes: MIT
everywhere, FSL-1.1-MIT in the folders listed above. See
[`CONTRIBUTING.md`](../CONTRIBUTING.md).

## Names and logos

The licences cover code, not the Happier name or logo. See
[`TRADEMARK.md`](../TRADEMARK.md).
