import React, { useEffect, useState, useCallback } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  DynamicTable,
  EmptyState,
  Heading,
  HorizontalBarChart,
  Inline,
  Link,
  List,
  ListItem,
  Lozenge,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Text,
  Strong,
  xcss,
  useProductContext,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const SIGNAL_APPEARANCE = { ok: 'success', warn: 'moved', risk: 'removed' };
const SIGNAL_LABEL = { ok: 'OK', warn: 'WATCH', risk: 'RISK' };

const cardStyle = xcss({
  padding: 'space.200',
  borderRadius: 'border.radius.200',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderColor: 'color.border',
  backgroundColor: 'elevation.surface.raised',
});

const meterTrack = xcss({
  height: '12px',
  borderRadius: 'border.radius.200',
  backgroundColor: 'color.background.neutral',
  overflow: 'hidden',
});

const METER_COLOR = {
  SHIP: 'color.background.success.bold',
  CAUTION: 'color.background.warning.bold',
  HOLD: 'color.background.danger.bold',
};

function meterFill(score, code) {
  return xcss({
    height: '12px',
    width: `${Math.max(2, Math.min(100, score))}%`,
    borderRadius: 'border.radius.200',
    backgroundColor: METER_COLOR[code] || 'color.background.neutral.bold',
  });
}

function ScoreCard({ data }) {
  const v = data.verdict;
  const rel = data.release;
  return (
    <Box xcss={cardStyle}>
      <Stack space="space.150">
        <Text size="small" weight="semibold" color="color.text.subtle">
          RELEASE CONFIDENCE
        </Text>
        <Inline space="space.200" alignBlock="center">
          <Heading as="h1">{`${data.score} / 100`}</Heading>
          <Lozenge appearance={v.appearance} isBold maxWidth={300}>
            {v.label}
          </Lozenge>
        </Inline>
        <Box xcss={meterTrack}>
          <Box xcss={meterFill(data.score, v.code)} />
        </Box>
        <Text>
          <Strong>{rel.name}</Strong>
          {rel.releaseDate
            ? ` · due ${rel.releaseDate} · ${rel.daysLeft >= 0 ? `${rel.daysLeft} day(s) left` : `${-rel.daysLeft} day(s) overdue`}`
            : ' · no release date'}
          {` · ${data.totals.done}/${data.totals.issues} issues done`}
        </Text>
      </Stack>
    </Box>
  );
}

function Signals({ signals }) {
  const rows = signals.map((s) => ({
    key: s.id,
    cells: [
      { key: 'label', content: s.label },
      { key: 'status', content: <Lozenge appearance={SIGNAL_APPEARANCE[s.status]}>{SIGNAL_LABEL[s.status]}</Lozenge> },
      { key: 'impact', content: s.penalty ? `-${s.penalty}` : '0', sortKey: s.penalty },
      { key: 'detail', content: s.detail },
    ],
  }));
  return (
    <DynamicTable
      caption="Risk signals"
      head={{
        cells: [
          { key: 'label', content: 'Signal' },
          { key: 'status', content: 'Status' },
          { key: 'impact', content: 'Score impact', isSortable: true },
          { key: 'detail', content: 'Why' },
        ],
      }}
      rows={rows}
    />
  );
}

function TopRisks({ risks, siteUrl }) {
  if (!risks.length) return <Text>No risky issues — nice work.</Text>;
  const rows = risks.map((r) => ({
    key: r.key,
    cells: [
      { key: 'key', content: siteUrl ? <Link href={`${siteUrl}/browse/${r.key}`} openNewTab>{r.key}</Link> : r.key },
      { key: 'summary', content: r.summary },
      { key: 'owner', content: r.assignee || <Lozenge appearance="removed">Unassigned</Lozenge> },
      { key: 'why', content: r.reasons.join(' · ') },
    ],
  }));
  return (
    <DynamicTable
      caption="Riskiest issues"
      head={{
        cells: [
          { key: 'key', content: 'Issue' },
          { key: 'summary', content: 'Summary' },
          { key: 'owner', content: 'Owner' },
          { key: 'why', content: 'Why it is risky' },
        ],
      }}
      rows={rows}
    />
  );
}

