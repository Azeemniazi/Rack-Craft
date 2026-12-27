import React from 'react';
import { Chassis, formatMoney } from './RackStudio';
import { getRoleInfo } from './equipmentInfo';
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  BoltIcon,
  CheckCircleIcon,
  CpuIcon,
  DollarIcon,
  MemoryIcon,
  ServerIcon,
  ShieldIcon,
  SparklesIcon,
  StorageIcon,
} from './Icons';

function RackPreviewElevation({ rack, catalog }) {
  const items = (rack?.items || [])
    .filter(item => item.start_u !== null && catalog[item.sku])
    .sort((a, b) => b.start_u - a.start_u)
    .slice(0, 10);

  return (
    <div className="compare-rack-visual" aria-hidden="true">
      <div className="compare-rack-rail">
        <div className="compare-rack-cap">RACKCRAFT</div>
        <div className="compare-rack-bay">
          {items.map(item => {
            const spec = catalog[item.sku];
            return (
              <div
                key={item.id}
                className="compare-chassis-row"
                style={{ height: spec.u >= 3 ? '24px' : spec.u === 2 ? '19px' : '14px' }}
              >
                <Chassis spec={spec} compact />
              </div>
            );
          })}
          {!items.length && <div className="compare-empty-bay">Empty</div>}
        </div>
      </div>
    </div>
  );
}

function tradeoffNote(name, valid, issues) {
  if (!valid && issues?.length) return issues[0].message;
  if (name === 'Lowest cost') return 'Tighter capacity margin, lower upfront spend.';
  if (name === 'Balanced') return 'Recommended balance of N+1 headroom, power, and cost.';
  if (name === 'Most headroom') return 'Higher cost & power draw with maximum expansion room.';
  return 'Deterministic baseline sizing reference.';
}

