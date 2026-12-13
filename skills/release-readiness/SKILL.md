---
name: release-readiness
description: Assess whether a Jira release (fix version or open sprint) is ready to ship. Returns an explainable 0-100 Release Confidence score, the risk signals behind it, the riskiest issues and concrete next steps. Use when someone asks "can we ship?", "is the release on track?", "what is blocking the release?" or wants a go/no-go summary.
---

# Release readiness

Use this skill to give a fact-based go / no-go answer for a Jira release.

## Steps

1. Identify the Jira project key (for example `SHOP`). If the user is on a Jira page, use the project from context.
   Otherwise ask for it. The version name is optional; without it the nearest unreleased version is used,
   and teams without versions get their open sprint.
2. Call `get-release-readiness` with `projectKey` and optional `version`.
3. Answer in this order:
   - Verdict and score, e.g. "**Ship with caution — 68/100**".
   - The two or three signals that cost the most points, in plain language.
   - The top risky issues as `KEY — summary (reason)`.
   - The recommended next steps from the result. Do not invent numbers that are not in the result.
4. If the user only wants the problem list, call `list-release-risks` instead.

## Interpreting the score

- 80–100 **Ship**: residual risk is low.
- 55–79 **Ship with caution**: shippable if the listed risks are accepted or fixed.
- 0–54 **Hold**: shipping now is likely to slip or break.
