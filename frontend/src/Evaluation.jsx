import React, { useEffect, useState } from 'react';
import { read } from './api';
import { formatMoney } from './RackStudio';

function ConvergenceChart({ convergence = [], cases = 0 }) {
  if (!convergence.length || !cases) return null;
  const width = 420;
  const height = 175;
  const padL = 42;
  const padR = 20;
  const padT = 18;
  const padB = 34;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const pcts = convergence.map(v => (100 * v) / cases);
  const stepX = convergence.length > 1 ? innerW / (convergence.length - 1) : 0;
  const pts = pcts.map((pct, i) => ({
    x: padL + i * stepX,
    y: padT + innerH * (1 - pct / 100),
    pct,
    label: `Retry ${i}`,
  }));
  const line = pts.map(p => `${p.x},${p.y}`).join(' ');
  const area = `${padL},${padT + innerH} ${line} ${pts[pts.length - 1].x},${padT + innerH}`;
  return (
    <div className="panel chart-card">
      <h3>Repair convergence</h3>
      <p>Share of scenarios passing all checks by attempt</p>
      <svg viewBox={`0 0 ${width} ${height}`} className="eval-svg" role="img" aria-label="Repair convergence curve">
        {[0, 25, 50, 75, 100].map(tick => {
          const y = padT + innerH * (1 - tick / 100);
          return (
            <g key={tick}>
              <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="#2a3539" strokeWidth="1" />
              <text x={padL - 8} y={y + 3.5} textAnchor="end" fontSize="9.5" fill="#9fb0b2">{tick}%</text>
            </g>
          );
        })}
        <polygon points={area} fill="rgba(131, 228, 189, 0.14)" />
        <polyline points={line} fill="none" stroke="#83e4bd" strokeWidth="2.5" strokeLinejoin="round" />
        {pts.map((p, i) => (
          <g key={i}>
            <circle cx={p.x} cy={p.y} r="4.5" fill="#0e1314" stroke="#83e4bd" strokeWidth="2.2" />
            <text x={p.x} y={p.y - 10} textAnchor="middle" fontSize="10" fontWeight="700" fill="#e9f3f0">
              {p.pct.toFixed(1)}%
            </text>
            <text x={p.x} y={height - 10} textAnchor="middle" fontSize="9.5" fill="#9fb0b2">
              {i === 0 ? 'Initial' : `Repair ${i}`}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

function ViolationChart({ summary = [] }) {
  const single = summary.find(r => r.method === 'Single model attempt');
  const repaired = summary.find(r => r.method === 'Validated model + repair');
  const keys = Array.from(new Set([
    ...Object.keys(single?.violations || {}),
    ...Object.keys(repaired?.violations || {}),
  ])).sort((a, b) =>
    ((single?.violations?.[b] || 0) + (repaired?.violations?.[b] || 0)) -
    ((single?.violations?.[a] || 0) + (repaired?.violations?.[a] || 0)));

  if (!keys.length) {
    return (
      <div className="panel chart-card">
        <h3>Violation breakdown</h3>
        <p>No violations recorded for this filter.</p>
      </div>
    );
  }
  const maxVal = Math.max(
    1,
    ...keys.map(k => Math.max(single?.violations?.[k] || 0, repaired?.violations?.[k] || 0)),
  );
  return (
    <div className="panel chart-card">
      <div className="chart-head">
        <div>
          <h3>Violation breakdown</h3>
          <p>Single attempt vs validated model + repair</p>
        </div>
        <div className="chart-legend">
          <span><i className="single" />Single</span>
          <span><i className="repaired" />Repaired</span>
        </div>
      </div>
      <div className="vbar-list">
        {keys.map(code => {
          const s = single?.violations?.[code] || 0;
          const r = repaired?.violations?.[code] || 0;
          return (
            <div className="vbar-row" key={code}>
              <span className="vbar-code">{code.replaceAll('_', ' ')}</span>
              <div className="vbar-tracks">
                <div className="vbar-line">
                  <i className="single" style={{ width: `${(s / maxVal) * 100}%` }} />
                  <em>{s}</em>
                </div>
                <div className="vbar-line">
                  <i className="repaired" style={{ width: `${(r / maxVal) * 100}%` }} />
                  <em>{r}</em>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function CrossModelMatrix({ runs, selectedRun, onSelect }) {
  if (!runs || runs.length < 2) return null;
  const rows = [];
  const ruleSource = runs.find(r => r.summary?.some(s => s.method === 'Rule-based sizing'));
  const ruleRow = ruleSource?.summary?.find(s => s.method === 'Rule-based sizing');
  if (ruleRow) {
    rows.push({
      key: 'rule-based',
      slug: null,
      label: 'Rule-based sizing (deterministic)',
      badge: 'Baseline',
      singlePct: ruleRow.validity_pct,
      repairedPct: ruleRow.validity_pct,
      lift: 0,
      cost: ruleRow.mean_valid_cost_usd,
      power: ruleRow.mean_valid_power_kw,
      latency: ruleRow.median_latency_ms,
      cases: ruleRow.cases,
    });
  }
  for (const run of runs) {
    const single = run.summary?.find(s => s.method === 'Single model attempt');
    const repaired = run.summary?.find(s => s.method === 'Validated model + repair');
    if (!single || !repaired) continue;
    const modelLow = String(run.model || '').toLowerCase();
    const badge = run.mock
      ? 'Synthetic mock'
      : run.provider === 'groq'
        ? (modelLow.includes('120b') ? 'Cloud 120B' : 'Cloud AI')
        : modelLow.includes('7b')
          ? 'Local 7B'
          : modelLow.includes('3b')
            ? 'Local 3B'
            : modelLow.includes('14b')
              ? 'Local 14B'
              : `Local ${run.provider}`;
    rows.push({
      key: run.slug,
      slug: run.slug,
      label: `${run.provider} · ${run.model}`,
      badge,
      singlePct: single.validity_pct,
      repairedPct: repaired.validity_pct,
      lift: Number((repaired.validity_pct - single.validity_pct).toFixed(1)),
      cost: repaired.mean_valid_cost_usd,
      power: repaired.mean_valid_power_kw,
      latency: repaired.median_latency_ms,
      cases: run.cases,
    });
  }
  if (rows.length < 2) return null;
  return (
    <div className="panel matrix-card">
      <div className="matrix-head">
        <div>
          <h2>Cross-model comparison</h2>
          <p>Side-by-side validity, repair lift, cost, power, and speed across every saved benchmark run.</p>
        </div>
      </div>
      <div className="matrix-table-wrap">
        <table className="matrix-table">
          <thead>
            <tr>
              <th>Model / Engine</th>
              <th>Cases</th>
              <th>Single-shot (%)</th>
              <th>With repair (%)</th>
              <th>Repair lift</th>
              <th>Mean valid cost</th>
              <th>Mean power</th>
              <th>Median latency</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr
                key={row.key}
                className={row.slug && row.slug === selectedRun ? 'selected-run' : ''}
                onClick={() => row.slug && onSelect(row.slug)}
                style={{ cursor: row.slug ? 'pointer' : 'default' }}
              >
                <th>
                  <span className="matrix-label">{row.label}</span>
                  <span className={`pill ${row.badge === 'Cloud 120B' ? 'mint' : 'slate'}`}>{row.badge}</span>
                </th>
                <td>{row.cases}</td>
                <td>{row.singlePct.toFixed(1)}%</td>
                <td><strong className={row.repairedPct >= 80 ? 'text-mint' : ''}>{row.repairedPct.toFixed(1)}%</strong></td>
                <td>
                  {row.lift > 0 ? <span className="pill mint">+{row.lift} pp</span> : '—'}
                </td>
                <td>{row.cost === null ? '—' : formatMoney(row.cost)}</td>
                <td>{row.power === null ? '—' : `${row.power} kW`}</td>
                <td className="mono">{row.latency} ms</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function Evaluation({ engines }) {
  const [results, setResults] = useState(null);
  const [runs, setRuns] = useState([]);
  const [selectedRun, setSelectedRun] = useState('latest');
  const [mode, setMode] = useState(engines?.model_available ? 'configured' : 'mock');
  const [tier, setTier] = useState('All workloads');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (engines?.model_available) setMode('configured');
  }, [engines?.model_available]);

  useEffect(() => {
    let active = true;
    Promise.all([
      read('/evaluation/latest').catch(() => null),
      read('/evaluation/runs').catch(() => []),
    ]).then(([latestData, runList]) => {
      if (!active) return;
      setResults(latestData);
      setRuns(runList || []);
      if (latestData && runList?.length) {
        const match = runList.find(r => r.provider === latestData.provider && r.model === latestData.model && r.cases === latestData.cases);
        if (match) setSelectedRun(match.slug);
      }
    }).catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, []);

  async function selectRun(slug) {
    setSelectedRun(slug);
    setTier('All workloads');
    setError('');
    try {
      const data = slug === 'latest' ? await read('/evaluation/latest') : await read('/evaluation/runs/' + slug);
      setResults(data);
    } catch (err) { setError(err.message); }
  }

  async function run() {
    setPending(true);
    setError('');
    try {
      setResults(await read('/evaluation/run', { limit: 5, mode }));
      setSelectedRun('latest');
      setTier('All workloads');
    } catch (err) { setError(err.message); }
    finally { setPending(false); }
  }

  const summary = tier === 'All workloads' ? results?.summary : results?.tiers[tier];
  const rows = results?.rows.filter(row => tier === 'All workloads' || row.tier === tier);
  return <section className="fade-in">
    <div className="page-heading studio-heading"><div><span className="eyebrow">Evidence &amp; benchmarks</span>
      <h1>Evaluation</h1><p>Compare rule-based sizing, single-shot LLM output, and validated repair against identical checks.</p></div>
      <div className="actions">
        {runs.length > 0 && (
          <label className="field"><span>Saved benchmark</span>
            <select value={selectedRun} onChange={event => selectRun(event.target.value)} disabled={pending}>
              {runs.map(item => (
                <option key={item.slug} value={item.slug}>
                  {item.provider} / {item.model} ({item.cases}{item.mock ? ' · mock' : ''})
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="field"><span>Live check</span>
          <select value={mode} onChange={event => setMode(event.target.value)} disabled={pending}>
            <option value="mock">Offline mock</option><option value="configured">Configured provider</option>
          </select></label>
        <button className="primary" onClick={run} disabled={pending}>{pending ? 'Evaluating…' : 'Run five scenarios'}</button>
      </div>
    </div>
    {error && <div className="error-banner" role="alert">{error}</div>}
    <CrossModelMatrix runs={runs} selectedRun={selectedRun} onSelect={selectRun} />
    {!results ? <div className="panel"><p>Run five scenarios to populate the comparison.</p></div> : <>
      <div className="panel eval-toolbar">
        <div><strong>{results.provider} · {results.model} · {results.cases} scenarios</strong>
          <p>{results.mock ? 'Synthetic model outputs exercise the repair pipeline.' : 'Model results use the configured provider without baseline answer leakage.'}</p></div>
        <label className="field"><span>Workload tier</span><select value={tier} onChange={e => setTier(e.target.value)}>
          {['All workloads', ...Object.keys(results.tiers)].map(key => <option key={key} value={key}>{key.replaceAll('_', ' ')}</option>)}
        </select></label>
      </div>
      <div className="compare eval-summary">
        {summary.map(row => <div className="panel compare-card" key={row.method}>
          <h2>{row.method}</h2><strong className="option-cost">{row.validity_pct}%</strong>
          <progress value={row.validity_pct} max="100" aria-label={row.method + ' validity'} />
          <div className="kv"><span>Valid designs</span><strong>{row.valid} / {row.cases}</strong></div>
          <div className="kv"><span>Mean valid cost</span><strong>{row.mean_valid_cost_usd === null ? '—' : formatMoney(row.mean_valid_cost_usd)}</strong></div>
          <div className="kv"><span>Mean valid power</span><strong>{row.mean_valid_power_kw === null ? '—' : row.mean_valid_power_kw + ' kW'}</strong></div>
          <div className="kv"><span>Median elapsed</span><strong>{row.median_latency_ms} ms</strong></div>
        </div>)}
      </div>
      <div className="eval-charts">
        {tier === 'All workloads' && <ConvergenceChart convergence={results.convergence} cases={results.cases} />}
        <ViolationChart summary={summary} />
      </div>
      <div className="panel bill"><h2>Scenario results</h2>
        <table>
          <thead><tr><th>Scenario</th><th>Method</th><th>Status</th><th>Cost</th><th>Power</th><th>Repairs</th><th>Elapsed</th><th>Issues</th></tr></thead>
          <tbody>{rows.map(row => <tr key={row.scenario + row.method}>
            <th>{row.scenario}</th>
            <td>{row.method}</td>
            <td><span className={'pill ' + (row.valid ? 'mint' : 'amber')}>{row.valid ? 'Valid' : 'Invalid'}</span></td>
            <td>{row.cost_usd === null ? '—' : formatMoney(row.cost_usd)}</td>
            <td>{row.power_kw === null ? '—' : row.power_kw.toFixed(2) + ' kW'}</td>
            <td>{row.repair_attempts}</td>
            <td>{row.latency_ms} ms</td>
            <td>{row.issues?.length ? row.issues.join(', ') : '—'}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </>}
  </section>;
}
