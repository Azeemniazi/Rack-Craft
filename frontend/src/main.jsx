import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { buildRack, read, remove, update } from './api';
import Requirements, { initialRequirements } from './Requirements';
import Compare from './Compare';
import RackStudio, { Chassis, formatMoney } from './RackStudio';
import { StudioElevation } from './StudioArtwork';
import Floor from './Floor';
import Evaluation from './Evaluation';
import CatalogView from './CatalogView';
import CustomerRequest from './CustomerRequest';
import GuideDrawer from './GuideDrawer';
import { AppErrorBoundary } from './ErrorBoundary';
import {
  ArrowRightIcon,
  BarChartIcon,
  DatabaseIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FolderIcon,
  LayersIcon,
  PlayIcon,
  PlusIcon,
  PrinterIcon,
  ServerIcon,
  SlidersIcon,
  TrashIcon,
  XIcon,
} from './Icons';
import './styles.css';
import './premium.css';
import './studio.css';
import './graphite.css';

const PROJECT_NAV = [
  { id: 'projects', label: 'Projects', icon: FolderIcon },
  { id: 'intake', label: 'Intake', icon: SlidersIcon },
  { id: 'compare', label: 'Compare', icon: BarChartIcon },
  { id: 'studio', label: 'Rack Studio', icon: ServerIcon },
  { id: 'floor', label: 'Data Center', icon: LayersIcon },
  { id: 'bom', label: 'Proposal', icon: PrinterIcon },
];

