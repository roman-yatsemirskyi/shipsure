const Resolver = require('@forge/resolver').default;
const service = require('./backend/service');

/* ---------- UI resolver (Jira project page) ---------- */

const resolver = new Resolver();

function projectKeyFrom(req) {
  return req.payload?.projectKey || req.context?.extension?.project?.key;
}

resolver.define('getReadiness', async (req) => {
  try {
    const data = await service.getReadiness(projectKeyFrom(req), req.payload?.versionId || null);
    return { ok: true, data, siteUrl: req.context?.siteUrl || null };
  } catch (e) {
    console.error('getReadiness', e.message);
    return { ok: false, error: e.message };
  }
});

resolver.define('publishReport', async (req) => {
  try {
    const data = await service.publishReport(projectKeyFrom(req), req.payload?.versionId || null, {
      siteUrl: req.context?.siteUrl,
    });
    return { ok: true, data };
  } catch (e) {
    console.error('publishReport', e.message);
    return { ok: false, error: e.message };
  }
});

/* ---------- Rovo actions ---------- */

function actionProjectKey(payload) {
  return payload?.projectKey || payload?.context?.jira?.projectKey || payload?.context?.jira?.project?.key;
}

function summarize(r) {
  return {
    project: r.projectKey,
    release: r.release,
    score: r.score,
    verdict: r.verdict.label,
    totals: r.totals,
    signals: r.signals.map(({ label, status, penalty, weight, detail }) => ({ label, status, impact: `-${penalty}/${weight}`, detail })),
    topRisks: r.topRisks.slice(0, 5).map(({ key, summary, assignee, reasons }) => ({ key, summary, assignee, reasons })),
    recommendations: r.recommendations,
  };
}

async function readinessAction(payload) {
  try {
    const r = await service.getReadiness(actionProjectKey(payload), payload?.version || null);
    return summarize(r);
  } catch (e) {
    return { error: e.message, hint: 'Ask the user for a valid Jira project key (e.g. "SHOP") and optionally a version name.' };
  }
}

async function risksAction(payload) {
  try {
    const r = await service.getReadiness(actionProjectKey(payload), payload?.version || null);
    const limit = Math.min(Math.max(parseInt(payload?.limit, 10) || 10, 1), 10);
    return { project: r.projectKey, release: r.release.name, score: r.score, risks: r.topRisks.slice(0, limit) };
  } catch (e) {
    return { error: e.message };
  }
}

async function reportAction(payload) {
  try {
    return await service.publishReport(actionProjectKey(payload), payload?.version || null, {
      spaceKey: payload?.spaceKey || null,
    });
  } catch (e) {
    return { error: e.message };
  }
}

module.exports = {
  handler: resolver.getDefinitions(),
  readinessAction,
  risksAction,
  reportAction,
};
