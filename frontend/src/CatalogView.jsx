import React, { useMemo, useState } from 'react';
import { Chassis, formatMoney } from './RackStudio';
import { getRoleInfo } from './equipmentInfo';
import { ExternalLinkIcon, SearchIcon } from './Icons';

const CATEGORY_LABELS = {
  All: 'All SKUs',
  compute: 'Compute Servers',
  storage: 'Storage Servers',
  accelerator: 'GPU / AI',
  network: 'ToR Switches',
  power: 'Rack PDUs',
  ups: 'UPS Units',
  enclosure: 'Enclosures',
};

export default function CatalogView({ catalog }) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('All');

  const items = useMemo(() => Object.values(catalog || {}), [catalog]);
  const counts = useMemo(() => {
    const map = { All: items.length };
    for (const item of items) map[item.category] = (map[item.category] || 0) + 1;
    return map;
  }, [items]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter(item =>
      (category === 'All' || item.category === category) &&
      (!q || `${item.name} ${item.id} ${item.category} ${item.gpu_model || ''}`.toLowerCase().includes(q)),
    );
  }, [items, category, search]);

  return (
    <section className="fade-in">
      <div className="page-heading studio-heading">
        <div>
          <span className="eyebrow">Hardware reference</span>
          <h1>Equipment Catalogue</h1>
          <p>
            {items.length} curated multi-vendor SKUs grounded in published manufacturer specifications.
            Configurations, peak load, and USD prices are planning estimates; storage is raw capacity.
          </p>
        </div>
      </div>

      <div className="panel catalog-toolbar">
        <div className="search-field">
          <SearchIcon size={16} />
          <input
            type="search"
            aria-label="Search hardware catalogue"
            placeholder="Search by vendor, model, SKU ID, or GPU…"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
        </div>
        <div className="cat-pills" role="tablist" aria-label="Filter by category">
          {Object.entries(CATEGORY_LABELS).map(([key, label]) => (
            <button
              type="button"
              key={key}
              role="tab"
              aria-selected={category === key}
              className={category === key ? 'selected' : ''}
              onClick={() => setCategory(key)}
            >
              {label} <em className="cat-count">{counts[key] || 0}</em>
            </button>
          ))}
        </div>
      </div>

      <div className="catalog-grid">
        {filtered.map(spec => {
          const efficiency =
            spec.category === 'compute' && spec.cpu > 0
              ? `${formatMoney(Math.round(spec.price / spec.cpu))}/vCPU`
              : spec.category === 'storage' && spec.storage_tb > 0
                ? `${formatMoney(Math.round(spec.price / spec.storage_tb))}/TB`
                : spec.category === 'network' && spec.ports > 0
                  ? `${spec.ports} ports`
                  : spec.power_capacity_w
                    ? `${(spec.power_capacity_w / 1000).toFixed(1)} kW cap`
                    : spec.static_payload_kg
                      ? `${spec.static_payload_kg} kg load`
                      : '—';

          return (
            <article className="panel sku-card" key={spec.id}>
              <div className="sku-bezel">
                <Chassis spec={spec} />
              </div>
              <div className="sku-head">
                <div>
                  <span className={`role-pill ${getRoleInfo(spec.category).colorClass}`}>{getRoleInfo(spec.category).label}</span>
                  <h3>{spec.name}</h3>
                  <p className="muted-note" style={{ fontSize: '.74rem', marginBottom: '4px' }}>{getRoleInfo(spec.category).purpose}</p>
                  <code className="sku-id">{spec.id}</code>
                </div>
                <div className="sku-price">
                  <strong>{formatMoney(spec.price)}</strong>
                  <small>est. USD</small>
                </div>
              </div>
              <div className="sku-specs">
                <div><span>Height</span><strong>{spec.usable_u ? `${spec.usable_u}U cap` : `${spec.u}U`}</strong></div>
                <div><span>Depth</span><strong>{spec.depth_m ? `${Math.round(spec.depth_m * 1000)} mm` : '—'}</strong></div>
                <div><span>Power</span><strong>{spec.watts ? `${spec.watts} W` : '—'}</strong></div>
                <div><span>Metric</span><strong>{efficiency}</strong></div>
                {spec.cpu > 0 && <div><span>Compute</span><strong>{spec.cpu} vCPU</strong></div>}
                {spec.ram_gb > 0 && <div><span>Memory</span><strong>{spec.ram_gb} GB</strong></div>}
                {spec.storage_tb > 0 && <div><span>Storage</span><strong>{spec.storage_tb} TB</strong></div>}
                {spec.weight_kg > 0 && <div><span>Weight</span><strong>{spec.weight_kg} kg</strong></div>}
              </div>
              {spec.source_url && (
                <a className="sku-link" href={spec.source_url} target="_blank" rel="noreferrer">
                  Manufacturer datasheet <ExternalLinkIcon size={13} />
                </a>
              )}
            </article>
          );
        })}
      </div>
      {!filtered.length && (
        <div className="panel empty-state">
          <p>No hardware matches your search filter.</p>
        </div>
      )}
    </section>
  );
}
