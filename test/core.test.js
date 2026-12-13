const test = require('node:test');
const assert = require('node:assert/strict');
const { scoreRelease, expectedDoneShare, verdictFor, SIGNALS } = require('../src/core/scoring');
const { normalizeIssue, pickDefaultVersion, jqlQuote, isValidProjectKey, adfTextLength } = require('../src/core/normalize');
const { buildReport, reportTitle, esc } = require('../src/core/report');

const NOW = Date.parse('2026-12-10T12:00:00Z');
const daysAgo = (d) => new Date(NOW - d * 864e5).toISOString();

function issue(over = {}) {
  return {
    key: 'SHOP-1',
    summary: 'Do a thing',
    status: 'Done',
    statusCategory: 'done',
    priority: 'Medium',
    type: 'Story',
    assignee: 'Ana',
    created: daysAgo(30),
    updated: daysAgo(1),
    hasDescription: true,
    openBlockers: [],
    ...over,
  };
}

test('signal weights add up to 100', () => {
  assert.equal(SIGNALS.reduce((s, x) => s + x.weight, 0), 100);
});

test('empty release scores 100 and says so', () => {
  const r = scoreRelease([], { name: '1.0' }, { now: NOW });
  assert.equal(r.score, 100);
  assert.equal(r.verdict.code, 'SHIP');
  assert.match(r.signals[0].detail, /No issues/);
});

test('fully done release is a confident ship', () => {
  const issues = [1, 2, 3, 4].map((n) => issue({ key: `SHOP-${n}` }));
  const r = scoreRelease(issues, { name: '1.0', releaseDate: '2026-12-12' }, { now: NOW });
  assert.equal(r.score, 100);
  assert.equal(r.verdict.label, 'Ship');
  assert.deepEqual(r.topRisks, []);
  assert.deepEqual(r.recommendations, ['All signals are green. Ship it!']);
});

test('risky release is put on hold with explainable signals', () => {
  const issues = [
    issue({ key: 'SHOP-1' }),
    issue({ key: 'SHOP-2', statusCategory: 'indeterminate', status: 'In Progress', updated: daysAgo(9), priority: 'Highest', openBlockers: ['SHOP-9'] }),
    issue({ key: 'SHOP-3', statusCategory: 'new', status: 'To Do', type: 'Bug', priority: 'High', assignee: null, hasDescription: false, created: daysAgo(2) }),
    issue({ key: 'SHOP-4', statusCategory: 'new', status: 'To Do', openBlockers: ['SHOP-2'], assignee: null }),
    issue({ key: 'SHOP-5', statusCategory: 'indeterminate', status: 'In Review', updated: daysAgo(6), type: 'Bug' }),
  ];
  const r = scoreRelease(issues, { name: '2.0', releaseDate: '2026-12-12' }, { now: NOW });
  assert.equal(r.verdict.code, 'HOLD');
  assert.ok(r.score < 55, `score ${r.score}`);
  const by = Object.fromEntries(r.signals.map((s) => [s.id, s]));
  assert.equal(by.blocked.count, 2);
  assert.equal(by.priority.count, 2);
  assert.equal(by.bugs.count, 2);
  assert.equal(by.stale.count, 2);
  assert.equal(by.unassigned.count, 2);
  assert.equal(by.spec.count, 1);
  assert.equal(by.late.count, 1);
  assert.equal(by.scope.status, 'risk');
  // SHOP-2 carries the most risk (blocked + highest + stale)
  assert.equal(r.topRisks[0].key, 'SHOP-2');
  assert.ok(r.topRisks[0].reasons.some((x) => x.includes('SHOP-9')));
  // done issues are never listed as risks
  assert.ok(!r.topRisks.some((t) => t.key === 'SHOP-1'));
  assert.ok(r.recommendations[0].startsWith('Unblock'));
  assert.ok(r.recommendations.length <= 5);
});

test('overdue release with open work maxes the scope penalty', () => {
  const issues = [issue(), issue({ key: 'SHOP-2', statusCategory: 'new' })];
  const r = scoreRelease(issues, { name: '1.0', releaseDate: '2026-12-01' }, { now: NOW });
  const scope = r.signals.find((s) => s.id === 'scope');
  assert.equal(scope.penalty, 30);
  assert.ok(r.release.daysLeft < 0);
  assert.ok(r.recommendations.some((x) => x.includes('release date has passed')));
});

test('score is always within 0..100 and penalties never exceed weights', () => {
  const issues = Array.from({ length: 40 }, (_, i) =>
    issue({ key: `X-${i}`, statusCategory: 'indeterminate', type: 'Bug', priority: 'Highest', assignee: null, hasDescription: false, openBlockers: ['X-99'], updated: daysAgo(20), created: daysAgo(i % 2 ? 1 : 20) })
  );
  const r = scoreRelease(issues, { name: 'v', releaseDate: '2026-11-01' }, { now: NOW });
  assert.equal(r.score, 0);
  for (const s of r.signals) assert.ok(s.penalty <= s.weight);
  assert.equal(r.topRisks.length, 10);
});

