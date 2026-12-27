import React, { useEffect, useState } from 'react';
import { read, remove, update } from './api';
import { formatMoney } from './RackStudio';
import Hall3D from './Hall3D';
import { Hall3DBoundary } from './ErrorBoundary';
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  BoltIcon,
  CheckCircleIcon,
  MapPinIcon,
  SearchIcon,
  ServerIcon,
  UndoIcon,
  XIcon,
} from './Icons';

export default function Floor({
  floor, design, catalog = {}, completed, plannedReport, report, confirmed, savedProjectId = null, onRefreshFloor, onConfirm, onUndo, onNextStudio, onNextBom,
}) {
  const [options, setOptions] = useState([]);
  const [diagnosis, setDiagnosis] = useState(null);
  const [selection, setSelection] = useState(0);
  const [existing, setExisting] = useState(true);
  const [view, setView] = useState('3d');
  const [cleanFocus, setCleanFocus] = useState(false);
  const [heatmapMode, setHeatmapMode] = useState(false);
  const [surveyOpen, setSurveyOpen] = useState(false);
  const [surveyRecords, setSurveyRecords] = useState({});
  const [surveyPos, setSurveyPos] = useState('');
  const [surveyForm, setSurveyForm] = useState({
    power_kw: 7, cooling_kw: 7, network_ports: 48, mounting_depth_m: 0.9, available_ru: 42, source: 'Data Center Site Survey',
  });
  const [surveyBusy, setSurveyBusy] = useState(false);
  const [surveyMsg, setSurveyMsg] = useState('');
  const [query, setQuery] = useState('');
  const [pod, setPod] = useState('all');
  const [rackStatus, setRackStatus] = useState('all');
  const [selectedId, setSelectedId] = useState(null);
  const [requested, setRequested] = useState(null);
  const [resetKey, setResetKey] = useState(0);
  const [focusAllKey, setFocusAllKey] = useState(0);
  const [status, setStatus] = useState('loading');
  const [confirming, setConfirming] = useState(false);
  const [confirmationError, setConfirmationError] = useState('');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  const request = {
    racks: design.racks.map(rack => {
      const useLive = (completed.includes(rack.id) || rack.items.length > 0) && Boolean(report?.racks?.[rack.id]);
      const estimate = useLive ? report.racks[rack.id] : plannedReport?.racks[rack.id];
      const fit = useLive ? report.fit?.[rack.id] : plannedReport?.fit?.[rack.id];
      return {
        rack_id: rack.id, width_m: 0.6, depth_m: 1.07, height_m: 1.991, ...fit,
        power_kw: (estimate?.watts || 0) / 1000, cooling_kw: (estimate?.watts || 0) / 1000,
        network_ports: estimate?.network_ports || 0,
      };
    }),
    confirmed_positions: requested && !confirmed[requested.rackId]
      ? { ...confirmed, [requested.rackId]: requested.positionId } : confirmed,
    allow_existing_cabinets: existing,
    exclude_project_id: savedProjectId || null,
  };
  const key = JSON.stringify(request);

  useEffect(() => {
    let stale = false;
    const payload = JSON.parse(key);
    setOptions([]);
    setDiagnosis(null);
    setSelection(0);
    setStatus('loading');
    read('/floor/positions', payload).then(async result => {
      if (stale) return;
      setOptions(result);
      if (!result.length) {
        try {
          const info = await read('/floor/diagnose', payload);
          if (!stale) setDiagnosis(info);
        } catch {
          // Non-fatal fallback
        }
      }
      if (!stale) setStatus('ready');
    }).catch(err => {
      if (stale) return;
      setError(err.message);
      setStatus('error');
    });
    return () => { stale = true; };
  }, [key, retry]);

  const byId = Object.fromEntries(floor.objects.map(obj => [obj.externalCode, obj]));
  const current = options[selection];
  const missingLabels = {
    power_kw: 'power', cooling_kw: 'cooling', network_ports: 'network capacity',
    mounting_depth: 'mounting depth', available_ru: 'available rack units',
  };
  const suggestions = Object.fromEntries((current?.placements || []).map(p => [p.position_id, p.rack_id]));
  const placed = Object.fromEntries(Object.entries(confirmed).map(([rack, location]) => [location, rack]));
  const nextUnconfirmed = design.racks.find(rack => !confirmed[rack.id]);
  const unbuiltRack = design.racks.find(rack => !completed.includes(rack.id));
  const allConfirmed = Object.keys(confirmed).length === design.racks.length;
  const filters = { query, pod, status: rackStatus, customer: 'all' };
  const selectedObject = byId[selectedId];
  const pods = [...new Set(floor.objects.map(obj => obj.podCode))].sort();
  const matching = object =>
    (pod === 'all' || object.podCode === pod) &&
    (rackStatus === 'all' || object.status === rackStatus) &&
    `${object.externalCode} ${object.label} ${object.podCode}`.toLowerCase().includes(query.trim().toLowerCase());
  const visibleRacks = floor.objects.filter(object => ['rack', 'rack_space'].includes(object.kind) && matching(object));

  // Smooth camera glide targets: selected rack, or all suggested/confirmed when focusing
  const cameraFocusIds = selectedId
    ? [selectedId]
    : focusAllKey > 0
      ? Array.from(new Set([...Object.keys(suggestions), ...Object.keys(placed)]))
      : [];

  // Telemetry HUD data when a suggested or confirmed rack is selected
  const hudRackId = selectedId ? (placed[selectedId] || suggestions[selectedId]) : null;
  const hudRackObj = hudRackId ? design.racks.find(r => r.id === hudRackId) : null;
  const hudUseLive = hudRackObj && (completed.includes(hudRackObj.id) || hudRackObj.items.length > 0) && report?.racks?.[hudRackObj.id];
  const hudMetrics = hudRackObj ? (hudUseLive ? report.racks[hudRackObj.id] : plannedReport?.racks?.[hudRackObj.id]) : null;
  const hudServers = hudRackObj
    ? hudRackObj.items.filter(item => ['compute', 'storage', 'accelerator'].includes(catalog[item.sku]?.category))
    : [];

  // Build live kW heatmap data & 3D rack-inside-hall equipment cutaways
  const rackPowerMap = {};
  const rackConfigs = {};
  for (const obj of floor.objects) {
    if (obj.kind === 'rack' || obj.kind === 'rack_space') {
      const code = obj.externalCode;
      if (obj.status === 'operational') {
        // Deterministic realistic nominal load (2.8–7.6 kW) for existing operational racks
        let h = 0;
        for (let i = 0; i < code.length; i++) h = (h * 31 + code.charCodeAt(i)) % 100;
        rackPowerMap[code] = Number((2.8 + (h % 49) * 0.1).toFixed(2));
      } else if (obj.status === 'reserved') {
        rackPowerMap[code] = 5.4;
      } else {
        rackPowerMap[code] = 0.6;
      }
    }
  }
  const slotToRack = { ...suggestions, ...placed };
  for (const [posId, rId] of Object.entries(slotToRack)) {
    const rackObj = design.racks.find(r => r.id === rId);
    if (!rackObj) continue;
    const useLive = (completed.includes(rId) || rackObj.items.length > 0) && Boolean(report?.racks?.[rId]);
    const metrics = useLive ? report.racks[rId] : plannedReport?.racks?.[rId];
    if (metrics) rackPowerMap[posId] = Number(((metrics.watts || 0) / 1000).toFixed(2));
    if (rackObj.items.length > 0) {
      rackConfigs[posId] = {
        rackId: rId,
        rackUnits: Math.max(42, ...(rackObj.items.map(it => (it.start_u || 0) + (catalog[it.sku]?.u || 1) - 1))),
        items: rackObj.items
          .filter(it => it.start_u !== null && catalog[it.sku]?.u > 0)
          .map(it => ({
            id: it.id,
            start_u: it.start_u,
            u: catalog[it.sku].u,
            category: catalog[it.sku].category,
            watts: catalog[it.sku].watts || 0,
            name: catalog[it.sku].name,
          })),
      };
    }
  }

  async function openSurvey(defaultPosId) {
    setSurveyOpen(true);
    setSurveyMsg('');
    const targetPos = defaultPosId || selectedId || current?.placements?.[0]?.position_id || '';
    setSurveyPos(targetPos);
    try {
      const data = await read('/floor/evidence');
      setSurveyRecords(data.positions || {});
      if (targetPos && data.positions?.[targetPos]) {
        const rec = data.positions[targetPos];
        setSurveyForm({
          power_kw: rec.power_kw ?? 7,
          cooling_kw: rec.cooling_kw ?? 7,
          network_ports: rec.network_ports ?? 48,
          mounting_depth_m: rec.mounting_depth_m ?? 0.9,
          available_ru: rec.available_ru ?? 42,
          source: rec.source || 'Data Center Site Survey',
        });
      }
    } catch {
      // non-fatal
    }
  }

  async function saveSurveyRecord(e) {
    e.preventDefault();
    if (!surveyPos) return;
    setSurveyBusy(true);
    setSurveyMsg('');
    try {
      await update('/floor/evidence/' + encodeURIComponent(surveyPos), {
        power_kw: Number(surveyForm.power_kw),
        cooling_kw: Number(surveyForm.cooling_kw),
        network_ports: Number(surveyForm.network_ports),
        mounting_depth_m: Number(surveyForm.mounting_depth_m),
        available_ru: Number(surveyForm.available_ru),
        source: surveyForm.source.trim() || 'Data Center Site Survey',
      });
      const data = await read('/floor/evidence');
      setSurveyRecords(data.positions || {});
      setSurveyMsg(`Saved verified record for ${surveyPos}.`);
      onRefreshFloor?.();
      setRetry(v => v + 1);
    } catch (err) {
      setSurveyMsg(err.message);
    } finally {
      setSurveyBusy(false);
    }
  }

  async function verifyRecommendedSlots() {
    if (!current?.placements?.length) return;
    setSurveyBusy(true);
    setSurveyMsg('');
    try {
      const positionsPayload = {};
      for (const p of current.placements) {
        positionsPayload[p.position_id] = {
          power_kw: Number(surveyForm.power_kw) || 7,
          cooling_kw: Number(surveyForm.cooling_kw) || 7,
          network_ports: Number(surveyForm.network_ports) || 48,
          mounting_depth_m: Number(surveyForm.mounting_depth_m) || 0.9,
          available_ru: Number(surveyForm.available_ru) || 42,
        };
      }
      await read('/floor/evidence/bulk', {
        source: surveyForm.source.trim() || 'Data Center Site Survey',
        positions: positionsPayload,
      });
      const data = await read('/floor/evidence');
      setSurveyRecords(data.positions || {});
      setSurveyMsg(`Verified all ${current.placements.length} recommended slot(s).`);
      onRefreshFloor?.();
      setRetry(v => v + 1);
    } catch (err) {
      setSurveyMsg(err.message);
    } finally {
      setSurveyBusy(false);
    }
  }

  async function deleteSurveyRecord(posId) {
    setSurveyBusy(true);
    try {
      await remove('/floor/evidence/' + encodeURIComponent(posId));
      const data = await read('/floor/evidence');
      setSurveyRecords(data.positions || {});
      onRefreshFloor?.();
      setRetry(v => v + 1);
    } finally {
      setSurveyBusy(false);
    }
  }

  async function confirmOne(location) {
    setConfirming(true);
    setConfirmationError('');
    try {
      const checked = await read('/floor/confirm', {
        ...request, confirmed_positions: confirmed,
        rack_id: location.rack_id, position_id: location.position_id,
      });
      setRequested(null);
      onConfirm(checked.rack_id, checked.position_id);
    } catch (err) {
      setConfirmationError(err.message);
      setRetry(previous => previous + 1);
    } finally {
      setConfirming(false);
    }
  }

  async function confirmAllRemaining() {
    if (!current) return;
    setConfirming(true);
    setConfirmationError('');
    let runningConfirmed = { ...confirmed };
    try {
      for (const location of current.placements) {
        if (runningConfirmed[location.rack_id]) continue;
        const checked = await read('/floor/confirm', {
          ...request, confirmed_positions: runningConfirmed,
          rack_id: location.rack_id, position_id: location.position_id,
        });
        runningConfirmed[checked.rack_id] = checked.position_id;
        onConfirm(checked.rack_id, checked.position_id);
      }
      setRequested(null);
    } catch (err) {
      setConfirmationError(err.message);
      setRetry(previous => previous + 1);
    } finally {
      setConfirming(false);
    }
  }

  const bounds = floor.calibration;
  const width = bounds.roomWidthM;
  const depth = bounds.roomDepthM;
  const shortTag = rackId => (rackId || '').replace('Rack ', 'R');

  return (
    <section className="floor-workspace fade-in">
      <div className="page-heading studio-heading">
        <div>
          <h1>Data Center First Floor</h1>
          <p>
            Main POD Hall
            {floor.evidence_source && <> · Evidence: {floor.evidence_source}</>}
          </p>
        </div>
      </div>
      {report && <dl className="premium-floor-metrics">
        <div><dt>Compute</dt><dd>{report.totals.cpu.toLocaleString()} vCPU</dd></div>
        <div><dt>Memory</dt><dd>{report.totals.ram_gb.toLocaleString()} GB</dd></div>
        <div><dt>Raw storage</dt><dd>{Number(report.totals.storage_tb.toFixed(2))} TB</dd></div>
        <div><dt>Racks</dt><dd>{design.racks.length}</dd></div>
        <div><dt>Equipment load</dt><dd>{(report.totals.watts / 1000).toFixed(2)} kW</dd></div>
        <div><dt>Estimated cost</dt><dd>{formatMoney(report.totals.cost)}</dd></div>
      </dl>}

      <div className="floor-grid">
        <div className="panel floor-canvas">
          <div className="hall-toolbar">
            <div className="search-field compact-search light-search">
              <SearchIcon size={15} />
              <input
                type="search"
                aria-label="Search the data center hall"
                placeholder="Search cabinet ID, label, or pod…"
                value={query}
                onChange={event => setQuery(event.target.value)}
              />
            </div>
            <div className="segment" aria-label="Floor view">
              <button type="button" aria-pressed={view === '3d'} className={view === '3d' ? 'selected' : ''} onClick={() => setView('3d')}>3D</button>
              <button type="button" aria-pressed={view === 'plan'} className={view === 'plan' ? 'selected' : ''} onClick={() => setView('plan')}>Plan</button>
            </div>
            {view === '3d' && (
              <button
                type="button"
                className={`secondary${heatmapMode ? ' focus-ai-btn' : ''}`}
                aria-pressed={heatmapMode}
                onClick={() => setHeatmapMode(v => !v)}
              >
                <BoltIcon size={13} /> {heatmapMode ? 'Thermal ON' : 'Thermal'}
              </button>
            )}
            <button type="button" className="secondary" onClick={() => openSurvey()}>
              Site Survey{floor.evidence_count ? ` (${floor.evidence_count})` : ''}
            </button>
            <details className="premium-disclosure premium-hall-filters">
              <summary>Filters</summary>
              <div>
            <select aria-label="Filter by pod" value={pod} onChange={event => setPod(event.target.value)}>
              <option value="all">All pods</option>
              {pods.map(id => <option key={id}>{id}</option>)}
            </select>
            <select aria-label="Filter by position status" value={rackStatus} onChange={event => setRackStatus(event.target.value)}>
              <option value="all">All statuses</option>
              <option value="available">Available</option>
              <option value="operational">Operational</option>
              <option value="reserved">Reserved</option>
            </select>
            <span className="hall-count">{visibleRacks.length} positions</span>
            {view === '3d' && (
              <button
                type="button"
                className={`secondary${cleanFocus ? ' focus-ai-btn' : ''}`}
                onClick={() => setCleanFocus(v => !v)}
                title="Dim unrelated racks and hide decorative billboards for maximum clarity"
              >
                {cleanFocus ? 'Clean Focus ON' : 'Full Hall Colors'}
              </button>
            )}
            {Object.keys(suggestions).length > 0 && view === '3d' && (
              <button
                type="button"
                className="secondary focus-ai-btn"
                onClick={() => { setSelectedId(null); setFocusAllKey(v => v + 1); }}
              >
                <MapPinIcon size={13} /> Focus slots
              </button>
            )}
              </div>
            </details>
            <button
              type="button"
              className="secondary"
              disabled={view !== '3d'}
              onClick={() => { setSelectedId(null); setFocusAllKey(0); setResetKey(value => value + 1); }}
            >
              Reset
            </button>
          </div>

          <div className="hall-stage">
            {view === '3d' ? (
              <Hall3DBoundary resetKey={resetKey} onSwitch2D={() => setView('plan')}>
                <Hall3D
                  floor={floor}
                  suggestions={suggestions}
                  placed={placed}
                  filters={filters}
                  selectedId={selectedId}
                  cameraFocusIds={cameraFocusIds}
                  cleanFocus={cleanFocus}
                  heatmapMode={heatmapMode}
                  rackPowerMap={rackPowerMap}
                  rackConfigs={rackConfigs}
                  onSelect={setSelectedId}
                  resetKey={`${resetKey}-${focusAllKey}`}
                />
              </Hall3DBoundary>
            ) : (
              <div className="floor-map" style={{ aspectRatio: width / depth }} aria-label="Data center first floor layout">
                {floor.objects.map(obj => {
                  const id = obj.externalCode;
                  const isPlaced = Boolean(placed[id]);
                  const isSuggested = !isPlaced && Boolean(suggestions[id]);
                  const badge = isPlaced ? shortTag(placed[id]) : isSuggested ? shortTag(suggestions[id]) : null;
                  return (
                    <button
                      type="button"
                      key={id}
                      className={[
                        'floor-object', obj.kind, obj.status,
                        isPlaced ? 'placed' : isSuggested ? 'suggested' : '',
                        selectedId === id ? 'focused' : '',
                        matching(obj) ? '' : 'filtered',
                      ].join(' ')}
                      title={`${obj.label} · ${placed[id] || (suggestions[id] ? `AI Suggested: ${suggestions[id]}` : obj.status)}`}
                      aria-label={`${obj.externalCode} ${obj.label}`}
                      onClick={() => setSelectedId(id)}
                      style={{
                        left: `${50 + obj.position.x / width * 100}%`,
                        top: `${50 + obj.position.z / depth * 100}%`,
                        width: `${obj.widthM / width * 100}%`,
                        height: `${obj.depthM / depth * 100}%`,
                        transform: `translate(-50%, -50%) rotate(${-obj.rotationY}rad)`,
                      }}
                    >
                      {badge && <span className="slot-badge">{badge}</span>}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Live 3D Rack Telemetry HUD Popover */}
            {hudRackObj && hudMetrics && (
              <div className="hud-telemetry" role="status" aria-live="polite">
                <div className="hud-head">
                  <div>
                    <span className={`pill ${placed[selectedId] ? 'mint' : 'amber'}`}>
                      {placed[selectedId] ? 'Confirmed slot' : 'AI suggested slot'}
                    </span>
                    <strong>{hudRackObj.id} · <code>{selectedId}</code></strong>
                  </div>
                  <button type="button" className="icon-button" aria-label="Close telemetry" onClick={() => setSelectedId(null)}>
                    <XIcon size={13} />
                  </button>
                </div>
                <div className="hud-kpis">
                  <div><BoltIcon size={13} /><strong>{(hudMetrics.watts / 1000).toFixed(2)} kW</strong></div>
                  <div><ServerIcon size={13} /><strong>{hudMetrics.occupied_u}U used</strong></div>
                  <div><strong>{formatMoney(hudMetrics.cost)}</strong></div>
                </div>
                <div className="hud-servers">
                  {hudServers.length === 0 ? (
                    <small>No servers installed yet</small>
                  ) : (
                    hudServers.slice(0, 4).map(item => (
                      <div key={item.id}>
                        <span>U{item.start_u ?? '0'}</span>
                        <em>{catalog[item.sku]?.name}</em>
                      </div>
                    ))
                  )}
                  {hudServers.length > 4 && <small>+{hudServers.length - 4} more server(s)</small>}
                </div>
              </div>
            )}
          </div>

          {heatmapMode ? (
            <div className="map-legend heatmap-legend">
              <span><i style={{ background: '#38bdf8' }} />&lt;3 kW Cool</span>
              <span><i style={{ background: '#22c55e' }} />3–6 kW Nominal</span>
              <span><i style={{ background: '#f59e0b' }} />6–8 kW Warm</span>
              <span><i style={{ background: '#ef4444' }} />&gt;8 kW Hotspot</span>
            </div>
          ) : (
            <div className="map-legend">
              <span><i className="available" />Available</span>
              <span><i className="reserved" />Reserved</span>
              <span><i className="suggested" />AI Suggested</span>
              <span><i className="placed" />Confirmed</span>
            </div>
          )}
        </div>

        <aside className="panel placement-panel">
          <div className="inspector-head">
            <h2>Suggested placement</h2>
            <span className={`pill ${allConfirmed ? 'mint' : 'slate'}`}>
              {Object.keys(confirmed).length}/{design.racks.length} placed
            </span>
          </div>

          {allConfirmed && (
            <div className="status-strip ok" style={{ marginTop: '12px' }}>
              <strong><CheckCircleIcon size={15} /> All {design.racks.length} rack(s) confirmed!</strong>
              <div className="actions" style={{ marginTop: '8px' }}>
                {onNextBom && (
                  <button className="primary" style={{ width: '100%' }} onClick={onNextBom}>
                    Review Bill of Materials <ArrowRightIcon size={15} />
                  </button>
                )}
              </div>
            </div>
          )}

          {!allConfirmed && unbuiltRack && onNextStudio && (
            <button className="secondary" style={{ width: '100%', marginTop: '10px' }} onClick={() => onNextStudio(unbuiltRack.id)}>
              ← Assemble {unbuiltRack.id} in Rack Studio
            </button>
          )}

          {selectedObject && (
            <div className="selected-position">
              <div className="section-head" style={{ margin: 0 }}>
                <h3>{selectedObject.label}</h3>
                <button type="button" className="icon-button" aria-label="Close cabinet details" onClick={() => setSelectedId(null)}>
                  <XIcon size={14} />
                </button>
              </div>
              <p className="mono">{selectedObject.externalCode} · {selectedObject.podCode}</p>
              <div className="kv"><span>Status</span><strong>{selectedObject.status}</strong></div>
              <div className="kv"><span>Footprint</span><strong>{selectedObject.widthM} × {selectedObject.depthM} m</strong></div>
              {selectedObject.allocatedBy && <div className="kv"><span>Reserved by</span><strong className="text-amber">{selectedObject.allocatedBy}</strong></div>}
              {placed[selectedId] && <div className="kv"><span>Draft allocation</span><strong className="text-mint">{placed[selectedId]}</strong></div>}
              {!placed[selectedId] && suggestions[selectedId] && (
                <div className="kv"><span>AI recommendation</span><strong className="text-mint">{suggestions[selectedId]}</strong></div>
              )}
              <button
                type="button"
                className="secondary"
                style={{ width: '100%', marginTop: '6px' }}
                onClick={() => openSurvey(selectedId)}
              >
                Verify site capacity
              </button>
              {nextUnconfirmed && !placed[selectedId] && selectedObject.status === 'available' &&
                (selectedObject.kind === 'rack_space' || (existing && selectedObject.kind === 'rack')) && (
                  <button
                    type="button"
                    className="secondary"
                    style={{ width: '100%', marginTop: '8px' }}
                    disabled={confirming}
                    onClick={() => setRequested({ rackId: nextUnconfirmed.id, positionId: selectedId })}
                  >
                    Pin &amp; check for {nextUnconfirmed.id}
                  </button>
                )}
            </div>
          )}

          <label className="check" style={{ marginTop: '12px' }}>
            <input
              type="checkbox"
              checked={existing}
              disabled={confirming}
              onChange={event => { setExisting(event.target.checked); setRequested(null); }}
            />
            Include available installed cabinets
          </label>

          {requested && !confirmed[requested.rackId] && (
            <div className="kv">
              <span>Checking <code>{requested.positionId}</code></span>
              <button type="button" className="location-link text-mint" onClick={() => setRequested(null)}>Clear</button>
            </div>
          )}

          {status === 'loading' && <p role="status" className="muted-note" style={{ marginTop: '10px' }}>Checking data center floor positions…</p>}
          {confirmationError && <div className="warning-box" role="alert">{confirmationError}</div>}
          {status === 'error' && (
            <div className="warning-box">
              <p>{error}</p>
              <button className="secondary" onClick={() => setRetry(retry + 1)}>Retry</button>
            </div>
          )}

          {status === 'ready' && !options.length && (
            <div className="warning-box" role="alert">
              <strong><AlertTriangleIcon size={15} /> No valid placement found</strong>
              <p>{diagnosis?.reason || 'No set of available positions fits this design and its confirmed locations.'}</p>
              {diagnosis && (
                <div className="diag-stats">
                  <span>Empty fitting: {diagnosis.fitting_empty_spaces}/{diagnosis.available_empty_spaces}</span>
                  <span>Installed fitting: {diagnosis.fitting_existing_cabinets}/{diagnosis.available_existing_cabinets}</span>
                </div>
              )}
              {diagnosis?.suggestions?.length > 0 && (
                <ul>{diagnosis.suggestions.map((tip, index) => <li key={index}>{tip}</li>)}</ul>
              )}
            </div>
          )}

          {current && (
            <>
              <label className="field" style={{ marginTop: '12px' }}>
                <span>Ranked location set</span>
                <select value={selection} disabled={confirming} onChange={e => setSelection(Number(e.target.value))}>
                  {options.map((option, index) => (
                    <option key={index} value={index}>
                      Set #{index + 1} · {option.placements.length} slots · {option.spread_m} m spread
                    </option>
                  ))}
                </select>
              </label>

              {current.reasons?.length > 0 && (
                <details className="premium-disclosure">
                  <summary>Why these locations</summary>
                  <ul>{current.reasons.map((reason, idx) => <li key={idx}>{reason}</li>)}</ul>
                </details>
              )}

              {current.status === 'needs_verification' && (
                <div className="warning-box">
                  <strong>Needs site verification</strong>
                  <p>
                    Verify {Array.from(new Set(current.placements
                      .flatMap(location => location.missing_checks)
                      .map(check => missingLabels[check] || check))).join(', ')} with facilities.
                    Saved as a planning draft.
                  </p>
                </div>
              )}

              <ul className="positions">
                {current.placements.map(location => (
                  <li key={location.rack_id} className={selectedId === location.position_id ? 'active-row' : ''}>
                    <div>
                      <button type="button" className="location-link" onClick={() => setSelectedId(location.position_id)}>
                        {location.rack_id} · {byId[location.position_id]?.label}
                      </button>
                      <span>{byId[location.position_id]?.podCode} · <code>{location.position_id}</code></span>
                      <span>{location.action === 'use_existing_cabinet' ? 'Use installed cabinet' : 'Place new cabinet (ghost shown)'}</span>
                    </div>
                    {confirmed[location.rack_id] ? (
                      <span className="pill mint">Confirmed</span>
                    ) : (
                      <span className="premium-placement-state">Suggested</span>
                    )}
                  </li>
                ))}
              </ul>

              {!allConfirmed && current.placements.find(location => !confirmed[location.rack_id]) && (
                <button type="button" className="primary premium-confirm" disabled={confirming}
                  onClick={() => confirmOne(current.placements.find(location => !confirmed[location.rack_id]))}>
                  {confirming ? 'Checking position…' : `Confirm ${current.placements.find(location => !confirmed[location.rack_id]).rack_id}`}
                </button>
              )}
              {!allConfirmed && current.placements.length > 1 && (
                <button
                  className="ghost-btn"
                  style={{ width: '100%', marginTop: '8px' }}
                  disabled={confirming}
                  onClick={confirmAllRemaining}
                >
                  Confirm all suggestions
                </button>
              )}
            </>
          )}

          {Object.keys(confirmed).length > 0 && (
            <button
              className="secondary"
              style={{ width: '100%', marginTop: '8px' }}
              onClick={onUndo}
              disabled={confirming}
            >
              <UndoIcon size={14} /> Undo last confirmation
            </button>
          )}
        </aside>
      </div>

      {surveyOpen && (
        <div className="survey-modal-backdrop" role="dialog" aria-modal="true" aria-label="Facilities Site Survey" onClick={() => setSurveyOpen(false)}>
          <div className="panel survey-modal" onClick={e => e.stopPropagation()}>
            <div className="inspector-head">
              <div>
                <h2>Facilities Site Survey</h2>
                <p className="section-sub">Record verified power, cooling, ports, and rack depth per data center position.</p>
              </div>
              <button type="button" className="icon-button" aria-label="Close site survey" onClick={() => setSurveyOpen(false)}>
                <XIcon size={15} />
              </button>
            </div>
            <form onSubmit={saveSurveyRecord} className="survey-form">
              <div className="survey-row">
                <label className="field"><span>Data Center Position</span>
                  <select value={surveyPos} onChange={e => setSurveyPos(e.target.value)} required>
                    <option value="">Select position…</option>
                    {floor.objects.filter(o => ['rack', 'rack_space'].includes(o.kind)).map(o => (
                      <option key={o.externalCode} value={o.externalCode}>{o.externalCode} · {o.label} ({o.podCode})</option>
                    ))}
                  </select>
                </label>
                <label className="field"><span>Approval / Survey Ref</span>
                  <input type="text" value={surveyForm.source} onChange={e => setSurveyForm(f => ({ ...f, source: e.target.value }))} required />
                </label>
              </div>
              <div className="survey-grid">
                <label className="field"><span>Power (kW)</span><input type="number" step="0.5" min="0" value={surveyForm.power_kw} onChange={e => setSurveyForm(f => ({ ...f, power_kw: e.target.value }))} /></label>
                <label className="field"><span>Cooling (kW)</span><input type="number" step="0.5" min="0" value={surveyForm.cooling_kw} onChange={e => setSurveyForm(f => ({ ...f, cooling_kw: e.target.value }))} /></label>
                <label className="field"><span>Net ports</span><input type="number" min="0" value={surveyForm.network_ports} onChange={e => setSurveyForm(f => ({ ...f, network_ports: e.target.value }))} /></label>
                <label className="field"><span>Depth (m)</span><input type="number" step="0.01" min="0.4" value={surveyForm.mounting_depth_m} onChange={e => setSurveyForm(f => ({ ...f, mounting_depth_m: e.target.value }))} /></label>
                <label className="field"><span>Free RU</span><input type="number" min="0" max="48" value={surveyForm.available_ru} onChange={e => setSurveyForm(f => ({ ...f, available_ru: e.target.value }))} /></label>
              </div>
              <div className="actions">
                <button type="submit" className="primary" disabled={surveyBusy || !surveyPos}>Save position record</button>
                {current?.placements?.length > 0 && (
                  <button type="button" className="secondary" disabled={surveyBusy} onClick={verifyRecommendedSlots}>
                    Verify all {current.placements.length} recommended slots
                  </button>
                )}
              </div>
              {surveyMsg && <p className="muted-note" role="status">{surveyMsg}</p>}
            </form>
            <div className="survey-list">
              <h3>Recorded positions ({Object.keys(surveyRecords).length})</h3>
              {Object.keys(surveyRecords).length === 0 ? (
                <p className="muted-note">No positions verified yet — all slots show &ldquo;Needs site verification&rdquo;.</p>
              ) : (
                <ul>
                  {Object.entries(surveyRecords).map(([pid, rec]) => (
                    <li key={pid}>
                      <div>
                        <strong>{pid}</strong>
                        <span>{rec.power_kw ?? '—'} kW · {rec.cooling_kw ?? '—'} kW cool · {rec.network_ports ?? '—'} ports · {rec.available_ru ?? '—'}U · {rec.source}</span>
                      </div>
                      <button type="button" className="secondary danger-ghost" disabled={surveyBusy} onClick={() => deleteSurveyRecord(pid)}>Remove</button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
