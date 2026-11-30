# PostHog HTTP boundary fixtures

These files are the recorded provider bodies used by this package's parser, mapper, and
pagination tests. They are the only place a PostHog response shape is asserted, so a
provider change shows up as a fixture change rather than as scattered inline literals.

## Provenance

Every response shape here is derived from the **live published PostHog OpenAPI document**
fetched unauthenticated from `https://eu.posthog.com/api/schema/?format=json` on
2026-08-14 (OpenAPI 3.1.0, 12,871,873 bytes). Each fixture's field set, requiredness,
nullability, and value type match the corresponding component in that document:

| Fixture | Schema component |
|---|---|
| `queryIssuesPage1.json`, `queryIssuesPage2.json` | `ErrorTrackingIssuesListResponse` / `ErrorTrackingIssueListItem` |
| `queryIssuesTolerantPage.json` | same, with deliberately malformed sibling rows |
| `queryIssueDetail.json` | `ErrorTrackingIssueDetail` |
| `crudIssueRead.json` | `ErrorTrackingIssueRead` |
| `queryIssueEventsPage.json` | `ErrorTrackingIssueEventsResponse` / `ErrorTrackingEvent` |
| `organizationsPage.json` | `PaginatedOrganizationList` / `Organization` |
| `organizationProjectsPage.json` | `PaginatedProjectBackwardCompatBasicList` / `ProjectBackwardCompatBasic` |
| `issueActivityPage.json` | *(none — see below)* |

`issueActivityPage.json` is the one exception to the table above. The published schema
declares `'200': No response body` for both activity routes, so there is no component to
derive it from. Its envelope — `results`, `next`, `previous`, `total_count` — and its
record fields come instead from PostHog's own current activity page response and activity
log serializer at `PostHog/posthog@71299185bb4ab7469dee1728bc5d6eedb3a8a319`
(`posthog/models/activity_logging/activity_page.py`), the deciding source this plan
records. The exact live field set therefore remains uncharacterized and is recorded as
residual risk rather than asserted as complete.

**These are schema-derived, not captured from a live account.** No PostHog credential was
used and no PostHog account was read while producing them. Value-level behavior that the
schema does not describe — the actual throttle status and headers, whether
`query/issue/` 404s for an out-of-window issue, the sampling method behind
`query/issue_events/`, and self-hosted route parity — remains uncharacterized and is
recorded as residual risk rather than asserted here.

## Scrubbing

All identifiers are inert placeholders: UUIDs are of the form
`0000000-…-0000000n`, hosts are `example`/`invalid` test domains, and person, email,
organization, project, and release values are fictional. No credential, token, cookie,
real organization identifier, or personal datum appears in any fixture. The
`queryIssueEventsPage.json` and `issueActivityPage.json` fixtures intentionally contain
sentinel values inside unapproved raw properties so that each boundary projector can be
proven to drop them.

## Saved Trends Insights

`savedInsightsPage.json` and `savedInsightTrend.json` use the PostHog Cloud
[published OpenAPI](https://eu.posthog.com/api/schema/?format=json) checked on
2026-11-30. Its schema dialect is OpenAPI 3.1.0 and its `info.version` is
`1.0.0`. The list uses `PaginatedInsightList` from
`GET /api/projects/{project_id}/insights/?saved=true&basic=true&insight=TRENDS`.
The detail uses `Insight` from
`GET /api/projects/{project_id}/insights/{id}/?refresh=blocking`.
Both require `insight:read` on a personal API key passed as a Bearer token.
The published detail does not include a `saved` field. The saved-only list
is the picker authority. Detail checks the selected ID, deletion status and
Trends query kind before returning any series. The documented period comes
from `resolved_date_range` and freshness from `last_refresh`.
[Insights API](https://posthog.com/docs/api/insights)
[Product Analytics API](https://posthog.com/docs/product-analytics/surfaces/api)

The OpenAPI schema leaves `result` untyped. The reduced Trends body uses the
provider's documented bucket days and values, including a missing observation
and a real zero. The Insights API does not provide the project's currency code
in this response. Currency-formatted Trends and numeric totals of unknown
units are sensitive. No fixture contains a live account's data.
[PostHog saved insight example](https://posthog.com/tutorials/api-get-insights-persons)
[PostHog axis formatting](https://github.com/PostHog/skills/blob/main/skills/omnibus/formatting-insight-axes/SKILL.md)

The API documents 240 calls per minute and 1,200 per hour for analytics
queries, and 480 per minute and 4,800 per hour for CRUD, per personal API key.
The two OpenAPI operations list only `200`. The existing PostHog transport
classifies permission and authentication errors, missing resources, and
throttling from HTTP status and retry headers without carrying raw provider
text into the Action. The scrubbed throttling fixture uses the provider's
`type`, `code`, `detail` and optional `attr` error fields. Provider exceptions,
loaded Cloud behavior and self-hosted parity remain outside this fixture.
[PostHog authentication and rate limits](https://posthog.com/docs/api)
