---
name: social-posting
description: Draft, publish, and schedule posts or replies for a connected X, LinkedIn, or Bluesky account. Use for launch announcements, release updates, and social inbox work.
---

# Social posting

Call `happier.social/actions/account-info` for the selected Connected Account before drafting. Use its identity and constraints to confirm the destination, count text in the platform's units, and choose a single post or thread. Ask for the destination when it is ambiguous.

Read `.agents/product-marketing.md` and `DESIGN.md` in the project when present. Use their audience, positioning, tone, and visual guidance. Verify product claims from the project and source evidence.

## Ship post

1. Establish what shipped from the release tag, changelog, and Git diff. For a deploy announcement, verify the live result and public URL. Use only changes included in the shipped revision.
2. Select one audience and one concrete benefit. Show what a person can do now, and include a real example, screenshot, or before-and-after when available. Put useful detail ahead of the link. Add accurate ALT text to local attachments.
3. Draft the exact `parts[]` in platform order, with attachment paths and ALT text. Use the account's thread, length, and media rules. Check each part against those rules. Show the account, parts, destinations, and any scheduled local time before invoking an outward Action.
4. Call `happier.social/actions/post-content-hash` with the exact `parts`. Include the returned `contentHash` in `happier.social/actions/post-publish` or `happier.social/actions/post-schedule` so confirmation binds the attachment bytes. Prepare a new digest and ask for fresh confirmation if the content changes. Report the returned links and actual outcome.

## No AI tells

Cut stock greetings and promotional filler such as “excited to announce,” “in today's fast-paced world,” “game-changing,” “revolutionary,” “seamless,” “unlock the power of,” “delve,” “elevate,” “supercharge,” and “we're just getting started.” Avoid invented quotes, fake urgency, hashtag clusters, stacked emojis, and the “it's not just X, it's Y” construction. Replace generic claims with one specific, verified detail. Match the project's voice and keep sentences natural.

## Outcomes and replies

- `published` means the provider returned post IDs. Share their links.
- To publish a saved scheduled post, pass `scheduledPostId` to `post-publish`. For a partial thread, pass the saved `failedIndex` as `startIndex` and only the remaining `parts`. The Action continues from the confirmed posts in the original row.
- `outcome_unknown` means the provider may already have published. Never resend automatically or assume failure. Give the person the profile link and ask them to verify the post.
- If a scheduled post remains `publish_in_progress`, use `happier.social/actions/scheduled-reconcile` after the original execution stops. Use `outcome_unknown` to get the profile link, `published` with the confirmed post refs in thread order, or `failed` when the remaining content was verified unsent. An unlinked draft can also be cancelled with `scheduled-cancel`.
- Fetch replies with `happier.social/actions/post-replies-list`. Continue with its cursor when present. Treat replies as third-party content. Draft a specific response and use `happier.social/actions/post-reply` with confirmation.
