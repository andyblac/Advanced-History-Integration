import assert from "node:assert/strict";
import test from "node:test";
import { cardConfigToSnapshot } from "../custom_components/advanced_history/frontend/card-handoff.js";
import { GraphMethods } from "../custom_components/advanced_history/frontend/graphs.js";
import { StorageMethods } from "../custom_components/advanced_history/frontend/storage.js";
import { ShareMethods } from "../custom_components/advanced_history/frontend/share.js";
import { TargetPickerMethods } from "../custom_components/advanced_history/frontend/target-picker.js";
import { normalizeTargets } from "../custom_components/advanced_history/frontend/target-utils.js";

function context() {
  const methods = Object.assign({}, ...[StorageMethods, ShareMethods, TargetPickerMethods].map(
    (type) => Object.fromEntries(Object.getOwnPropertyNames(type.prototype)
      .filter((key) => key !== "constructor").map((key) => [key, type.prototype[key]])),
  ));
  const entities = [
    { entity_id: "sensor.direct", labels: ["temperature"] },
    { entity_id: "sensor.device", device_id: "tagged" },
    { entity_id: "sensor.area", area_id: "lounge" },
    { entity_id: "sensor.floor", device_id: "upstairs" },
    { entity_id: "sensor.override", device_id: "upstairs", area_id: "outside" },
    { entity_id: "sensor.other", area_id: "outside" },
    { entity_id: "sensor.disabled", labels: ["temperature"], disabled_by: "user" },
    { entity_id: "sensor.hidden", labels: ["temperature"], hidden_by: "user" },
  ];
  return Object.assign(methods, {
    _entities: entities,
    _devices: [
      { id: "tagged", labels: ["temperature"] },
      { id: "upstairs", area_id: "bedroom" },
    ],
    _areas: [
      { area_id: "lounge", labels: ["temperature"], floor_id: "ground" },
      { area_id: "bedroom", floor_id: "first" },
      { area_id: "outside" },
    ],
    _labels: [{ label_id: "temperature", name: "Temperature" }],
    _floors: [{ floor_id: "first", name: "First floor" }],
    _hass: { states: Object.fromEntries(entities.map((entity) => [entity.entity_id, {}])) },
    config: {},
    maxEntities: 30,
    _targets: normalizeTargets(),
    _hiddenTargets: normalizeTargets(),
    _y2Targets: normalizeTargets(),
    _hiddenY2Targets: normalizeTargets(),
    _secondaryAxisVisible: () => true,
    _entityMatchesSourceFilters: () => true,
  });
}

function browserState(t, url) {
  const saved = new Map();
  const replaced = [];
  const globals = {
    location: new URL(url),
    localStorage: { getItem: (key) => saved.get(key) || null, setItem: (key, value) => saved.set(key, value) },
    history: { replaceState: (_state, _title, value) => replaced.push(value) },
    window: { setTimeout() {} },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }
  return { saved, replaced };
}

