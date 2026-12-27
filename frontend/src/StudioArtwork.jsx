import React from 'react';

// The approved concept supplies the photographic surfaces. Live rack units,
// mounted equipment and drop targets are laid out independently over them.
const reference = '/studio/studio-reference.png';

function Surface({ crop, className = '', stretch = false }) {
  const [x, y, width, height] = crop.split(' ').map(Number);
  return (
    <svg className={className} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio={stretch ? 'none' : 'xMidYMid meet'} aria-hidden="true" focusable="false">
      <svg width={width} height={height} overflow="hidden">
        <image href={reference} x={-x} y={-y} width="1536" height="1024" />
      </svg>
    </svg>
  );
}

export function CabinetFrame() {
  return (
    <div className="studio-cabinet-frame" aria-hidden="true">
      <Surface className="frame-top" crop="704 198 342 59" stretch />
      <Surface className="frame-left" crop="704 257 45 714" stretch />
      <div className="frame-right">
        <Surface crop="1001 257 45 423" stretch />
        <Surface crop="1001 633 45 36" stretch />
        <Surface crop="1001 716 45 255" stretch />
      </div>
      <div className="frame-base">
        <Surface className="base-bar" crop="705 971 340 29" stretch />
        <Surface className="base-foot-left" crop="721 1000 29 13" stretch />
        <Surface className="base-foot-right" crop="998 1000 29 13" stretch />
      </div>
    </div>
  );
}

const hardwareCrops = {
  compute: ['277 534 215 36', '749 293 251 25'],
  computeLarge: ['277 669 215 50', '749 545 251 26'],
  accelerator: ['277 669 215 50', '749 767 251 35'],
  storage: ['277 819 215 59', '749 433 251 47'],
  network: [null, '749 261 251 30'],
  power: [null, '749 898 251 35'],
  ups: [null, '749 934 251 35'],
};

export function StudioHardware({ spec, thumbnail = false }) {
  const kind = spec.category === 'compute' && spec.u > 1 ? 'computeLarge' : spec.category;
  const [perspective, face] = hardwareCrops[kind] || hardwareCrops.compute;
  return <Surface className="studio-hardware" crop={(thumbnail && perspective) || face || perspective} stretch={!thumbnail} />;
}

export function StudioElevation({ rack, catalog, rackUnits = 42 }) {
  return (
    <div className="studio-elevation" aria-hidden="true" style={{ '--rack-units': rackUnits }}>
      <CabinetFrame />
      <div className="studio-elevation-bay">
        {rack?.items.map(item => {
          const spec = catalog[item.sku];
          const highestUnit = item.start_u + (spec?.u || 0) - 1;
          if (!spec?.u || !item.start_u || highestUnit > rackUnits) return null;
          return <div key={item.id} style={{ gridRow: `${rackUnits - highestUnit + 1} / span ${spec.u}` }}>
            <StudioHardware spec={spec} />
          </div>;
        })}
      </div>
    </div>
  );
}
