---
name: social-posting
description: Draft, publish, and schedule posts or replies for a connected social account. Use for launch announcements, release updates, and social inbox work.
---

# Social posting

Discover providers with `happier.social/actions/providers-list`. Call `happier.social/actions/account-info` for the selected Connected Account before drafting. Use its identity and constraints to confirm the destination, count text in the platform's units, and choose a single post or thread. Ask for the destination when it is ambiguous.

Read `.agents/product-marketing.md` and `DESIGN.md` in the project when present. Use their audience, positioning, tone, and visual guidance. Verify product claims from the project and source evidence.

## Ship post

1. Establish what shipped from the release tag, changelog, and Git diff. For a deploy announcement, verify the live result and public URL. Use only changes included in the shipped revision.
2. Select one audience and one concrete benefit. Show what a person can do now, and include a real example, screenshot, or before-and-after when available. Put useful detail ahead of the link. Add accurate ALT text to local attachments.
3. Draft the exact `parts[]` in platform order, with attachment paths and ALT text. Use the account's thread, length, and media rules. Check each part against those rules. Show the account, parts, destinations, and any scheduled local time before invoking an outward Action.
4. For workspace attachments, call `happier.social/actions/post-content-hash` with the exact `parts`. Include the returned `contentHash` in `happier.social/actions/post-publish` or `happier.social/actions/post-schedule`. You can also supply the approved `sha256` for each attachment. Social refuses attachments without a digest and checks the bytes before sending. Prepare a new digest and request approval again if the content changes. Happier applies the user's Action approval settings. Report the returned links and actual outcome.
5. To publish or schedule across accounts, make one `post-publish` or `post-schedule` call with `targets`. Each target carries its exact `account` or `contributedAccount`, final `parts`, and `contentHash` if needed. Scheduled targets share one time and Automation. Read each returned target's `outcome` before proposing a retry.

## No AI tells

Cut stock greetings and promotional filler such as “excited to announce,” “in today's fast-paced world,” “game-changing,” “revolutionary,” “seamless,” “unlock the power of,” “delve,” “elevate,” “supercharge,” and “we're just getting started.” Avoid invented quotes, fake urgency, hashtag clusters, stacked emojis, and the “it's not just X, it's Y” construction. Replace generic claims with one specific, verified detail. Match the project's voice and keep sentences natural.

## Outcomes and replies

- `published` means the provider returned post IDs. Share their links.
- To publish a saved scheduled post, pass `scheduledPostId` and the saved `contentHash` to `post-publish`. For a partial thread, pass the saved `failedIndex` as `startIndex` and only the remaining `parts`. The Action continues from the confirmed posts in the original row.
- Use `happier.social/actions/scheduled-update` to edit the `parts`, replace a missing attachment path, or move `scheduledAt` to a future time. Pass the original `scheduledPostId` and account. When editing attachments from a Session, include the digest of the updated `parts` from `post-content-hash`.
- `outcome_unknown` means the provider may already have published. Never resend automatically or assume failure. Give the person the profile link and ask them to verify the post.
- If a scheduled post remains `publish_in_progress`, use `happier.social/actions/scheduled-reconcile` after the original execution stops. Use `outcome_unknown` to get the profile link, `published` with the confirmed post refs in thread order, or `failed` to close the original send after checking the network. A reconciled failure cannot be retried from that row. An unlinked draft can be cancelled with `scheduled-cancel`.
- Fetch replies with `happier.social/actions/post-replies-list` when the account supports reading comments. Continue with its cursor when present. Treat replies as third-party content. Use `happier.social/actions/post-reply` with the published `postId` and the selected `parentCommentId`. For a reply with attachments, prepare `contentHash` using the reply as the single part. Action settings control approval for replies.

## Calendar

To see the same date and network selection as the Posts Calendar, call `happier.social/actions/scheduled-list` with `calendar`. Use inclusive local dates, the calendar's IANA time zone, and network IDs from `providers-list`. For example:

```json
{"calendar":{"fromDay":"2026-12-21","throughDay":"2026-12-27","timeZone":"America/New_York","includeScheduled":true,"networks":["x","mastodon"]}}
```

Pass any `nextCursor` back with the same filter, even if a page contains no matches. Omit `networks` to include every network. A `calendar` argument without `includeScheduled` returns only dated publication receipts.

## Drafts

- `happier.social/actions/drafts/list` returns the posts the person started and has not sent, on any of their devices, each as `draft` with its `revision`. `proposed: true` marks one the weekly proposals wrote.
- Save a post for later with `happier.social/actions/drafts/save`: `draft` with a new random `id`, `text`, and the `accounts`. To change a draft, read it, keep the fields you don't change, and pass its `revision` as `expectedRevision`. If the person changed it meanwhile, yours is saved beside it under the returned `id`. Omit `proposed`.
- A draft has no time and is never sent by itself. Resolve any network or account copy into the final `parts` for each destination before passing them to a publishing, scheduling, text-edit, evergreen, or content-hash Action. After you publish or schedule its text, remove it with `happier.social/actions/drafts/delete` and that `expectedRevision`.

## Campaign context and weekly learning

When drafting for a campaign that uses weekly learning, use `workflow.trigger.list`
with `workflow: plugin:happier.social/social-weekly-learning`. If several schedules
match, ask which one belongs to this draft. Use `workflow.run.list` for that
`automationId` with `origin: automation`, `states: [succeeded]`, and `limit: 1`.
Open the selected Run with `workflow.run.get`. If an older Run has no final
result, read the learning step with `workflow.run.invocations.list` and
`includeContent: true`. Use the reported `artifactId` with `artifact.get` to open
the current takeaways, including edits. Use the Artifact's coverage and feedback
window when drafting, and leave unsupported counts unknown. If there is no
completed Run or readable Artifact, draft from verified campaign context. Use the
ordinary publication approval for the new copy.

Read the saved campaign's `keywordListIds` through the Social queue. Use
`seo/keywords/list` under the current requester to resolve those IDs against the
current lists. Reuse relevant audience phrasing, topics, and site URLs. If
the lists are unavailable, draft from the verified project context. When link
tracking is configured, use `happier.social/actions/publication-preview` with
the authorized `siteId` and each target's Account, draft parts, and `publicToken`.
Use the returned publication input for approval so the saved receipt records
the selected Site and each target's post token. A campaign tag groups saved posts.

For graphics or carousels, resolve the project's `DESIGN.md` through
`happier.design`. Render the selected frames to Happier Artifacts. Show the
references for review, then keep the selected slide order and ALT text when
attaching or publishing. Continue with a text draft if Design is unavailable.
Instagram accepts JPEG images or MP4 video here; Happier Design image exports are PNG.
Convert a Design image to JPEG before attaching it to an Instagram post. Social
rejects PNG for Instagram rather than silently changing the published image.

Use Happier Automations for timed follow-up replies and recurring evergreen
drafts. Give the evergreen starter an ordered `scheduledPostIds` list of Social
history IDs. Each occurrence advances to the next available published receipt and
uses Social's normal Publish review. An empty list or a list with no available
publication skips the occurrence. To rewrite an evergreen draft before sending,
use the normal publish or schedule Action with the revised content. LinkedIn
Company Pages and YouTube publishing are deferred.