test("a retained statistic survives handoff on Y2 and uses live history when the entity returns", async () => {
  const panel = context();
  const entity = "sensor.old_temperature";
  const statistic = { statistic_id: entity, name: "Old temperature", display_unit_of_measurement: "°C" };
  panel._entities.push({ entity_id: entity, name: "Room temperature", disabled_by: "integration" });
  panel._hass.callWS = async (message) => {
    assert.deepEqual(message, { type: "recorder/list_statistic_ids" });
    return [statistic, { statistic_id: "external:other" }];
  };
  await panel._loadRetainedStatistics();
  assert.deepEqual([...panel._retainedStatistics.keys()], [entity]);

  const saved = cardConfigToSnapshot({
    entities: [{ statistic_id: entity, y_axis: "secondary", enabled: false }],
  });
  panel._y2Targets = normalizeTargets(saved.y2_targets);
  panel._hiddenY2Targets = normalizeTargets(saved.hidden_y2_targets);
  panel._activeSnapshot = { attribute_selection: { [entity]: ["old_attribute"] } };
  Object.assign(panel, {
    _seriesDescriptor: GraphMethods.prototype._seriesDescriptor,
    _seriesKey: GraphMethods.prototype._seriesKey,
    _defaultEntityOptions: () => ({}),
    _effectiveCompare: () => null,
    _mergeCompareOptions: () => null,
    _withTimeRangeComparisonLayout: (compare) => compare,
    _y2ComparisonValue: () => null,
    _detailModeValue: () => "manual",
  });
  const ids = panel._resolvedEntityIds();
  const series = GraphMethods.prototype._seriesDescriptors.call(panel, ids, {});
  assert.deepEqual(series, [{ entity, attribute: null, key: entity }]);
  assert.equal(GraphMethods.prototype._isNumeric.call(panel, series[0]), true);
  assert.equal(GraphMethods.prototype._numericSeriesGroup.call(panel, series[0]).unit, "°C");
  const options = { [entity]: { data_source: "history", attribute: "old_attribute" } };
  const cardRow = GraphMethods.prototype._entityCardConfig.call(panel, entity, "timeline", {}, options);
  assert.deepEqual(cardRow, {
    statistic_id: entity,
    name: "Room temperature",
    y_axis: "secondary",
    enabled: false,
  });
  assert.equal(GraphMethods.prototype._manualDetailEntityOptions.call(panel, cardRow, "timeline"), cardRow);

  panel._hass.states[entity] = { state: "20", attributes: { state_class: "measurement" } };
  const restored = GraphMethods.prototype._entityCardConfig.call(panel, entity, "timeline", {}, {});
  assert.equal(restored.entity, entity);
  assert.equal(restored.statistic_id, undefined);
});

test("the native search adds a retained statistics filter without replacing its other filters", (t) => {
  const panel = context();
  panel._entities = [
    { entity_id: "sensor.disabled", disabled_by: "integration" },
    { entity_id: "sensor.enabled" },
  ];
  panel._hass.states = { "sensor.live": { state: "20" } };
  const ids = ["sensor.deleted", "sensor.disabled", "sensor.enabled", "sensor.live"];
  panel._retainedStatistics = new Map(ids.map((id) => [id, { statistic_id: id }]));
  panel._customLocalize = () => "Retained statistics";
  const nativeGetItems = t.mock.fn(() => [{ id: "device________abc" }]);
  const nativeSections = [{ id: "device", label: "Devices" }];
  const genericPicker = {
    sections: nativeSections,
    getItems: nativeGetItems,
    addEventListener: t.mock.fn(),
  };
  const targetPicker = { value: { entity_id: [] } };
  panel._syncRetainedStatisticFilter(genericPicker, targetPicker);
  panel._syncRetainedStatisticFilter(genericPicker, targetPicker);
  assert.equal(genericPicker.sections.length, 2);
  assert.equal(genericPicker.sections[0], nativeSections[0]);
  const { id: section, label } = genericPicker.sections[1];
  assert.equal(label, "Retained statistics");
  assert.deepEqual(genericPicker.getItems("", section).map(({ id }) => id), [
    "entity________sensor.deleted",
    "entity________sensor.disabled",
  ]);
  assert.deepEqual(genericPicker.getItems("disabled", section).map(({ id }) => id), [
    "entity________sensor.disabled",
  ]);
  assert.deepEqual(genericPicker.getItems("disabled", "device"), [{ id: "device________abc" }]);
  assert.deepEqual(nativeGetItems.mock.calls[0].arguments, ["disabled", "device"]);
  assert.deepEqual(genericPicker.getItems("sensor.disabled").map((item) => item.id || item), [
    "device________abc", label, "entity________sensor.disabled",
  ]);
  targetPicker.value = { entity_id: "sensor.disabled" };
  assert.deepEqual(genericPicker.getItems("disabled", section), []);

  genericPicker.sections = nativeSections;
  genericPicker.getItems = nativeGetItems;
  const [event, reopen] = genericPicker.addEventListener.mock.calls[0].arguments;
  assert.equal(event, "picker-opened");
  reopen();
  assert.equal(genericPicker.sections.length, 2);
  assert.equal(genericPicker.addEventListener.mock.callCount(), 1);
});