export default function Compare({ results, requirements, catalog, onSelect }) {
  const options = results.baseline ? [...results.options, results.baseline] : results.options;
  const isAi = results.provider && results.provider !== 'rule-based';

  return (
    <section className="fade-in">
      <div className="compare-shell">
        <aside className="panel compare-recap">
          <div className="recap-head">
            <span className="eyebrow">Active brief</span>
            <h2>{requirements?.project || 'Rack design'}</h2>
            <div className="engine-tag">
              <SparklesIcon size={13} />
              <span>{isAi ? `${results.provider} · ${results.model}` : 'Rule-based sizing'}</span>
            </div>
          </div>

          <div className="recap-list">
            <div><span><CpuIcon size={15} /> Compute</span><strong>{results.demand.cpu.toLocaleString()} vCPU</strong></div>
            <div><span><MemoryIcon size={15} /> Memory</span><strong>{results.demand.ram_gb.toLocaleString()} GB</strong></div>
            <div><span><StorageIcon size={15} /> Storage</span><strong>{Number(results.demand.storage_tb).toLocaleString()} TB</strong></div>
            <div><span><ServerIcon size={15} /> Racks</span><strong>{requirements?.rack_count ?? '—'}</strong></div>
            <div><span><BoltIcon size={15} /> Power cap</span><strong>{requirements?.rack_power_kw ?? '—'} kW / rack</strong></div>
            <div><span><DollarIcon size={15} /> Budget</span><strong>{formatMoney(requirements?.budget_usd ?? 0)}</strong></div>
            <div>
              <span><ShieldIcon size={15} /> Resilience</span>
              <strong>{requirements?.n_plus_one ? 'N+1 HA' : 'Standard'}</strong>
            </div>
          </div>

          <div className="recap-tip">
            <CheckCircleIcon size={16} />
            <p>
              All totals and checks are verified deterministically by Python against the 29-SKU hardware catalogue.
            </p>
          </div>
        </aside>

        <div className="compare-main">
          <div className="page-heading">
            <span className="eyebrow">Step 2 of 5 · Compare alternatives</span>
            <h1>Compare designs</h1>
            <p>
              Review generated options side-by-side and choose one to assemble and customize in Rack Studio.
            </p>
          </div>

          <div className="step-guide-strip">
            <strong>Step guide:</strong> Each option includes servers plus required infrastructure (switches, PDUs, cabinets). Click <em>Open in Rack Studio</em> on your preferred option to see every chassis and its role.
          </div>

          {results.warning && (
            <div className="warning-box" role="status" style={{ marginBottom: '12px' }}>
              <strong><AlertTriangleIcon size={14} /> AI fallback active</strong>
              <p>{results.warning}</p>
            </div>
          )}

          <div className="compare-grid">
            {options.map(option => {
              const isRecommended = option.name === 'Balanced' && option.valid;
              const isReference = option.name === 'Rule-based reference';
              const hostCount = option.design.racks
                .flatMap(r => r.items)
                .filter(i => ['compute', 'storage', 'accelerator'].includes(catalog[i.sku]?.category)).length;
              const hasPhysical = option.report.issues.some(i => i.physical);
              const roleCounts = option.design.racks.flatMap(r => r.items).reduce((acc, item) => {
                const cat = catalog[item.sku]?.category;
                if (cat) acc[cat] = (acc[cat] || 0) + 1;
                return acc;
              }, {});

              return (
                <article
                  key={option.name}
                  className={`panel compare-card${isRecommended ? ' recommended' : ''}${isReference ? ' reference' : ''}`}
                >
                  <div className="compare-card-top">
                    <div className="compare-title-row">
                      <h2>{option.name}</h2>
                      {isRecommended && <span className="pill mint">Recommended</span>}
                      {isReference && <span className="pill slate">Baseline</span>}
                      {!isRecommended && !isReference && (
                        <span className={`pill ${option.valid ? 'mint' : 'amber'}`}>
                          {option.valid ? 'Valid' : 'Draft'}
                        </span>
                      )}
                    </div>
                    <p className="compare-subtitle">
                      {isReference
                        ? 'Deterministic sizing reference for comparison.'
                        : option.name === 'Lowest cost'
                          ? 'Meets requirements at the lowest estimated cost.'
                          : option.name === 'Balanced'
                            ? 'Optimal mix of headroom, power, and budget.'
                            : 'Maximum capacity for future cluster growth.'}
                    </p>
                  </div>

                  <RackPreviewElevation rack={option.design.racks[0]} catalog={catalog} />

                  <div className="role-summary-strip">
                    {Object.entries(roleCounts).map(([cat, qty]) => {
                      const role = getRoleInfo(cat);
                      return (
                        <span key={cat} className={`role-pill ${role.colorClass}`} title={role.purpose}>
                          {qty}× {role.short}
                        </span>
                      );
                    })}
                  </div>

                  <div className="compare-stats">
                    <div><span><ServerIcon size={14} /> Hosts</span><strong>{hostCount}</strong></div>
                    <div><span><CpuIcon size={14} /> Total vCPU</span><strong>{option.report.totals.cpu.toLocaleString()}</strong></div>
                    <div><span><MemoryIcon size={14} /> Total RAM</span><strong>{option.report.totals.ram_gb.toLocaleString()} GB</strong></div>
                    <div><span><StorageIcon size={14} /> Storage</span><strong>{Number(option.report.totals.storage_tb.toFixed(1))} TB</strong></div>
                    <div><span><BoltIcon size={14} /> Peak power</span><strong>{(option.report.totals.watts / 1000).toFixed(2)} kW</strong></div>
                    <div><span><ShieldIcon size={14} /> N-1 vCPU</span><strong>{option.report.surviving.cpu.toLocaleString()}</strong></div>
                    <div className="cost-row">
                      <span><DollarIcon size={14} /> Est. cost</span>
                      <strong className={isRecommended ? 'cost-badge' : ''}>{formatMoney(option.report.totals.cost)}</strong>
                    </div>
                  </div>

                  <div className={`compare-note ${option.valid ? 'ok' : 'warn'}`}>
                    {option.valid ? <CheckCircleIcon size={15} /> : <AlertTriangleIcon size={15} />}
                    <span>{tradeoffNote(option.name, option.valid, option.report.issues)}</span>
                  </div>

                  {option.repair_trace?.length > 0 && (
                    <details className="trace-box">
                      <summary>
                        AI validation trace · {option.repair_trace.length} attempt{option.repair_trace.length === 1 ? '' : 's'}
                      </summary>
                      {option.repair_trace.map(attempt => (
                        <div className="trace-step" key={attempt.attempt}>
                          <div className="trace-step-head">
                            <strong>Attempt {attempt.attempt} · {attempt.valid ? 'Valid' : 'Fixed on retry'}</strong>
                            <small className="mono">
                              {attempt.latency_ms !== undefined ? `${Math.round(attempt.latency_ms)} ms` : ''}
                              {attempt.tokens ? ` · ${attempt.tokens} tok` : ''}
                            </small>
                          </div>
                          {attempt.issues?.length > 0 && (
                            <ul>{attempt.issues.map((issue, idx) => <li key={idx}>{issue.message}</li>)}</ul>
                          )}
                        </div>
                      ))}
                    </details>
                  )}

                  <button
                    className={isRecommended ? 'primary compare-cta' : 'secondary compare-cta'}
                    disabled={hasPhysical}
                    onClick={() => onSelect(option)}
                  >
                    Open in Rack Studio <ArrowRightIcon size={16} />
                  </button>
                </article>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
