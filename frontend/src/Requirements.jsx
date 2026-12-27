import React, { useMemo, useState } from 'react';
import { read } from './api';
import {
  ArrowRightIcon,
  BoltIcon,
  CheckCircleIcon,
  CpuIcon,
  DollarIcon,
  MemoryIcon,
  PlusIcon,
  ServerIcon,
  ShieldIcon,
  SlidersIcon,
  StorageIcon,
  TrashIcon,
} from './Icons';

export const initialRequirements = {
  project: 'Branch virtualization',
  mode: 'totals',
  rack_count: 2,
  rack_units: 42,
  cabinet_sku: 'apc-er6202',
  budget_usd: 115000,
  rack_power_kw: 9,
  n_plus_one: true,
  dual_network: false,
  ups: false,
  totals: { cpu: 192, ram_gb: 768, storage_tb: 24 },
  profiles: [
    { name: 'Application VMs', count: 32, cpu: 4, ram_gb: 16, storage_tb: 0.5 },
    { name: 'Database VMs', count: 8, cpu: 8, ram_gb: 32, storage_tb: 1 },
  ],
};

export function NumberField({ label, value, change, min = 0, step = 1, max, suffix }) {
  return (
    <label className="field">
      <span>{label}</span>
      <span className="input-wrap">
        <input
          type="number"
          required
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={event => change(event.target.value === '' ? '' : Number(event.target.value))}
        />
        {suffix && <span className="suffix">{suffix}</span>}
      </span>
    </label>
  );
}

export function workload(req) {
  if (req.mode === 'totals') return req.totals;
  return req.profiles.reduce(
    (totals, row) => ({
      cpu: totals.cpu + row.cpu * row.count,
      ram_gb: totals.ram_gb + row.ram_gb * row.count,
      storage_tb: totals.storage_tb + row.storage_tb * row.count,
    }),
    { cpu: 0, ram_gb: 0, storage_tb: 0 },
  );
}

function StylizedRackStack({ rackCount = 2 }) {
  const shown = Math.max(1, Math.min(3, rackCount || 1));
  return (
    <div className="hero-rack-preview" aria-hidden="true">
      {Array.from({ length: shown }, (_, rIdx) => (
        <div key={rIdx} className={`hero-rack-unit ${rIdx === 0 ? 'primary-rack' : 'back-rack'}`}>
          <div className="hero-rack-top">RACK {rIdx + 1}</div>
          <div className="hero-rack-body">
            <i className="sw" />
            <i className="srv" />
            <i className="srv" />
            <i className="srv" />
            <i className="str" />
          </div>
        </div>
      ))}
      {rackCount > 3 && <span className="hero-rack-more">+{rackCount - 3} more</span>}
    </div>
  );
}