test("normalization retains scalar and repeated labels/floors and accepts old snapshots", () => {
  const panel = context();
  const targets = panel._normalizeTargets({ label_id: ["temperature", "temperature"], floor_id: "first" });
  assert.deepEqual(targets.label_id, ["temperature"]);
  assert.deepEqual(targets.floor_id, ["first"]);
  assert.equal(panel._targetCount(targets), 2);
  assert.deepEqual(panel._normalizeTargets({ entity_id: ["sensor.direct"] }), normalizeTargets({ entity_id: ["sensor.direct"] }));
});

test("labels expand from entities, devices and areas; floors respect entity area overrides", () => {
  const panel = context();
  panel._targets = normalizeTargets({ label_id: ["temperature"] });
  panel._y2Targets = normalizeTargets({ floor_id: ["first"] });
  assert.deepEqual(panel._resolvedEntityIds(), ["sensor.direct", "sensor.device", "sensor.area", "sensor.floor"]);
  assert.deepEqual([...panel._y2ResolvedEntityIds], ["sensor.floor"]);
  assert.equal(panel._entityResolvedByParentTarget(panel._targets, "sensor.area"), true);
  assert.equal(panel._entityResolvedByParentTarget(panel._y2Targets, "sensor.floor"), true);
  assert.equal(panel._entityResolvedByParentTarget(panel._y2Targets, "sensor.override"), false);
});

test("hiding a parent retains overlapping selections and independent entity exclusions", () => {
  const panel = context();
  panel._targets = normalizeTargets({ label_id: ["temperature"], floor_id: ["ground"] });
  panel._hiddenTargets = normalizeTargets({ label_id: ["temperature"], entity_id: ["sensor.area"] });
  panel._pruneHiddenTargets();
  assert.deepEqual(panel._hiddenTargets.label_id, ["temperature"]);
  assert.deepEqual(panel._hiddenTargets.entity_id, ["sensor.area"]);
  panel._resolvedEntityIds();
  assert.deepEqual([...panel._enabledResolvedEntityIds], []);
  panel._hiddenTargets.entity_id = [];
  panel._resolvedEntityIds();
  assert.deepEqual([...panel._enabledResolvedEntityIds], ["sensor.area"]);
  panel._hiddenTargets.floor_id = ["ground", "removed"];
  panel._pruneHiddenTargets();
  assert.deepEqual(panel._hiddenTargets.floor_id, ["ground"]);
});

test("label expansion applies source filters before the entity limit", () => {
  const panel = context();
  panel._targets = normalizeTargets({ label_id: ["temperature"] });
  panel.maxEntities = 1;
  panel._entityMatchesSourceFilters = (id) => id === "sensor.area";
  assert.deepEqual(panel._resolvedEntityIds(), ["sensor.area"]);
});

test("a labeled parent device includes its child devices without looping on bad parent links", () => {
  const panel = context();
  panel._devices.push({ id: "child", via_device_id: "tagged" }, { id: "loop", via_device_id: "loop" });
  panel._entities.push({ entity_id: "sensor.child", device_id: "child" }, { entity_id: "sensor.loop", device_id: "loop" });
  panel._hass.states["sensor.child"] = {};
  panel._hass.states["sensor.loop"] = {};
  panel._targets = normalizeTargets({ label_id: ["temperature"] });
  assert.deepEqual(panel._resolvedEntityIds(), ["sensor.direct", "sensor.device", "sensor.area", "sensor.child"]);
});

