import React, { useMemo } from 'react';
import { RackHall3D } from './stdc/RackHall3D';

export default function Hall3D({ floor, suggestions, placed, filters, selectedId, cameraFocusIds = [], cleanFocus = true, onSelect, resetKey }) {
  const twin = useMemo(() => {
    const objects = floor.objects.map(object => ({
      ...object,
      id: object.externalCode,
      rackId: object.externalCode,
      // Keep unconfirmed empty floor slots as rack_space so they render as glowing
      // holographic ghost cabinets; confirmed ones become solid placed cabinets.
      kind: object.kind === 'rack_space' && placed[object.externalCode] ? 'rack' : object.kind,
      source: floor.source,
      rackNumber: null,
      customer: null,
      verified: false,
    }));
    const pods = [...new Set(objects.map(o => o.podCode))].sort().map(code => ({
      code,
      rows: {
        upper: objects.filter(object => object.podCode === code && object.rowCode === 'UPPER'),
        lower: objects.filter(object => object.podCode === code && object.rowCode === 'LOWER'),
      },
    }));
    return { ...floor, id: floor.room.code, layoutMode: 'surveyed', objects, pods };
  }, [floor, placed]);

  const selected = twin.objects.find(object => object.id === selectedId);
  const confirmed = Object.keys(placed);
  const recommended = Object.keys(suggestions);
  const eligible = twin.objects.filter(object => object.status === 'available').map(object => object.id);

  return (
    <div className="stdc-scene">
      <div className="hall-3d" aria-label="Interactive 3D model of the STDC first floor">
        <RackHall3D
          twin={twin}
          mode="overview"
          quality="high"
          selected={selected}
          filters={filters}
          cleanFocus={cleanFocus}
          cameraFocusRackIds={cameraFocusIds}
          cameraPresetKey={resetKey}
          allocation={{
            dimIneligible: false,
            selectedRackIds: confirmed,
            recommendedRackIds: recommended,
            recommendedLabels: suggestions,
            confirmedLabels: placed,
            eligibleRackIds: eligible,
            onAttempt: object => onSelect(object.id),
            onToggle: () => {},
          }}
          onSelect={object => onSelect(object.id)}
        />
      </div>
      <div className="asset-credit">
        <span>Drag to orbit · Scroll to zoom · Emerald = AI suggested · Blue = Confirmed</span>
        <a href="/models/ASSET-LICENSES.md">Model credits</a>
      </div>
    </div>
  );
}
