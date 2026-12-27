import React, { useEffect, useState } from 'react';
import { read } from './api';
import Hall3D from './Hall3D';
import { Hall3DBoundary } from './ErrorBoundary';
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  BoltIcon,
  CheckCircleIcon,
  CpuIcon,
  DollarIcon,
  DownloadIcon,
  LayersIcon,
  MapPinIcon,
  MemoryIcon,
  PrinterIcon,
  SaveIcon,
  ServerIcon,
  ShieldIcon,
  StorageIcon,
  UndoIcon,
} from './Icons';

const EXAMPLE_REQUESTS = [
  {
    label: '20 kW Power (7 kW/rack cap)',
    text: 'Customer needs 20 kW total power in our data center; divide across racks under our 7 kW max power per rack limit with dual A/B feeds.',
  },
  {
    label: '12U Shared Colocation',
    text: 'Customer only needs 12U of colocation rack units with 2.5 kW power and 4 network ports, not a complete rack.',
  },
  {
    label: '4 Racks in POD-01',
    text: 'Enterprise wants 4 full dedicated racks in POD-01 with 5 kW per rack and redundant A/B power.',
  },
  {
    label: 'Turnkey 2-Rack Cluster',
    text: 'Customer needs 256 vCPU, 1 TB RAM, 40 TB storage turnkey servers and data center hosting under $150k with N+1.',
  },
];

function downloadFile(name, type, data) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function SharedRackSliceElevation({ rec, isLocked }) {
  if (!rec) return null;
  const totalU = rec.total_u || 42;
  const slots = [];
  for (let u = totalU; u >= 1; u--) {
    const isAlloc = u >= rec.allocated_start_u && u <= rec.allocated_end_u;
    const occBlock = rec.occupied_blocks.find(b => u >= b.start_u && u <= b.end_u);
    slots.push({ u, isAlloc, occBlock });
  }

  return (
    <div className="panel slice-card">
      <div className="stage-header">
        <strong>{rec.position_id} · 42U Slice</strong>
        <span className={`pill ${isLocked ? 'blue' : 'mint'}`}>
          {isLocked ? 'Locked · ' : ''}U{rec.allocated_start_u}–U{rec.allocated_end_u} ({rec.requested_u}U)
        </span>
      </div>
      <div className="slice-cabinet">
        <div className="cabinet-brand">{rec.label.toUpperCase()}</div>
        <div className="slice-grid">
          {slots.map(({ u, isAlloc, occBlock }) => (
            <div
              key={u}
              className={`slice-slot${isAlloc ? (isLocked ? ' allocated locked' : ' allocated') : occBlock ? ' occupied' : ' free'}`}
              title={
                isAlloc
                  ? `U${u} — Customer allocation (${rec.requested_u}U · ${rec.requested_power_kw} kW)`
                  : occBlock
                    ? `U${u} — ${occBlock.label}`
                    : `U${u} — Free`
              }
            >
              <span className="slice-u">U{String(u).padStart(2, '0')}</span>
              {u === rec.allocated_end_u && (
                <em className={`slice-tag ${isLocked ? 'locked' : 'alloc'}`}>
                  {isLocked ? 'LOCKED · ' : ''}Customer {rec.requested_u}U · {rec.requested_power_kw} kW
                </em>
              )}
              {occBlock && u === occBlock.end_u && (
                <em className="slice-tag occ">{occBlock.label}</em>
              )}
            </div>
          ))}
        </div>
      </div>
      <div className="slice-legend">
        <span><i className={isLocked ? 'locked' : 'alloc'} />{isLocked ? 'Locked Slice' : 'Customer Slice'}</span>
        <span><i className="occ" />Occupied</span>
        <span><i className="free" />Available</span>
      </div>
    </div>
  );
}

