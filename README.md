# ShipSure: Release Confidence for Jira

**Can we ship?** ShipSure answers that question in a few seconds and shows its evidence.

ShipSure is an Atlassian Forge app. It reads the issues in a Jira release (a fix version, or the open sprint if the team does not use versions). It scores how ready that release is to ship, from 0 to 100, and gives a verdict: **Ship**, **Ship with caution** or **Hold**. It shows exactly which risks cost points. It names the issues that need attention first. It can publish a go/no-go report to Confluence in one click.

It includes **Ship Captain**, a Rovo agent. You can ask it "Can we ship 2.4?" or "What is blocking our release?" in Rovo Chat. It answers with the same evidence-based analysis. ShipSure also ships a reusable **Rovo skill**, `release-readiness`, that other agents can use.

> Built for Codegeist 2026 (Apps for Software Teams · Best Agents bonus).

## Why

Release go/no-go meetings usually start with someone scrolling a board and saying "it looks fine". Real risks hide in the details:

- blocked work;
- high-priority items nobody touched for a week;
- bugs nobody triaged;
- scope that keeps growing.

ShipSure makes those risks visible and explainable. Every point it takes off has a reason, and you can click through to the issue.

## What it analyzes

| Signal | Max impact | What it detects |
|---|---|---|
| Unfinished scope vs. time left | 30 | Completion compared with where you should be, given the days left. Overdue releases get the full penalty. |
| Blocked by unresolved issues | 15 | Open issues with an open "is blocked by" link |
| Open high-priority work | 15 | Highest/High (or Blocker/Critical) issues not done |
| Open bugs in scope | 10 | Bugs still open in the release |
| Stale in-progress work | 10 | In-progress issues not updated for 5+ days |
| Unassigned open issues | 8 | Work without an owner |
| Open issues without a description | 6 | No description or acceptance criteria |
| Late scope additions | 6 | Issues added in the last 7 days, well after the release was planned |

The weights add up to 100. The verdict thresholds are: Ship ≥ 80, Ship with caution 55–79, Hold < 55.

The **Riskiest issues** list ranks issues by combined risk. An issue that other open issues wait on is flagged as **critical path**.

## Features

- **Jira project page** (UI Kit), with:
  - a version picker;
  - the confidence score and verdict;
  - "what to do next" recommendations;
  - a chart of where the points went;
  - a signal table;
  - the riskiest issues, with links.
- **Publish report to Confluence**: creates a formatted readiness page with status lozenges, tables and links.
- **Rovo agent "Ship Captain"**, with three actions:
  - `get-release-readiness`;
  - `list-release-risks`;
  - `create-readiness-report`.
- **Reusable Rovo skill** `release-readiness`.
- **Runs on Atlassian**:
  - no external egress and no third-party services;
  - data never leaves Atlassian;
  - all REST calls run `asUser()`, so ShipSure only sees what the user can see.

## Architecture

```
src/
  core/            pure, unit-tested logic (no I/O)
    scoring.js     signals, score, verdict, ranking, recommendations
    normalize.js   Jira REST payload -> compact issue model; JQL safety helpers
    report.js      Confluence storage-format report (all input escaped)
  backend/
    service.js     Jira + Confluence REST calls (asUser), scope resolution
  index.js         UI resolver + Rovo action handlers
  frontend/
    index.jsx      UI Kit project page
skills/release-readiness/SKILL.md   reusable Rovo skill
scripts/seed-demo.js                creates a realistic demo project
test/core.test.js                   unit tests (node:test)
```

Scopes: `read:jira-work`, `read:space:confluence`, `write:page:confluence`.

## Run it yourself

Requirements: Node.js 22+, the [Forge CLI](https://developer.atlassian.com/platform/forge/getting-started/), and an Atlassian Cloud site with Jira and Confluence.

```bash
npm install
npm test                      # unit tests
forge register                # once, to get your own app id
forge deploy
forge install --product jira --site <your-site>.atlassian.net
forge install --product confluence --site <your-site>.atlassian.net
```

Optional demo data. It creates the project **SHOP** with releases and realistic issues:

```bash
JIRA_SITE=https://<your-site>.atlassian.net JIRA_EMAIL=<you> JIRA_API_TOKEN=<token> node scripts/seed-demo.js
```

To view the results, open the project, then the **ShipSure** tab (it is under *More* if the tab bar is full). In Rovo Chat, pick the **Ship Captain** agent.

## License

MIT
