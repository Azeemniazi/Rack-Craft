/**
 * Plain-English hardware role metadata used across Catalogue, Compare,
 * Rack Studio, Bill of Materials, and the interactive Guide Drawer.
 */

export const ROLE_INFO = {
  compute: {
    label: 'Compute Server',
    short: 'Compute',
    colorClass: 'role-compute',
    purpose: 'Runs virtual machines, applications, databases, and general enterprise workloads.',
    placementRule: 'Mounted in the lower to middle U-slots of the rack.',
  },
  storage: {
    label: 'Storage Server',
    short: 'Storage',
    colorClass: 'role-storage',
    purpose: 'Provides high-capacity raw disk or NVMe storage for backups, files, and data lakes.',
    placementRule: 'Often heavier — best mounted low to keep the rack center of gravity stable.',
  },
  accelerator: {
    label: 'GPU / AI Server',
    short: 'GPU / AI',
    colorClass: 'role-accelerator',
    purpose: 'Accelerated server equipped with GPUs for AI training, inference, or heavy rendering.',
    placementRule: 'High power and heat draw — keep airflow clear and check rack kW headroom.',
  },
  network: {
    label: 'Network Switch',
    short: 'Switch',
    colorClass: 'role-network',
    purpose: 'Top-of-Rack switch that connects every server in this cabinet to the data-center network.',
    placementRule: 'Mounted at the top (U41–U42) for clean, short patch cabling.',
  },
  power: {
    label: 'Power Strip (PDU)',
    short: 'PDU',
    colorClass: 'role-power',
    purpose: 'Distributes rack electricity safely to every installed server, switch, and device.',
    placementRule: '0U vertical PDUs clip onto the rear side rail without consuming server U-slots.',
  },
  ups: {
    label: 'Battery Backup (UPS)',
    short: 'UPS',
    colorClass: 'role-ups',
    purpose: 'Protects rack equipment from power outages or voltage drops during switchover.',
    placementRule: 'Very heavy — always mounted at the very bottom (U1) for physical stability.',
  },
  enclosure: {
    label: 'Rack Cabinet',
    short: 'Cabinet',
    colorClass: 'role-enclosure',
    purpose: 'The steel 42U frame enclosure that physically houses and cools all mounted hardware.',
    placementRule: '0U enclosure shell; depth must fit the surveyed data center floor position.',
  },
};

export function getRoleInfo(category) {
  return ROLE_INFO[category] || {
    label: 'Equipment',
    short: 'Device',
    colorClass: 'role-enclosure',
    purpose: 'Data-center rack hardware component.',
    placementRule: 'Mounted according to manufacturer specification.',
  };
}

export function specSummary(spec) {
  if (!spec) return '';
  const parts = [];
  if (spec.cpu > 0) parts.push(`${spec.cpu} vCPU`);
  if (spec.ram_gb > 0) parts.push(`${spec.ram_gb} GB RAM`);
  if (spec.storage_tb > 0) parts.push(`${spec.storage_tb} TB raw`);
  if (spec.gpu_count > 0) parts.push(`${spec.gpu_count}× ${spec.gpu_model}`);
  if (spec.ports > 0 && spec.category === 'network') parts.push(`${spec.ports} network ports`);
  if (spec.power_capacity_w > 0) parts.push(`${(spec.power_capacity_w / 1000).toFixed(1)} kW capacity`);
  if (spec.watts > 0) parts.push(`${spec.watts} W draw`);
  if (spec.depth_m > 0) parts.push(`${Math.round(spec.depth_m * 1000)} mm deep`);
  if (spec.weight_kg > 0) parts.push(`${spec.weight_kg} kg`);
  return parts.join(' · ');
}
