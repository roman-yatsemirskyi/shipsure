/**
 * ShipSure scoring engine — pure, deterministic, no I/O.
 *
 * Input: normalized issues of a release scope + release metadata.
 * Output: a 0–100 Release Confidence score, a verdict, an explainable
 * breakdown of risk signals and a ranked list of the riskiest issues.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const DEFAULTS = Object.freeze({
  staleDays: 5, // in-progress issue not touched for N days
  lateAdditionDays: 7, // issue added to scope within last N days...
  planningGraceDays: 2, // ...and at least N days after the first issue of the release
  highPriorities: ['highest', 'high', 'blocker', 'critical'],
});

/** Signal definitions: weight = max points this signal can take away. */
const SIGNALS = Object.freeze([
  { id: 'scope', label: 'Unfinished scope vs. time left', weight: 30 },
  { id: 'blocked', label: 'Blocked by unresolved issues', weight: 15 },
  { id: 'priority', label: 'Open high-priority work', weight: 15 },
  { id: 'bugs', label: 'Open bugs in scope', weight: 10 },
  { id: 'stale', label: 'Stale in-progress work', weight: 10 },
  { id: 'unassigned', label: 'Unassigned open issues', weight: 8 },
  { id: 'spec', label: 'Open issues without a description', weight: 6 },
  { id: 'late', label: 'Late scope additions', weight: 6 },
]);

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v) => Math.round(v);

function daysBetween(a, b) {
  return (b - a) / DAY_MS;
}

