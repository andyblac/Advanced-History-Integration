import assert from "node:assert/strict";
import test from "node:test";
import { TargetPickerMethods } from "../custom_components/advanced_history/frontend/target-picker.js";
import { normalizeTargets } from "../custom_components/advanced_history/frontend/target-utils.js";

function node(tag) {
  return {
    localName: tag, children: [], listeners: {}, className: "",
    classList: { toggle() {} },
    append(child) { this.children.push(child); },
    querySelector(selector) {
      return this.children.find((child) => selector.startsWith(".")
        ? child.className === selector.slice(1) : child.localName === selector) || null;
    },
    addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); },
    emit(type, detail) {
      for (const listener of this.listeners[type] || []) listener({ detail, stopPropagation() {} });
    },
  };
}

function setup(t, available = true) {
  const globals = {
    document: { createElement: node },
    customElements: { get: () => available ? class {} : undefined },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }
  const hosts = { primary: node("div"), secondary: node("div") };
  for (const host of Object.values(hosts)) host.append(node("ha-sources-picker"));
  const panel = {};
  for (const key of Object.getOwnPropertyNames(TargetPickerMethods.prototype)) {
    if (key !== "constructor") panel[key] = TargetPickerMethods.prototype[key];
  }
  const entities = [
    { entity_id: "sensor.temperature", area_id: "room", platform: "wiser" },
    { entity_id: "sensor.humidity", area_id: "room", platform: "mqtt" },
  ];
  Object.assign(panel, {
    _useTargetSidebar: () => true,
    _secondaryAxisVisible: () => true,
    _hass: { states: {
      "sensor.temperature": { attributes: { device_class: "temperature" } },
      "sensor.humidity": { attributes: { device_class: "humidity" } },
    } },
    _entities: entities, _areas: [], _devices: [],
    _targets: normalizeTargets({ area_id: ["room"] }),
    _y2Targets: normalizeTargets({ area_id: ["room"] }),
    _hiddenTargets: normalizeTargets(), _hiddenY2Targets: normalizeTargets(),
    _normalizeTargets: normalizeTargets, config: {}, maxEntities: 30,
    _targetPrimarySourceFilters: {}, _targetSecondarySourceFilters: {},
    _nativeTargetPicker: hosts.primary.children[0],
    _nativeY2TargetPicker: hosts.secondary.children[0],
    shadowRoot: {
      getElementById: (id) => id === "target-picker-host" ? hosts.primary : hosts.secondary,
      querySelector: () => null,
    },
    _syncTargetSidebars() {
      this._syncTargetSourceFilterControls("primary");
      this._syncTargetSourceFilterControls("secondary");
    },
    _recordChange() { this.recordedChanges = (this.recordedChanges || 0) + 1; },
    _renderGraphs() { this.renderedEntities = this._resolvedEntityIds(); },
  });
  panel._syncTargetSidebars();
  const controls = (axis) => {
    const host = hosts[axis].querySelector(".target-source-filters");
    return {
      types: host?.querySelector("ha-filter-entity-types") || null,
      integrations: host?.querySelector("ha-filter-integrations") || null,
    };
  };
  return { panel, controls, hosts };
}

test("native filter selections combine type and integration and remain independent per axis", (t) => {
  const { panel, controls } = setup(t);
  const primary = controls("primary");
  const secondary = controls("secondary");
  secondary.integrations.emit("data-table-filter-changed", { value: ["mqtt"] });
  primary.types.emit("data-table-filter-changed", { value: ["sensor/temperature"] });
  primary.integrations.emit("data-table-filter-changed", { value: ["wiser"] });
  assert.deepEqual(panel._resolvedEntityIdsForAxis("primary"), ["sensor.temperature"]);
  assert.deepEqual(panel._resolvedEntityIdsForAxis("secondary"), ["sensor.humidity"]);
  assert.deepEqual(panel._targetPrimarySourceFilters, { types: ["sensor/temperature"], integrations: ["wiser"] });
  assert.deepEqual(panel._nativeTargetPicker.filters, panel._targetPrimarySourceFilters);
  assert.equal(panel._targetSourceFilterCount("primary"), 2);
  assert.equal(panel._targetSourceFilterCount("secondary"), 1);
  // Clearing Type must retain the Integration selection and the other axis.
  primary.types.emit("data-table-filter-changed", { value: undefined });
  assert.deepEqual(panel._targetPrimarySourceFilters, { integrations: ["wiser"] });
  assert.equal(primary.types.value, undefined);
  assert.deepEqual(secondary.integrations.value, ["mqtt"]);
  assert.equal(panel.recordedChanges, 4);
});

test("one native filter expands at a time on each axis without stacking handlers", (t) => {
  const { panel, controls } = setup(t);
  const primary = controls("primary");
  const secondary = controls("secondary");
  primary.types.emit("expanded-changed", { expanded: true });
  secondary.types.emit("expanded-changed", { expanded: true });
  primary.integrations.emit("expanded-changed", { expanded: true });
  assert.equal(primary.types.expanded, false);
  assert.equal(primary.integrations.expanded, true);
  assert.equal(secondary.types.expanded, true);
  primary.types.emit("expanded-changed", { expanded: false });
  assert.equal(primary.integrations.expanded, true);
  primary.integrations.emit("expanded-changed", { expanded: false });
  assert.equal(primary.integrations.expanded, false);
  panel._syncTargetSidebars();
  assert.equal(primary.types.listeners["data-table-filter-changed"].length, 1);
  assert.equal(controls("primary").types, primary.types);
});

test("restored filters update existing native controls without resetting their expansion", (t) => {
  const { panel, controls } = setup(t);
  const primary = controls("primary");
  primary.types.emit("expanded-changed", { expanded: true });
  panel._restoreTargetSourceFilters({ target_filters: { types: ["sensor"], integrations: ["mqtt"] } });
  panel._syncTargetSidebars();
  assert.deepEqual(primary.types.value, ["sensor"]);
  assert.deepEqual(primary.integrations.value, ["mqtt"]);
  assert.equal(primary.types.expanded, true);
  assert.equal(panel.recordedChanges, undefined);
});

test("unavailable native filter components do not prevent the target picker from working", (t) => {
  const { panel, controls, hosts } = setup(t, false);
  assert.equal(controls("primary").types, null);
  assert.equal(controls("primary").integrations, null);
  assert.equal(hosts.primary.querySelector(".target-source-filters"), null);
  assert.equal(hosts.primary.children[0].localName, "ha-sources-picker");
  panel._useTargetSidebar = () => false;
  assert.doesNotThrow(() => panel._syncTargetSidebars());
});

test("device-class filtering requires a recorded state, while domain filtering does not", () => {
  const panel = {
    _hass: { states: {} },
    _targetSourceFilters: () => ({ types: ["sensor/none"] }),
  };
  assert.equal(TargetPickerMethods.prototype._entityMatchesSourceFilters.call(panel, "sensor.missing"), false);
  panel._targetSourceFilters = () => ({ types: ["sensor"] });
  assert.equal(TargetPickerMethods.prototype._entityMatchesSourceFilters.call(panel, "sensor.missing"), true);
});
