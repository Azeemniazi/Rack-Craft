import React from 'react';
import { ROLE_INFO } from './equipmentInfo';
import {
  CheckCircleIcon,
  LayersIcon,
  MapPinIcon,
  ShieldIcon,
  SlidersIcon,
  XIcon,
} from './Icons';

export default function GuideDrawer({ open, onClose }) {
  if (!open) return null;

  return (
    <div className="guide-backdrop" role="dialog" aria-modal="true" aria-label="RackCraft Guide" onClick={onClose}>
      <aside className="guide-drawer" onClick={e => e.stopPropagation()}>
        <div className="guide-header">
          <div>
            <span className="eyebrow">Quick reference</span>
            <h2>How RackCraft Works</h2>
          </div>
          <button type="button" className="icon-button" aria-label="Close guide" onClick={onClose}>
            <XIcon size={16} />
          </button>
        </div>

        <div className="guide-body">
          <section className="guide-section">
            <h3><LayersIcon size={15} /> 1. Choose the Right Workflow</h3>
            <div className="guide-cards">
              <div className="guide-mini-card">
                <strong>Power / Colocation Intake</strong>
                <p>Use when a customer asks for total power (e.g., <em>20 kW</em>), rack count, or partial rack units (e.g., <em>12U</em>). RackCraft splits power under your kW/rack cap and highlights exact data center floor positions.</p>
              </div>
              <div className="guide-mini-card">
                <strong>Turnkey Hardware Build</strong>
                <p>Use when a customer needs servers sized, compared, assembled into a 42U rack, placed on the data center floor, and exported as a priced Bill of Materials.</p>
              </div>
            </div>
          </section>

          <section className="guide-section">
            <h3><ShieldIcon size={15} /> 2. What Every Rack Device Does</h3>
            <div className="guide-roles">
              {Object.entries(ROLE_INFO).map(([key, info]) => (
                <div className="guide-role-row" key={key}>
                  <span className={`role-pill ${info.colorClass}`}>{info.short}</span>
                  <div>
                    <strong>{info.label}</strong>
                    <p>{info.purpose}</p>
                    <small>{info.placementRule}</small>
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="guide-section">
            <h3><MapPinIcon size={15} /> 3. How Data Center Locations Are Chosen</h3>
            <ol className="guide-list">
              <li><strong>Inventory filter:</strong> Only <code>available</code> empty spaces or cabinets are considered; operational and reserved racks are excluded.</li>
              <li><strong>Physical fit:</strong> Footprint width/depth (e.g., <code>1,000 mm</code> cabinet inside a <code>1,050 mm</code> slot) and mounting depth are checked.</li>
              <li><strong>Utility verification:</strong> Power, cooling, and port headroom are checked if facility evidence is loaded—otherwise flagged for data center facilities sign-off.</li>
              <li><strong>Grouping &amp; spread:</strong> Racks are grouped in the same POD with minimum distance between them to keep cabling short.</li>
            </ol>
            <div className="guide-color-legend">
              <span><i className="leg-emerald" /><strong>Emerald:</strong> AI suggested slot</span>
              <span><i className="leg-blue" /><strong>Sky blue:</strong> Confirmed rack</span>
              <span><i className="leg-muted" /><strong>Muted gray:</strong> Other hall equipment</span>
            </div>
          </section>

          <section className="guide-section">
            <h3><SlidersIcon size={15} /> 4. AI vs. Deterministic Python</h3>
            <div className="guide-cards">
              <div className="guide-mini-card">
                <strong>AI (Groq LLM)</strong>
                <p>Reads plain-English customer briefs, proposes multi-strategy server mixes, and repairs flagged drafts when you ask.</p>
              </div>
              <div className="guide-mini-card">
                <strong><CheckCircleIcon size={13} /> Python Engine</strong>
                <p>Guarantees exact math: sums watts/USD/U-slots, enforces N+1 single-server failure survival, and ranks physical data center floor fits.</p>
              </div>
            </div>
          </section>
        </div>
      </aside>
    </div>
  );
}
