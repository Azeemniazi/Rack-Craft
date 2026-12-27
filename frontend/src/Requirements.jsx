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
  SparklesIcon,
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

  return (
    <section className="requirements fade-in">
      <div className="page-heading">
        <span className="eyebrow">Step 1 of 5 · Workload &amp; limits</span>
        <h1>Size your infrastructure</h1>
        <p>
          Describe your virtualization or compute workload, set rack power and budget limits,
          and let RackCraft generate validated hardware alternatives.
        </p>
      </div>

      <div className="panel ai-brief-bar">
        <div className="ai-brief-head">
          <div>
            <strong><SparklesIcon size={15} /> Describe your workload in plain English</strong>
            <small>Let AI extract VM groups, rack count, power cap, budget, and resilience rules automatically.</small>
          </div>
          <div className="ai-brief-chips">
            {[
              ['Branch 2-rack HA', '2-rack virtualization cluster for 60 app VMs and 12 database VMs, under $120k, N+1 and dual switches'],
              ['High-RAM DB', '2-rack in-memory database cluster with 256 vCPU, 2 TB RAM, 40 TB storage, max 9 kW per rack, $180k budget, dual switches'],
              ['Storage 3-rack', '3-rack storage cluster with 160 vCPU, 768 GB RAM, 240 TB raw storage, under $195k, N+1 and UPS'],
            ].map(([label, sample]) => (
              <button
                key={label}
                type="button"
                className="brief-chip"
                disabled={busy || parsing}
                onClick={() => { setBrief(sample); parseBriefPrompt(sample); }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="ai-brief-input-row">
          <input
            type="text"
            aria-label="Natural language workload brief"
            placeholder="e.g., 2-rack virtualization cluster for 120 app VMs + 16 DB VMs, under $130k, N+1 and dual switches"
            value={brief}
            disabled={busy || parsing}
            onChange={e => setBrief(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') { e.preventDefault(); parseBriefPrompt(); }
            }}
          />
          <button
            type="button"
            className="primary"
            disabled={busy || parsing || brief.trim().length < 5}
            onClick={() => parseBriefPrompt()}
          >
            <SparklesIcon size={15} /> {parsing ? 'Parsing…' : 'Auto-fill with AI'}
          </button>
        </div>
        {parseMessage && (
          <div className="brief-feedback ok"><CheckCircleIcon size={14} /> {parseMessage}</div>
        )}
        {parseError && (
          <div className="brief-feedback warn">{parseError}</div>
        )}
      </div>

      <form
        className="requirement-grid"
        onSubmit={event => {
          event.preventDefault();
          onGenerate();
        }}
      >
        <div className="panel input-panel">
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
              <h2><SlidersIcon size={16} /> Workload demand</h2>
              <p className="section-sub">Both input modes normalize into the exact same sizing &amp; validation engine.</p>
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
              <h2><ShieldIcon size={16} /> Physical, power &amp; budget limits</h2>
              <p className="section-sub">Build anywhere from 1 rack to as many as the STDC floor can accommodate.</p>
            </div>
          </div>

          <div className="field-grid limits">
            <NumberField label="Number of racks" min={1} value={value.rack_count} change={entry => set('rack_count', entry)} />
            <NumberField label="Usable rack units" min={6} max={42} suffix="U" value={value.rack_units} change={entry => set('rack_units', entry)} />
            <NumberField label="Max power / rack" min={0.1} step={0.1} suffix="kW" value={value.rack_power_kw} change={entry => set('rack_power_kw', entry)} />
            <NumberField label="Total budget" min={1} suffix="USD" value={value.budget_usd} change={entry => set('budget_usd', entry)} />
          </div>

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
        </div>

        <aside className="panel summary sticky-panel">
          <div className="summary-top">
            <div>
              <span className="eyebrow">Live summary</span>
              <h2>Workload totals</h2>
            </div>
            <span className="pill mint">{value.rack_count || 1} rack{value.rack_count === 1 ? '' : 's'}</span>
          </div>

          <StylizedRackStack rackCount={value.rack_count} />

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

          <div className="summary-limits">
            <div><span><BoltIcon size={14} /> Max power / rack</span><strong>{value.rack_power_kw} kW</strong></div>
            <div><span><DollarIcon size={14} /> Budget target</span><strong>${Number(value.budget_usd || 0).toLocaleString()}</strong></div>
            <div><span><ServerIcon size={14} /> Target floor</span><strong>STDC First Floor</strong></div>
          </div>

          <div className="engine-selector">
            <label className="field">
              <span><SparklesIcon size={14} /> Sizing engine</span>
              <select
                value={engines?.model_available ? engine : 'rule-based'}
                disabled={busy || !engines?.model_available}
                onChange={event => setEngine(event.target.value)}
              >
                {engines?.model_available && (
                  <option value="configured">
                    AI Assisted · {engines.provider} ({engines.model})
                  </option>
                )}
                <option value="rule-based">Deterministic Rule-Based Sizing</option>
              </select>
            </label>
            {engines?.model_available ? (
              <p className="engine-hint">
                <CheckCircleIcon size={13} />
                {engine === 'configured'
                  ? 'Generates 3 validated options via AI + Python repair loop.'
                  : 'Fast deterministic baseline with guaranteed rule checks.'}
              </p>
            ) : (
              <p className="engine-hint muted">
                Set <code>LLM_API_KEY</code> in <code>backend/.env</code> to enable AI generation.
              </p>
            )}
          </div>

          <button className="primary generate" disabled={busy}>
            {busy ? (
              <span className="btn-loading">
                <span className="spinner" /> {engine === 'configured'
                  ? `Generating & validating with AI… (${genSeconds}s)`
                  : `Sizing designs… (${genSeconds}s)`}
              </span>
            ) : (
              <>Generate designs <ArrowRightIcon size={18} /></>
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
        </aside>
      </form>
    </section>
  );
}
