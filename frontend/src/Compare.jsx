import React, { useState } from 'react';
import { formatMoney } from './RackStudio';
import { StudioElevation } from './StudioArtwork';
import { ArrowRightIcon, CheckIcon } from './Icons';

export default function Compare({ results, requirements, catalog, onSelect, onAdjustBudget }) {
  const [selected, setSelected] = useState('Balanced');
  const [showReference, setShowReference] = useState(false);
  const options = showReference && results.baseline
    ? [...results.options, results.baseline]
    : results.options;
  const active = options.find(option => option.name === selected)
    ?? options.find(option => option.valid) ?? options[0];
  if (!active) return null;

  const budgetUsd = Number(requirements?.budget_usd || 0);
  const guidance = results.budget_guidance;
  const formatBudgetDelta = cost => {
    if (!budgetUsd) return null;
    const delta = Math.round(cost - budgetUsd);
    if (delta > 0) {
      return <small className="budget-delta-over">{formatMoney(delta)} over</small>;
    }
    return <small className="budget-delta-ok">{formatMoney(Math.abs(delta))} under</small>;
  };

  const rows = [
    ['Estimated cost', option => (
      <span className="compare-cost-cell">
        <span>{formatMoney(option.report.totals.cost)}</span>
        {formatBudgetDelta(option.report.totals.cost)}
      </span>
    )],
    ['Equipment load', option => ((option.report.totals.watts || 0) / 1000).toFixed(2) + ' kW'],
    ['Compute', option => option.report.totals.cpu.toLocaleString() + ' vCPU'],
    ['Memory', option => option.report.totals.ram_gb.toLocaleString() + ' GB'],
    ['Raw storage', option => Number(option.report.totals.storage_tb.toFixed(2)).toLocaleString() + ' TB'],
    ['Host loss check', option => !requirements?.n_plus_one
      ? 'Not requested'
      : option.report.issues.some(issue => issue.code === 'n_plus_one')
        ? <span className="premium-warning">Needs review</span>
        : <span className="premium-pass"><CheckIcon size={15} /> Pass</span>],
    ['Design checks', option => option.valid
      ? <span className="premium-pass"><CheckIcon size={15} /> Pass</span>
      : <span className="premium-warning">Draft · {option.report.issues.length} checks</span>],
  ];
  const physical = active.report.issues.some(issue => issue.physical);

  return (
    <section className="premium-comparison">
      <div className="page-heading"><h1>Compare rack designs</h1></div>
      {results.warning && <p className="premium-notice" role="status">{results.warning}</p>}
      {guidance && !guidance.feasible && (
        <div className="budget-banner" role="alert">
          <div className="budget-banner-text">
            <strong>{guidance.min_feasible_cost ? 'Budget below minimum feasible hardware cost' : 'Design constraints blocked'}</strong>
            <p>{guidance.message}</p>
          </div>
          {guidance.min_feasible_cost && guidance.recommended_budget_usd && onAdjustBudget && (
            <button
              type="button"
              className="primary budget-adjust-btn"
              onClick={() => onAdjustBudget(guidance.recommended_budget_usd)}
            >
              Adjust budget to {formatMoney(guidance.recommended_budget_usd)} &amp; re-compare
            </button>
          )}
        </div>
      )}
      <div className="premium-table-frame">
        <table aria-label="Rack design comparison">
          <thead><tr>
            <th scope="col" className="comparison-metric-label">Metric</th>
            {options.map(option => (
              <th key={option.name} scope="col" className={option.name === active.name ? 'chosen' : ''}>
                <button type="button" onClick={() => setSelected(option.name)}
                  aria-pressed={option.name === active.name} className="premium-design-select">
                  <div className="compare-rack-visual" aria-hidden="true">
                    {option.design.racks.slice(0, 2).map(rack => <StudioElevation key={rack.id}
                      rack={rack} catalog={catalog} rackUnits={requirements?.rack_units} />)}
                  </div>
                  <span>{option.name}</span>
                </button>
              </th>
            ))}
          </tr></thead>
          <tbody>{rows.map(([label, value]) => (
            <tr key={label}><th scope="row">{label}</th>
              {options.map(option => (
                <td key={option.name} className={option.name === active.name ? 'chosen' : ''}>{value(option)}</td>
              ))}
            </tr>
          ))}</tbody>
        </table>
      </div>
      <div className="premium-comparison-footer">
        <div className="premium-compare-tools">
          {results.baseline && <button type="button" className="ghost-btn" aria-pressed={showReference}
            onClick={() => setShowReference(value => !value)}>
            {showReference ? 'Hide rule-based reference' : 'Show rule-based reference'}
          </button>}
          {(active.repair_trace?.length > 0 || active.report.issues.length > 0) && (
            <details className="premium-disclosure"><summary>Validation details</summary>
              {active.report.issues.length > 0 && <ul>{active.report.issues.map((issue, i) => <li key={i}>{issue.message}</li>)}</ul>}
              {active.repair_trace?.map(attempt => <div className="trace-step" key={attempt.attempt}>
                <strong>Attempt {attempt.attempt} · {attempt.valid ? 'Pass' : 'Needs review'}</strong>
                {attempt.issues?.length > 0 && <ul>{attempt.issues.map((issue, i) => <li key={i}>{issue.message}</li>)}</ul>}
              </div>)}
            </details>
          )}
        </div>
        <button className="primary" disabled={physical} onClick={() => onSelect(active)}>
          Open Rack Studio <ArrowRightIcon size={17} />
        </button>
      </div>
    </section>
  );
}