function App() {
  const context = useProductContext();
  const projectKey = context?.extension?.project?.key;
  const [versionId, setVersionId] = useState(null);
  const [state, setState] = useState({ loading: true });
  const [publish, setPublish] = useState(null);

  const load = useCallback(
    async (vid) => {
      if (!projectKey) return;
      setState((s) => ({ ...s, loading: true }));
      const res = await invoke('getReadiness', { projectKey, versionId: vid });
      setState({ loading: false, ...res });
    },
    [projectKey]
  );

  useEffect(() => {
    load(versionId);
  }, [load, versionId]);

  const onPublish = async () => {
    setPublish({ busy: true });
    const res = await invoke('publishReport', { projectKey, versionId: versionId || state.data?.release?.id || null });
    setPublish({ busy: false, ...res });
  };

  if (!projectKey || (state.loading && !state.data)) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="medium" label="Loading" />
        <Text>Analyzing release readiness…</Text>
      </Inline>
    );
  }
  if (state.ok === false) {
    return (
      <SectionMessage appearance="error" title="ShipSure could not analyze this project">
        <Text>{state.error}</Text>
      </SectionMessage>
    );
  }
  const data = state.data;
  const options = data.versions
    .filter((v) => !v.released)
    .map((v) => ({ label: v.releaseDate ? `${v.name} (due ${v.releaseDate})` : v.name, value: v.id }));
  const selected = options.find((o) => o.value === (versionId || data.release.id)) || null;

  if (data.totals.issues === 0) {
    return (
      <Stack space="space.200">
        {options.length > 0 && (
          <Select options={options} value={selected} onChange={(o) => setVersionId(o ? o.value : null)} />
        )}
        <EmptyState
          header="Nothing to analyze yet"
          description="Add issues to a fix version (or start a sprint) and ShipSure will score how ready it is to ship."
        />
      </Stack>
    );
  }

  // the chart draws the first row at the bottom: sort ascending so the biggest loss is on top
  const chartData = data.signals
    .filter((s) => s.penalty > 0)
    .sort((a, b) => a.penalty - b.penalty)
    .map((s) => [s.label, s.penalty]);

  return (
    <Stack space="space.300">
      <Inline space="space.200" alignBlock="center" spread="space-between">
        <Box xcss={xcss({ width: '320px' })}>
          <Select
            inputId="version"
            options={options}
            value={selected}
            placeholder="Open sprint"
            onChange={(o) => setVersionId(o ? o.value : null)}
          />
        </Box>
        <Inline space="space.100">
          <Button onClick={() => load(versionId)} isDisabled={state.loading}>
            Refresh
          </Button>
          <Button appearance="primary" onClick={onPublish} isDisabled={publish?.busy}>
            {publish?.busy ? 'Publishing…' : 'Publish report to Confluence'}
          </Button>
        </Inline>
      </Inline>

      {publish && !publish.busy && publish.ok && (
        <SectionMessage appearance="success" title="Readiness report published">
          <Text>
            {publish.data.url ? (
              <Link href={publish.data.url} openNewTab>
                {publish.data.title}
              </Link>
            ) : (
              publish.data.title
            )}
          </Text>
        </SectionMessage>
      )}
      {publish && !publish.busy && publish.ok === false && (
        <SectionMessage appearance="error" title="Could not publish the report">
          <Text>{publish.error}</Text>
        </SectionMessage>
      )}

      <ScoreCard data={data} />

      <SectionMessage
        appearance={data.verdict.code === 'SHIP' ? 'success' : data.verdict.code === 'CAUTION' ? 'warning' : 'error'}
        title="What to do next"
      >
        <List type="ordered">
          {data.recommendations.map((r, i) => (
            <ListItem key={i}>{r}</ListItem>
          ))}
        </List>
      </SectionMessage>

      {chartData.length > 0 && (
        <HorizontalBarChart
          title="Where the confidence points went"
          data={chartData}
          xAccessor={0}
          yAccessor={1}
          height={260}
        />
      )}

      <Signals signals={data.signals} />

      <TopRisks risks={data.topRisks} siteUrl={state.siteUrl} />

      <Text size="small">Tip: ask the Rovo agent “Ship Captain” — “Can we ship {data.release.name}?”</Text>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
