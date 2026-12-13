#!/usr/bin/env node
/**
 * Seeds a realistic demo project into a Jira Cloud site so ShipSure has
 * something to analyse. Safe to re-run: it reuses the project if it exists.
 *
 *   JIRA_SITE=https://your-site.atlassian.net JIRA_EMAIL=you@example.com \
 *   JIRA_API_TOKEN=... node scripts/seed-demo.js [--late]
 *
 * --late  adds two "late scope additions" to the release (run it a few days
 *         after the initial seed to see the scope-creep signal light up).
 */
const SITE = (process.env.JIRA_SITE || '').replace(/\/$/, '');
const EMAIL = process.env.JIRA_EMAIL;
const TOKEN = process.env.JIRA_API_TOKEN;
const KEY = process.env.DEMO_PROJECT_KEY || 'SHOP';

if (!SITE || !EMAIL || !TOKEN) {
  console.error('Set JIRA_SITE, JIRA_EMAIL and JIRA_API_TOKEN.');
  process.exit(1);
}
const AUTH = 'Basic ' + Buffer.from(`${EMAIL}:${TOKEN}`).toString('base64');

async function call(method, path, body) {
  const res = await fetch(SITE + path, {
    method,
    headers: { Authorization: AUTH, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

const doc = (text) =>
  text ? { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } : undefined;

const isoDate = (offsetDays) => new Date(Date.now() + offsetDays * 864e5).toISOString().slice(0, 10);

// [summary, type, priority, state(done|progress|todo), assigned?, description]
const RELEASE_ISSUES = [
  ['Redesign checkout page layout', 'Story', 'High', 'done', true, 'New single-page checkout layout matching the approved Figma design.'],
  ['Add Apple Pay to payment options', 'Story', 'High', 'done', true, 'Customers can pay with Apple Pay on Safari and iOS.'],
  ['Persist cart across devices', 'Story', 'Medium', 'done', true, 'Logged-in users see the same cart on web and mobile.'],
  ['Address autocomplete in shipping form', 'Story', 'Medium', 'done', true, 'Use the maps API to suggest addresses while typing.'],
  ['Order confirmation email v2', 'Story', 'Low', 'done', true, 'New branded template with order summary and tracking link.'],
  ['Fix tax rounding for EU orders', 'Bug', 'High', 'done', true, 'VAT is rounded per line instead of per order.'],
  ['Migrate payments service to new gateway SDK', 'Task', 'Highest', 'progress', true, 'Gateway SDK v3 is required before Apple Pay can go live in production.'],
  ['3-D Secure challenge breaks on mobile Safari', 'Bug', 'Highest', 'progress', true, 'The challenge iframe is blank on iOS 18; payment cannot complete.'],
  ['Promo code validation service', 'Story', 'High', 'progress', true, 'Validate promo codes server-side and show clear error messages.'],
  ['Checkout analytics events', 'Task', 'Medium', 'progress', false, 'Send step-level funnel events to the analytics pipeline.'],
  ['Guest checkout without account', 'Story', 'High', 'todo', false, ''],
  ['Load test checkout at 5x Black Friday traffic', 'Task', 'High', 'todo', true, 'k6 scenario: 5,000 concurrent checkouts, p95 below 800 ms.'],
  ['Accessibility audit of checkout flow', 'Task', 'Medium', 'todo', false, ''],
  ['Shipping cost shows NaN for PO boxes', 'Bug', 'Medium', 'todo', true, 'Repro: enter a PO box address in the US, shipping cost shows NaN.'],
];

// [blocked issue index, blocking issue index]  ("A is blocked by B")
const BLOCKS = [
  [1, 6], // Apple Pay (done) – historical, blocker still open: does not count (issue done)
  [8, 6], // Promo codes blocked by gateway migration
  [11, 7], // Load test blocked by 3DS bug
];

const NEXT_RELEASE = [
  ['Saved payment methods', 'Story', 'Medium', 'todo', true, 'Let returning customers reuse a saved card.'],
  ['Buy now, pay later provider', 'Story', 'Low', 'todo', false, ''],
];

const LATE_ADDITIONS = [
  ['Legal: new cookie consent banner on checkout', 'Story', 'High', 'todo', false, 'Required by legal before launch in the EU.'],
  ['Hotfix: double charge when user double-clicks Pay', 'Bug', 'Highest', 'todo', true, 'Seen in staging. The Pay button must be idempotent.'],
];

async function ensureProject(me) {
  try {
    return await call('GET', `/rest/api/3/project/${KEY}`);
  } catch {
    console.log(`Creating project ${KEY}…`);
    await call('POST', '/rest/api/3/project', {
      key: KEY,
      name: 'Acme Storefront',
      projectTypeKey: 'software',
      projectTemplateKey: 'com.pyxis.greenhopper.jira:gh-simplified-scrum-classic',
      leadAccountId: me.accountId,
      assigneeType: 'UNASSIGNED',
    });
    return call('GET', `/rest/api/3/project/${KEY}`);
  }
}

async function ensureVersion(project, name, releaseDate, released = false) {
  const versions = await call('GET', `/rest/api/3/project/${KEY}/versions`);
  const found = versions.find((v) => v.name === name);
  if (found) return found;
  return call('POST', '/rest/api/3/version', {
    name,
    projectId: Number(project.id),
    releaseDate,
    released,
    description: released ? 'Shipped' : 'Planned release',
  });
}

async function createIssue(projectId, versionId, [summary, type, priority, , assigned, description], me) {
  const fields = {
    project: { id: projectId },
    summary,
    issuetype: { name: type },
    priority: { name: priority },
    fixVersions: [{ id: versionId }],
  };
  if (description) fields.description = doc(description);
  if (assigned) fields.assignee = { accountId: me.accountId };
  const created = await call('POST', '/rest/api/3/issue', { fields });
  return created.key;
}

async function moveTo(key, category) {
  if (category === 'todo') return;
  const target = category === 'done' ? 'done' : 'indeterminate';
  const { transitions } = await call('GET', `/rest/api/3/issue/${key}/transitions`);
  const t = transitions.find((x) => x.to?.statusCategory?.key === target);
  if (!t) return console.warn(`  no transition to ${target} for ${key}`);
  await call('POST', `/rest/api/3/issue/${key}/transitions`, { transition: { id: t.id } });
}

async function main() {
  const me = await call('GET', '/rest/api/3/myself');
  const project = await ensureProject(me);
  const released = await ensureVersion(project, '2.3', isoDate(-20), true);
  const current = await ensureVersion(project, '2.4 Checkout revamp', isoDate(6));
  const next = await ensureVersion(project, '2.5', isoDate(33));
  void released;

  const existing = await call('POST', '/rest/api/3/search/jql', {
    jql: `project = ${KEY} AND fixVersion = ${current.id}`,
    fields: ['summary'],
    maxResults: 100,
  });
  const have = new Set((existing.issues || []).map((i) => i.fields.summary));

  if (process.argv.includes('--late')) {
    for (const spec of LATE_ADDITIONS) {
      if (have.has(spec[0])) continue;
      const key = await createIssue(project.id, current.id, spec, me);
      console.log(`  late addition ${key}: ${spec[0]}`);
    }
    return;
  }

  if (have.size) {
    console.log(`Release already has ${have.size} issues — nothing to do.`);
    return;
  }

  const keys = [];
  for (const spec of RELEASE_ISSUES) {
    const key = await createIssue(project.id, current.id, spec, me);
    keys.push(key);
    console.log(`  ${key}: ${spec[0]}`);
  }
  for (const spec of NEXT_RELEASE) await createIssue(project.id, next.id, spec, me);

  for (const [blocked, blocker] of BLOCKS) {
    await call('POST', '/rest/api/3/issueLink', {
      type: { name: 'Blocks' },
      // Jira REST: the outwardIssue "is blocked by" the inwardIssue
      inwardIssue: { key: keys[blocker] },
      outwardIssue: { key: keys[blocked] },
    });
  }
  for (let i = 0; i < RELEASE_ISSUES.length; i++) await moveTo(keys[i], RELEASE_ISSUES[i][3]);
  console.log(`Done. Open ${SITE}/jira/software/projects/${KEY} and select "ShipSure" in the project sidebar.`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
