/**
 * I/O layer: talks to Jira and Confluence REST APIs on behalf of the user,
 * then delegates all logic to the pure modules in ../core.
 */
const api = require('@forge/api');
const { route } = api;
const { scoreRelease } = require('../core/scoring');
const { normalizeIssue, pickDefaultVersion, jqlQuote, isValidProjectKey } = require('../core/normalize');
const { buildReport, reportTitle } = require('../core/report');

const FIELDS = ['summary', 'status', 'priority', 'issuetype', 'assignee', 'created', 'updated', 'description', 'issuelinks'];
const MAX_ISSUES = 500;

async function readJson(res, what) {
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const err = new Error(`${what} failed: HTTP ${res.status} ${body.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

function assertKey(projectKey) {
  const k = String(projectKey || '').trim().toUpperCase();
  if (!isValidProjectKey(k)) throw new Error(`"${projectKey}" is not a valid Jira project key.`);
  return k;
}

async function listVersions(projectKey) {
  const k = assertKey(projectKey);
  const res = await api.asUser().requestJira(route`/rest/api/3/project/${k}/versions`, {
    headers: { Accept: 'application/json' },
  });
  const all = await readJson(res, 'Loading versions');
  return all.map((v) => ({
    id: v.id,
    name: v.name,
    releaseDate: v.releaseDate || null,
    released: !!v.released,
    archived: !!v.archived,
  }));
}

async function searchIssues(jql) {
  const issues = [];
  let nextPageToken;
  do {
    const res = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ jql, fields: FIELDS, maxResults: 100, ...(nextPageToken ? { nextPageToken } : {}) }),
    });
    const page = await readJson(res, 'Searching issues');
    issues.push(...(page.issues || []));
    nextPageToken = page.isLast === false ? page.nextPageToken : undefined;
  } while (nextPageToken && issues.length < MAX_ISSUES);
  return issues.map(normalizeIssue);
}

/**
 * Resolve the release scope: an explicit version (by id or name), the nearest
 * unreleased version, or — for teams without versions — the open sprint.
 */
async function resolveScope(projectKey, versionRef) {
  const k = assertKey(projectKey);
  const versions = await listVersions(k);
  let version = null;
  if (versionRef) {
    const ref = String(versionRef).trim().toLowerCase();
    version = versions.find((v) => v.id === String(versionRef) || v.name.toLowerCase() === ref) || null;
    if (!version) throw new Error(`Version "${versionRef}" was not found in project ${k}.`);
  } else {
    version = pickDefaultVersion(versions);
  }
  if (version) {
    return {
      projectKey: k,
      versions,
      release: { id: version.id, name: version.name, releaseDate: version.releaseDate },
      jql: `project = ${jqlQuote(k)} AND fixVersion = ${version.id}`,
    };
  }
  return {
    projectKey: k,
    versions,
    release: { id: null, name: 'Open sprint', releaseDate: null },
    jql: `project = ${jqlQuote(k)} AND sprint in openSprints()`,
  };
}

async function getReadiness(projectKey, versionRef, options = {}) {
  const scope = await resolveScope(projectKey, versionRef);
  const issues = await searchIssues(scope.jql);
  const result = scoreRelease(issues, scope.release, options);
  return { projectKey: scope.projectKey, versions: scope.versions.filter((v) => !v.archived), ...result };
}

async function findSpace(spaceKey) {
  const path = spaceKey
    ? route`/wiki/api/v2/spaces?keys=${spaceKey}&limit=1`
    : route`/wiki/api/v2/spaces?limit=25&type=global&status=current`;
  const res = await api.asUser().requestConfluence(path, { headers: { Accept: 'application/json' } });
  const data = await readJson(res, 'Loading Confluence spaces');
  const spaces = data.results || [];
  if (!spaces.length) throw new Error(spaceKey ? `Confluence space "${spaceKey}" not found.` : 'No Confluence space available.');
  return spaces[0];
}

async function publishReport(projectKey, versionRef, { spaceKey, siteUrl, options } = {}) {
  const readiness = await getReadiness(projectKey, versionRef, options);
  const space = await findSpace(spaceKey);
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      spaceId: space.id,
      status: 'current',
      title: reportTitle(readiness.projectKey, readiness),
      body: { representation: 'storage', value: buildReport(readiness.projectKey, readiness, { siteUrl }) },
    }),
  });
  const page = await readJson(res, 'Creating Confluence page');
  const base = page._links?.base || (siteUrl ? `${siteUrl.replace(/\/$/, '')}/wiki` : '');
  return {
    pageId: page.id,
    title: page.title,
    url: page._links?.webui ? `${base}${page._links.webui}` : null,
    space: space.key,
    score: readiness.score,
    verdict: readiness.verdict.label,
  };
}

module.exports = { listVersions, searchIssues, resolveScope, getReadiness, publishReport, assertKey };
