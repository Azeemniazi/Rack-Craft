import React, { useEffect, useRef, useState } from 'react';
import { read } from './api';
import { getRoleInfo, specSummary } from './equipmentInfo';
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  BoltIcon,
  CheckCircleIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  SearchIcon,
  ShieldIcon,
  SparklesIcon,
  TrashIcon,
  UndoIcon,
  ZapIcon,
} from './Icons';

export function formatMoney(value) {
  return '$' + Number(value || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });
}

export function Chassis({ spec, compact = false }) {
  const category = spec?.category || 'compute';
  const gpuTag = spec?.gpu_count ? `${spec.gpu_count}× ${spec.gpu_model}` : null;
  return (
    <span className={`chassis-face ${category}${compact ? ' compact' : ''}`} aria-hidden="true">
      <span className="handle" />
      {category === 'storage' ? (
        <span className="lff-bays">
          <i /><i /><i /><i /><i /><i /><i /><i />
        </span>
      ) : category === 'network' ? (
        <span className="switch-ports">
          <span className="port-bank"><i /><i /><i /><i /><i /><i /></span>
          <span className="port-bank"><i /><i /><i /><i /><i /><i /></span>
          <span className="uplinks"><i /><i /></span>
        </span>
      ) : category === 'ups' ? (
        <span className="ups-panel">
          <span className="ups-lcd">UPS</span>
          <span className="ups-bars"><i /><i /><i /><i /></span>
        </span>
      ) : category === 'power' ? (
        <span className="pdu-strip">
          <i /><i /><i /><i /><i /><i />
        </span>
      ) : category === 'accelerator' ? (
        <span className="gpu-panel">
          <span className="vents honeycomb" />
          {!compact && gpuTag && <span className="gpu-chip">{gpuTag}</span>}
        </span>
      ) : (
        <>
          <span className="vents" />
          <span className="drive-bays"><i /><i /><i /></span>
        </>
      )}
      <span className="lights"><i /><i /></span>
      <span className="handle" />
    </span>
  );
}

function normalizedDemand(requirements) {
  if (!requirements) return { cpu: 0, ram_gb: 0, storage_tb: 0 };
  if (requirements.mode === 'profiles' && Array.isArray(requirements.profiles)) {
    return requirements.profiles.reduce(
      (acc, row) => ({
        cpu: acc.cpu + (row.cpu || 0) * (row.count || 0),
        ram_gb: acc.ram_gb + (row.ram_gb || 0) * (row.count || 0),
        storage_tb: acc.storage_tb + (row.storage_tb || 0) * (row.count || 0),
      }),
      { cpu: 0, ram_gb: 0, storage_tb: 0 },
    );
  }
  return requirements.totals || { cpu: 0, ram_gb: 0, storage_tb: 0 };
}

function issueChips(issues) {
  const map = {
    budget: 'Over budget',
    rack_power: 'Over power',
    feed_capacity: 'Feed capacity',
    n_plus_one: 'N+1 shortfall',
    capacity: 'Capacity shortfall',
    infrastructure: 'Missing infra',
    network_ports: 'Switch ports',
    rack_bounds: 'Rack height',
    slot_overlap: 'Slot overlap',
    rail_depth: 'Rail depth',
    cabinet_weight: 'Weight limit',
  };
  return Array.from(new Set(issues.map(issue => map[issue.code] || issue.code)));
}