function download(name, type, data) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Projects({ open, openColocation, onNew, busy }) {
  const [projects, setProjects] = useState(null);
  const [colocations, setColocations] = useState(null);
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState(null);

  function loadList() {
    Promise.all([
      read('/projects').catch(() => []),
      read('/colocation/reservations').catch(() => []),
    ])
      .then(([hw, colo]) => {
        setProjects(hw || []);
        setColocations(colo || []);
      })
      .catch(err => setError(err.message));
  }

  useEffect(() => {
    let active = true;
    Promise.all([
      read('/projects').catch(() => []),
      read('/colocation/reservations').catch(() => []),
    ])
      .then(([hw, colo]) => {
        if (!active) return;
        setProjects(hw || []);
        setColocations(colo || []);
      })
      .catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, []);

  async function handleDelete(kind, item) {
    setDeleting(item.id);
    setError('');
    try {
      await remove((kind === 'colocation' ? '/colocation/reservations/' : '/projects/') + item.id);
      loadList();
    } catch (err) {
      setError(err.message);
    } finally {
      setDeleting(null);
    }
  }

  const allItems = [
    ...(colocations || []).map(c => ({ ...c, kind: 'colocation' })),
    ...(projects || []).map(p => ({ ...p, kind: 'hardware' })),
  ].sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
  const loading = projects === null || colocations === null;

  return (
    <section className="fade-in">
      <div className="page-heading studio-heading">
        <div>
          <span className="eyebrow">Saved workspace</span>
          <h1>Projects &amp; Reservations</h1>
          <p>Reopen saved colocation reservations (power / rack U) and full turnkey hardware builds.</p>
        </div>
        <button className="primary" onClick={onNew} disabled={busy}>
          <PlusIcon size={16} /> New design
        </button>
      </div>

      {error && <div className="error-banner" role="alert"><span>{error}</span></div>}

      {!error && loading && <div className="panel"><p className="muted-note">Loading saved projects &amp; reservations…</p></div>}

      {!loading && allItems.length === 0 && (
        <div className="panel empty-state">
          <FolderIcon size={32} />
          <h3>No saved projects yet</h3>
          <p>Confirm a colocation reservation or save a hardware build to keep your work here.</p>
          <button className="primary" onClick={onNew}><PlusIcon size={15} /> Start in Workspace</button>
        </div>
      )}

      {allItems.length > 0 && (
        <div className="projects-grid">
          {allItems.map(item => (
            <article className="panel project-card" key={item.kind + '-' + item.id}>
              <div className="project-card-head">
                <div>
                  <h2>{item.title}</h2>
                  <small>Updated {new Date(item.updated_at).toLocaleString()}</small>
                </div>
                {item.kind === 'colocation' ? (
                  <span className="pill blue">
                    {item.mode === 'colocation_ru' ? 'Colocation · Rack U' : 'Colocation · Power'}
                  </span>
                ) : (
                  <span className="pill mint">Hardware Build</span>
                )}
              </div>

              {item.kind === 'colocation' ? (
                <div className="project-meta">
                  <div><span>Racks</span><strong>{item.rack_count ?? 1}</strong></div>
                  <div><span>Locked</span><strong>{item.confirmed_count ?? 0}/{item.rack_count ?? 1}</strong></div>
                  <div><span>Power</span><strong>{item.total_power_kw ?? 0} kW</strong></div>
                  <div><span>{item.requested_u ? 'Slice' : 'Cap'}</span><strong>{item.requested_u ? `${item.requested_u}U` : `${item.site_cap_kw_per_rack} kW`}</strong></div>
                </div>
              ) : (
                <div className="project-meta">
                  <div><span>Racks</span><strong>{item.rack_count ?? '—'}</strong></div>
                  <div><span>Built</span><strong>{item.built_count ?? 0}/{item.rack_count ?? '—'}</strong></div>
                  <div><span>Placed</span><strong>{item.placed_count ?? 0}/{item.rack_count ?? '—'}</strong></div>
                  <div><span>Est. cost</span><strong>{item.cost_usd ? formatMoney(item.cost_usd) : '—'}</strong></div>
                </div>
              )}

              <div className="project-card-actions">
                <button
                  className="primary"
                  onClick={() => (item.kind === 'colocation' ? openColocation(item.id) : open(item.id))}
                  disabled={busy || deleting === item.id}
                >
                  Open {item.kind === 'colocation' ? 'reservation' : 'project'} <ArrowRightIcon size={15} />
                </button>
                <button
                  className="icon-button danger-ghost"
                  aria-label={`Delete ${item.title}`}
                  disabled={busy || deleting === item.id}
                  onClick={() => handleDelete(item.kind, item)}
                >
                  <TrashIcon size={16} />
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function Bom({ report, requirements, design, active, catalog, confirmed, completed, rackCount }) {
  const [previewId, setPreviewId] = useState(active || design?.racks?.[0]?.id);
  useEffect(() => {
    if (design?.racks?.some(r => r.id === active)) setPreviewId(active);
  }, [active, design]);

  const entries = report?.bom || [];
  const project = requirements?.project || 'RackCraft design';
  const demand = requirements?.mode === 'profiles' && Array.isArray(requirements.profiles)
    ? requirements.profiles.reduce((acc, row) => ({
        cpu: acc.cpu + row.cpu * row.count,
        ram_gb: acc.ram_gb + row.ram_gb * row.count,
        storage_tb: acc.storage_tb + row.storage_tb * row.count,
      }), { cpu: 0, ram_gb: 0, storage_tb: 0 })
    : (requirements?.totals || { cpu: 0, ram_gb: 0, storage_tb: 0 });
  const rackUnits = requirements?.rack_units || 42;
  const previewRack = design?.racks?.find(r => r.id === previewId) || design?.racks?.[0];
  const totalPowerKw = ((report?.totals?.watts || 0) / 1000).toFixed(2);

  const exportCsv = () => download('rackcraft-bill-of-materials.csv', 'text/csv;charset=utf-8',
    ['SKU,Equipment,Rack U,Quantity,Unit estimate USD,Extended estimate USD,Manufacturer reference', ...entries.map(item => {
      const spec = catalog[item.sku];
      const uVal = spec ? (spec.u || 0) : 0;
      return [item.sku, '"' + item.name.replaceAll('"', '""') + '"', uVal, item.quantity, item.unit_cost, item.total_cost, item.source_url || ''].join(',');
    })].join('\r\n'));

  return (
    <section className="fade-in">
      <div className="page-heading studio-heading">
        <div>
          <div className="premium-proposal-title"><h1>Proposal review</h1>
            <span className="premium-draft">Draft</span>
          </div>
        </div>
        <div className="actions exports">
          <button className="secondary" disabled={!entries.length} onClick={exportCsv}>
            <DownloadIcon size={15} /> CSV
          </button>
          <button className="secondary" disabled={!entries.length} onClick={() => download('rackcraft-summary.json', 'application/json',
            JSON.stringify({ project, confirmed, completed, rackCount, report }, null, 2))}>
            <DownloadIcon size={15} /> JSON
          </button>
          <button className="primary" disabled={!entries.length} onClick={() => window.print()}>
            <PrinterIcon size={15} /> Export PDF
          </button>
        </div>
      </div>

      <div className="panel bom-metrics-strip">
        <div><span>Compute</span><strong>{demand.cpu.toLocaleString()} vCPU</strong></div>
        <div><span>Memory</span><strong>{demand.ram_gb.toLocaleString()} GB</strong></div>
        <div><span>Storage</span><strong>{Number(demand.storage_tb.toFixed(1))} TB</strong></div>
        <div><span>Power cap</span><strong>{requirements?.rack_power_kw || '—'} kW / rack</strong></div>
        <div><span>Budget</span><strong>{formatMoney(requirements?.budget_usd || 0)}</strong></div>
        <div><span>Status</span><strong>{completed.length}/{rackCount} built · {Object.keys(confirmed).length} placed</strong></div>
      </div>

      <div className="bom-layout">
        <div className="panel bill">
          <h2>Equipment schedule</h2>
          {!entries.length ? (
            <p className="muted-note" style={{ marginTop: '8px' }}>Build or quick-fill equipment in Rack Studio to populate the Bill of Materials.</p>
          ) : (
            <table>
              <thead>
                <tr><th>Equipment</th><th>Qty</th><th>Rack space</th><th>Unit est.</th><th>Extended est.</th></tr>
              </thead>
              <tbody>
                {entries.map(item => {
                  const spec = catalog[item.sku];
                  const totalU = spec?.u ? spec.u * item.quantity : 0;
                  return (
                    <tr key={item.sku}>
                      <th>
                        <div className="bom-item-cell">
                          {spec && <div className={`bom-thumb${spec.category === 'enclosure' ? ' premium-cabinet-thumb' : ''}`}>
                            {spec.category !== 'enclosure' && <Chassis spec={spec} compact />}
                          </div>}
                          <div>
                            <div className="bom-title-row">
                              <span className="bom-name">{item.name}</span>
                            </div>
                            <small>
                              {spec && <span>{spec.usable_u || spec.u}U · </span>}
                              <span>{item.sku}</span>
                              {item.source_url && (
                                <> · <a href={item.source_url} target="_blank" rel="noreferrer">Datasheet <ExternalLinkIcon size={11} /></a></>
                              )}
                            </small>
                          </div>
                        </div>
                      </th>
                      <td>{item.quantity}</td>
                      <td>{totalU > 0 ? `${totalU}U` : '0U'}</td>
                      <td>{formatMoney(item.unit_cost)}</td>
                      <td><strong>{formatMoney(item.total_cost)}</strong></td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <th colSpan={4}>Total estimated equipment cost (planning estimate)</th>
                  <td className="bom-total">{formatMoney(report.totals.cost)}</td>
                </tr>
              </tfoot>
            </table>
          )}
          {report?.issues.length > 0 && (
            <div className="warning-box">
              <strong>Draft review notes</strong>
              <ul>{report.issues.map((issue, index) => <li key={index}>{issue.message}</li>)}</ul>
            </div>
          )}
        </div>

        <aside className="panel bom-preview">
          <div className="stage-header">
            <h2>{project}</h2>
          </div>
          {design?.racks?.length > 1 && (
            <div className="bom-rack-switcher">
              {design.racks.map(r => (
                <button
                  key={r.id}
                  type="button"
                  className={previewRack?.id === r.id ? 'selected' : ''}
                  onClick={() => setPreviewId(r.id)}
                >
                  {r.id}
                </button>
              ))}
            </div>
          )}
          <div className="proposal-elevation" role="img" aria-label={`Equipment elevation for ${previewRack?.id || 'rack'}`}>
            <StudioElevation key={previewRack?.id} rack={previewRack} rackUnits={rackUnits} catalog={catalog} />
          </div>
          <dl className="premium-proposal-totals">
            <div><dt>Racks</dt><dd>{rackCount}</dd></div>
            <div><dt>Equipment load</dt><dd>{totalPowerKw} kW</dd></div>
            <div><dt>Estimate</dt><dd>{formatMoney(report?.totals.cost)}</dd></div>
          </dl>
          <p className="premium-warning">{Object.keys(confirmed).length !== rackCount
            ? 'Floor placement is pending.'
            : 'Placement confirmed in this planning draft.'}</p>
        </aside>
      </div>
    </section>
  );
}

function App() {
  const [tab, setTab] = useState('requirements');
  const [requirements, setRequirements] = useState(initialRequirements);
  const [configuration, setConfiguration] = useState(null);
  const [catalog, setCatalog] = useState({});
  const [scenarios, setScenarios] = useState([]);
  const [engines, setEngines] = useState(null);
  const [engine, setEngine] = useState('rule-based');
  const [floor, setFloor] = useState(null);
  const [results, setResults] = useState(null);
  const [option, setOption] = useState(null);
  const [design, setDesign] = useState(null);
  const [report, setReport] = useState(null);
  const [active, setActive] = useState(null);
  const [progress, setProgress] = useState(null);
  const [assemblySpeed, setAssemblySpeedState] = useState('slow');
  const [assemblyPaused, setAssemblyPaused] = useState(false);
  const speedRef = useRef('slow');
  const pausedRef = useRef(false);
  const skipRef = useRef(false);
  const [confirmed, setConfirmed] = useState({});
  const [completed, setCompleted] = useState([]);
  const [editHistory, setEditHistory] = useState([]);
  const [busy, setBusy] = useState(false);
  const [genSeconds, setGenSeconds] = useState(0);
  const genAbortRef = useRef(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(null);
  const [saveStatus, setSaveStatus] = useState('');
  const [guideOpen, setGuideOpen] = useState(false);
  const [restoredReservation, setRestoredReservation] = useState(null);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [tab]);

  function refreshFloor(excludeId) {
    const target = excludeId !== undefined ? excludeId : saved?.id;
    const qs = target ? `?exclude_project_id=${encodeURIComponent(target)}` : '';
    read('/floor' + qs)
      .then(site => setFloor(site))
      .catch(() => {});
  }

  useEffect(() => {
    Promise.all([read('/catalog'), read('/floor')])
      .then(([data, site]) => {
        setCatalog(Object.fromEntries(data.items.map(item => [item.id, item])));
        setFloor(site);
      })
      .catch(err => setError('Could not connect to RackCraft backend. ' + err.message));
    read('/scenarios').then(setScenarios).catch(() => {});
    read('/designs/engines')
      .then(data => {
        setEngines(data);
        setEngine(data.model_available ? 'configured' : 'rule-based');
      })
      .catch(() => {});
  }, []);

  function cancelGenerate() {
    if (genAbortRef.current) {
      genAbortRef.current.abort();
      genAbortRef.current = null;
    }
    setBusy(false);
    setGenSeconds(0);
  }

  async function generate(overrideEngine, overrideRequirements) {
    const selectedEngine = typeof overrideEngine === 'string' ? overrideEngine : engine;
    const reqPayload = overrideRequirements || requirements;
    if (genAbortRef.current) {
      genAbortRef.current.abort();
      genAbortRef.current = null;
    }
    const controller = new AbortController();
    genAbortRef.current = controller;
    let timedOut = false;
    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 42000);
    setBusy(true);
    setError('');
    setGenSeconds(0);
    const tickId = window.setInterval(() => setGenSeconds(s => s + 1), 1000);
    try {
      const result = await read('/designs/generate?engine=' + selectedEngine, reqPayload, controller.signal);
      if (genAbortRef.current !== controller) return;
      setConfiguration(structuredClone(reqPayload));
      setResults(result);
      setDesign(null);
      setOption(null);
      setReport(null);
      setSaved(null);
      setSaveStatus('');
      setTab('compare');
    } catch (err) {
      if (err.name === 'AbortError') {
        if (timedOut) {
          setError('AI generation timed out after 42s. Retry in a moment or switch to Deterministic Rule-Based Sizing for instant results.');
        }
        return;
      }
      setError(err.message);
    } finally {
      window.clearTimeout(timeoutId);
      window.clearInterval(tickId);
      if (genAbortRef.current === controller) {
        genAbortRef.current = null;
        setBusy(false);
        setGenSeconds(0);
      }
    }
  }

  function adjustBudgetAndGenerate(nextBudget) {
    const base = configuration || requirements;
    const nextRequirements = { ...base, budget_usd: nextBudget };
    setRequirements(nextRequirements);
    generate(engine, nextRequirements);
  }

  function applyRequirementPatchAndGenerate(patch) {
    if (!patch) return;
    const base = configuration || requirements;
    const nextRequirements = {
      ...base,
      ...patch,
      totals: patch.totals ? { ...base.totals, ...patch.totals } : base.totals,
    };
    setRequirements(nextRequirements);
    generate(engine, nextRequirements);
  }

  function selectOption(candidate) {
    const empty = { racks: candidate.design.racks.map(rack => ({ id: rack.id, items: [] })) };
    setOption(candidate);
    setDesign(empty);
    setActive(empty.racks[0].id);
    setReport(null);
    setProgress(null);
    setConfirmed({});
    setCompleted([]);
    setEditHistory([]);
    setSaved(null);
    setSaveStatus('');
    setError('');
    setTab('studio');
  }

  function setAssemblySpeed(next) {
    speedRef.current = next;
    setAssemblySpeedState(next);
  }

  function toggleAssemblyPause() {
    pausedRef.current = !pausedRef.current;
    setAssemblyPaused(pausedRef.current);
  }

  function skipAssembly() {
    skipRef.current = true;
    pausedRef.current = false;
    setAssemblyPaused(false);
  }

  async function buildRacks(rackIds) {
    if (busy || !option) return;
    const targetIds = rackIds.filter(id => !completed.includes(id));
    if (!targetIds.length) return;
    const timings = {
      slow: { targetMs: 550, seatMs: 1250 },
      normal: { targetMs: 300, seatMs: 700 },
      fast: { targetMs: 100, seatMs: 240 },
    };
    const waitControlled = async (ms) => {
      let elapsed = 0;
      while (elapsed < ms) {
        if (skipRef.current) return;
        await new Promise(resolve => window.setTimeout(resolve, 40));
        if (!pausedRef.current) elapsed += 40;
      }
    };

    setBusy(true);
    setSaveStatus('');
    setError('');
    pausedRef.current = false;
    setAssemblyPaused(false);
    skipRef.current = false;

    let workingDesign = structuredClone(design);
    const rackTotal = targetIds.length;

    try {
      for (let rIdx = 0; rIdx < targetIds.length; rIdx++) {
        const id = targetIds[rIdx];
        const rackStep = rIdx + 1;
        const targetRack = option.design.racks.find(rack => rack.id === id);
        if (!targetRack) continue;

        setActive(id);
        if (rIdx > 0 && !skipRef.current) {
          setProgress({
            rack: id,
            phase: 'switching',
            item: null,
            entry: null,
            index: 0,
            total: targetRack.items.length,
            rackStep,
            rackTotal,
          });
          await waitControlled(650);
        }

        const queue = [];
        let streamDone = false;
        let streamError = null;
        let notify = null;
        const wake = () => {
          if (notify) {
            const fn = notify;
            notify = null;
            fn();
          }
        };

        setProgress({
          rack: id,
          phase: 'targeting',
          item: null,
          entry: null,
          index: 0,
          total: targetRack.items.length,
          rackStep,
          rackTotal,
        });

        const streamPromise = buildRack(
          { requirements: configuration, design: option.design, current: workingDesign, rack_id: id },
          event => {
            if (event.type !== 'placement') return;
            queue.push(event);
            wake();
          },
        )
          .catch(err => {
            streamError = err;
          })
          .finally(() => {
            streamDone = true;
            wake();
          });

        while (!streamDone || queue.length > 0) {
          if (queue.length === 0) {
            await new Promise(resolve => { notify = resolve; });
            continue;
          }
          const event = queue.shift();
          const appendToWorking = () => {
            workingDesign = {
              ...workingDesign,
              racks: workingDesign.racks.map(rack => (
                rack.id === id ? { ...rack, items: [...rack.items, event.item] } : rack
              )),
            };
            setDesign(workingDesign);
            setReport(event.report);
          };

          if (skipRef.current) {
            appendToWorking();
            continue;
          }

          const currentTiming = timings[speedRef.current] || timings.slow;
          setProgress({
            rack: id,
            phase: 'targeting',
            item: event.item.id,
            entry: event.item,
            index: event.progress,
            total: event.total,
            rackStep,
            rackTotal,
          });
          await waitControlled(currentTiming.targetMs);

          appendToWorking();
          setProgress({
            rack: id,
            phase: 'seating',
            item: event.item.id,
            entry: event.item,
            index: event.progress,
            total: event.total,
            rackStep,
            rackTotal,
          });
          if (!skipRef.current) {
            await waitControlled((timings[speedRef.current] || timings.slow).seatMs);
          }
        }
        await streamPromise;
        if (streamError) throw streamError;
        setCompleted(previous => (previous.includes(id) ? previous : [...previous, id]));
      }
    } catch (err) {
      setError(err.message);
    } finally {
      pausedRef.current = false;
      setAssemblyPaused(false);
      skipRef.current = false;
      setProgress(null);
      setBusy(false);
    }
  }

  function buildAllRacks() {
    if (!design) return;
    const unbuilt = design.racks.filter(r => !completed.includes(r.id)).map(r => r.id);
    if (unbuilt.length) buildRacks(unbuilt);
  }

  async function quickFillAll() {
    if (busy || !option) return;
    setBusy(true);
    setError('');
    try {
      const filled = structuredClone(option.design);
      const checked = await read('/designs/validate', { requirements: configuration, design: filled });
      setEditHistory(prev => [...prev.slice(-19), { design, report }]);
      setDesign(filled);
      setReport(checked.report);
      setCompleted(filled.racks.map(r => r.id));
      setSaveStatus('');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function modify(rackId, items) {
    if (busy) return;
    const next = { ...design, racks: design.racks.map(rack => (rack.id === rackId ? { ...rack, items } : rack)) };
    setBusy(true);
    setError('');
    try {
      const result = await read('/designs/validate', { requirements: configuration, design: next });
      const invalid = result.report.issues.find(issue => issue.physical);
      if (invalid) throw new Error(invalid.message);
      setEditHistory(prev => [...prev.slice(-19), { design, report }]);
      setDesign(next);
      setReport(result.report);
      setSaveStatus('');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function undoEdit() {
    if (busy || !editHistory.length) return;
    const last = editHistory[editHistory.length - 1];
    setEditHistory(prev => prev.slice(0, -1));
    setDesign(last.design);
    setReport(last.report);
    if (last.configuration) setConfiguration(last.configuration);
    if (last.requirements) setRequirements(last.requirements);
    setSaveStatus('');
    setError('');
  }

  function clearRack(rackId) {
    setCompleted(prev => prev.filter(id => id !== rackId));
    modify(rackId, []);
  }

  function applyFixedDesign(nextDesign, nextReport, nextRequirements) {
    setEditHistory(prev => [...prev.slice(-19), { design, report, configuration, requirements }]);
    setDesign(nextDesign);
    setReport(nextReport);
    if (nextRequirements) {
      setConfiguration(nextRequirements);
      setRequirements(nextRequirements);
    }
    setCompleted(nextDesign.racks.map(r => r.id));
    setSaveStatus('');
    setError('');
  }

  function confirm(rackId, position) {
    setConfirmed(previous => ({ ...previous, [rackId]: position }));
    setCompleted(previous => (previous.includes(rackId) ? previous : [...previous, rackId]));
    setSaveStatus('');
  }

  function finishManual(id) {
    setCompleted(previous => (previous.includes(id) ? previous : [...previous, id]));
    setSaveStatus('');
  }

  function undo() {
    setConfirmed(previous => Object.fromEntries(Object.entries(previous).slice(0, -1)));
    setSaveStatus('');
  }

  async function save() {
    const state = { requirements: configuration, selected: option, design, report, confirmed, completed };
    setBusy(true);
    setError('');
    try {
      const item = saved
        ? await update('/projects/' + saved.id, { revision: saved.revision, state })
        : await read('/projects', state);
      setSaved({ id: item.id, revision: item.revision });
      setSaveStatus('Saved');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function open(id) {
    setBusy(true);
    setError('');
    try {
      const entry = await read('/projects/' + id);
      const state = entry.state;
      const current = await read('/designs/validate', { requirements: state.requirements, design: state.design });
      const planned = await read('/designs/validate', { requirements: state.requirements, design: state.selected.design });
      setRequirements(state.requirements);
      setConfiguration(state.requirements);
      setOption({ ...state.selected, report: planned.report, valid: planned.valid });
      setDesign(state.design);
      setReport(current.report);
      setConfirmed(state.confirmed);
      setCompleted(state.completed);
      setEditHistory([]);
      setActive(state.design.racks.find(rack => !state.completed.includes(rack.id))?.id || state.design.racks[0].id);
      setResults(null);
      setProgress(null);
      setSaved({ id: entry.id, revision: entry.revision });
      setSaveStatus('Saved');
      setTab('studio');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function openColocation(id) {
    setBusy(true);
    setError('');
    try {
      const entry = await read('/colocation/reservations/' + id);
      setRestoredReservation(entry);
      setTab('intake');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function newProject() {
    setTab('requirements');
    setRequirements(initialRequirements);
    setResults(null);
    setDesign(null);
    setOption(null);
    setReport(null);
    setConfirmed({});
    setCompleted([]);
    setEditHistory([]);
    setSaved(null);
    setSaveStatus('');
    setError('');
  }

  function launchDesignFlow(patch) {
    setRequirements(prev => ({
      ...initialRequirements,
      ...prev,
      ...patch,
      totals: patch.totals || prev.totals || initialRequirements.totals,
      profiles: patch.profiles || prev.profiles || initialRequirements.profiles,
    }));
    setResults(null);
    setDesign(null);
    setOption(null);
    setReport(null);
    setTab('requirements');
    setError('');
  }

  const stepEnabled = id =>
    ['projects', 'intake', 'requirements', 'catalog', 'evaluation'].includes(id) ||
    (id === 'compare' && Boolean(results)) ||
    (['studio', 'floor', 'bom'].includes(id) && Boolean(design));

  function navigate(id) {
    setTab(id);
    setError('');
  }

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [tab]);

  const section = tab === 'requirements' ? 'intake' : tab;
  const projectTitle = configuration?.project || requirements.project || 'Untitled project';

  return (
    <div className={`app-shell premium-shell${tab === 'studio' ? ' studio-shell' : ''}`}>
      <aside className="premium-rail">
        <button type="button" className="premium-wordmark" onClick={() => navigate('projects')} aria-label="RackCraft home">
          <span className="brand-mark" aria-hidden="true"><ServerIcon size={17} /></span>
          <span>RackCraft</span>
        </button>
        <nav className="premium-nav" aria-label="Project workflow">
          {PROJECT_NAV.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" disabled={busy || !stepEnabled(id)}
              aria-current={section === id ? 'page' : undefined}
              onClick={() => navigate(id === 'intake' ? (tab === 'intake' ? 'intake' : 'requirements') : id)}>
              <Icon size={18} /> <span>{label}</span>
            </button>
          ))}
        </nav>
        <nav className="premium-nav premium-utilities" aria-label="Resources">
          <a className="story-entry" href="/story/"><PlayIcon size={17} /> <span>Presentation</span></a>
          <button type="button" disabled={busy} aria-current={tab === 'catalog' ? 'page' : undefined} onClick={() => navigate('catalog')}><DatabaseIcon size={17} /> <span>Catalogue</span></button>
          <button type="button" disabled={busy} aria-current={tab === 'evaluation' ? 'page' : undefined} onClick={() => navigate('evaluation')}><BarChartIcon size={17} /> <span>Benchmarks</span></button>
          <button type="button" onClick={() => setGuideOpen(true)}><span aria-hidden="true" className="premium-help">?</span> <span>Guide</span></button>
        </nav>
      </aside>
      <header className="premium-project-bar">
        <div className="premium-breadcrumb">
          <button type="button" disabled={busy} onClick={() => navigate('projects')}>Projects</button>
          {tab !== 'projects' && <><span aria-hidden="true">/</span><strong>{projectTitle}</strong></>}
        </div>
        {design ? (
          <button className="primary save-project" onClick={save} disabled={busy} aria-label="Save project">
            {saveStatus === 'Saved' ? 'Saved' : 'Save'}
          </button>
        ) : (
          <button className="secondary" onClick={newProject} disabled={busy}><PlusIcon size={15} /> New project</button>
        )}
      </header>

      <main key={tab} className={`premium-main workspace-${tab}`}>
        {['intake', 'requirements'].includes(tab) && (
          <>
            <div className="page-heading premium-intake-heading"><h1>Customer request</h1></div>
            <div className="premium-mode" role="group" aria-label="Intake mode">
              <button type="button" aria-pressed={tab === 'requirements'} disabled={busy} onClick={() => navigate('requirements')}>Turnkey hardware</button>
              <button type="button" aria-pressed={tab === 'intake'} disabled={busy} onClick={() => navigate('intake')}>Colocation</button>
            </div>
          </>
        )}
        {error && (
          <div className="error-banner" role="alert">
            <span>{error}</span>
            <button className="icon-button" aria-label="Dismiss message" onClick={() => setError('')}>
              <XIcon size={15} />
            </button>
          </div>
        )}

        {tab === 'intake' && (
          <CustomerRequest
            floor={floor}
            engines={engines}
            onLaunchDesignFlow={launchDesignFlow}
            onRefreshFloor={refreshFloor}
            restoredReservation={restoredReservation}
            onClearRestored={() => setRestoredReservation(null)}
          />
        )}
        {tab === 'projects' && <Projects open={open} openColocation={openColocation} onNew={newProject} busy={busy} />}
        {tab === 'catalog' && <CatalogView catalog={catalog} />}
        {tab === 'evaluation' && <Evaluation engines={engines} />}

        {tab === 'requirements' && (
          <Requirements
            value={requirements}
            onChange={setRequirements}
            onGenerate={generate}
            onCancelGenerate={cancelGenerate}
            onGenerateRuleBased={() => generate('rule-based')}
            genSeconds={genSeconds}
            busy={busy}
            scenarios={scenarios}
            catalog={catalog}
            engines={engines}
            engine={engine}
            setEngine={setEngine}
          />
        )}

        {tab === 'compare' && results && (
          <Compare
            results={results}
            requirements={configuration}
            catalog={catalog}
            onSelect={selectOption}
            onAdjustBudget={adjustBudgetAndGenerate}
            onApplyAdvisoryPatch={applyRequirementPatchAndGenerate}
          />
        )}

        {tab === 'studio' && design && (
          <RackStudio
            design={design}
            plannedDesign={option?.design}
            requirements={configuration}
            active={active}
            setActive={setActive}
            catalog={catalog}
            rackUnits={configuration.rack_units}
            report={report}
            progress={progress}
            busy={busy}
            assemblySpeed={assemblySpeed}
            setAssemblySpeed={setAssemblySpeed}
            assemblyPaused={assemblyPaused}
            onTogglePause={toggleAssemblyPause}
            onSkipAssembly={skipAssembly}
            onBuild={id => buildRacks([id])}
            onBuildAll={buildAllRacks}
            onQuickFillAll={quickFillAll}
            onApplyFixedDesign={applyFixedDesign}
            onFinish={finishManual}
            onChange={modify}
            onUndoEdit={undoEdit}
            canUndoEdit={editHistory.length > 0}
            onClearRack={clearRack}
            onFloor={() => setTab('floor')}
            completed={completed}
            confirmed={confirmed}
          />
        )}

        {tab === 'floor' && design && floor && (
          <Floor
            floor={floor}
            design={design}
            catalog={catalog}
            completed={completed}
            plannedReport={option.report}
            report={report}
            confirmed={confirmed}
            savedProjectId={saved?.id || null}
            onRefreshFloor={refreshFloor}
            onConfirm={confirm}
            onUndo={undo}
            onNextStudio={rackId => { setActive(rackId); setTab('studio'); }}
            onNextBom={() => setTab('bom')}
          />
        )}

        {tab === 'bom' && design && (
          <Bom
            report={report}
            requirements={configuration}
            design={design}
            active={active}
            catalog={catalog}
            confirmed={confirmed}
            completed={completed}
            rackCount={design.racks.length}
          />
        )}
      </main>
      <GuideDrawer open={guideOpen} onClose={() => setGuideOpen(false)} />
    </div>
  );
}

createRoot(document.getElementById('root')).render(
  <AppErrorBoundary>
    <App />
  </AppErrorBoundary>
);
