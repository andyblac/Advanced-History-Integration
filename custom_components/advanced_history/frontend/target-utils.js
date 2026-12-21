export const PARENT_TARGET_KEYS = ["area_id", "device_id", "floor_id", "label_id"];
export const TARGET_KEYS = ["area_id", "device_id", "entity_id", "floor_id", "label_id"];

export function normalizeTargets(value = {}) {
  return Object.fromEntries(TARGET_KEYS.map((key) => {
    const ids = value?.[key];
    return [key, [...new Set(ids == null ? [] : Array.isArray(ids) ? ids : [ids])]];
  }));
}

// Match the registry relationships used by HA's extract_from_target. Entity
// area overrides device area; labels can belong to entities, devices or areas.
export function parentTargetMatcher(targets, devices = [], areas = []) {
  const selected = normalizeTargets(targets);
  const deviceIds = new Set(selected.device_id);
  const areaIds = new Set(selected.area_id);
  const floorIds = new Set(selected.floor_id);
  const labelIds = new Set(selected.label_id);
  const hasLabel = (entry) => (entry?.labels || []).some((id) => labelIds.has(id));
  const deviceById = new Map(devices.map((device) => [device.id, device]));
  for (const area of areas) {
    if (floorIds.has(area.floor_id) || hasLabel(area)) areaIds.add(area.area_id);
  }
  const labeledDevices = new Set(devices.filter(hasLabel).map((device) => device.id));
  const hasLabeledDevice = (id) => {
    if (!labeledDevices.size) return false;
    const visited = new Set();
    while (id && !visited.has(id)) {
      if (labeledDevices.has(id)) return true;
      visited.add(id);
      id = deviceById.get(id)?.via_device_id;
    }
    return false;
  };
  return (entity) => Boolean(entity && (
    deviceIds.has(entity.device_id)
    || areaIds.has(entity.area_id || deviceById.get(entity.device_id)?.area_id)
    || hasLabel(entity)
    || hasLabeledDevice(entity.device_id)
  ));
}

// Each split contains series keys (including attribute keys), never axis settings.
// An explicit [] resets a temporary layout. Absent or malformed data leaves it alone.
export function readChartSplits(params) {
  try {
    const splits = JSON.parse(params.get("splits"));
    return Array.isArray(splits) && splits.every((part) =>
      Array.isArray(part) && part.length && part.every((key) => typeof key === "string" && key.length)
    ) ? splits : null;
  } catch {
    return null;
  }
}

export function writeChartSplits(params, splits) {
  if (Array.isArray(splits)) params.set("splits", JSON.stringify(splits));
  else params.delete("splits");
}