test('a freshly planned release has no late additions; later additions are scope creep', () => {
  const fresh = [1, 2, 3].map((n) => issue({ key: `N-${n}`, statusCategory: 'new', created: daysAgo(1) }));
  const r1 = scoreRelease(fresh, { name: 'n' }, { now: NOW });
  assert.equal(r1.signals.find((s) => s.id === 'late').count, 0);
  const creep = [...fresh.map((i) => ({ ...i, created: daysAgo(6) })), issue({ key: 'N-9', statusCategory: 'new', created: daysAgo(1) })];
  const r2 = scoreRelease(creep, { name: 'n' }, { now: NOW });
  const late = r2.signals.find((s) => s.id === 'late');
  assert.equal(late.count, 1);
  assert.ok(r2.topRisks.find((t) => t.key === 'N-9').reasons.some((x) => x.startsWith('Added')));
});

test('issues that block other open work are ranked as critical path', () => {
  const issues = [
    issue({ key: 'A-1', statusCategory: 'new' }),
    issue({ key: 'A-2', statusCategory: 'new', openBlockers: ['A-1'] }),
    issue({ key: 'A-3', statusCategory: 'new', openBlockers: ['A-1'] }),
  ];
  const r = scoreRelease(issues, { name: 'x' }, { now: NOW });
  assert.equal(r.topRisks[0].key, 'A-1');
  assert.ok(r.topRisks[0].reasons.includes('Critical path: blocks A-2, A-3'));
});

test('expected done share ramps toward the release date', () => {
  assert.equal(expectedDoneShare(null), 0.5);
  assert.equal(expectedDoneShare(0), 1);
  assert.equal(expectedDoneShare(-3), 1);
  assert.equal(expectedDoneShare(28), 0.2);
  assert.ok(expectedDoneShare(7) > expectedDoneShare(14));
});

test('verdict thresholds', () => {
  assert.equal(verdictFor(80).code, 'SHIP');
  assert.equal(verdictFor(79).code, 'CAUTION');
  assert.equal(verdictFor(55).code, 'CAUTION');
  assert.equal(verdictFor(54).code, 'HOLD');
});

test('normalizeIssue maps Jira REST payloads, ADF descriptions and blockers', () => {
  const raw = {
    key: 'SHOP-7',
    fields: {
      summary: 'Checkout fails',
      status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
      priority: { name: 'High' },
      issuetype: { name: 'Bug' },
      assignee: { displayName: 'Ana' },
      created: '2026-12-01T10:00:00.000+0000',
      updated: '2026-12-02T10:00:00.000+0000',
      description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Steps to reproduce: add item, pay.' }] }] },
      issuelinks: [
        { type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, inwardIssue: { key: 'SHOP-8', fields: { status: { statusCategory: { key: 'new' } } } } },
        { type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, inwardIssue: { key: 'SHOP-9', fields: { status: { statusCategory: { key: 'done' } } } } },
        { type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, outwardIssue: { key: 'SHOP-10' } },
        { type: { name: 'Relates', inward: 'relates to', outward: 'relates to' }, inwardIssue: { key: 'SHOP-11' } },
      ],
    },
  };
  const n = normalizeIssue(raw);
  assert.equal(n.statusCategory, 'indeterminate');
  assert.equal(n.priority, 'High');
  assert.equal(n.type, 'Bug');
  assert.equal(n.assignee, 'Ana');
  assert.equal(n.hasDescription, true);
  assert.deepEqual(n.openBlockers, ['SHOP-8']);
  const bare = normalizeIssue({ key: 'A-1', fields: {} });
  assert.equal(bare.statusCategory, 'new');
  assert.equal(bare.hasDescription, false);
  assert.deepEqual(bare.openBlockers, []);
  assert.equal(adfTextLength(null), 0);
});

test('pickDefaultVersion prefers the nearest dated unreleased version', () => {
  const v = [
    { id: '1', name: '1.0', released: true, releaseDate: '2026-11-01' },
    { id: '2', name: '2.0', released: false, releaseDate: '2027-01-15' },
    { id: '3', name: '1.5', released: false, releaseDate: '2026-12-20' },
    { id: '4', name: 'Backlog', released: false },
  ];
  assert.equal(pickDefaultVersion(v).id, '3');
  assert.equal(pickDefaultVersion([{ id: '4', name: 'B', released: false }]).id, '4');
  assert.equal(pickDefaultVersion([]), null);
});

test('JQL inputs are validated and escaped', () => {
  assert.equal(isValidProjectKey('SHOP'), true);
  assert.equal(isValidProjectKey('SHOP" OR 1=1'), false);
  assert.equal(isValidProjectKey('shop'), false);
  assert.equal(jqlQuote('a"b\\c'), '"a\\"b\\\\c"');
});

test('Confluence report escapes content and contains every section', () => {
  const issues = [issue({ key: 'SHOP-2', statusCategory: 'new', summary: '<script>alert(1)</script>', priority: 'High' })];
  const r = scoreRelease(issues, { name: '1.0 & beta', releaseDate: '2026-12-12' }, { now: NOW });
  const html = buildReport('SHOP', r, { siteUrl: 'https://x.atlassian.net/' });
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('1.0 &amp; beta'));
  assert.ok(html.includes('href="https://x.atlassian.net/browse/SHOP-2"'));
  for (const h of ['Recommended next steps', 'Risk signals', 'Riskiest issues']) assert.ok(html.includes(h));
  assert.match(reportTitle('SHOP', r, NOW), /^Release readiness: SHOP 1\.0 & beta \(2026-12-10 12:00 UTC\)$/);
  assert.equal(esc('"'), '&quot;');
});