export default function Requirements({
  value, onChange, onGenerate, onCancelGenerate, onGenerateRuleBased, genSeconds = 0, busy, scenarios = [], catalog = {}, engines, engine, setEngine,
}) {
  const [brief, setBrief] = useState('');
  const [parsing, setParsing] = useState(false);
  const [parseMessage, setParseMessage] = useState('');
  const [parseError, setParseError] = useState('');
  const [estimating, setEstimating] = useState(false);
  const [estimateMsg, setEstimateMsg] = useState('');
  const [estimateErr, setEstimateErr] = useState('');

  async function autoFitBudget() {
    setEstimating(true);
    setEstimateErr('');
    setEstimateMsg('');
    try {
      const est = await read('/requirements/estimate', value);
      if (est.recommended_budget_usd) {
        onChange({ ...value, budget_usd: est.recommended_budget_usd });
        setEstimateMsg(`Set budget to $${Number(est.recommended_budget_usd).toLocaleString()} (min feasible $${Number(est.min_feasible_cost).toLocaleString()}).`);
      } else {
        setEstimateErr(est.message || 'Could not compute a feasible budget for these constraints.');
      }
    } catch (err) {
      setEstimateErr(err.message);
    } finally {
      setEstimating(false);
    }
  }

  async function parseBriefPrompt(textOverride) {
    const promptText = (textOverride ?? brief).trim();
    if (!promptText) return;
    setParsing(true);
    setParseError('');
    setParseMessage('');
    try {
      const result = await read('/requirements/parse', { prompt: promptText });
      onChange({ ...initialRequirements, ...result.requirements });
      setParseMessage(`${result.summary} (${result.provider} / ${result.model})`);
    } catch (err) {
      setParseError(err.message);
    } finally {
      setParsing(false);
    }
  }

  const set = (key, entry) => onChange({ ...value, [key]: entry });
  const totals = workload(value);
  const updateProfile = (index, key, entry) => {
    set('profiles', value.profiles.map((row, i) => (i === index ? { ...row, [key]: entry } : row)));
  };

  const groupedScenarios = useMemo(() => {
    const groups = {};
    for (const s of scenarios) {
      const label = s.tier.replaceAll('_', ' ').replace(/\b\w/g, c => c.toUpperCase());
      if (!groups[label]) groups[label] = [];
      groups[label].push(s);
    }
    return Object.entries(groups);
  }, [scenarios]);

  const enclosures = Object.values(catalog).filter(item => item.category === 'enclosure');
  const activeEnclosure = enclosures.find(e => e.id === value.cabinet_sku);
  const fitsEmptyFloor = activeEnclosure ? activeEnclosure.depth_m <= 1.05 : true;

  const infraFloor = useMemo(() => {
    const items = Object.values(catalog);
    if (!items.length) return 0;
    const enc = catalog[value.cabinet_sku];
    const pdu = catalog['rc-p12'];
    const switches = items.filter(i => i.category === 'network');
    const minSwitch = switches.length ? switches.reduce((a, b) => (a.price <= b.price ? a : b)) : null;
    const ups = value.ups ? catalog['rc-u6'] : null;
    const mult = value.dual_network ? 2 : 1;
    const perRack = (enc?.price || 0) + (pdu?.price || 0) * mult + (minSwitch?.price || 0) * mult + (ups?.price || 0);
    return perRack * Math.max(1, Number(value.rack_count) || 1);
  }, [catalog, value.cabinet_sku, value.dual_network, value.ups, value.rack_count]);

  return (
    <section className="requirements fade-in">
      <form
        className="requirement-grid"
        onSubmit={event => {
          event.preventDefault();
          onGenerate();
        }}
      >
        <div className="panel input-panel">
          <div className="premium-brief">
            <label className="field">
              <span>Request brief</span>
              <textarea rows={4} aria-label="Natural language workload brief"
                placeholder="Describe the workload, rack count, power limit, and budget."
                value={brief} disabled={busy || parsing} onChange={event => setBrief(event.target.value)} />
            </label>
            <button type="button" className="ghost-btn"
              disabled={busy || parsing || brief.trim().length < 5}
              onClick={() => parseBriefPrompt()}>{parsing ? 'Reading brief…' : 'Fill requirements from brief'}</button>
            {parseMessage && <div className="brief-feedback ok" role="status">{parseMessage}</div>}
            {parseError && <div className="brief-feedback warn" role="alert">{parseError}</div>}
          </div>
          <div className="req-top-row">
            <label className="field">
              <span>Project name</span>
              <input
                value={value.project}
                maxLength={100}
                required
                placeholder="e.g., Branch virtualization cluster"
                onChange={event => set('project', event.target.value)}
              />
            </label>
            {groupedScenarios.length > 0 && (
              <label className="field">
                <span>Quick preset</span>
                <select
                  value=""
                  disabled={busy}
                  onChange={event => {
                    const selection = scenarios.find(item => item.id === event.target.value);
                    if (selection) {
                      onChange({
                        ...initialRequirements,
                        ...selection.requirements,
                        cabinet_sku: value.cabinet_sku || initialRequirements.cabinet_sku,
                        profiles: initialRequirements.profiles,
                      });
                    }
                  }}
                >
                  <option value="">Load a scenario preset…</option>
                  {groupedScenarios.map(([tierLabel, list]) => (
                    <optgroup key={tierLabel} label={tierLabel}>
                      {list.map(scenario => (
                        <option key={scenario.id} value={scenario.id}>
                          {scenario.requirements.project} ({scenario.requirements.rack_count}R · {scenario.requirements.totals.cpu}c · {scenario.requirements.totals.ram_gb}GB)
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
            )}
          </div>

          <div className="section-head">
            <div>
              <h2>Workload</h2>
            </div>
            <div className="segment" aria-label="Input mode">
              {[['totals', 'Direct totals'], ['profiles', 'VM profiles']].map(([mode, label]) => (
                <button
                  type="button"
                  key={mode}
                  aria-pressed={value.mode === mode}
                  className={value.mode === mode ? 'selected' : ''}
                  onClick={() => set('mode', mode)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {value.mode === 'totals' ? (
            <div className="field-grid">
              <NumberField
                label="Compute"
                value={value.totals.cpu}
                step={1}
                suffix="vCPU"
                change={entry => set('totals', { ...value.totals, cpu: entry })}
              />
              <NumberField
                label="Memory"
                value={value.totals.ram_gb}
                step={1}
                suffix="GB"
                change={entry => set('totals', { ...value.totals, ram_gb: entry })}
              />
              <NumberField
                label="Storage (raw)"
                value={value.totals.storage_tb}
                step={0.1}
                suffix="TB"
                change={entry => set('totals', { ...value.totals, storage_tb: entry })}
              />
            </div>
          ) : (
            <div className="profiles">
              <div className="profile-header" aria-hidden="true">
                <span>VM group</span>
                <span>VMs</span>
                <span>vCPU/VM</span>
                <span>GB/VM</span>
                <span>TB/VM</span>
                <span />
              </div>
              {value.profiles.map((row, index) => (
                <div className="profile" key={index}>
                  <input
                    required
                    aria-label="Profile name"
                    value={row.name}
                    maxLength={100}
                    onChange={event => updateProfile(index, 'name', event.target.value)}
                  />
                  <input
                    type="number"
                    required
                    min={1}
                    aria-label="VM count"
                    value={row.count}
                    onChange={event => updateProfile(index, 'count', event.target.value === '' ? '' : Number(event.target.value))}
                  />
                  <input
                    type="number"
                    required
                    min={0}
                    aria-label="vCPU per VM"
                    value={row.cpu}
                    onChange={event => updateProfile(index, 'cpu', event.target.value === '' ? '' : Number(event.target.value))}
                  />
                  <input
                    type="number"
                    required
                    min={0}
                    aria-label="RAM GB per VM"
                    value={row.ram_gb}
                    onChange={event => updateProfile(index, 'ram_gb', event.target.value === '' ? '' : Number(event.target.value))}
                  />
                  <input
                    type="number"
                    required
                    min={0}
                    step={0.01}
                    aria-label="Storage TB per VM"
                    value={row.storage_tb}
                    onChange={event => updateProfile(index, 'storage_tb', event.target.value === '' ? '' : Number(event.target.value))}
                  />
                  <button
                    aria-label={'Remove profile ' + row.name}
                    type="button"
                    className="icon-button danger-ghost"
                    disabled={value.profiles.length === 1}
                    onClick={() => set('profiles', value.profiles.filter((_, i) => i !== index))}
                  >
                    <TrashIcon size={15} />
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="secondary add-profile-btn"
                onClick={() =>
                  set('profiles', [
                    ...value.profiles,
                    { name: 'Worker VMs', count: 8, cpu: 4, ram_gb: 16, storage_tb: 0.5 },
                  ])
                }
              >
                <PlusIcon size={15} /> Add VM profile
              </button>
            </div>
          )}

          <div className="section-head">
            <div>
              <h2>Design limits</h2>
            </div>
          </div>

          <div className="field-grid limits">
            <NumberField label="Number of racks" min={1} value={value.rack_count} change={entry => set('rack_count', entry)} />
            <NumberField label="Usable rack units" min={6} max={42} suffix="U" value={value.rack_units} change={entry => set('rack_units', entry)} />
            <NumberField label="Max power / rack" min={0.1} step={0.1} suffix="kW" value={value.rack_power_kw} change={entry => set('rack_power_kw', entry)} />
            <NumberField label="Total budget" min={1} suffix="USD" value={value.budget_usd} change={entry => set('budget_usd', entry)} />
          </div>

          <details className="premium-disclosure premium-advanced">
            <summary>Advanced design settings</summary>
          {enclosures.length > 0 && (
            <label className="field cabinet-choice">
              <span>Rack enclosure footprint</span>
              <div className="enclosure-row">
                <select value={value.cabinet_sku} onChange={event => set('cabinet_sku', event.target.value)}>
                  {enclosures.map(item => (
                    <option key={item.id} value={item.id}>
                      {item.name} · {Math.round(item.depth_m * 1000)} mm deep · {item.static_payload_kg} kg load
                    </option>
                  ))}
                </select>
                <span className={`pill ${fitsEmptyFloor ? 'mint' : 'amber'}`}>
                  {fitsEmptyFloor ? 'Fits STDC new & installed' : 'Installed cabinets only'}
                </span>
              </div>
            </label>
          )}

          <div className="toggle-grid">
            {[
              ['n_plus_one', 'N+1 Single-Host Resilience', 'Survives worst-case single server loss'],
              ['dual_network', 'Dual ToR & A/B Power Feeds', '2 switches and 2 vertical PDUs per rack'],
              ['ups', 'Per-Rack UPS Backup', 'Adds rack-mounted battery protection'],
            ].map(([key, title, desc]) => (
              <label key={key} className={`toggle-card${value[key] ? ' active' : ''}`}>
                <input
                  type="checkbox"
                  checked={value[key]}
                  onChange={event => set(key, event.target.checked)}
                />
                <span className="toggle-switch" aria-hidden="true" />
                <div>
                  <strong>{title}</strong>
                  <small>{desc}</small>
                </div>
              </label>
            ))}
          </div>
          {engines?.model_available && (
            <label className="field premium-engine">
              <span>Sizing engine</span>
              <select value={engine} disabled={busy} onChange={event => setEngine(event.target.value)}>
                <option value="configured">AI assisted · {engines.model}</option>
                <option value="rule-based">Rule-based sizing</option>
              </select>
            </label>
          )}
          </details>
          <div className="premium-intake-actions">
          <button className="primary generate" disabled={busy}>
            {busy ? (
              <span className="btn-loading">
                <span className="spinner" /> {engine === 'configured'
                  ? `Generating & validating with AI… (${genSeconds}s)`
                  : `Sizing designs… (${genSeconds}s)`}
              </span>
            ) : (
              <>Compare designs <ArrowRightIcon size={18} /></>
            )}
          </button>
          {busy && (onCancelGenerate || (engine === 'configured' && onGenerateRuleBased)) && (
            <div className="actions" style={{ marginTop: '8px', justifyContent: 'space-between', gap: '8px' }}>
              {onCancelGenerate && (
                <button type="button" className="secondary" style={{ flex: 1 }} onClick={onCancelGenerate}>
                  Cancel
                </button>
              )}
              {engine === 'configured' && onGenerateRuleBased && (
                <button type="button" className="secondary" style={{ flex: 1 }} onClick={onGenerateRuleBased}>
                  Use Instant Rule-Based
                </button>
              )}
            </div>
          )}
          </div>
        </div>

        <aside className="panel summary sticky-panel">
          <h2>Request summary</h2>
          <div className="summary-kpis">
            <div className="summary-kpi">
              <span className="kpi-icon"><CpuIcon size={20} /></span>
              <div>
                <strong>{Number(totals.cpu || 0).toLocaleString()}</strong>
                <span>vCPU compute</span>
              </div>
            </div>
            <div className="summary-kpi">
              <span className="kpi-icon"><MemoryIcon size={20} /></span>
              <div>
                <strong>{Number(totals.ram_gb || 0).toLocaleString()} GB</strong>
                <span>system memory</span>
              </div>
            </div>
            <div className="summary-kpi">
              <span className="kpi-icon"><StorageIcon size={20} /></span>
              <div>
                <strong>{Number(Number(totals.storage_tb || 0).toFixed(2)).toLocaleString()} TB</strong>
                <span>raw storage</span>
              </div>
            </div>
          </div>

          <img className="premium-pair" src="/studio/rack-pair.png" alt="Two server cabinets, shown as an illustrative equipment preview" />
          <div className="summary-limits">
            <div><span><BoltIcon size={14} /> Max power / rack</span><strong>{value.rack_power_kw} kW</strong></div>
            <div><span><DollarIcon size={14} /> Budget target</span><strong>${Number(value.budget_usd || 0).toLocaleString()}</strong></div>
            {infraFloor > 0 && (
              <div><span><ShieldIcon size={14} /> Infra floor</span><strong>${infraFloor.toLocaleString()}</strong></div>
            )}
            <div><span><ServerIcon size={14} /> Target floor</span><strong>STDC First Floor</strong></div>
          </div>
          <div className="budget-autofit-row">
            <button
              type="button"
              className="ghost-btn auto-fit-btn"
              disabled={busy || estimating}
              onClick={autoFitBudget}
            >
              {estimating ? 'Calculating floor…' : 'Auto-fit budget'}
            </button>
            {infraFloor > 0 && Number(value.budget_usd || 0) <= infraFloor && (
              <small className="budget-delta-over">Budget is at or below cabinet/net/power floor.</small>
            )}
            {estimateMsg && <small className="budget-delta-ok" role="status">{estimateMsg}</small>}
            {estimateErr && <small className="budget-delta-over" role="alert">{estimateErr}</small>}
          </div>

        </aside>
      </form>
    </section>
  );
}
