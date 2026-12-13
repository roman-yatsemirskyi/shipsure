/**
 * Pure helpers that turn raw Jira REST payloads into the compact shape
 * the scoring engine understands. No I/O here so it is fully unit-testable.
 */

/** Count visible text characters in an Atlassian Document Format node. */
function adfTextLength(node) {
  if (!node) return 0;
  if (typeof node === 'string') return node.trim().length;
  let n = typeof node.text === 'string' ? node.text.trim().length : 0;
  if (Array.isArray(node.content)) for (const c of node.content) n += adfTextLength(c);
  return n;
}

function openBlockersOf(fields) {
  const links = Array.isArray(fields.issuelinks) ? fields.issuelinks : [];
  const out = [];
  for (const l of links) {
    const typeName = String((l.type && (l.type.inward || '')) || '').toLowerCase();
    // "X is blocked by Y": the link is stored on X with inwardIssue = Y
    if (l.inwardIssue && typeName.includes('blocked by')) {
      const cat = l.inwardIssue.fields?.status?.statusCategory?.key;
      if (cat !== 'done') out.push(l.inwardIssue.key);
    }
  }
  return out;
}

function normalizeIssue(raw) {
  const f = raw.fields || {};
  return {
    key: raw.key,
    summary: f.summary || '',
    status: f.status?.name || 'Unknown',
    statusCategory: f.status?.statusCategory?.key || 'new', // new | indeterminate | done
    priority: f.priority?.name || null,
    type: f.issuetype?.name || null,
    assignee: f.assignee?.displayName || null,
    created: f.created || null,
    updated: f.updated || null,
    hasDescription: adfTextLength(f.description) >= 15,
    openBlockers: openBlockersOf(f),
  };
}

/** Pick the release a user most likely cares about: nearest unreleased with a date, else first unreleased. */
function pickDefaultVersion(versions) {
  const open = (versions || []).filter((v) => !v.released && !v.archived);
  if (!open.length) return null;
  const dated = open.filter((v) => v.releaseDate).sort((a, b) => a.releaseDate.localeCompare(b.releaseDate));
  return dated[0] || open[0];
}

/** Escape a value for safe use inside a double-quoted JQL string. */
function jqlQuote(s) {
  return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

/** Validate a Jira project key (prevents JQL injection through the key). */
function isValidProjectKey(k) {
  return typeof k === 'string' && /^[A-Z][A-Z0-9_]{0,49}$/.test(k);
}

module.exports = { adfTextLength, normalizeIssue, pickDefaultVersion, jqlQuote, isValidProjectKey, openBlockersOf };