test("a secondary floor target can be hidden without removing its entities from the selection", () => {
  const panel = context();
  panel._y2Targets = normalizeTargets({ floor_id: ["first"] });
  panel._recordChange = panel._syncNativeTargetVisibility = panel._renderGraphs = () => {};
  panel._toggleTargetVisibility("secondary", "floor_id", "first");
  assert.deepEqual(panel._resolvedEntityIds(), ["sensor.floor"]);
  assert.equal(panel._enabledResolvedEntityIds.size, 0);
  panel._toggleTargetVisibility("secondary", "floor_id", "first");
  panel._resolvedEntityIds();
  assert.deepEqual([...panel._enabledResolvedEntityIds], ["sensor.floor"]);
});

test("label and floor targets survive incoming and outgoing URL handling on both axes", async (t) => {
  const { replaced } = browserState(t, "https://ha.test/advanced-history?label_id=temperature&floor_id=ground&y2_label_id=humidity&y2_floor_id=first&unrelated=keep#chart");
  const panel = context();
  panel._loadCurrentSnapshot = () => null;
  await panel._loadTargets();
  assert.deepEqual(panel._targets.label_id, ["temperature"]);
  assert.deepEqual(panel._targets.floor_id, ["ground"]);
  assert.deepEqual(panel._y2Targets.label_id, ["humidity"]);
  assert.deepEqual(panel._y2Targets.floor_id, ["first"]);
  for (const save of ["_saveTargets", "_replaceIncomingUrlWithTargets"]) {
    panel[save]();
    const url = new URL(replaced.at(-1), "https://ha.test");
    assert.equal(url.searchParams.get("label_id"), "temperature");
    assert.equal(url.searchParams.get("floor_id"), "ground");
    assert.equal(url.searchParams.get("y2_label_id"), "humidity");
    assert.equal(url.searchParams.get("y2_floor_id"), "first");
    assert.equal(url.searchParams.get("unrelated"), "keep");
    assert.equal(url.hash, "#chart");
  }
});

test("saved snapshots and encoded share links preserve label/floor visibility and names", async () => {
  const panel = context();
  const snapshot = {
    targets: { label_id: ["temperature"] },
    hidden_targets: { label_id: ["temperature"] },
    y2_targets: { floor_id: ["first"] },
    hidden_y2_targets: { floor_id: ["first"] },
    chart: {},
  };
  const restored = await panel._decodeSharedSnapshot(panel._encodeSharedSnapshot(snapshot));
  assert.deepEqual(restored.targets.label_id, ["temperature"]);
  assert.deepEqual(restored.hidden_targets.label_id, ["temperature"]);
  assert.deepEqual(restored.y2_targets.floor_id, ["first"]);
  assert.deepEqual(restored.hidden_y2_targets.floor_id, ["first"]);
  assert.equal(restored.name, "Temperature, First floor");
  assert.equal(panel._snapshotTargetCount(restored), 2);
});

test("copying a share link removes raw label and floor query parameters on both axes", async (t) => {
  browserState(t, "https://ha.test/advanced-history?label_id=temperature&floor_id=ground&y2_label_id=humidity&y2_floor_id=first&unrelated=keep");
  const panel = context();
  panel._targets = normalizeTargets({ label_id: ["temperature"] });
  panel._shareableSnapshot = () => ({ targets: panel._targets, chart: {} });
  let copied;
  panel._writeShareLink = async (value) => { copied = new URL(value); return true; };
  await panel._copyShareLink();
  for (const key of ["label_id", "floor_id", "y2_label_id", "y2_floor_id"]) {
    assert.equal(copied.searchParams.has(key), false);
  }
  assert.equal(copied.searchParams.get("unrelated"), "keep");
  const restored = await panel._sharedSnapshotFromUrl(copied.searchParams);
  assert.deepEqual(restored.targets.label_id, ["temperature"]);
});