function FloorHighlightPanel({
  floor, suggestions, placed, view, setView, cleanFocus, setCleanFocus,
  selectedId, setSelectedId, focusKey, setFocusKey, resetKey, setResetKey,
}) {
  if (!floor) return null;
  const bounds = floor.calibration;
  const width = bounds.roomWidthM;
  const depth = bounds.roomDepthM;
  const filters = { query: '', pod: 'all', status: 'all', customer: 'all' };
  const allTargets = Array.from(new Set([...Object.keys(suggestions), ...Object.keys(placed)]));
  const cameraFocusIds = selectedId ? [selectedId] : focusKey > 0 ? allTargets : [];

  return (
    <div className="panel floor-canvas intake-floor">
      <div className="hall-toolbar">
        <strong className="intake-hall-title">
          <MapPinIcon size={15} /> Data Center First Floor — {Object.keys(placed).length ? 'Confirmed & Suggested' : Object.keys(suggestions).length ? 'Suggested Slots' : 'Live Hall Overview'}
        </strong>
        <div className="actions" style={{ marginLeft: 'auto' }}>
          <div className="segment">
            <button type="button" className={view === 'plan' ? 'selected' : ''} onClick={() => setView('plan')}>2D Blueprint</button>
            <button type="button" className={view === '3d' ? 'selected' : ''} onClick={() => setView('3d')}>3D Hall</button>
          </div>
          {view === '3d' && (
            <button type="button" className={`secondary${cleanFocus ? ' focus-ai-btn' : ''}`} onClick={() => setCleanFocus(v => !v)}>
              {cleanFocus ? 'Clean Focus ON' : 'Full Hall'}
            </button>
          )}
          {allTargets.length > 0 && view === '3d' && (
            <button type="button" className="secondary focus-ai-btn" onClick={() => { setSelectedId(null); setFocusKey(v => v + 1); }}>
              <MapPinIcon size={13} /> Focus slots
            </button>
          )}
          <button type="button" className="secondary" onClick={() => { setSelectedId(null); setFocusKey(0); setResetKey(v => v + 1); }}>
            Reset
          </button>
        </div>
      </div>

      <div className="hall-stage intake-hall-stage">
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
              resetKey={`${resetKey}-${focusKey}`}
            />
          </Hall3DBoundary>
        ) : (
          <div className="floor-map" style={{ aspectRatio: width / depth }} aria-label="Data center first floor suggested placement">
            {floor.objects.map(obj => {
              const id = obj.externalCode;
              const isPlaced = Boolean(placed[id]);
              const isSuggested = !isPlaced && Boolean(suggestions[id]);
              const label = isPlaced ? placed[id] : isSuggested ? suggestions[id] : null;
              return (
                <button
                  type="button"
                  key={id}
                  className={[
                    'floor-object', obj.kind, obj.status,
                    isPlaced ? 'placed' : isSuggested ? 'suggested' : '',
                    selectedId === id ? 'focused' : '',
                  ].join(' ')}
                  title={`${obj.label} · ${isPlaced ? `Confirmed: ${label}` : isSuggested ? `AI Suggested: ${label}` : obj.status}`}
                  onClick={() => setSelectedId(id)}
                  style={{
                    left: `${50 + obj.position.x / width * 100}%`,
                    top: `${50 + obj.position.z / depth * 100}%`,
                    width: `${obj.widthM / width * 100}%`,
                    height: `${obj.depthM / depth * 100}%`,
                    transform: `translate(-50%, -50%) rotate(${-obj.rotationY}rad)`,
                  }}
                >
                  {label && <span className="slot-badge">{label.replace('Rack ', 'R').slice(0, 4)}</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="map-legend">
        <span><i className="available" />Available</span>
        <span><i className="reserved" />Reserved</span>
        <span><i className="suggested" />AI Suggested</span>
        <span><i className="placed" />Confirmed (Locked)</span>
      </div>
    </div>
  );
}

export default function CustomerRequest({ floor, engines, onLaunchDesignFlow, onRefreshFloor, restoredReservation, onClearRestored }) {
  const [requestText, setRequestText] = useState(EXAMPLE_REQUESTS[0].text);
  const [siteCapKw, setSiteCapKw] = useState(7);
  const [preferredPod, setPreferredPod] = useState('all');
  const [allowShared, setAllowShared] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  const [selectedPlanIdx, setSelectedPlanIdx] = useState(0);
  const [selectedRuIdx, setSelectedRuIdx] = useState(0);
  const [confirmed, setConfirmed] = useState({});
  const [confirmedRu, setConfirmedRu] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedReservation, setSavedReservation] = useState(null);
  const [saveError, setSaveError] = useState('');

  const [floorView, setFloorView] = useState('3d');
  const [cleanFocus, setCleanFocus] = useState(true);
  const [selectedFloorId, setSelectedFloorId] = useState(null);
  const [focusKey, setFocusKey] = useState(0);
  const [resetKey, setResetKey] = useState(0);

  // Restore saved colocation reservation when opened from Projects
  useEffect(() => {
    if (!restoredReservation) return;
    const st = restoredReservation.state;
    setRequestText(st.request_text || '');
    setSiteCapKw(st.site_cap_kw_per_rack || 7);
    setResult(st.result_snapshot || null);
    setConfirmed(st.confirmed || {});
    if (st.mode === 'colocation_ru' && st.placements?.[0]) {
      setConfirmedRu(st.placements[0]);
      const matchIdx = (st.result_snapshot?.ru_recommendations || []).findIndex(
        r => r.position_id === st.placements[0].position_id
      );
      setSelectedRuIdx(matchIdx >= 0 ? matchIdx : 0);
    } else {
      setConfirmedRu(null);
      const matchPlan = (st.result_snapshot?.dedicated_plans || []).findIndex(
        p => p.rack_count === st.rack_count
      );
      setSelectedPlanIdx(matchPlan >= 0 ? matchPlan : 0);
    }
    setSavedReservation({ id: restoredReservation.id, title: restoredReservation.title });
    setConfirmError('');
    setSaveError('');
    setFocusKey(v => v + 1);
    onClearRestored?.();
  }, [restoredReservation, onClearRestored]);

  async function analyze(textOverride) {
    const prompt = (textOverride ?? requestText).trim();
    if (!prompt) return;
    setLoading(true);
    setError('');
    setConfirmError('');
    setSaveError('');
    setConfirmed({});
    setConfirmedRu(null);
    setSavedReservation(null);
    setSelectedFloorId(null);
    setFocusKey(0);
    try {
      const data = await read('/intake/analyze', {
        request_text: prompt,
        site_max_kw_per_rack: Number(siteCapKw) || 7,
        preferred_pod: preferredPod === 'all' ? null : preferredPod,
        allow_shared_operational: allowShared,
      });
      setResult(data);
      const recPlanIdx = data.dedicated_plans?.findIndex(p => p.recommended);
      setSelectedPlanIdx(recPlanIdx >= 0 ? recPlanIdx : 0);
      setSelectedRuIdx(0);
      setFocusKey(v => v + 1);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setSelectedFloorId(null);
  }, [selectedPlanIdx, selectedRuIdx]);

  const activePlan = result?.dedicated_plans?.[selectedPlanIdx] || null;
  const activeRu = result?.ru_recommendations?.[selectedRuIdx] || null;

  const isDedicated = result?.extracted?.request_type === 'dedicated_racks';
  const isRu = result?.extracted?.request_type === 'colocation_ru';

  const suggestions =
    isDedicated && activePlan
      ? Object.fromEntries(activePlan.placements.filter(p => !confirmed[p.rack_id]).map(p => [p.position_id, p.rack_id]))
      : isRu && activeRu && (!confirmedRu || confirmedRu.position_id !== activeRu.position_id)
        ? { [activeRu.position_id]: `${activeRu.requested_u}U Slice` }
        : {};

  const placed =
    isDedicated
      ? Object.fromEntries(Object.entries(confirmed).map(([rackId, posId]) => [posId, rackId]))
      : isRu && confirmedRu
        ? { [confirmedRu.position_id]: `${confirmedRu.requested_u}U Slice` }
        : {};

  const allPlanConfirmed = Boolean(
    activePlan && activePlan.placements.length > 0 &&
    activePlan.placements.every(p => Boolean(confirmed[p.rack_id]))
  );

  function buildRackDemandPayload(plan) {
    return plan.placements.map(p => ({
      rack_id: p.rack_id,
      width_m: 0.6,
      depth_m: 1.0,
      height_m: 1.991,
      power_kw: p.power_kw,
      cooling_kw: p.power_kw,
      network_ports: result?.extracted?.network_ports || 4,
    }));
  }

  async function confirmOneRack(placement) {
    if (!activePlan) return;
    setConfirming(true);
    setConfirmError('');
    setSavedReservation(null);
    try {
      const checked = await read('/floor/confirm', {
        racks: buildRackDemandPayload(activePlan),
        confirmed_positions: confirmed,
        allow_existing_cabinets: true,
        rack_id: placement.rack_id,
        position_id: placement.position_id,
      });
      setConfirmed(prev => ({ ...prev, [checked.rack_id]: checked.position_id }));
    } catch (err) {
      setConfirmError(err.message);
    } finally {
      setConfirming(false);
    }
  }

  async function confirmAllRacks() {
    if (!activePlan) return;
    setConfirming(true);
    setConfirmError('');
    setSavedReservation(null);
    let running = { ...confirmed };
    try {
      const racksPayload = buildRackDemandPayload(activePlan);
      for (const placement of activePlan.placements) {
        if (running[placement.rack_id]) continue;
        const checked = await read('/floor/confirm', {
          racks: racksPayload,
          confirmed_positions: running,
          allow_existing_cabinets: true,
          rack_id: placement.rack_id,
          position_id: placement.position_id,
        });
        running[checked.rack_id] = checked.position_id;
        setConfirmed({ ...running });
      }
      setSelectedFloorId(null);
      setFocusKey(v => v + 1);
    } catch (err) {
      setConfirmError(err.message);
    } finally {
      setConfirming(false);
    }
  }

  function undoLastConfirmation() {
    const entries = Object.entries(confirmed);
    if (!entries.length) return;
    setConfirmed(Object.fromEntries(entries.slice(0, -1)));
    setSavedReservation(null);
  }

  async function saveColocationReservation() {
    if (!result) return;
    setSaving(true);
    setSaveError('');
    try {
      const payload = isDedicated && activePlan
        ? {
            title: result.extracted.title,
            mode: 'dedicated_racks',
            request_text: requestText,
            site_cap_kw_per_rack: result.site_cap_kw_per_rack,
            total_power_kw: activePlan.total_power_kw,
            rack_count: activePlan.rack_count,
            requested_u: null,
            confirmed,
            placements: activePlan.placements,
            reasons: activePlan.placement_reasons || [],
            warnings: result.warnings || [],
            result_snapshot: result,
          }
        : {
            title: result.extracted.title,
            mode: 'colocation_ru',
            request_text: requestText,
            site_cap_kw_per_rack: result.site_cap_kw_per_rack,
            total_power_kw: confirmedRu.requested_power_kw,
            rack_count: 1,
            requested_u: confirmedRu.requested_u,
            confirmed: { [`${confirmedRu.requested_u}U Slice`]: confirmedRu.position_id },
            placements: [confirmedRu],
            reasons: [confirmedRu.fit_reason],
            warnings: result.warnings || [],
            result_snapshot: result,
          };
      const created = await read('/colocation/reservations', payload);
      setSavedReservation({ id: created.id, title: created.title });
      onRefreshFloor?.();
    } catch (err) {
      setSaveError(err.message);
    } finally {
      setSaving(false);
    }
  }

  function exportColocationCsv() {
    if (isDedicated && activePlan) {
      const rows = [
        'Rack ID,Data Center Position,POD,Action,Allocated Power kW,Status',
        ...activePlan.placements.map(p => [
          p.rack_id, p.position_id, p.pod_code, p.action, p.power_kw,
          confirmed[p.rack_id] ? 'Confirmed' : 'Suggested',
        ].join(',')),
      ];
      downloadFile('rackcraft-colocation-reservation.csv', 'text/csv;charset=utf-8', rows.join('\r\n'));
    } else if (isRu && confirmedRu) {
      const rows = [
        'Data Center Position,POD,Rack Type,Allocated U Range,Requested U,Allocated Power kW,Remaining U,Remaining kW,Status',
        [
          confirmedRu.position_id, confirmedRu.pod_code, confirmedRu.rack_type,
          `U${confirmedRu.allocated_start_u}-U${confirmedRu.allocated_end_u}`,
          confirmedRu.requested_u, confirmedRu.requested_power_kw,
          confirmedRu.remaining_u_after, confirmedRu.remaining_power_after_kw,
          confirmedRu.verified ? 'Verified' : 'Planning Estimate',
        ].join(','),
      ];
      downloadFile('rackcraft-ru-colocation.csv', 'text/csv;charset=utf-8', rows.join('\r\n'));
    }
  }

  function exportColocationJson() {
    const data = isDedicated && activePlan
      ? { title: result.extracted.title, mode: 'dedicated_racks', site_cap_kw_per_rack: result.site_cap_kw_per_rack, confirmed, plan: activePlan, warnings: result.warnings }
      : { title: result.extracted.title, mode: 'colocation_ru', site_cap_kw_per_rack: result.site_cap_kw_per_rack, reservation: confirmedRu, warnings: result.warnings };
    downloadFile('rackcraft-colocation-reservation.json', 'application/json', JSON.stringify(data, null, 2));
  }

  const modeMeta = {
    dedicated_racks: { label: 'Dedicated Racks · Power-Driven', pill: 'mint' },
    colocation_ru: { label: 'Shared Colocation · Rack Units', pill: 'mint' },
    turnkey_hardware: { label: 'Turnkey Hardware + Hosting', pill: 'slate' },
  };

  const hallObjects = floor?.objects?.filter(o => ['rack', 'rack_space'].includes(o.kind)) || [];
  const availCount = hallObjects.filter(o => o.status === 'available').length;
  const opCount = hallObjects.filter(o => o.status === 'operational').length;
  const resCount = hallObjects.filter(o => o.status === 'reserved').length;

  return (
    <section className="intake-workspace fade-in">
      <div className="intake-split">
        <div className="panel intake-rail">
          <div className="intake-rail-head">
            <span className="eyebrow">Data Center Main POD Hall</span>
            <h1>Colocation &amp; Power</h1>
            <p>Size power splits, full cabinets, or partial rack units and lock exact floor positions.</p>
          </div>

          <div className="intake-chip-row">
            {EXAMPLE_REQUESTS.map(ex => (
              <button
                key={ex.label}
                type="button"
                className="brief-chip"
                disabled={loading}
                onClick={() => {
                  setRequestText(ex.text);
                  analyze(ex.text);
                }}
              >
                {ex.label}
              </button>
            ))}
          </div>

          <label className="field">
            <span>Customer requirement</span>
            <textarea
              className="intake-textarea"
              rows={4}
              aria-label="Customer requirement description"
              placeholder="e.g., 20 kW total power split across racks under 7 kW/rack with dual A/B feeds..."
              value={requestText}
              disabled={loading}
              onChange={e => setRequestText(e.target.value)}
            />
          </label>

          <div className="intake-param-grid">
            <label className="field">
              <span>Max power / rack</span>
              <span className="input-wrap">
                <input
                  type="number"
                  min={1}
                  max={40}
                  step={0.5}
                  value={siteCapKw}
                  onChange={e => setSiteCapKw(e.target.value === '' ? '' : Number(e.target.value))}
                />
                <span className="suffix">kW</span>
              </span>
            </label>
            <label className="field">
              <span>Preferred POD</span>
              <select value={preferredPod} onChange={e => setPreferredPod(e.target.value)}>
                <option value="all">All Data Center PODs</option>
                <option value="POD-01">POD-01</option>
                <option value="POD-02">POD-02</option>
                <option value="POD-03">POD-03</option>
                <option value="POD-04">POD-04</option>
              </select>
            </label>
          </div>

          <label className="check">
            <input type="checkbox" checked={allowShared} onChange={e => setAllowShared(e.target.checked)} />
            Allow shared partial-U racks
          </label>

          <div className="intake-action-row">
            <button
              type="button"
              className="primary intake-submit"
              disabled={loading || requestText.trim().length < 5}
              onClick={() => analyze()}
            >
              {loading ? 'Analyzing…' : <>Analyze request <ArrowRightIcon size={15} /></>}
            </button>
            {engines && (
              <span className="mono intake-engine-meta">
                {engines.model_available ? `${engines.provider} · ${engines.model}` : 'local parser'}
              </span>
            )}
          </div>
          {error && <div className="error-banner" role="alert" style={{ margin: 0 }}><span>{error}</span></div>}
        </div>

        <div className="intake-canvas">
          {floor && (
            <div className="hall-kpi-strip">
              <div><span>Total Positions</span><strong>{hallObjects.length}</strong></div>
              <div><span>Available</span><strong className="text-mint">{availCount}</strong></div>
              <div><span>Operational</span><strong>{opCount}</strong></div>
              <div><span>Reserved</span><strong className="text-amber">{resCount}</strong></div>
              <div><span>Hall Dimensions</span><strong className="mono">{floor.calibration.roomWidthM} × {floor.calibration.roomDepthM} m</strong></div>
            </div>
          )}
          <FloorHighlightPanel
            floor={floor}
            suggestions={suggestions}
            placed={placed}
            view={floorView}
            setView={setFloorView}
            cleanFocus={result ? cleanFocus : false}
            setCleanFocus={setCleanFocus}
            selectedId={selectedFloorId}
            setSelectedId={setSelectedFloorId}
            focusKey={focusKey}
            setFocusKey={setFocusKey}
            resetKey={resetKey}
            setResetKey={setResetKey}
          />
        </div>
      </div>

      {/* Results */}
      {result && (
        <div className="intake-results fade-in">
          <div className="panel intake-analysis-bar">
            <div className="analysis-top">
              <div>
                <span className={`pill ${modeMeta[result.extracted.request_type]?.pill || 'mint'}`}>
                  {modeMeta[result.extracted.request_type]?.label}
                </span>
                <h2>{result.extracted.title}</h2>
                <p>{result.extracted.ai_rationale}</p>
              </div>
              <div className="analysis-badges">
                <div><span>Site cap</span><strong>{result.site_cap_kw_per_rack} kW/rack</strong></div>
                {result.summary?.formula && (
                  <div><span>Power split</span><strong className="text-mint mono">{result.summary.formula}</strong></div>
                )}
                {result.summary?.requested_u && (
                  <div><span>Requested slice</span><strong className="text-mint">{result.summary.requested_u}U · {result.summary.requested_power_kw} kW</strong></div>
                )}
                <div><span>Parser</span><strong className="mono">{result.provider}</strong></div>
              </div>
            </div>
            {result.warnings?.length > 0 && (
              <div className="warning-box">
                <strong><AlertTriangleIcon size={14} /> Engineering checks &amp; notes</strong>
                <ul>{result.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
              </div>
            )}
          </div>

          {/* MODE 1: Dedicated Racks & Power Splitting */}
          {isDedicated && result.dedicated_plans?.length > 0 && (
            <>
              <div className="plan-cards-grid">
                {result.dedicated_plans.map((plan, idx) => {
                  const selected = idx === selectedPlanIdx;
                  return (
                    <article
                      key={plan.id}
                      className={`panel plan-card${selected ? ' selected' : ''}${plan.recommended ? ' recommended' : ''}`}
                      onClick={() => {
                        if (idx !== selectedPlanIdx) {
                          setSelectedPlanIdx(idx);
                          setConfirmed({});
                          setSavedReservation(null);
                          setConfirmError('');
                        }
                      }}
                      role="button"
                      tabIndex={0}
                      onKeyDown={e => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          if (idx !== selectedPlanIdx) {
                            setSelectedPlanIdx(idx);
                            setConfirmed({});
                            setSavedReservation(null);
                          }
                        }
                      }}
                    >
                      <div className="compare-title-row">
                        <h3>{plan.label}</h3>
                        {plan.recommended && <span className="pill mint">Recommended</span>}
                        {!plan.recommended && (
                          <span className={`pill ${plan.placeable ? 'slate' : 'amber'}`}>
                            {plan.placeable ? `${plan.rack_count} racks` : 'No floor fit'}
                          </span>
                        )}
                      </div>
                      <p className="plan-desc">{plan.description}</p>
                      <div className="plan-headline">
                        <strong>{plan.rack_count} × {plan.avg_power_per_rack_kw.toFixed(2)} kW</strong>
                        <small>{plan.total_power_kw} kW total · {plan.cooling_btu_hr.toLocaleString()} BTU/hr ({plan.cooling_tons} t)</small>
                      </div>

                      <div className="rack-power-bars">
                        {plan.rack_powers_kw.map((kw, rIdx) => (
                          <div className="rp-row" key={rIdx}>
                            <span>R{rIdx + 1}</span>
                            <div className="meter">
                              <i style={{ width: `${Math.min(100, (kw / plan.site_cap_kw_per_rack) * 100)}%` }} />
                            </div>
                            <em>{kw.toFixed(2)} kW</em>
                          </div>
                        ))}
                      </div>

                      <div className="plan-footer">
                        <span className="mono">{plan.utilization_pct}% of {plan.site_cap_kw_per_rack} kW cap</span>
                        <span className={`pill ${selected ? 'mint' : 'slate'}`}>
                          {selected ? 'Selected ✓' : 'Select plan'}
                        </span>
                      </div>
                    </article>
                  );
                })}
              </div>

              {activePlan && (
                <div className="intake-spatial-grid single-panel">
                  <aside className="panel">
                    <div className="inspector-head">
                      <h3><ServerIcon size={15} /> {activePlan.label}</h3>
                      <span className={`pill ${allPlanConfirmed ? 'blue' : 'mint'}`}>
                        {Object.keys(confirmed).length}/{activePlan.rack_count} locked
                      </span>
                    </div>

                    {activePlan.placement_reasons?.length > 0 && (
                      <div className="why-box">
                        <strong><MapPinIcon size={13} /> Why these locations</strong>
                        <ul>{activePlan.placement_reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
                      </div>
                    )}

                    {confirmError && <div className="warning-box" role="alert">{confirmError}</div>}
                    {!activePlan.placeable && activePlan.diagnosis && (
                      <div className="warning-box">
                        <strong>{activePlan.diagnosis.reason}</strong>
                        <ul>{activePlan.diagnosis.suggestions.map((s, i) => <li key={i}>{s}</li>)}</ul>
                      </div>
                    )}

                    <ul className="positions">
                      {activePlan.placements.map(p => (
                        <li key={p.rack_id} className={selectedFloorId === p.position_id ? 'active-row' : ''}>
                          <div>
                            <button type="button" className="location-link" onClick={() => setSelectedFloorId(p.position_id)}>
                              {p.rack_id} · {p.label}
                            </button>
                            <span>{p.pod_code} · <code>{p.position_id}</code> · {p.power_kw.toFixed(2)} kW</span>
                            {p.why && <small className="why-inline">{p.why}</small>}
                          </div>
                          {confirmed[p.rack_id] ? (
                            <span className="pill blue">Confirmed</span>
                          ) : (
                            <button
                              type="button"
                              className="secondary"
                              disabled={confirming}
                              onClick={() => confirmOneRack(p)}
                            >
                              {confirming ? '…' : 'Confirm'}
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>

                    {!allPlanConfirmed && activePlan.placeable && (
                      <button
                        type="button"
                        className="primary"
                        style={{ width: '100%', marginTop: '10px' }}
                        disabled={confirming}
                        onClick={confirmAllRacks}
                      >
                        {confirming ? 'Locking slots…' : `Confirm All ${activePlan.rack_count} Rack Locations`}
                      </button>
                    )}

                    {Object.keys(confirmed).length > 0 && (
                      <button
                        type="button"
                        className="secondary"
                        style={{ width: '100%', marginTop: '7px' }}
                        disabled={confirming}
                        onClick={undoLastConfirmation}
                      >
                        <UndoIcon size={14} /> Undo last confirmation
                      </button>
                    )}

                    {/* Confirmed Colocation Reservation Summary — Complete Without Hardware Sizing! */}
                    {Object.keys(confirmed).length > 0 && (
                      <div className="colocation-locked-card">
                        <div className="inspector-head" style={{ marginBottom: '4px' }}>
                          <strong><CheckCircleIcon size={15} /> Colocation Reservation</strong>
                          <span className={`pill ${allPlanConfirmed ? 'blue' : 'amber'}`}>
                            {allPlanConfirmed ? 'Ready to issue' : 'Partial lock'}
                          </span>
                        </div>
                        <p>
                          <strong>{Object.keys(confirmed).length} of {activePlan.rack_count}</strong> racks locked ·{' '}
                          <strong>{activePlan.total_power_kw} kW</strong> total ({activePlan.avg_power_per_rack_kw.toFixed(2)} kW/rack) ·{' '}
                          {activePlan.cooling_btu_hr.toLocaleString()} BTU/hr.
                        </p>
                        <div className="actions" style={{ marginTop: '8px' }}>
                          <button type="button" className="primary" style={{ flex: 1 }} disabled={saving} onClick={saveColocationReservation}>
                            <SaveIcon size={14} /> {savedReservation ? 'Saved ✓' : saving ? 'Saving…' : 'Save Colocation Project'}
                          </button>
                        </div>
                        <div className="actions" style={{ marginTop: '6px' }}>
                          <button type="button" className="secondary" style={{ flex: 1 }} onClick={exportColocationCsv}>
                            <DownloadIcon size={13} /> CSV
                          </button>
                          <button type="button" className="secondary" style={{ flex: 1 }} onClick={exportColocationJson}>
                            <DownloadIcon size={13} /> JSON
                          </button>
                          <button type="button" className="secondary" style={{ flex: 1 }} onClick={() => window.print()}>
                            <PrinterIcon size={13} /> PDF
                          </button>
                        </div>
                        {savedReservation && <small className="text-mint">Saved to Projects. Reopen anytime under the Projects tab.</small>}
                        {saveError && <small className="text-amber">{saveError}</small>}
                      </div>
                    )}

                    <button
                      type="button"
                      className="ghost-btn optional-hardware-link"
                      onClick={() =>
                        onLaunchDesignFlow({
                          project: result.extracted.title,
                          rack_count: activePlan.rack_count,
                          rack_power_kw: activePlan.site_cap_kw_per_rack,
                          dual_network: result.extracted.dual_power,
                          cabinet_sku: 'apc-er6202',
                        })
                      }
                    >
                      <LayersIcon size={13} /> Need servers too? Optionally size hardware <ArrowRightIcon size={13} />
                    </button>
                  </aside>
                </div>
              )}
            </>
          )}

          {/* MODE 2: Partial Rack-Unit Colocation */}
          {isRu && (
            result.ru_recommendations?.length > 0 ? (
              <div className="ru-layout">
                <aside className="panel ru-list-panel">
                  <div className="inspector-head">
                    <h3>Recommended data center racks</h3>
                    <span className="pill mint">{result.ru_recommendations.length} fits</span>
                  </div>
                  <p className="section-sub">Best-fit shared racks appear first to preserve full cabinets.</p>
                  <div className="ru-candidates">
                    {result.ru_recommendations.map((rec, idx) => {
                      const isThisLocked = confirmedRu?.position_id === rec.position_id;
                      return (
                        <button
                          type="button"
                          key={rec.position_id}
                          className={`ru-option${idx === selectedRuIdx ? ' selected' : ''}${isThisLocked ? ' locked' : ''}`}
                          onClick={() => setSelectedRuIdx(idx)}
                        >
                          <div className="ru-option-top">
                            <strong>{rec.label} · <code>{rec.position_id}</code></strong>
                            <span className={`pill ${isThisLocked ? 'blue' : rec.rack_type === 'shared_rack' ? 'mint' : 'slate'}`}>
                              {isThisLocked ? 'Locked' : rec.rack_type === 'shared_rack' ? 'Shared' : 'Empty 42U'}
                            </span>
                          </div>
                          <small>{rec.pod_code} · Slice U{rec.allocated_start_u}–U{rec.allocated_end_u} ({rec.requested_u}U)</small>
                          <div className="ru-option-metrics">
                            <span>{rec.available_u}U free</span>
                            <span>{rec.available_power_kw} kW free</span>
                            <span>{rec.verified ? 'Verified' : 'Est.'}</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {activeRu && (
                    <>
                      <div className="ru-fit-note">
                        <CheckCircleIcon size={14} /> {activeRu.fit_reason}
                      </div>
                      {confirmedRu?.position_id === activeRu.position_id ? (
                        <div className="colocation-locked-card">
                          <div className="inspector-head" style={{ marginBottom: '4px' }}>
                            <strong><CheckCircleIcon size={15} /> Slice Locked</strong>
                            <span className="pill blue">Confirmed</span>
                          </div>
                          <p>
                            <code>{confirmedRu.position_id}</code> · <strong>U{confirmedRu.allocated_start_u}–U{confirmedRu.allocated_end_u}</strong> ({confirmedRu.requested_u}U) ·{' '}
                            <strong>{confirmedRu.requested_power_kw} kW</strong>.
                          </p>
                          <div className="actions" style={{ marginTop: '8px' }}>
                            <button type="button" className="primary" style={{ flex: 1 }} disabled={saving} onClick={saveColocationReservation}>
                              <SaveIcon size={14} /> {savedReservation ? 'Saved ✓' : saving ? 'Saving…' : 'Save Colocation Project'}
                            </button>
                          </div>
                          <div className="actions" style={{ marginTop: '6px' }}>
                            <button type="button" className="secondary" style={{ flex: 1 }} onClick={exportColocationCsv}>
                              <DownloadIcon size={13} /> CSV
                            </button>
                            <button type="button" className="secondary" style={{ flex: 1 }} onClick={exportColocationJson}>
                              <DownloadIcon size={13} /> JSON
                            </button>
                            <button type="button" className="secondary" style={{ flex: 1 }} onClick={() => window.print()}>
                              <PrinterIcon size={13} /> PDF
                            </button>
                          </div>
                          <button
                            type="button"
                            className="ghost-btn"
                            style={{ width: '100%', marginTop: '6px' }}
                            onClick={() => { setConfirmedRu(null); setSavedReservation(null); }}
                          >
                            <UndoIcon size={13} /> Unlock slice
                          </button>
                          {savedReservation && <small className="text-mint">Saved to Projects.</small>}
                          {saveError && <small className="text-amber">{saveError}</small>}
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="primary"
                          style={{ width: '100%', marginTop: '10px' }}
                          onClick={() => { setConfirmedRu(activeRu); setSavedReservation(null); }}
                        >
                          <CheckCircleIcon size={15} /> Lock &amp; Confirm {activeRu.requested_u}U Slice ({activeRu.position_id})
                        </button>
                      )}
                    </>
                  )}
                </aside>

                <SharedRackSliceElevation rec={activeRu} isLocked={Boolean(confirmedRu && activeRu && confirmedRu.position_id === activeRu.position_id)} />
              </div>
            ) : (
              <div className="panel empty-state">
                <AlertTriangleIcon size={28} />
                <h3>No single rack fits this partial-U request</h3>
                <p>See the recommended dedicated multi-rack plans above or relax the power/POD constraint.</p>
              </div>
            )
          )}

          {/* MODE 3: Turnkey Hardware Handoff */}
          {result.extracted.request_type === 'turnkey_hardware' && result.turnkey_requirements && (
            <div className="panel turnkey-card">
              <div className="analysis-top">
                <div>
                  <span className="pill mint">Ready for hardware sizing</span>
                  <h2>{result.turnkey_requirements.project}</h2>
                  <p>{result.summary?.parse_summary}</p>
                </div>
                <button
                  type="button"
                  className="primary"
                  onClick={() => onLaunchDesignFlow(result.turnkey_requirements)}
                >
                  Launch in Design Flow <ArrowRightIcon size={15} />
                </button>
              </div>
              <div className="bom-metrics-strip" style={{ marginTop: '14px', marginBottom: 0 }}>
                <div><span><CpuIcon size={13} /> Racks</span><strong>{result.turnkey_requirements.rack_count}</strong></div>
                <div><span><BoltIcon size={13} /> Power cap</span><strong>{result.turnkey_requirements.rack_power_kw} kW/rack</strong></div>
                <div><span><DollarIcon size={13} /> Budget</span><strong>${Number(result.turnkey_requirements.budget_usd).toLocaleString()}</strong></div>
                <div><span><ShieldIcon size={13} /> N+1 HA</span><strong>{result.turnkey_requirements.n_plus_one ? 'Yes' : 'No'}</strong></div>
                <div><span><MemoryIcon size={13} /> Dual Net</span><strong>{result.turnkey_requirements.dual_network ? 'Yes' : 'No'}</strong></div>
                <div><span><StorageIcon size={13} /> UPS</span><strong>{result.turnkey_requirements.ups ? 'Yes' : 'No'}</strong></div>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
