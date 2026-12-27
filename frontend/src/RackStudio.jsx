import React, { useEffect, useRef, useState } from 'react';
import { read } from './api';
import { getRoleInfo, specSummary } from './equipmentInfo';
import { CabinetFrame, StudioHardware } from './StudioArtwork';
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  BoltIcon,
  CheckCircleIcon,
  CpuIcon,
  ExternalLinkIcon,
  LayersIcon,
  MessageSquareIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  SearchIcon,
  SendIcon,
  ShieldIcon,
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
    <span className={`chassis-face ${category}${compact ? ' compact' : ''}`} data-units={spec?.u} aria-hidden="true">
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
  design, plannedDesign, requirements, active, setActive, catalog, rackUnits, report, progress, busy,
  assemblySpeed = 'slow', setAssemblySpeed, assemblyPaused = false, onTogglePause, onSkipAssembly,
  onBuild, onBuildAll, onQuickFillAll, onApplyFixedDesign, onFinish, onChange, onUndoEdit, canUndoEdit, onClearRack, onFloor,
  completed, confirmed,
}) {
  const [drag, setDrag] = useState(null);
  const [hoverU, setHoverU] = useState(null);
  const [selected, setSelected] = useState(null);
  const [manualPlacement, setManualPlacement] = useState(null);
  const [filter, setFilter] = useState('Compute');
  const [search, setSearch] = useState('');
  const [thermalMode, setThermalMode] = useState(false);
  const [rackView, setRackView] = useState('front');
  const [failedItemId, setFailedItemId] = useState(null);
  const [aiFixing, setAiFixing] = useState(false);
  const [fixPreview, setFixPreview] = useState(null);
  const [fixError, setFixError] = useState('');
  const [panelTab, setPanelTab] = useState('inspector');
  const [copilotInput, setCopilotInput] = useState('');
  const [copilotBusy, setCopilotBusy] = useState(false);
  const [copilotMessages, setCopilotMessages] = useState([]);
  const copilotFeedRef = useRef(null);
  const stageRef = useRef(null);
  const viewport = useRef(null);
  const bayRef = useRef(null);
  const dragSession = useRef(null);
  const draggedClick = useRef(false);
  const railRef = useRef(null);
  const latestChassis = useRef(null);
  const prevProgressRack = useRef(null);
  const rack = design.racks.find(item => item.id === active) || design.racks[0];
  const values = report?.racks[rack.id];
  const picked = rack.items.find(item => item.id === selected);
  const categories = {
    Compute: ['compute', 'accelerator'],
    Storage: ['storage'],
    Network: ['network'],
    Power: ['power', 'ups'],
    Cabinets: ['enclosure'],
  };
  const equipment = Object.values(catalog);
  const query = search.trim().toLowerCase();
  const list = equipment.filter(spec => query
    ? `${spec.name} ${spec.id}`.toLowerCase().includes(query)
    : categories[filter].includes(spec.category));
  const activeDrag = drag && catalog[drag.sku];
  const isAssembling = busy && progress?.rack === rack.id;
  const assemblingEntry = isAssembling && progress?.entry ? progress.entry : null;
  const assemblingSpec = assemblingEntry ? catalog[assemblingEntry.sku] : null;
  const seatDurationMap = { slow: '1.05s', normal: '0.6s', fast: '0.22s' };
  const seatDurationCss = seatDurationMap[assemblySpeed] || '1.05s';

  useEffect(() => { setSelected(null); setDrag(null); setHoverU(null); setManualPlacement(null); }, [rack.id]);
  useEffect(() => {
    if (failedItemId && !design.racks.some(r => r.items.some(i => i.id === failedItemId))) {
      setFailedItemId(null);
    }
  }, [design, failedItemId]);
  useEffect(() => {
    if (report?.valid) setFixPreview(null);
  }, [report]);
  useEffect(() => {
    if (panelTab === 'copilot' && copilotFeedRef.current) {
      copilotFeedRef.current.scrollTop = copilotFeedRef.current.scrollHeight;
    }
  }, [copilotMessages, copilotBusy, panelTab]);

  async function sendCopilot(promptOverride) {
    const instruction = (promptOverride ?? copilotInput).trim();
    if (!instruction || copilotBusy) return;
    setPanelTab('copilot');
    setCopilotInput('');
    const userMsg = { id: crypto.randomUUID(), role: 'user', content: instruction };
    const nextHistory = copilotMessages
      .slice(-4)
      .map(m => ({ role: m.role, content: m.content }));
    setCopilotMessages(prev => [...prev, userMsg]);
    setCopilotBusy(true);
    try {
      const res = await read('/designs/copilot', {
        requirements,
        design,
        instruction,
        history: nextHistory,
      });
      setCopilotMessages(prev => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          mode: res.mode,
          content: res.reply,
          proposed_design: res.proposed_design,
          proposed_report: res.proposed_report,
          proposed_requirements: res.proposed_requirements,
          diff: res.diff,
          provider: res.provider,
          model: res.model,
          latency_ms: res.latency_ms,
          applied: false,
          discarded: false,
        },
      ]);
    } catch (err) {
      setCopilotMessages(prev => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          mode: 'error',
          content: err.message || 'Copilot request failed.',
        },
      ]);
    } finally {
      setCopilotBusy(false);
    }
  }

  function applyCopilotDiff(msgId) {
    const msg = copilotMessages.find(m => m.id === msgId);
    if (!msg || !msg.proposed_design || !msg.proposed_report || !onApplyFixedDesign) return;
    onApplyFixedDesign(msg.proposed_design, msg.proposed_report, msg.proposed_requirements);
    setCopilotMessages(prev => prev.map(m => (m.id === msgId ? { ...m, applied: true } : m)));
  }

  function discardCopilotDiff(msgId) {
    setCopilotMessages(prev => prev.map(m => (m.id === msgId ? { ...m, discarded: true } : m)));
  }
  useEffect(() => {
    const activeRack = progress?.rack || null;
    if (activeRack && activeRack !== prevProgressRack.current && window.innerWidth <= 1030) {
      stageRef.current?.scrollIntoView({ behavior: 'instant', block: 'start' });
    }
    prevProgressRack.current = activeRack;
  }, [progress?.rack]);
  useEffect(() => {
    const container = viewport.current;
    if (!isAssembling || !assemblingEntry) return;
    if (assemblingEntry.start_u === null) {
      if (window.innerWidth <= 1030) {
        railRef.current?.scrollIntoView({ behavior: 'instant', block: 'nearest' });
      }
      return;
    }
    if (!container) return;
    const span = assemblingSpec?.u || 1;
    const midU = assemblingEntry.start_u + Math.floor((span - 1) / 2);
    const targetEl = container.querySelector(`[data-u="${midU}"]`) || latestChassis.current;
    if (!targetEl) return;
    targetEl.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      block: 'nearest',
    });
  }, [progress?.item, progress?.phase, rack.id, isAssembling, assemblingEntry, assemblingSpec]);

  function moveOrAdd(data, start) {
    if (!data || busy || (start !== null && !freeAt(catalog[data.sku], start, data.id))) return;
    const next = rack.items.slice();
    const id = data.id || crypto.randomUUID();
    if (data.id) {
      const index = next.findIndex(item => item.id === data.id);
      if (index < 0 || next[index].start_u === start) return;
      next[index] = { ...next[index], start_u: start };
    } else {
      next.push({ id, sku: data.sku, start_u: start });
    }
    if (start !== null) setManualPlacement({ id, start });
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

  function beginDrag(event, data) {
    if (busy || event.button !== 0 || !event.isPrimary || !catalog[data.sku]?.u) return;
    const target = event.target.closest('button, a');
    if (target?.matches('a') || (event.pointerType === 'touch' && !target)) return;
    dragSession.current = { data, x: event.clientX, y: event.clientY, pointer: event.pointerId, moved: false };
    (target || event.currentTarget).setPointerCapture(event.pointerId);
  }

  function unitAtPointer(event) {
    const bounds = bayRef.current?.getBoundingClientRect();
    if (!bounds || event.clientX < bounds.left || event.clientX >= bounds.right ||
      event.clientY < bounds.top || event.clientY >= bounds.bottom) return null;
    return rackUnits - Math.floor((event.clientY - bounds.top) / bounds.height * rackUnits);
  }

  function dropStart(u, units) {
    return Math.max(1, Math.min(rackUnits - units + 1, u - units + 1));
  }

  function followDrag(event) {
    const session = dragSession.current;
    if (!session || session.pointer !== event.pointerId) return;
    if (!session.moved && Math.hypot(event.clientX - session.x, event.clientY - session.y) < 5) return;
    session.moved = true;
    setDrag(session.data);
    setHoverU(unitAtPointer(event));
  }

  function finishDrag(event) {
    const session = dragSession.current;
    if (!session || session.pointer !== event.pointerId) return;
    const u = event.type === 'pointerup' ? unitAtPointer(event) : null;
    if (session.moved && u !== null) moveOrAdd(session.data, dropStart(u, catalog[session.data.sku].u));
    draggedClick.current = session.moved;
    dragSession.current = null;
    setDrag(null);
    setHoverU(null);
  }

  function suppressDragClick(event) {
    if (!draggedClick.current || event.detail === 0) return;
    draggedClick.current = false;
    event.preventDefault();
    event.stopPropagation();
  }

  const previewU = hoverU !== null && activeDrag ? dropStart(hoverU, activeDrag.u) : null;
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
  const plannedItems = plannedDesign?.racks.find(entry => entry.id === rack.id)?.items
    .filter(item => item.start_u !== null) || [];
  const pendingItems = builtIds.has(rack.id) ? [] : plannedItems.filter(item =>
    !rack.items.some(installed => installed.sku === item.sku && installed.start_u === item.start_u));
  const assemblyTotal = builtIds.has(rack.id) ? installedCount : Math.max(installedCount, plannedItems.length);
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
    <section className={'premium-rack-studio' + (drag ? ' dragging' : '') + (isAssembling ? ' assembling' : '') + (assemblyPaused ? ' paused' : '')}
      onPointerDownCapture={() => { draggedClick.current = false; }}
      onPointerMove={followDrag} onPointerUp={finishDrag} onPointerCancel={finishDrag}
      onClickCapture={suppressDragClick}>
      <div className="page-heading studio-heading">
        <div>
          <h1>Rack Studio</h1>
        </div>
      </div>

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
              title={`${entry.id} · ${statusLabel}`}
            >
              {entry.id}
            </button>
          );
        })}
      </div>

      <div className="studio">
        <aside className="panel catalogue">
          <h2>Catalogue</h2>
          <div className="search-field compact-search">
            <SearchIcon size={15} />
            <input
              type="search"
              aria-label="Search equipment catalogue"
              placeholder="Search hardware…"
              value={search}
              onChange={event => setSearch(event.target.value)}
            />
          </div>
          <div className="cat-pills" role="tablist" aria-label="Equipment categories">
            {Object.entries(categories).map(([label, group]) => (
              <button
                type="button"
                key={label}
                role="tab"
                aria-selected={!query && filter === label}
                className={!query && filter === label ? 'selected' : ''}
                onClick={() => { setFilter(label); setSearch(''); }}
              >
                {label} <span>({equipment.filter(spec => group.includes(spec.category)).length})</span>
              </button>
            ))}
          </div>
          <div className="catalog-list">
            {!list.length && <p className="muted-note">No matching equipment.</p>}
            {list.map(spec => (
              <div
                className="catalogue-item"
                key={spec.id}
                data-mountable={spec.u > 0}
                onPointerDown={event => beginDrag(event, { sku: spec.id })}
              >
                <div className="studio-item-body">
                  {spec.category === 'enclosure' ? <Chassis spec={spec} /> : <StudioHardware spec={spec} thumbnail />}
                  <strong>{spec.name.split(' · ')[0]}</strong>
                  <span>{spec.usable_u ?? spec.u}U · {spec.watts ? `${spec.watts} W · ` : ''}{formatMoney(spec.price)}</span>
                </div>
                <div className="studio-item-actions">
                  <button
                    onClick={() => add(spec)}
                    disabled={busy || (spec.u > 0 && !Array.from(
                      { length: rackUnits }, (_, i) => i + 1).some(u => freeAt(spec, u)))}
                    className="studio-item-add"
                    title={spec.u > 0 ? 'Add to first free slot or drag to a rack unit' : 'Add to cabinet'}
                    aria-label={'Add ' + spec.name}
                  >
                    {spec.u > 0 ? <span className="studio-grip" aria-hidden="true" /> : <PlusIcon size={15} />}
                  </button>
                  {spec.source_url && <a href={spec.source_url} target="_blank" rel="noreferrer" aria-label={`${spec.name} datasheet`} title="Datasheet"><ExternalLinkIcon size={13} /></a>}
                </div>
              </div>
            ))}
          </div>
        </aside>

        <div ref={stageRef} className={'rack-stage panel' + (isAssembling ? ' assembling' : '')}>
          <div className="rack-view-bar">
            <div className="segment" role="group" aria-label="Rack elevation view">
              <button type="button" className={rackView === 'front' ? 'selected' : ''} onClick={() => setRackView('front')}>Front</button>
              <button type="button" className={rackView === 'rear' ? 'selected' : ''} onClick={() => setRackView('rear')}>Rear Cabling</button>
            </div>
            <span className="mono rack-view-meta">
              {requirements?.dual_network ? 'Dual A/B feeds · Redundant ToR' : 'Feed A · Single ToR'}
            </span>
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
          {rackView === 'rear' ? (() => {
            const hasDual = Boolean(requirements?.dual_network || pduList.length >= 2);
            const switches = rack.items.filter(it => catalog[it.sku]?.category === 'network' && it.start_u !== null);
            const rearItems = rack.items
              .filter(it => it.start_u !== null && catalog[it.sku])
              .sort((a, b) => b.start_u - a.start_u);
            return (
              <div className="rear-cabinet-wrap">
                <div className="rear-pdu rear-pdu-a" title="PDU Feed A (Primary)">
                  <span>PDU A</span>
                  <small>{(rackPowerKw / (hasDual ? 2 : 1)).toFixed(2)} kW</small>
                </div>
                <div className="rear-cabinet">
                  <div className="rear-head">{rack.id} · Rear Backplane &amp; Power Paths ({switches.length} ToR switch{switches.length === 1 ? '' : 'es'})</div>
                  {rearItems.length === 0 ? (
                    <p className="muted-note" style={{ padding: '48px 16px', textAlign: 'center' }}>Assemble or drag hardware to visualize A/B power &amp; uplink cabling.</p>
                  ) : (
                    <div className="rear-stack">
                      {rearItems.map(item => {
                        const spec = catalog[item.sku];
                        const isFailed = failedItemId === item.id;
                        const isNet = spec.category === 'network';
                        return (
                          <div
                            key={item.id}
                            className={`rear-unit ${spec.category}${isFailed ? ' failed' : ''}`}
                            onClick={() => setSelected(item.id)}
                          >
                            <span className="rear-cable-a" title="Power Feed A connected" />
                            <div className="rear-chassis">
                              <span className="rear-u">U{item.start_u}</span>
                              <div className="rear-fans" aria-hidden="true"><i /><i /><i /></div>
                              <strong className="rear-name">{isFailed ? `OFFLINE · ${spec.name.split(' · ')[0]}` : spec.name.split(' · ')[0]}</strong>
                              <span className="rear-ports">
                                <em className="psu-pill">PSU-A</em>
                                <em className={`psu-pill${hasDual ? ' b' : ' off'}`}>PSU-B</em>
                                {!isNet && <em className="nic-pill">{hasDual ? '2×25G' : '25G'}</em>}
                              </span>
                            </div>
                            <span className={`rear-cable-b${hasDual ? '' : ' off'}`} title={hasDual ? 'Power Feed B connected' : 'No redundant Feed B'} />
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
                <div className={`rear-pdu rear-pdu-b${hasDual ? '' : ' off'}`} title={hasDual ? 'PDU Feed B (Redundant)' : 'Single-feed design'}>
                  <span>PDU B</span>
                  <small>{hasDual ? `${(rackPowerKw / 2).toFixed(2)} kW` : 'N/A'}</small>
                </div>
              </div>
            );
          })() : (
          <div className="rack-scroll" ref={viewport}>
            <div key={rack.id} className="studio-cabinet" style={{ '--rack-units': rackUnits }}>
            <CabinetFrame />
            <strong className="studio-ruler-cap">{rackUnits}U</strong>
            <div
              ref={bayRef}
              className={'cabinet' + (drag ? ' dragging' : '') + (isAssembling ? ' assembling' : '')}
              style={{ '--rack-units': rackUnits, '--seat-duration': seatDurationCss }}
            >
              {Array.from({ length: rackUnits }, (_, index) => rackUnits - index).map((u, index) => {
                const isTargetU = isAssembling &&
                  assemblingEntry?.start_u !== null &&
                  assemblingSpec &&
                  u >= assemblingEntry.start_u &&
                  u < assemblingEntry.start_u + assemblingSpec.u;
                const unavailable = activeDrag && !freeAt(activeDrag, dropStart(u, activeDrag.u), drag.id);
                return (
                  <div
                    key={u}
                    data-u={u}
                    className={'rack-slot' + (isTargetU ? ' target-u' : '') + (unavailable ? ' unavailable-u' : '')}
                    style={{ gridRow: index + 1 }}
                  >
                    <span>{u}</span>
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
                  style={{ gridRow: `${rackUnits - previewU - activeDrag.u + 2} / span ${activeDrag.u}` }}
                >
                  {!invalidDrop && <div className="studio-drop-hardware"><StudioHardware spec={activeDrag} /></div>}
                </div>
              )}
              {rack.items.filter(item => item.start_u !== null && item.start_u >= 1 &&
                item.start_u + catalog[item.sku].u - 1 <= rackUnits).map(item => {
                const spec = catalog[item.sku];
                const isFailed = failedItemId === item.id;
                const tTier = thermalMode ? thermalTier(spec.watts) : '';
                const manuallySeated = manualPlacement?.id === item.id && manualPlacement.start === item.start_u;
                return (
                  <button
                    type="button"
                    key={item.id}
                    ref={progress?.item === item.id ? latestChassis : undefined}
                    className={
                      'mounted ' +
                      (selected === item.id ? 'picked ' : '') +
                      (progress?.item === item.id ? 'installing ' : '') +
                      (manuallySeated ? 'manually-seated ' : '') +
                      (isFailed ? 'simulated-failure ' : '') +
                      (thermalMode ? `thermal-${tTier} ` : '')
                    }
                    style={{ gridRow: `${rackUnits - item.start_u - spec.u + 2} / span ${spec.u}` }}
                    title={`${spec.name} · U${item.start_u} · ${spec.watts} W`}
                    aria-label={'Select ' + spec.name + ' at U' + item.start_u}
                    onClick={() => setSelected(item.id)}
                    onPointerDown={event => beginDrag(event, item)}
                    onAnimationEnd={manuallySeated ? () => setManualPlacement(null) : undefined}
                  >
                    <StudioHardware spec={spec} />
                    <span className="mounted-label">
                      {isFailed ? `FAULT · ${spec.name}` : spec.name}
                      <em>{thermalMode ? `${spec.watts} W` : `${spec.u}U`}</em>
                    </span>
                  </button>
                );
              })}
            </div>
            </div>
            {drag && previewU !== null && activeDrag && (
              <div className={'drop-banner ' + (invalidDrop ? 'invalid' : '')} role="status">
                {invalidDrop
                  ? `Slot occupied at U${previewU}–U${previewU + activeDrag.u - 1} — keeps last valid layout`
                  : `↓ Drop to place ${activeDrag.name} at U${previewU}${activeDrag.u > 1 ? `–U${previewU + activeDrag.u - 1}` : ''}`}
              </div>
            )}
          </div>
          )}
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
          <div className="studio-inspector-heading">
            <div>
              <h2>{panelTab === 'inspector' ? rack.id : 'Rack Copilot'}</h2>
              <p>{rackUnits}U cabinet</p>
            </div>
            <div className="studio-panel-tabs" role="tablist" aria-label="Rack panel mode">
              <button
                type="button"
                role="tab"
                aria-selected={panelTab === 'inspector'}
                className={panelTab === 'inspector' ? 'active' : ''}
                onClick={() => setPanelTab('inspector')}
              >
                Inspector
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={panelTab === 'copilot'}
                className={panelTab === 'copilot' ? 'active' : ''}
                onClick={() => setPanelTab('copilot')}
              >
                <MessageSquareIcon size={13} /> Copilot
              </button>
            </div>
          </div>

          {panelTab === 'copilot' ? (
            <div className="copilot-panel">
              <div className="copilot-head">
                <strong>Rack Copilot</strong>
                <small>Ask about this build or request validated hardware changes.</small>
              </div>
              <div className="copilot-chips">
                {[
                  'Explain this build',
                  'Make it $15k cheaper',
                  'Add a GPU node',
                  'Switch to HPE servers',
                  'Add dual switches & UPS',
                ].map(prompt => (
                  <button
                    key={prompt}
                    type="button"
                    className="brief-chip"
                    disabled={copilotBusy || busy}
                    onClick={() => sendCopilot(prompt)}
                  >
                    {prompt}
                  </button>
                ))}
              </div>
              <div className="copilot-feed" ref={copilotFeedRef}>
                {copilotMessages.length === 0 && (
                  <div className="copilot-empty">
                    <p>Try a command above or ask things like <em>&ldquo;What happens if the largest server fails?&rdquo;</em> or <em>&ldquo;Balance load across racks.&rdquo;</em></p>
                  </div>
                )}
                {copilotMessages.map(msg => (
                  <div key={msg.id} className={`copilot-msg ${msg.role}${msg.mode === 'error' ? ' error' : ''}`}>
                    <p>{msg.content}</p>
                    {msg.provider && (
                      <small className="copilot-meta">
                        {msg.provider} · {msg.model} · {Math.round(msg.latency_ms || 0)} ms
                      </small>
                    )}
                    {msg.mode === 'edit' && msg.diff && (
                      <div className="copilot-diff-card">
                        <div className="diff-head">
                          <strong>Proposed diff</strong>
                          <span className={`pill ${msg.diff.valid_after ? 'mint' : 'amber'}`}>
                            {msg.diff.valid_after ? 'Valid' : `Draft · ${msg.diff.issues_after?.length || 0} issue(s)`}
                          </span>
                        </div>
                        {msg.diff.changes?.length > 0 ? (
                          <ul className="diff-list">
                            {msg.diff.changes.map((line, i) => (
                              <li key={i} className={line.startsWith('+') ? 'add' : 'rem'}>{line}</li>
                            ))}
                          </ul>
                        ) : (
                          <small className="muted-note">Repacked existing hardware with no SKU count change.</small>
                        )}
                        <div className="diff-deltas">
                          <span className={msg.diff.cost_delta <= 0 ? 'delta-good' : 'delta-warn'}>
                            {msg.diff.cost_delta >= 0 ? '+' : ''}{formatMoney(msg.diff.cost_delta)}
                          </span>
                          <span className={msg.diff.watts_delta <= 0 ? 'delta-good' : 'delta-warn'}>
                            {msg.diff.watts_delta >= 0 ? '+' : ''}{(msg.diff.watts_delta / 1000).toFixed(2)} kW
                          </span>
                          <span>{msg.diff.cpu_delta >= 0 ? '+' : ''}{msg.diff.cpu_delta} vCPU</span>
                          <span>{msg.diff.ram_delta >= 0 ? '+' : ''}{msg.diff.ram_delta} GB</span>
                        </div>
                        {msg.diff.issues_after?.length > 0 && (
                          <small className="diff-warning">
                            Note: {msg.diff.issues_after[0].message}
                          </small>
                        )}
                        <div className="diff-actions">
                          {msg.applied ? (
                            <span className="pill mint"><CheckCircleIcon size={12} /> Applied</span>
                          ) : msg.discarded ? (
                            <span className="pill slate">Discarded</span>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="primary"
                                disabled={busy || !msg.proposed_design}
                                onClick={() => applyCopilotDiff(msg.id)}
                              >
                                Apply to Rack
                              </button>
                              <button
                                type="button"
                                className="secondary"
                                onClick={() => discardCopilotDiff(msg.id)}
                              >
                                Discard
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                ))}
                {copilotBusy && (
                  <div className="copilot-msg assistant pending">
                    <span className="spinner dark" /> Validating proposal…
                  </div>
                )}
              </div>
              <form
                className="copilot-input-bar"
                onSubmit={e => { e.preventDefault(); sendCopilot(); }}
              >
                <input
                  type="text"
                  aria-label="Ask or edit this rack"
                  placeholder="Ask or edit this rack…"
                  value={copilotInput}
                  disabled={copilotBusy || busy}
                  onChange={e => setCopilotInput(e.target.value)}
                />
                <button
                  type="submit"
                  className="primary icon-submit"
                  disabled={copilotBusy || busy || copilotInput.trim().length < 2}
                  aria-label="Send copilot message"
                >
                  <SendIcon size={14} />
                </button>
              </form>
            </div>
          ) : (
          <>
          <div className="premium-rack-summary">
            <div className="kv"><span><CpuIcon size={22} /> Capacity</span><strong>{values?.cpu ?? 0} vCPU<br />{values?.ram_gb ?? 0} GB RAM<br />{Number((values?.storage_tb ?? 0).toFixed(2))} TB raw</strong></div>
            <div className="kv"><span><LayersIcon size={22} /> Cost</span><strong title="Estimated cost for the full design">{formatMoney(totalCost)}</strong></div>
            <div className="kv"><span><BoltIcon size={22} /> Power (equip.)</span><strong>{rackPowerKw.toFixed(2)} kW</strong></div>
          </div>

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
          <section className="premium-assembly" aria-label="Assembly">
            <div className="kv"><h3>Assembly</h3><span>{assemblyTotal > 0
              ? `${installedCount} of ${assemblyTotal} installed`
              : 'No equipment installed'}</span></div>
            <progress aria-label="Assembly progress" max={assemblyTotal || 1} value={installedCount} />
            {!busy && (
              <button className="primary studio-assembly-primary" onClick={() => {
                if (allBuilt) onFloor();
                else if (isRackBuilt && nextUnbuilt) onBuild(nextUnbuilt.id);
                else onBuild(rack.id);
              }}>
                {allBuilt ? 'Review placement' : `Assemble ${isRackBuilt && nextUnbuilt ? nextUnbuilt.id : rack.id}`}
                <ArrowRightIcon size={15} />
              </button>
            )}
          </section>

          {report && (
            !allBuilt && !busy && realIssues.length === 0 && nextUnbuilt ? (
              <p className="studio-check-state" aria-live="polite"><AlertTriangleIcon size={17} /> {unbuiltRacks.length} {unbuiltRacks.length === 1 ? 'rack' : 'racks'} pending assembly</p>
            ) : (
              <div className={'status-strip ' + (isAllValid ? 'ok' : (busy || (!allBuilt && realIssues.length === 0) ? 'info' : 'warn'))} aria-live="polite">
                <strong>
                  {isAllValid ? (
                    <><CheckCircleIcon size={14} /> Meets all capacity, power, N+1 and budget limits.</>
                  ) : busy ? (
                    'Assembly in progress…'
                  ) : (
                    <><AlertTriangleIcon size={17} /> {realIssues.length || allIssues.length} checks to review</>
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
                    {aiFixing ? 'Analyzing draft…' : 'Repair draft automatically'}
                  </button>
                )}
              </div>
            )
          )}

          {pendingItems.length > 0 && (
            <details className="premium-disclosure studio-pending">
              <summary>Pending equipment ({pendingItems.length})</summary>
              <ul>
                {pendingItems.map(item => <li key={item.id}>
                  <span>U{item.start_u}</span> {catalog[item.sku]?.name}
                </li>)}
              </ul>
            </details>
          )}

          {fixError && <div className="warning-box" role="alert">{fixError}</div>}

          {fixPreview && (
            <div className="ai-fix-preview">
              <div className="fix-head">
                <strong>Proposed repair</strong>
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

          <details className="premium-disclosure premium-check-details">
            <summary>Capacity and limits</summary>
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

          </details>
          <div className="premium-assembly studio-assembly-actions">
            {!allBuilt && <details className="premium-disclosure">
              <summary>Assembly options</summary>
              <div className="actions">
                {onBuildAll && unbuiltRacks.length > 1 && <button type="button" className="secondary" disabled={busy}
                  onClick={onBuildAll}>Assemble all</button>}
                {onQuickFillAll && <button type="button" className="secondary" disabled={busy}
                  onClick={onQuickFillAll}>Quick-fill all</button>}
                {!isRackBuilt && installedCount > 0 && <button type="button" className="secondary" disabled={busy}
                  onClick={() => onFinish(rack.id)}>Mark ready</button>}
              </div>
              {setAssemblySpeed && <label className="field">Animation speed
                <select value={assemblySpeed} onChange={event => setAssemblySpeed(event.target.value)}>
                  <option value="slow">Slow</option><option value="normal">Normal</option><option value="fast">Fast</option>
                </select>
              </label>}
            </details>}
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

          <details className="telemetry-block premium-disclosure">
            <summary>Power &amp; cooling</summary>
            <div className="actions studio-tool-actions">
              <button type="button" className="secondary" aria-pressed={thermalMode}
                onClick={() => setThermalMode(value => !value)}>
                <BoltIcon size={14} /> {thermalMode ? 'Hide heatmap' : 'Show heatmap'}
              </button>
              <button type="button" className="secondary" disabled={!allServerItems.length}
                onClick={toggleSimulateLargestFailure}>
                <ShieldIcon size={14} /> {failedItemId ? 'Restore host' : 'Simulate host failure'}
              </button>
            </div>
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
          </details>

          <details className="premium-disclosure">
            <summary>Rack edits</summary>
            <div className="actions studio-tool-actions">
              {onUndoEdit && <button type="button" className="secondary" onClick={onUndoEdit} disabled={busy || !canUndoEdit}>
                <UndoIcon size={15} /> Undo
              </button>}
              {onClearRack && <button type="button" className="secondary" onClick={() => onClearRack(rack.id)} disabled={busy || !rack.items.length}>
                <TrashIcon size={15} /> Clear rack
              </button>}
            </div>
          </details>

          {realWarnings.length > 0 && (
            <div className="warning-box" aria-live="polite">
              <strong>{busy ? 'Assembly in progress' : 'Active checks'}</strong>
              <ul>{realWarnings.slice(0, 5).map((issue, index) => <li key={index}>{issue.message}</li>)}</ul>
              {realWarnings.length > 5 && <span>{realWarnings.length - 5} more checks in Bill of Materials.</span>}
            </div>
          )}

          <details className="installed-list premium-disclosure">
            <summary>Installed equipment ({installedSorted.length})</summary>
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
          </details>
          </>
          )}
        </aside>
      </div>
    </section>
  );
}
