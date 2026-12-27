import React, { useEffect, useState } from 'react';
import { read } from './api';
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
  SparklesIcon,
  UndoIcon,
  XIcon,
} from './Icons';

export default function Floor({
  floor, design, catalog = {}, completed, plannedReport, report, confirmed, onConfirm, onUndo, onNextStudio, onNextBom,
}) {
  const [options, setOptions] = useState([]);
  const [diagnosis, setDiagnosis] = useState(null);
  const [selection, setSelection] = useState(0);
  const [existing, setExisting] = useState(true);
  const [view, setView] = useState('3d');
  const [cleanFocus, setCleanFocus] = useState(true);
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
          <span className="eyebrow">Step 4 of 5 · Spatial placement</span>
          <h1>STDC First Floor</h1>
          <p>
            Main POD Hall · STDC layout snapshot
            {floor.evidence_source && <> · Evidence: {floor.evidence_source}</>}
          </p>
        </div>
        <div className="actions">
          <div className="segment" aria-label="Floor view">
            <button className={view === 'plan' ? 'selected' : ''} onClick={() => setView('plan')}>2D Blueprint</button>
            <button className={view === '3d' ? 'selected' : ''} onClick={() => setView('3d')}>3D Hall</button>
          </div>
          {allConfirmed && onNextBom && (
            <button className="primary" onClick={onNextBom}>
              Bill of Materials <ArrowRightIcon size={15} />
            </button>
          )}
        </div>
      </div>

      <div className="step-guide-strip">
        <strong>Step guide:</strong> Only your <em>AI-suggested</em> (emerald) and <em>confirmed</em> (blue) racks stand out in Clean Focus mode. Click any rack in the list to fly straight to it and read why it was chosen.
      </div>

      <div className="floor-grid">
        <div className="panel floor-canvas">
          <div className="hall-toolbar">
            <div className="search-field compact-search light-search">
              <SearchIcon size={15} />
              <input
                type="search"
                aria-label="Search the STDC hall"
                placeholder="Search cabinet ID, label, or pod…"
                value={query}
                onChange={event => setQuery(event.target.value)}
              />
            </div>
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
                <SparklesIcon size={13} /> Focus AI slots
              </button>
            )}
            <button
              type="button"
              className="secondary"
              disabled={view !== '3d'}
              onClick={() => { setSelectedId(null); setFocusAllKey(0); setResetKey(value => value + 1); }}
            >
              Reset view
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
                  onSelect={setSelectedId}
                  resetKey={`${resetKey}-${focusAllKey}`}
                />
              </Hall3DBoundary>
            ) : (
              <div className="floor-map" style={{ aspectRatio: width / depth }} aria-label="STDC first floor layout">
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

          <div className="map-legend">
            <span><i className="available" />Available</span>
            <span><i className="reserved" />Reserved</span>
            <span><i className="suggested" />AI Suggested</span>
            <span><i className="placed" />Confirmed</span>
          </div>
        </div>

        <aside className="panel placement-panel">
          <div className="inspector-head">
            <h2><MapPinIcon size={17} /> Rack locations</h2>
            <span className={`pill ${allConfirmed ? 'mint' : 'slate'}`}>
              {Object.keys(confirmed).length}/{design.racks.length} placed
            </span>
          </div>
          <p className="section-sub">
            AI-suggested slots glow emerald directly on the 3D floor &amp; 2D blueprint. Click any rack below to fly the camera right to it.
          </p>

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
              {placed[selectedId] && <div className="kv"><span>Draft allocation</span><strong className="text-mint">{placed[selectedId]}</strong></div>}
              {!placed[selectedId] && suggestions[selectedId] && (
                <div className="kv"><span>AI recommendation</span><strong className="text-mint">{suggestions[selectedId]}</strong></div>
              )}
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

          {status === 'loading' && <p role="status" className="muted-note" style={{ marginTop: '10px' }}>Checking STDC floor positions…</p>}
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
                <div className="why-box">
                  <strong><SparklesIcon size={13} /> Why RackCraft picked these locations</strong>
                  <ul>{current.reasons.map((reason, idx) => <li key={idx}>{reason}</li>)}</ul>
                </div>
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
                      {location.why && <small className="why-inline">{location.why}</small>}
                    </div>
                    {confirmed[location.rack_id] ? (
                      <span className="pill mint">Confirmed</span>
                    ) : (
                      <button
                        className="secondary"
                        disabled={confirming}
                        onClick={() => confirmOne(location)}
                      >
                        {confirming ? '…' : 'Confirm'}
                      </button>
                    )}
                  </li>
                ))}
              </ul>

              {!allConfirmed && current.placements.length > 1 && (
                <button
                  className="primary"
                  style={{ width: '100%', marginTop: '8px' }}
                  disabled={confirming}
                  onClick={confirmAllRemaining}
                >
                  Confirm all recommended locations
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
    </section>
  );
}