function toTime(v) {
  if (v === null || v === undefined || v === '') return null;
  const t = typeof v === 'number' ? v : Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

function isOpen(issue) {
  return issue.statusCategory !== 'done';
}

function isHighPriority(issue, cfg) {
  return cfg.highPriorities.includes(String(issue.priority || '').toLowerCase());
}

function isBug(issue) {
  return String(issue.type || '').toLowerCase() === 'bug';
}

/**
 * Expected share of scope that should be done by now, given time left.
 * With no release date we assume a mid-way checkpoint (50%).
 */
function expectedDoneShare(daysLeft) {
  if (daysLeft === null) return 0.5;
  if (daysLeft <= 0) return 1;
  if (daysLeft >= 28) return 0.2;
  // linear ramp: 28 days → 20%, 0 days → 100%
  return 1 - (daysLeft / 28) * 0.8;
}

function verdictFor(score) {
  if (score >= 80) return { code: 'SHIP', label: 'Ship', appearance: 'success' };
  if (score >= 55) return { code: 'CAUTION', label: 'Ship with caution', appearance: 'moved' };
  return { code: 'HOLD', label: 'Hold', appearance: 'removed' };
}

/**
 * @param {Array<object>} issues normalized issues (see normalizeIssue in jira.js)
 * @param {{releaseDate?: string|null, name?: string}} release
 * @param {{now?: number|string, staleDays?: number, lateAdditionDays?: number}} [options]
 */
function scoreRelease(issues, release = {}, options = {}) {
  const cfg = { ...DEFAULTS, ...options };
  const now = toTime(options.now) ?? Date.now();
  const list = Array.isArray(issues) ? issues : [];
  const total = list.length;
  const open = list.filter(isOpen);
  const releaseTime = toTime(release.releaseDate);
  const daysLeft = releaseTime === null ? null : Math.ceil(daysBetween(now, releaseTime));

  const perIssue = new Map(); // key -> {issue, reasons:[], weight}
  const flag = (issue, reason, weight) => {
    const entry = perIssue.get(issue.key) || { issue, reasons: [], weight: 0 };
    entry.reasons.push(reason);
    entry.weight += weight;
    perIssue.set(issue.key, entry);
  };

  const results = {};

  // 1. Scope vs. time left
  {
    const doneShare = total === 0 ? 1 : (total - open.length) / total;
    const expected = expectedDoneShare(daysLeft);
    const gap = clamp(expected - doneShare, 0, 1); // how far behind plan
    const overdue = daysLeft !== null && daysLeft < 0 && open.length > 0;
    const severity = overdue ? 1 : clamp(gap / 0.6, 0, 1);
    results.scope = {
      severity,
      count: open.length,
      detail:
        total === 0
          ? 'No issues in this release yet.'
          : `${total - open.length}/${total} done (${round(doneShare * 100)}%), ` +
            `${round(expected * 100)}% expected` +
            (daysLeft === null
              ? ' (no release date set).'
              : daysLeft < 0
              ? `; release date passed ${-daysLeft} day(s) ago.`
              : `; ${daysLeft} day(s) left.`),
    };
  }

  // 2. Blocked
  {
    const blocked = open.filter((i) => (i.openBlockers || []).length > 0);
    blocked.forEach((i) => flag(i, `Blocked by ${i.openBlockers.join(', ')}`, 5));
    // Critical path: an open issue in scope that other open issues wait on.
    const waiting = new Map();
    blocked.forEach((i) => i.openBlockers.forEach((b) => waiting.set(b, [...(waiting.get(b) || []), i.key])));
    open
      .filter((i) => waiting.has(i.key))
      .forEach((i) => flag(i, `Critical path: blocks ${waiting.get(i.key).join(', ')}`, 4 * waiting.get(i.key).length));
    results.blocked = {
      severity: clamp(blocked.length / 3, 0, 1),
      count: blocked.length,
      detail: blocked.length ? `${blocked.length} open issue(s) wait on unresolved blockers.` : 'Nothing is blocked.',
    };
  }

  // 3. High priority open
  {
    const hp = open.filter((i) => isHighPriority(i, cfg));
    hp.forEach((i) => flag(i, `${i.priority} priority, still open`, 4));
    results.priority = {
      severity: clamp(hp.length / 4, 0, 1),
      count: hp.length,
      detail: hp.length ? `${hp.length} high-priority issue(s) not done.` : 'All high-priority work is done.',
    };
  }

  // 4. Bugs
  {
    const bugs = open.filter(isBug);
    bugs.forEach((i) => flag(i, 'Open bug', 3));
    results.bugs = {
      severity: clamp(bugs.length / 5, 0, 1),
      count: bugs.length,
      detail: bugs.length ? `${bugs.length} bug(s) still open.` : 'No open bugs.',
    };
  }

  // 5. Stale in progress
  {
    const stale = open.filter((i) => {
      if (i.statusCategory !== 'indeterminate') return false;
      const u = toTime(i.updated);
      return u !== null && daysBetween(u, now) >= cfg.staleDays;
    });
    stale.forEach((i) =>
      flag(i, `In progress, untouched for ${Math.floor(daysBetween(toTime(i.updated), now))} days`, 3)
    );
    results.stale = {
      severity: clamp(stale.length / 3, 0, 1),
      count: stale.length,
      detail: stale.length
        ? `${stale.length} in-progress issue(s) idle for ${cfg.staleDays}+ days.`
        : 'All in-progress work moved recently.',
    };
  }

  // 6. Unassigned
  {
    const un = open.filter((i) => !i.assignee);
    un.forEach((i) => flag(i, 'No assignee', 2));
    results.unassigned = {
      severity: open.length ? clamp(un.length / Math.max(3, open.length * 0.5), 0, 1) : 0,
      count: un.length,
      detail: un.length ? `${un.length} open issue(s) have no owner.` : 'Every open issue has an owner.',
    };
  }

  // 7. Missing spec
  {
    const nospec = open.filter((i) => !i.hasDescription);
    nospec.forEach((i) => flag(i, 'No description / acceptance criteria', 1));
    results.spec = {
      severity: open.length ? clamp(nospec.length / Math.max(3, open.length * 0.5), 0, 1) : 0,
      count: nospec.length,
      detail: nospec.length ? `${nospec.length} open issue(s) lack a description.` : 'All open issues are specified.',
    };
  }

  // 8. Late additions
  {
    // Scope creep = issues added recently AND clearly after the scope was first planned
    // (a brand-new release whose issues were all created together has no late additions).
    const createdTimes = list.map((i) => toTime(i.created)).filter((t) => t !== null);
    const baseline = createdTimes.length ? Math.min(...createdTimes) : null;
    const late = list.filter((i) => {
      const c = toTime(i.created);
      return (
        c !== null &&
        daysBetween(c, now) <= cfg.lateAdditionDays &&
        daysBetween(baseline, c) >= cfg.planningGraceDays
      );
    });
    late.filter(isOpen).forEach((i) => flag(i, `Added ${Math.max(0, Math.floor(daysBetween(toTime(i.created), now)))} day(s) ago`, 2));
    const share = total ? late.length / total : 0;
    results.late = {
      severity: clamp(share / 0.3, 0, 1),
      count: late.length,
      detail: late.length
        ? `${late.length} issue(s) (${round(share * 100)}% of scope) added in the last ${cfg.lateAdditionDays} days.`
        : 'Scope is stable.',
    };
  }

  const signals = SIGNALS.map((s) => {
    const r = results[s.id];
    const penalty = Math.round(s.weight * r.severity * 10) / 10;
    return {
      id: s.id,
      label: s.label,
      weight: s.weight,
      penalty,
      count: r.count,
      detail: r.detail,
      status: r.severity === 0 ? 'ok' : r.severity < 0.5 ? 'warn' : 'risk',
    };
  });

  const totalPenalty = signals.reduce((sum, s) => sum + s.penalty, 0);
  const score = total === 0 ? 100 : clamp(round(100 - totalPenalty), 0, 100);

  const topRisks = [...perIssue.values()]
    .sort((a, b) => b.weight - a.weight || String(a.issue.key).localeCompare(String(b.issue.key)))
    .slice(0, 10)
    .map(({ issue, reasons, weight }) => ({
      key: issue.key,
      summary: issue.summary,
      status: issue.status,
      assignee: issue.assignee || null,
      reasons,
      weight,
    }));

  const recommendations = buildRecommendations(signals, daysLeft);

  return {
    release: { id: release.id || null, name: release.name || null, releaseDate: release.releaseDate || null, daysLeft },
    totals: { issues: total, open: open.length, done: total - open.length },
    score,
    verdict: verdictFor(score),
    signals,
    topRisks,
    recommendations,
  };
}

function buildRecommendations(signals, daysLeft) {
  const by = Object.fromEntries(signals.map((s) => [s.id, s]));
  const out = [];
  if (by.blocked.count) out.push(`Unblock ${by.blocked.count} issue(s) first — they cannot finish on their own.`);
  if (by.priority.count) out.push(`Swarm on ${by.priority.count} open high-priority issue(s) or explicitly descope them.`);
  if (by.scope.status === 'risk')
    out.push(
      daysLeft !== null && daysLeft < 0
        ? 'The release date has passed — move the date or cut the remaining scope.'
        : 'Scope is behind plan — cut lowest-value issues or move the release date.'
    );
  if (by.stale.count) out.push(`Check in on ${by.stale.count} stale in-progress issue(s); they may be silently stuck.`);
  if (by.unassigned.count) out.push(`Assign owners to ${by.unassigned.count} open issue(s).`);
  if (by.bugs.count) out.push(`Triage ${by.bugs.count} open bug(s): fix, defer, or accept as known issues.`);
  if (by.late.status !== 'ok') out.push('Freeze scope: late additions are eroding predictability.');
  if (by.spec.count) out.push(`Add acceptance criteria to ${by.spec.count} issue(s) so they can be verified.`);
  if (!out.length) out.push('All signals are green. Ship it!');
  return out.slice(0, 5);
}

module.exports = { scoreRelease, verdictFor, expectedDoneShare, SIGNALS, DEFAULTS };