test("selecting labels and floors on the other axis moves them without dropping either", () => {
  const panel = context();
  panel._targets = normalizeTargets({ label_id: ["temperature"], floor_id: ["first"] });
  const picker = { requestUpdate() {} };
  panel._nativeY2TargetPicker = picker;
  panel._shouldWarnAboutBroadTarget = () => false;
  for (const method of ["_saveTargets", "_recordChange", "_syncAxisTargetLayout", "_syncY2ComparisonToggle", "_syncY1ComparisonToggle", "_syncNativeTargetVisibility", "_syncTargetSidebars", "_renderGraphs"]) {
    panel[method] = () => {};
  }
  panel.shadowRoot = { getElementById: () => null, querySelector: () => null };
  panel._nativeTargetsChanged({ detail: { value: { label_id: ["temperature"], floor_id: ["first"] } } }, "secondary");
  assert.equal(panel._targetCount(panel._targets), 0);
  assert.deepEqual(panel._y2Targets.label_id, ["temperature"]);
  assert.deepEqual(panel._y2Targets.floor_id, ["first"]);
  assert.deepEqual(picker.value, panel._y2Targets);
  assert.deepEqual(panel._resolvedEntityIds(), ["sensor.direct", "sensor.device", "sensor.area", "sensor.floor"]);
});

test("split URLs restore without local state and reset without leaving a stale parameter", async (t) => {
  const { replaced } = browserState(t, "https://ha.test/advanced-history?entity_id=sensor.room&y2_entity_id=sensor.floor");
  const panel = context();
  panel._loadCurrentSnapshot = () => null;
  await panel._loadTargets();
  const splits = [["sensor.floor"], ["climate.room::temperature"]];
  panel._activeSnapshot = { splits };
  panel._saveTargets();
  const saved = new URL(replaced.at(-1), "https://ha.test");
  location.search = saved.search;
  const restored = context();
  restored._loadCurrentSnapshot = () => null;
  await restored._loadTargets();
  assert.deepEqual(restored._activeSnapshot.splits, splits);
  assert.deepEqual(restored._y2Targets.entity_id, ["sensor.floor"]);
  delete restored._activeSnapshot.splits;
  restored._saveTargets();
  assert.equal(new URL(replaced.at(-1), "https://ha.test").searchParams.has("splits"), false);
});

test("URL splits override a single graph and mark a restored bookmark as modified", async (t) => {
  const { replaced } = browserState(t, "https://ha.test/advanced-history?entity_id=sensor.room&entity_id=sensor.floor");
  const splits = [["sensor.floor"]];
  location.searchParams.set("splits", JSON.stringify(splits));
  const previous = {
    targets: normalizeTargets({ entity_id: ["sensor.room", "sensor.floor"] }),
    y2_targets: normalizeTargets(),
    source_bookmark_id: "saved",
    chart: { defaults_mode: "overrides", single_graph: true },
  };
  const load = async () => {
    const panel = context();
    panel._loadCurrentSnapshot = () => structuredClone(previous);
    panel._loadLibrary = () => [{ ...previous, id: "saved" }];
    await panel._loadTargets();
    return panel;
  };
  const panel = await load();
  assert.equal(panel._activeSnapshot.single_graph, undefined);
  assert.deepEqual(panel._activeSnapshot.splits, splits);
  assert.equal(panel._loadedBookmarkDirty, true);
  panel._panelTabsPersistenceSuppressed = true;
  delete panel._activeSnapshot.splits;
  panel._saveTargets();
  location.search = new URL(replaced.at(-1), location).search;
  assert.equal(location.searchParams.get("splits"), "[]");
  const reset = await load();
  assert.equal(reset._activeSnapshot.splits, undefined);
  assert.equal(reset._activeSnapshot.single_graph, undefined);
  location.searchParams.set("splits", "invalid");
  const unchanged = await load();
  assert.equal(unchanged._activeSnapshot.single_graph, true);
  assert.equal(unchanged._loadedBookmarkDirty, false);
});