export default function RackStudio({
  design, requirements, active, setActive, catalog, rackUnits, report, progress, busy,
  assemblySpeed = 'slow', setAssemblySpeed, assemblyPaused = false, onTogglePause, onSkipAssembly,
  onBuild, onBuildAll, onQuickFillAll, onApplyFixedDesign, onFinish, onChange, onUndoEdit, canUndoEdit, onClearRack, onFloor,
  completed, confirmed,
}) {
  const [drag, setDrag] = useState(null);
  const [hoverU, setHoverU] = useState(null);
  const [selected, setSelected] = useState(null);
  const [filter, setFilter] = useState('All');
  const [search, setSearch] = useState('');
  const [thermalMode, setThermalMode] = useState(false);
  const [failedItemId, setFailedItemId] = useState(null);
  const [aiFixing, setAiFixing] = useState(false);
  const [fixPreview, setFixPreview] = useState(null);
  const [fixError, setFixError] = useState('');
  const stageRef = useRef(null);
  const viewport = useRef(null);
  const railRef = useRef(null);
  const latestChassis = useRef(null);
  const prevProgressRack = useRef(null);
  const rack = design.racks.find(item => item.id === active) || design.racks[0];
  const values = report?.racks[rack.id];
  const picked = rack.items.find(item => item.id === selected);
  const list = Object.values(catalog).filter(spec =>
    (filter === 'All' || spec.category === filter) &&
    `${spec.name} ${spec.id}`.toLowerCase().includes(search.trim().toLowerCase()));
  const activeDrag = drag && catalog[drag.sku];
  const isAssembling = busy && progress?.rack === rack.id;
  const assemblingEntry = isAssembling && progress?.entry ? progress.entry : null;
  const assemblingSpec = assemblingEntry ? catalog[assemblingEntry.sku] : null;
  const seatDurationMap = { slow: '1.05s', normal: '0.6s', fast: '0.22s' };
  const seatDurationCss = seatDurationMap[assemblySpeed] || '1.05s';

  useEffect(() => { setSelected(null); setDrag(null); setHoverU(null); }, [rack.id]);
  useEffect(() => {
    if (failedItemId && !design.racks.some(r => r.items.some(i => i.id === failedItemId))) {
      setFailedItemId(null);
    }
  }, [design, failedItemId]);
  useEffect(() => {
    if (report?.valid) setFixPreview(null);
  }, [report]);
  useEffect(() => {
    if (isAssembling && progress?.phase === 'seating' && progress?.item) {
      setSelected(progress.item);
    }
  }, [isAssembling, progress?.phase, progress?.item]);
  useEffect(() => {
    const activeRack = progress?.rack || null;
    if (activeRack && activeRack !== prevProgressRack.current) {
      stageRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    prevProgressRack.current = activeRack;
  }, [progress?.rack]);
  useEffect(() => {
    const container = viewport.current;
    if (!isAssembling || !assemblingEntry) return;
    if (assemblingEntry.start_u === null) {
      railRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }
    if (!container) return;
    const span = assemblingSpec?.u || 1;
    const midU = assemblingEntry.start_u + Math.floor((span - 1) / 2);
    const targetEl = container.querySelector(`[data-u="${midU}"]`) || latestChassis.current;
    if (!targetEl) return;
    const containerRect = container.getBoundingClientRect();
    const targetRect = targetEl.getBoundingClientRect();
    const offset = targetRect.top - containerRect.top - container.clientHeight / 2 + targetRect.height / 2;
    container.scrollTo({ top: Math.max(0, container.scrollTop + offset), behavior: 'smooth' });
  }, [progress?.item, progress?.phase, rack.id, isAssembling, assemblingEntry, assemblingSpec]);

  function moveOrAdd(data, start) {
    if (!data || busy) return;
    const next = rack.items.slice();
    if (data.id) {
      const index = next.findIndex(item => item.id === data.id);
      if (index < 0) return;
      next[index] = { ...next[index], start_u: start };
    } else {
      next.push({ id: crypto.randomUUID(), sku: data.sku, start_u: start });
    }
    onChange(rack.id, next);
  }

  function freeAt(spec, start, excludedId) {
    if (!spec || start < 1 || start + spec.u - 1 > rackUnits) return false;
    return !rack.items.some(item => item.id !== excludedId && item.start_u !== null &&
      start < item.start_u + catalog[item.sku].u && start + spec.u > item.start_u);
  }

  function add(spec) {
    if (!spec.u) return moveOrAdd({ sku: spec.id }, null);
    const position = Array.from({ length: rackUnits }, (_, index) => index + 1)
      .find(start => freeAt(spec, start));
    if (position === undefined) return;
    moveOrAdd({ sku: spec.id }, position);
  }

  function dragStart(event, data) {
    setDrag(data);
    event.dataTransfer.setData('text/plain', JSON.stringify(data));
    event.dataTransfer.effectAllowed = data.id ? 'move' : 'copy';
  }

  function clearDrag() { setDrag(null); setHoverU(null); }

  const rawDropU = hoverU !== null && activeDrag ? hoverU - activeDrag.u + 1 : null;
  const previewU = rawDropU !== null && activeDrag
    ? Math.max(1, Math.min(rackUnits - activeDrag.u + 1, rawDropU))
    : null;
  const firstRow = start => rackUnits - start - activeDrag.u + 2;
  const invalidDrop = previewU !== null && !freeAt(activeDrag, previewU, drag.id);

  const warnings = report?.issues?.filter(issue => issue.rack_id === null || issue.rack_id === rack.id) || [];
  const allIssues = report?.issues || [];
  const unbuiltRacks = design.racks.filter(r => !completed.includes(r.id));
  const nextUnbuilt = unbuiltRacks[0] || null;
  const allBuilt = unbuiltRacks.length === 0;
  const builtIds = new Set(completed);
  const expectedIncompleteCodes = new Set(['capacity', 'n_plus_one']);
  const filterPartialIssues = issuesList => (
    allBuilt ? issuesList : issuesList.filter(i => {
      if (expectedIncompleteCodes.has(i.code)) return false;
      if (i.code === 'infrastructure' && i.rack_id && !builtIds.has(i.rack_id)) return false;
      return true;
    })
  );
  const realIssues = filterPartialIssues(allIssues);
  const realWarnings = filterPartialIssues(warnings);
  const chips = issueChips(realIssues);
  const demand = normalizedDemand(requirements);
  const budgetLimit = requirements?.budget_usd || 0;
  const totalCost = report?.totals?.cost || 0;
  const overBudget = budgetLimit > 0 && totalCost > budgetLimit;
  const budgetPct = budgetLimit > 0 ? Math.min(100, (totalCost / budgetLimit) * 100) : 0;

  const powerLimitKw = requirements?.rack_power_kw || 0;
  const rackPowerKw = (values?.watts || 0) / 1000;
  const overPower = powerLimitKw > 0 && rackPowerKw > powerLimitKw;
  const powerPct = powerLimitKw > 0 ? Math.min(100, (rackPowerKw / powerLimitKw) * 100) : 0;

  const installedCount = rack.items.filter(item => item.start_u !== null).length;
  const installedSorted = rack.items
    .slice()
    .sort((a, b) => (b.start_u ?? -1) - (a.start_u ?? -1));

  // Simulated Host Failure state
  const allServerItems = design.racks.flatMap(r =>
    r.items
      .filter(item => ['compute', 'storage', 'accelerator'].includes(catalog[item.sku]?.category))
      .map(item => ({ rackId: r.id, item, spec: catalog[item.sku] }))
  );
  const failedEntry = failedItemId ? allServerItems.find(e => e.item.id === failedItemId) : null;
  const simCpu = Math.max(0, (report?.totals?.cpu || 0) - (failedEntry?.spec?.cpu || 0));
  const simRam = Math.max(0, (report?.totals?.ram_gb || 0) - (failedEntry?.spec?.ram_gb || 0));
  const simStorage = Number(Math.max(0, (report?.totals?.storage_tb || 0) - (failedEntry?.spec?.storage_tb || 0)).toFixed(2));
  const simPassesAll = failedEntry
    ? simCpu + 1e-6 >= demand.cpu && simRam + 1e-6 >= demand.ram_gb && simStorage + 1e-6 >= demand.storage_tb
    : true;

  function toggleSimulateLargestFailure() {
    if (failedItemId) { setFailedItemId(null); return; }
    if (!allServerItems.length) return;
    const largest = allServerItems.slice().sort((a, b) => (b.spec.cpu - a.spec.cpu) || (b.spec.ram_gb - a.spec.ram_gb))[0];
    setFailedItemId(largest.item.id);
    setActive(largest.rackId);
    setSelected(largest.item.id);
  }

  // Thermal, Cooling, Switch Ports, PDU Balance & Center-of-Gravity Telemetry
  const rackWatts = values?.watts || 0;
  const btuHr = Math.round(rackWatts * 3.412);
  const coolingTons = (btuHr / 12000).toFixed(2);
  const switchPortsTotal = rack.items
    .filter(item => catalog[item.sku]?.category === 'network')
    .reduce((sum, item) => sum + (catalog[item.sku]?.ports || 0), 0);
  const switchPortsUsed = values?.network_ports || 0;
  const pduList = rack.items.filter(item => catalog[item.sku]?.category === 'power').map(i => catalog[i.sku]);
  const pduCapacityW = requirements?.dual_network && pduList.length >= 2
    ? Math.min(...pduList.map(p => p.power_capacity_w || 0))
    : pduList.reduce((sum, p) => sum + (p.power_capacity_w || 0), 0);
  const heavyHighItems = rack.items.filter(item => {
    const spec = catalog[item.sku];
    return item.start_u !== null && item.start_u > 20 && (spec?.category === 'ups' || (spec?.weight_kg || 0) >= 30);
  });

  function thermalTier(watts = 0) {
    if (watts >= 900) return 'hot';
    if (watts >= 450) return 'warm';
    return 'cool';
  }

  // AI Draft Fix copilot — only for real violations (over budget / power / shortfalls after all racks built)
  const hasFixableIssues = (
    (allBuilt && allIssues.length > 0 && !allIssues.some(i => i.physical)) ||
    (!allBuilt && realIssues.length > 0 && !realIssues.some(i => i.physical))
  );
  async function requestAiFix() {
    setAiFixing(true);
    setFixError('');
    setFixPreview(null);
    try {
      const res = await read('/designs/fix', { requirements, design });
      setFixPreview(res);
    } catch (err) {
      setFixError(err.message);
    } finally {
      setAiFixing(false);
    }
  }

  const capacityRows = [
    { key: 'cpu', label: 'vCPU', unit: 'vCPU', target: demand.cpu, total: failedEntry ? simCpu : (report?.totals?.cpu || 0), surviving: report?.surviving?.cpu || 0 },
    { key: 'ram_gb', label: 'RAM (GB)', unit: 'GB RAM', target: demand.ram_gb, total: failedEntry ? simRam : (report?.totals?.ram_gb || 0), surviving: report?.surviving?.ram_gb || 0 },
    { key: 'storage_tb', label: 'Storage (TB)', unit: 'TB', target: Number(demand.storage_tb.toFixed(2)), total: failedEntry ? simStorage : Number((report?.totals?.storage_tb || 0).toFixed(2)), surviving: Number((report?.surviving?.storage_tb || 0).toFixed(2)) },
  ];

  const isRackBuilt = completed.includes(rack.id);
  const isAllValid = report && allIssues.length === 0;

  return (
    <section className="fade-in">
      <div className="page-heading studio-heading">
        <div>
          <span className="eyebrow">Step 3 of 5 · Equipment studio</span>
          <h1>Rack Studio</h1>
          {requirements && (
            <p>
              {requirements.project} · {demand.cpu} vCPU · {demand.ram_gb} GB RAM · {Number(demand.storage_tb.toFixed(1))} TB · Max {powerLimitKw} kW/rack · {formatMoney(budgetLimit)} budget
            </p>
          )}
        </div>
        <div className="actions">
          {onUndoEdit && (
            <button className="secondary" onClick={onUndoEdit} disabled={busy || !canUndoEdit} title="Undo last rack edit">
              <UndoIcon size={15} /> Undo
            </button>
          )}
          {onClearRack && (
            <button className="secondary" onClick={() => onClearRack(rack.id)} disabled={busy || rack.items.length === 0}>
              <TrashIcon size={15} /> Clear
            </button>
          )}
          {!allBuilt && onQuickFillAll && (
            <button className="secondary" onClick={onQuickFillAll} disabled={busy} title="Instantly populate all racks from the selected plan">
              <ZapIcon size={15} /> Quick-fill all
            </button>
          )}
          <button className={allBuilt ? 'primary' : 'secondary'} onClick={onFloor} disabled={busy}>
            STDC Floor <ArrowRightIcon size={15} />
          </button>
        </div>
      </div>

      {/* Assembly Banner: always tells the user exactly what to do next */}
      <div className="step-guide-strip">
        <strong>Step guide:</strong> Click any device in the rack or list to see <em>what it does</em> (Compute, Storage, Switch, PDU, UPS, or Cabinet). Drag devices to move them, test <em>Thermal</em> or <em>Simulate Failure</em>, then continue to STDC Floor placement.
      </div>
      {!isRackBuilt ? (
        <div className="assembly-callout">
          <div>
            <strong>{rack.id} is ready to assemble.</strong>
            <span>
              Watch each chassis slide into its numbered U-slot live, quick-fill all {design.racks.length} racks at once,
              or drag hardware manually from the catalogue.
            </span>
          </div>
          <div className="actions">
            {setAssemblySpeed && (
              <div className="assembly-speed-group" role="group" aria-label="Assembly animation speed">
                {[
                  ['slow', 'Slow'],
                  ['normal', 'Normal'],
                  ['fast', 'Fast'],
                ].map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    className={assemblySpeed === val ? 'selected' : ''}
                    aria-pressed={assemblySpeed === val}
                    onClick={() => setAssemblySpeed(val)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            {rack.items.some(item => item.start_u !== null) && (
              <button className="secondary" onClick={() => onFinish(rack.id)} disabled={busy}>
                Mark {rack.id} ready
              </button>
            )}
            {unbuiltRacks.length > 1 && onBuildAll ? (
              <>
                <button className="secondary" onClick={() => onBuild(rack.id)} disabled={busy}>
                  <PlayIcon size={14} /> Assemble {rack.id} only
                </button>
                <button className="primary" onClick={onBuildAll} disabled={busy}>
                  <PlayIcon size={15} />
                  {isAssembling ? `Assembling ${progress.index}/${progress.total}…` : `Assemble all ${unbuiltRacks.length} racks live`}
                </button>
              </>
            ) : (
              <button className="primary" onClick={() => onBuild(rack.id)} disabled={busy}>
                <PlayIcon size={15} />
                {isAssembling ? `Assembling ${progress.index}/${progress.total}…` : `Assemble ${rack.id} live`}
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="assembly-callout done">
          <div>
            <strong><CheckCircleIcon size={16} /> {rack.id} assembled ({installedCount} chassis · {values?.occupied_u ?? 0}U used)</strong>
            <span>
              {allBuilt
                ? 'All racks are populated. Customize via drag-and-drop or continue to STDC Floor placement.'
                : `${completed.length} of ${design.racks.length} racks built. Continue with ${nextUnbuilt.id} to complete the cluster.`}
            </span>
          </div>
          <div className="actions">
            {!allBuilt && nextUnbuilt ? (
              <>
                {unbuiltRacks.length > 1 && onBuildAll && (
                  <button className="secondary" onClick={onBuildAll} disabled={busy}>
                    Assemble remaining ({unbuiltRacks.length})
                  </button>
                )}
                <button className="primary" onClick={() => onBuild(nextUnbuilt.id)} disabled={busy}>
                  <PlayIcon size={15} /> Assemble {nextUnbuilt.id} live
                </button>
              </>
            ) : (
              <button className="primary" onClick={onFloor} disabled={busy}>
                Place on STDC Floor <ArrowRightIcon size={15} />
              </button>
            )}
          </div>
        </div>
      )}

      <div className="rack-tabs" aria-label="Racks">
        {design.racks.map(entry => {
          const statusLabel = confirmed[entry.id]
            ? 'Placed'
            : completed.includes(entry.id)
              ? 'Built'
              : entry.items.length
                ? 'Draft'
                : 'Empty';
          return (
            <button
              key={entry.id}
              className={rack.id === entry.id ? 'selected' : ''}
              onClick={() => setActive(entry.id)}
              aria-pressed={rack.id === entry.id}
            >
              <i className={confirmed[entry.id] ? 'placed' : completed.includes(entry.id) ? 'built' : ''} />
              {entry.id}
              <em className="tab-state">{statusLabel}</em>
            </button>
          );
        })}
      </div>

      <div className="studio">
        <aside className="panel catalogue">
          <h2>Equipment catalogue</h2>
          <p>Drag onto the rack or click + to insert.</p>
          <div className="search-field compact-search">
            <SearchIcon size={15} />
            <input
              type="search"
              aria-label="Search equipment catalogue"
              placeholder="Find hardware…"
              value={search}
              onChange={event => setSearch(event.target.value)}
            />
          </div>
          <div className="cat-pills" role="tablist" aria-label="Equipment categories">
            {[
              ['All', 'All'],
              ['compute', 'Compute'],
              ['storage', 'Storage'],
              ['accelerator', 'GPU'],
              ['network', 'Network'],
              ['power', 'PDU'],
              ['ups', 'UPS'],
              ['enclosure', 'Rack'],
            ].map(([val, label]) => (
              <button
                type="button"
                key={val}
                role="tab"
                aria-selected={filter === val}
                className={filter === val ? 'selected' : ''}
                onClick={() => setFilter(val)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="catalog-list">
            {!list.length && <p className="muted-note">No matching equipment.</p>}
            {list.map(spec => (
              <div
                className="catalogue-item"
                key={spec.id}
                draggable={!busy && spec.u > 0}
                onDragStart={event => dragStart(event, { sku: spec.id })}
                onDragEnd={clearDrag}
              >
                <Chassis spec={spec} />
                <div>
                  <span className={`role-pill ${getRoleInfo(spec.category).colorClass}`}>{getRoleInfo(spec.category).short}</span>
                  <strong>{spec.name}</strong>
                  <span>{spec.usable_u ?? spec.u}U · {spec.watts ? `${spec.watts} W · ` : ''}{formatMoney(spec.price)}</span>
                  <a href={spec.source_url} target="_blank" rel="noreferrer">Datasheet</a>
                </div>
                <button
                  onClick={() => add(spec)}
                  disabled={busy || (spec.u > 0 && !Array.from(
                    { length: rackUnits }, (_, i) => i + 1).some(u => freeAt(spec, u)))}
                  className="icon-button"
                  aria-label={'Add ' + spec.name}
                >
                  <PlusIcon size={15} />
                </button>
              </div>
            ))}
          </div>
        </aside>

        <div ref={stageRef} className={'rack-stage panel' + (isAssembling ? ' assembling' : '')}>
          <div className="stage-header">
            <strong>{rack.id}</strong>
            <div className="stage-controls">
              <span>{values?.occupied_u ?? 0} / {rackUnits}U · {installedCount} chassis</span>
              <button
                type="button"
                className={`mini-toggle${thermalMode ? ' thermal-on' : ''}`}
                onClick={() => setThermalMode(v => !v)}
                aria-pressed={thermalMode}
                title="Toggle thermal wattage heatmap overlay"
              >
                <BoltIcon size={12} /> {thermalMode ? 'Thermal ON' : 'Thermal'}
              </button>
              <button
                type="button"
                className={`mini-toggle${failedItemId ? ' fail-on' : ''}`}
                disabled={!allServerItems.length}
                onClick={toggleSimulateLargestFailure}
                title="Simulate worst-case single server failure"
              >
                <ShieldIcon size={12} /> {failedItemId ? 'Restore Host' : 'Simulate Failure'}
              </button>
            </div>
          </div>
          {failedEntry && (
            <div className={`failure-banner ${simPassesAll ? 'survived' : 'shortfall'}`} role="status">
              <AlertTriangleIcon size={14} />
              <span>
                <strong>Host Failure Simulated:</strong> {failedEntry.spec.name} ({failedEntry.rackId}) offline —{' '}
                {simPassesAll
                  ? 'Remaining cluster STILL meets all workload targets ✓'
                  : 'Workload shortfall detected! Add capacity or click Restore Host.'}
              </span>
            </div>
          )}
          {isAssembling && progress?.phase === 'switching' && (
            <div className="assembly-spotlight switching" aria-live="polite">
              <div className="spotlight-top">
                <div className="spotlight-status">
                  <span className="spotlight-step">Rack {progress.rackStep} of {progress.rackTotal}</span>
                  <span className="pill blue">Switching racks</span>
                  {assemblyPaused && <span className="pill amber">Paused</span>}
                </div>
                <div className="spotlight-controls">
                  {onTogglePause && (
                    <button type="button" className="mini-toggle" onClick={onTogglePause}>
                      {assemblyPaused ? <><PlayIcon size={12} /> Resume</> : <><PauseIcon size={12} /> Pause</>}
                    </button>
                  )}
                  {onSkipAssembly && (
                    <button type="button" className="mini-toggle" onClick={onSkipAssembly}>
                      <ZapIcon size={12} /> Finish now
                    </button>
                  )}
                </div>
              </div>
              <p className="spotlight-switch-msg">
                Rack {progress.rackStep - 1} complete — switching to {rack.id} ({progress.rackStep} of {progress.rackTotal})…
              </p>
            </div>
          )}
          {isAssembling && assemblingSpec && (() => {
            const role = getRoleInfo(assemblingSpec.category);
            const startU = assemblingEntry.start_u;
            const endU = startU !== null ? startU + assemblingSpec.u - 1 : null;
            const uLabel = startU !== null
              ? (assemblingSpec.u > 1 ? `U${startU}–U${endU}` : `U${startU}`)
              : '0U Cabinet Rail';
            const phaseLabel = startU === null
              ? '0U Cabinet Rail'
              : progress.phase === 'targeting'
                ? `Target Lock · ${uLabel}`
                : `Mounting into rails · ${uLabel}`;
            const pct = progress.total ? Math.round((progress.index / progress.total) * 100) : 0;
            return (
              <div className={`assembly-spotlight ${progress.phase || 'seating'}`} aria-live="polite">
                <div className="spotlight-top">
                  <div className="spotlight-status">
                    <span className="spotlight-step">
                      {progress.rackTotal > 1 ? `Rack ${progress.rackStep}/${progress.rackTotal} · ` : ''}Installing {progress.index} of {progress.total}
                    </span>
                    <span className={`pill ${progress.phase === 'targeting' ? 'amber' : 'mint'}`}>{phaseLabel}</span>
                    {assemblyPaused && <span className="pill amber">Paused</span>}
                  </div>
                  <div className="spotlight-controls">
                    {setAssemblySpeed && (
                      <div className="assembly-speed-group compact" role="group" aria-label="Playback speed">
                        {[
                          ['slow', 'Slow'],
                          ['normal', 'Normal'],
                          ['fast', 'Fast'],
                        ].map(([val, label]) => (
                          <button
                            key={val}
                            type="button"
                            className={assemblySpeed === val ? 'selected' : ''}
                            aria-pressed={assemblySpeed === val}
                            onClick={() => setAssemblySpeed(val)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    )}
                    {onTogglePause && (
                      <button type="button" className="mini-toggle" onClick={onTogglePause}>
                        {assemblyPaused ? <><PlayIcon size={12} /> Resume</> : <><PauseIcon size={12} /> Pause</>}
                      </button>
                    )}
                    {onSkipAssembly && (
                      <button type="button" className="mini-toggle" onClick={onSkipAssembly}>
                        <ZapIcon size={12} /> Finish now
                      </button>
                    )}
                  </div>
                </div>
                <div className="spotlight-progress" aria-hidden="true">
                  <i style={{ width: `${pct}%` }} />
                </div>
                <div className="spotlight-body">
                  <div className="spotlight-chassis">
                    <Chassis spec={assemblingSpec} />
                  </div>
                  <div className="spotlight-info">
                    <div className="spotlight-title-row">
                      <span className={`role-pill ${role.colorClass}`}>{role.label}</span>
                      <strong>{assemblingSpec.name}</strong>
                      <span className="mono">{uLabel}</span>
                    </div>
                    <p>{role.purpose} <span>{role.placementRule}</span></p>
                    <small>{specSummary(assemblingSpec)} · {formatMoney(assemblingSpec.price)}</small>
                  </div>
                </div>
              </div>
            );
          })()}
          <div className="rack-scroll" ref={viewport}>
            <div className="cabinet-brand">RACKCRAFT</div>
            <div
              className={'cabinet' + (drag ? ' dragging' : '') + (isAssembling ? ' assembling' : '')}
              style={{ '--rack-units': rackUnits, '--seat-duration': seatDurationCss }}
            >
              {Array.from({ length: rackUnits }, (_, index) => rackUnits - index).map((u, index) => {
                const isTargetU = isAssembling &&
                  assemblingEntry?.start_u !== null &&
                  assemblingSpec &&
                  u >= assemblingEntry.start_u &&
                  u < assemblingEntry.start_u + assemblingSpec.u;
                return (
                  <div
                    key={u}
                    data-u={u}
                    className={'rack-slot' + (isTargetU ? ' target-u' : '')}
                    style={{ gridRow: index + 1 }}
                    onDragOver={event => { event.preventDefault(); setHoverU(u); }}
                    onDrop={event => {
                      event.preventDefault();
                      if (drag) {
                        const targetU = Math.max(1, Math.min(rackUnits - catalog[drag.sku].u + 1, u - catalog[drag.sku].u + 1));
                        moveOrAdd(drag, targetU);
                      }
                      clearDrag();
                    }}
                  >
                    <span>U{String(u).padStart(2, '0')}</span>
                  </div>
                );
              })}
              {isAssembling && progress?.phase === 'targeting' && assemblingEntry?.start_u !== null && assemblingSpec && (() => {
                const tStart = assemblingEntry.start_u;
                const tEnd = tStart + assemblingSpec.u - 1;
                const tRow = rackUnits - tStart - assemblingSpec.u + 2;
                return (
                  <div
                    className="assembly-target"
                    style={{ gridRow: `${tRow} / span ${assemblingSpec.u}` }}
                  >
                    <span>
                      Locking U{tStart}{assemblingSpec.u > 1 ? `–U${tEnd}` : ''} · {assemblingSpec.name}
                    </span>
                  </div>
                );
              })()}
              {previewU !== null && activeDrag && (
                <div
                  className={'drop-preview ' + (invalidDrop ? 'invalid' : '')}
                  style={{ gridRow: `${firstRow(previewU)} / span ${activeDrag.u}` }}
                >
                  <span>
                    {invalidDrop
                      ? `Blocked U${previewU}${activeDrag.u > 1 ? `–U${previewU + activeDrag.u - 1}` : ''}`
                      : `U${previewU}${activeDrag.u > 1 ? `–U${previewU + activeDrag.u - 1}` : ''} · ${activeDrag.u}U`}
                  </span>
                </div>
              )}
              {rack.items.filter(item => item.start_u !== null && item.start_u >= 1 &&
                item.start_u + catalog[item.sku].u - 1 <= rackUnits).map(item => {
                const spec = catalog[item.sku];
                const isFailed = failedItemId === item.id;
                const tTier = thermalMode ? thermalTier(spec.watts) : '';
                return (
                  <button
                    type="button"
                    key={item.id}
                    ref={progress?.item === item.id ? latestChassis : undefined}
                    className={
                      'mounted ' +
                      (selected === item.id ? 'picked ' : '') +
                      (progress?.item === item.id ? 'installing ' : '') +
                      (isFailed ? 'simulated-failure ' : '') +
                      (thermalMode ? `thermal-${tTier} ` : '')
                    }
                    style={{ gridRow: `${rackUnits - item.start_u - spec.u + 2} / span ${spec.u}` }}
                    title={`${spec.name} · U${item.start_u} · ${spec.watts} W`}
                    aria-label={'Select ' + spec.name + ' at U' + item.start_u}
                    onClick={() => setSelected(item.id)}
                    draggable={!busy}
                    onDragStart={event => dragStart(event, item)}
                    onDragEnd={clearDrag}
                  >
                    <Chassis spec={spec} />
                    <span className="mounted-label">
                      {isFailed ? `FAULT · ${spec.name}` : spec.name}
                      <em>{thermalMode ? `${spec.watts} W` : `${spec.u}U`}</em>
                    </span>
                  </button>
                );
              })}
            </div>
            {drag && previewU !== null && activeDrag && (
              <div className={'drop-banner ' + (invalidDrop ? 'invalid' : '')} role="status">
                {invalidDrop
                  ? `Slot occupied at U${previewU}–U${previewU + activeDrag.u - 1} — keeps last valid layout`
                  : `↓ Drop to place ${activeDrag.name} at U${previewU}${activeDrag.u > 1 ? `–U${previewU + activeDrag.u - 1}` : ''}`}
              </div>
            )}
          </div>
          {thermalMode && (
            <div className="thermal-legend">
              <span><i className="cool" />Cool (&lt;450 W)</span>
              <span><i className="warm" />Warm (450–850 W)</span>
              <span><i className="hot" />Hot (&gt;850 W)</span>
              <strong>{btuHr.toLocaleString()} BTU/hr · {coolingTons} tons</strong>
            </div>
          )}
          <div
            ref={railRef}
            className={'rail' + (isAssembling && assemblingEntry?.start_u === null ? ' assembling-0u' : '')}
          >
            <span>Cabinet &amp; vertical equipment</span>
            {rack.items.filter(item => item.start_u === null).length === 0 ? (
              <small className="muted-note">No enclosure or 0U vertical PDU installed yet.</small>
            ) : (
              rack.items.filter(item => item.start_u === null).map(item => (
                <button
                  key={item.id}
                  className={
                    (selected === item.id ? 'selected ' : '') +
                    (isAssembling && progress?.item === item.id ? 'installing-0u' : '')
                  }
                  onClick={() => setSelected(item.id)}
                >
                  {catalog[item.sku].name}
                </button>
              ))
            )}
          </div>
        </div>

        <aside className="panel inspector">
          <div className="inspector-head">
            <h2>Design inspector</h2>
            {report && (
              busy ? (
                <span className="pill blue">Assembling…</span>
              ) : !allBuilt && realIssues.length === 0 ? (
                <span className="pill blue">Building · {completed.length}/{design.racks.length} racks</span>
              ) : (
                <span className={'pill ' + (isAllValid ? 'mint' : 'amber')}>
                  {isAllValid ? 'Valid design' : 'Draft · Review'}
                </span>
              )
            )}
          </div>

          {report && (
            !allBuilt && !busy && realIssues.length === 0 && nextUnbuilt ? (
              <div className="status-strip info" aria-live="polite">
                <strong>
                  {completed.length} of {design.racks.length} racks assembled. Assemble {nextUnbuilt.id} to complete full capacity &amp; N+1 checks.
                </strong>
                <button type="button" className="primary" onClick={() => onBuild(nextUnbuilt.id)}>
                  <PlayIcon size={14} /> Assemble {nextUnbuilt.id} live
                </button>
              </div>
            ) : (
              <div className={'status-strip ' + (isAllValid ? 'ok' : (busy || (!allBuilt && realIssues.length === 0) ? 'info' : 'warn'))} aria-live="polite">
                <strong>
                  {isAllValid ? (
                    <><CheckCircleIcon size={14} /> Meets all capacity, power, N+1 and budget limits.</>
                  ) : busy ? (
                    'Assembly in progress…'
                  ) : (
                    <><AlertTriangleIcon size={14} /> Draft requires review before approval.</>
                  )}
                </strong>
                {chips.length > 0 && (
                  <div className="issue-chips">
                    {chips.map(chip => <span key={chip} className="pill amber">{chip}</span>)}
                  </div>
                )}
                {hasFixableIssues && onApplyFixedDesign && (
                  <button
                    type="button"
                    className="primary ai-fix-btn"
                    disabled={busy || aiFixing}
                    onClick={requestAiFix}
                  >
                    <SparklesIcon size={14} /> {aiFixing ? 'AI analyzing draft…' : 'Fix Draft with AI'}
                  </button>
                )}
              </div>
            )
          )}

          {fixError && <div className="warning-box" role="alert">{fixError}</div>}

          {fixPreview && (
            <div className="ai-fix-preview">
              <div className="fix-head">
                <strong><SparklesIcon size={14} /> AI Proposed Fix</strong>
                <span className={`pill ${fixPreview.valid ? 'mint' : 'amber'}`}>
                  {fixPreview.valid ? 'Valid' : 'Improved'}
                </span>
              </div>
              <small>{fixPreview.provider} · {fixPreview.model} · {Math.round(fixPreview.latency_ms)} ms</small>
              <div className="fix-metrics">
                <span>Cost: <strong>{formatMoney(fixPreview.report.totals.cost)}</strong></span>
                <span>Power: <strong>{(fixPreview.report.totals.watts / 1000).toFixed(2)} kW</strong></span>
              </div>
              {fixPreview.changes?.length > 0 && (
                <ul>{fixPreview.changes.map((c, idx) => <li key={idx}>{c}</li>)}</ul>
              )}
              <div className="actions">
                <button
                  type="button"
                  className="primary"
                  onClick={() => {
                    onApplyFixedDesign(fixPreview.design, fixPreview.report);
                    setFixPreview(null);
                  }}
                >
                  Apply Fix
                </button>
                <button type="button" className="secondary" onClick={() => setFixPreview(null)}>
                  Dismiss
                </button>
              </div>
            </div>
          )}

          <div className="kpi-pair">
            <div className={'kpi-tile ' + (overBudget ? 'warn' : 'ok')}>
              <span className="kpi-label">BUDGET</span>
              <strong>{formatMoney(totalCost)}</strong>
              <small>of {formatMoney(budgetLimit)}</small>
              <div className="meter"><i style={{ width: `${budgetPct}%` }} /></div>
              <span className="kpi-note">
                {overBudget
                  ? `${formatMoney(totalCost - budgetLimit)} over budget`
                  : `${formatMoney(Math.max(0, budgetLimit - totalCost))} remaining`}
              </span>
            </div>
            <div className={'kpi-tile ' + (overPower ? 'warn' : 'ok')}>
              <span className="kpi-label">RACK POWER</span>
              <strong>{rackPowerKw.toFixed(2)} kW</strong>
              <small>of {powerLimitKw.toFixed(1)} kW max</small>
              <div className="meter"><i style={{ width: `${powerPct}%` }} /></div>
              <span className="kpi-note">
                {overPower ? `${(rackPowerKw - powerLimitKw).toFixed(2)} kW over limit` : 'Within limit'}
              </span>
            </div>
          </div>

          <div className="cap-block">
            <div className="cap-title">
              <h3>Capacity summary</h3>
              {requirements?.n_plus_one && <small>Includes N-1 survival</small>}
            </div>
            {capacityRows.map(row => {
              const totalOk = row.total + 1e-6 >= row.target;
              const n1Ok = !requirements?.n_plus_one || row.surviving + 1e-6 >= row.target;
              const ok = totalOk && n1Ok;
              const maxScale = Math.max(row.target, row.total, 1);
              return (
                <div className="cap-row" key={row.key}>
                  <div className="cap-labels">
                    <span>{row.label}</span>
                    <strong className={ok ? 'text-mint' : 'text-amber'}>
                      {row.total.toLocaleString()} / {row.target.toLocaleString()} {ok ? '✓' : '!'}
                    </strong>
                  </div>
                  <div className="cap-bar" title={`Target ${row.target}, Total ${row.total}, N-1 ${row.surviving}`}>
                    <i className="total" style={{ width: `${Math.min(100, (row.total / maxScale) * 100)}%` }} />
                    {requirements?.n_plus_one && (
                      <i className="surviving" style={{ width: `${Math.min(100, (row.surviving / maxScale) * 100)}%` }} />
                    )}
                    <b className="target-mark" style={{ left: `${Math.min(100, (row.target / maxScale) * 100)}%` }} />
                  </div>
                  {requirements?.n_plus_one && (
                    <small className={n1Ok ? '' : 'text-amber'}>
                      After 1 host loss: {row.surviving.toLocaleString()} {row.unit}
                    </small>
                  )}
                </div>
              );
            })}
          </div>

          {picked && (() => {
            const pickedSpec = catalog[picked.sku];
            const role = getRoleInfo(pickedSpec?.category);
            return (
            <div className="selection">
              <div className="selection-role-head">
                <span className={`role-pill ${role.colorClass}`}>{role.label}</span>
                <span className="mono">{picked.start_u !== null
                  ? `U${picked.start_u}${pickedSpec.u > 1 ? `–U${picked.start_u + pickedSpec.u - 1}` : ''}`
                  : '0U'}</span>
              </div>
              <h3>{pickedSpec.name}</h3>
              <p className="selected-role-desc">{role.purpose}</p>
              <small className="selected-role-meta">
                <strong>Placement:</strong> {role.placementRule}<br />
                {specSummary(pickedSpec)} · {formatMoney(pickedSpec.price)}
              </small>
              <div className="actions">
                {picked.start_u !== null && (
                  <>
                    <button className="secondary" disabled={busy} onClick={() => moveOrAdd(picked, picked.start_u + 1)}>↑ 1U</button>
                    <button className="secondary" disabled={busy} onClick={() => moveOrAdd(picked, picked.start_u - 1)}>↓ 1U</button>
                  </>
                )}
                {['compute', 'storage', 'accelerator'].includes(pickedSpec?.category) && (
                  <button
                    className={failedItemId === picked.id ? 'primary' : 'secondary'}
                    onClick={() => setFailedItemId(failedItemId === picked.id ? null : picked.id)}
                  >
                    <ShieldIcon size={13} /> {failedItemId === picked.id ? 'Restore' : 'Fail host'}
                  </button>
                )}
                <button
                  className="secondary danger-ghost"
                  disabled={busy}
                  onClick={() => {
                    onChange(rack.id, rack.items.filter(item => item.id !== picked.id));
                    setSelected(null);
                  }}
                >
                  <TrashIcon size={14} /> Remove
                </button>
              </div>
            </div>
            );
          })()}

          <div className="telemetry-block">
            <h3>Thermal, power &amp; balance</h3>
            <div className="kv"><span>Cooling load</span><strong>{btuHr.toLocaleString()} BTU/hr ({coolingTons} t)</strong></div>
            <div className="kv">
              <span>Switch ports</span>
              <strong>{switchPortsUsed} / {switchPortsTotal || '—'}</strong>
            </div>
            <div className="kv">
              <span>PDU feed load</span>
              <strong>
                {rackPowerKw.toFixed(2)} / {pduCapacityW ? (pduCapacityW / 1000).toFixed(1) : '—'} kW
                {requirements?.dual_network && pduList.length >= 2 ? ' (A/B)' : ''}
              </strong>
            </div>
            {heavyHighItems.length > 0 && (
              <div className="cog-warning">
                <AlertTriangleIcon size={13} /> Heavy gear above U20 ({heavyHighItems.map(i => catalog[i.sku].name.split(' · ')[0]).join(', ')}). Consider mounting lower for stability.
              </div>
            )}
          </div>

          {realWarnings.length > 0 && (
            <div className="warning-box" aria-live="polite">
              <strong>{busy ? 'Assembly in progress' : 'Active checks'}</strong>
              <ul>{realWarnings.slice(0, 5).map((issue, index) => <li key={index}>{issue.message}</li>)}</ul>
              {realWarnings.length > 5 && <span>{realWarnings.length - 5} more checks in Bill of Materials.</span>}
            </div>
          )}

          <div className="installed-list">
            <h3>Installed equipment ({installedSorted.length})</h3>
            {!installedSorted.length ? (
              <p className="muted-note">No equipment installed yet. Click Assemble live or Quick-fill all above.</p>
            ) : (
              <ul>
                {installedSorted.map(item => {
                  const spec = catalog[item.sku];
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        className={selected === item.id ? 'selected' : ''}
                        onClick={() => setSelected(item.id)}
                      >
                        <span className="inst-u">{item.start_u !== null ? `U${item.start_u}` : '0U'}</span>
                        <span className="inst-name">
                          <span className={`role-dot ${getRoleInfo(spec.category).colorClass}`} title={getRoleInfo(spec.category).label} />
                          {spec.name}
                        </span>
                        <span className="inst-price">{formatMoney(spec.price)}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>
      </div>
    </section>
  );
}
