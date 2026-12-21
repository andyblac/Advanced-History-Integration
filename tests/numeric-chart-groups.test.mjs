import assert from "node:assert/strict";
import test from "node:test";

import { GraphMethods } from "../custom_components/advanced_history/frontend/graphs.js";

function context(singleGraph = false) {
  return {
    _activeSnapshot: { single_graph: singleGraph },
    _hass: {
      config: { unit_system: { temperature: "°C" } },
      states: {
        "sensor.room_temperature": {
          attributes: { device_class: "temperature", unit_of_measurement: "°C" },
        },
        "sensor.outside_temperature": {
          attributes: { device_class: "temperature", unit_of_measurement: "°C" },
        },
        "sensor.room_humidity": {
          attributes: { device_class: "humidity", unit_of_measurement: "%" },
        },
        "sensor.battery_voltage": {
          attributes: { device_class: "voltage", unit_of_measurement: "V" },
        },
        "sensor.gas_energy": {
          attributes: { device_class: "energy", unit_of_measurement: "kWh" },
        },
        "climate.room": { attributes: { temperature: 20, current_temperature: 19 } },
        "climate.boiler": { attributes: { is_calling_for_heat: true } },
      },
    },
    _seriesKey: GraphMethods.prototype._seriesKey,
    _seriesDescriptor: GraphMethods.prototype._seriesDescriptor,
    _numericSeriesGroup: GraphMethods.prototype._numericSeriesGroup,
    _cardOptions() { return {}; },
  };
}

test("numeric charts use Home Assistant's unit and device-class grouping", () => {
  const target = context();
  const groups = GraphMethods.prototype._numericSeriesGroups.call(target, [
    "sensor.room_temperature",
    "sensor.outside_temperature",
    "sensor.room_humidity",
    "sensor.battery_voltage",
    { entity: "climate.room", attribute: "current_temperature" },
    { entity: "climate.room", attribute: "temperature" },
  ]);

  assert.equal(groups.length, 3);
  assert.deepEqual(
    groups.map((group) => [group.unit, group.deviceClass, group.series.length]),
    [
      ["°C", "temperature", 4],
      ["%", "humidity", 1],
      ["V", "voltage", 1],
    ],
  );
});

test("temperature charts group together when metadata differs only in whitespace", () => {
  const target = context();
  const setpoint = "sensor.temperature_setpoint";
  target._hass.states[setpoint] = {
    attributes: { device_class: "temperature ", unit_of_measurement: "°C\u00a0" },
  };
  const series = ["sensor.room_temperature", "sensor.outside_temperature", setpoint];
  const groups = GraphMethods.prototype._numericSeriesGroups.call(target, series);

  assert.equal(groups.length, 1);
  assert.equal(groups[0].unit, "°C");
  assert.equal(groups[0].deviceClass, "temperature");
  assert.deepEqual(groups[0].series, series);
});

test("an unclassified temperature setpoint joins the chart with the same unit", () => {
  const target = context();
  const inlet = "sensor.room_temperature";
  const setpoint = "number.temperature_setpoint";
  const delta = "sensor.temperature_delta";
  const fahrenheit = "sensor.fahrenheit_temperature";
  Object.assign(target._hass.states, {
    [setpoint]: { attributes: { unit_of_measurement: "°C" } },
    [delta]: { attributes: { device_class: "temperature_delta", unit_of_measurement: "°C" } },
    [fahrenheit]: { attributes: { unit_of_measurement: "°F" } },
  });
  const series = [setpoint, inlet, delta, fahrenheit];
  const groups = GraphMethods.prototype._numericSeriesGroups.call(target, series);

  assert.deepEqual(groups.map(({ unit, deviceClass, series }) => ({ unit, deviceClass, series })), [
    { unit: "°C", deviceClass: "temperature", series: [setpoint, inlet] },
    { unit: "°C", deviceClass: "temperature_delta", series: [delta] },
    { unit: "°F", deviceClass: "temperature", series: [fahrenheit] },
  ]);
});

test("retained temperature uses the live temperature chart when the display unit matches", () => {
  const target = context();
  const live = "sensor.room_temperature";
  const retained = "sensor.deleted_temperature";
  const delta = "sensor.deleted_temperature_delta";
  target._hass.states[live].attributes.unit_of_measurement = "°F";
  const metadata = new Map([
    [retained, {
      unit_class: "temperature",
      statistics_unit_of_measurement: "°C",
      display_unit_of_measurement: "°F",
    }],
    [delta, { unit_class: "temperature_delta", display_unit_of_measurement: "°F" }],
  ]);
  target._retainedStatistic = (id) => metadata.get(id);
  const groups = GraphMethods.prototype._numericSeriesGroups.call(target, [live, retained, delta]);

  assert.deepEqual(groups.map(({ unit, deviceClass, series }) => ({ unit, deviceClass, series })), [
    { unit: "°F", deviceClass: "temperature", series: [live, retained] },
    { unit: "°F", deviceClass: "temperature_delta", series: [delta] },
  ]);
});

test("the explicit single-graph option keeps numeric series together", () => {
  const target = context(true);
  const series = ["sensor.room_temperature", "sensor.room_humidity"];
  const groups = GraphMethods.prototype._numericSeriesGroups.call(target, series);

  assert.equal(groups.length, 1);
  assert.equal(groups[0].key, "single");
  assert.deepEqual(groups[0].series, series);
});

test("secondary-axis series remain overlaid on the primary chart", () => {
  const target = context();
  target._y2ResolvedEntityIds = new Set(["sensor.outside_temperature"]);
  const series = ["sensor.gas_energy", "sensor.outside_temperature"];
  const groups = GraphMethods.prototype._numericSeriesGroups.call(target, series);

  assert.equal(groups.length, 1);
  assert.equal(groups[0].unit, "kWh");
  assert.deepEqual(groups[0].series, series);
});

test("a chart containing only secondary-axis series stays together", () => {
  const target = context();
  target._y2ResolvedEntityIds = new Set([
    "sensor.outside_temperature",
    "sensor.battery_voltage",
  ]);
  const series = ["sensor.outside_temperature", "sensor.battery_voltage"];
  const groups = GraphMethods.prototype._numericSeriesGroups.call(target, series);

  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].series, series);
});

test("state strips are available only for a mixed timeline chart", () => {
  const target = context();
  target._isNumeric = GraphMethods.prototype._isNumeric;
  const mixed = ["sensor.room_temperature", "climate.room"];

  assert.equal(
    GraphMethods.prototype._stateStripsAvailable.call(target, mixed),
    true,
  );
  assert.equal(
    GraphMethods.prototype._stateStripsAvailable.call(target, ["sensor.room_temperature"]),
    false,
  );

  target._cardOptions = () => ({ chart_mode: "bar" });
  assert.equal(
    GraphMethods.prototype._stateStripsAvailable.call(target, mixed),
    false,
  );
});

test("boolean attributes render as categorical history", () => {
  const target = context();
  target._attributeValue = GraphMethods.prototype._attributeValue;

  assert.equal(
    GraphMethods.prototype._isNumeric.call(target, {
      entity: "climate.boiler",
      attribute: "is_calling_for_heat",
    }),
    false,
  );
});

test("state strips remain opt-in even when mixed series are available", () => {
  const target = context();
  target._isNumeric = GraphMethods.prototype._isNumeric;
  target._stateStripsAvailable = GraphMethods.prototype._stateStripsAvailable;
  const mixed = ["sensor.room_temperature", "climate.room"];

  assert.equal(GraphMethods.prototype._stateStripsEnabled.call(target, mixed), false);
  target._activeSnapshot.state_strips = true;
  assert.equal(GraphMethods.prototype._stateStripsEnabled.call(target, mixed), true);
});

test("embedded state strips retain the mixed-chart automatic heading", () => {
  assert.equal(
    GraphMethods.prototype._hasMultipleChartGroups.call(
      {},
      [{ series: ["sensor.room_temperature"] }],
      ["climate.room"],
    ),
    true,
  );
});

function renderGroups(enabled, { singleGraph = false, strips = false, secondary = [] } = {}) {
  const target = Object.assign(Object.create(GraphMethods.prototype), context(singleGraph));
  const ids = ["sensor.room_temperature", "sensor.room_humidity", "climate.room"];
  const host = { replaceChildren() {} };
  const charts = [];
  Object.assign(target, {
    shadowRoot: { getElementById: () => host, querySelector: () => null },
    _cards: [],
    _graphCards: [],
    _enabledResolvedEntityIds: new Set(enabled),
    _y2ResolvedEntityIds: new Set(secondary),
    _disconnectDynamicGraphLayout() {},
    _largeRangeDetailProfile: () => null,
    _resolvedEntityIds: () => ids,
    _seriesDescriptors: () => ids,
    _syncStateStripsButton() {},
    _renderLargeRangeDetailBanner() {},
    _configureDynamicGraphLayout() {},
    _customLocalize: (key) => key,
    _localize: (_key, fallback) => fallback,
    _createGraph: (_host, series, _title, mode) => charts.push({ series, mode }),
  });
  target._activeSnapshot.state_strips = strips;
  target._renderGraphs();
  return charts;
}

test("disabled chart types disappear and reappear when their entities are enabled", () => {
  assert.deepEqual(renderGroups(["sensor.room_temperature"]), [
    { series: ["sensor.room_temperature"], mode: "timeline" },
  ]);
  assert.equal(renderGroups(["sensor.room_temperature", "sensor.room_humidity", "climate.room"]).length, 3);
  assert.deepEqual(renderGroups([]), []);
  assert.deepEqual(renderGroups([], { singleGraph: true }), []);
});

test("state strips become a standalone chart when all numeric groups are disabled", () => {
  assert.deepEqual(renderGroups(["climate.room"], { strips: true }), [
    { series: ["climate.room"], mode: "state_timeline" },
  ]);
  assert.deepEqual(renderGroups(["sensor.room_temperature"], { strips: true }), [
    { series: ["sensor.room_temperature"], mode: "timeline" },
  ]);
});

test("an enabled secondary axis keeps its shared chart visible", () => {
  assert.deepEqual(renderGroups(["sensor.room_humidity"], {
    secondary: ["sensor.room_humidity"],
  }), [{
    series: ["sensor.room_temperature", "sensor.room_humidity"],
    mode: "timeline",
  }]);
});

test("splits partition automatic charts without mixing units or moving Y2", () => {
  const target = context();
  const room = "sensor.room_temperature";
  const outside = "sensor.outside_temperature";
  const humidity = "sensor.room_humidity";
  const voltage = "sensor.battery_voltage";
  target._y2ResolvedEntityIds = new Set([voltage]);
  target._activeSnapshot.splits = [[outside, humidity], ["climate.room::temperature"]];
  const attribute = { entity: "climate.room", attribute: "temperature" };
  const series = [outside, room, humidity, voltage, attribute];
  const charts = () => GraphMethods.prototype._numericSeriesGroups.call(target, series)
    .map((group) => group.series);
  assert.deepEqual(charts(), [[room, voltage], [outside], [attribute], [humidity]]);
  delete target._activeSnapshot.splits;
  assert.deepEqual(charts(), [[outside, room, attribute, voltage], [humidity]]);
});

test("split state follows the current chart and resets without losing its settings", () => {
  const target = context();
  let renders = 0;
  target._saveTargets = () => {};
  Object.assign(target, {
    _clone: structuredClone,
    _recordChange() {},
    _renderGraphs() { renders++; },
  });
  const original = target._activeSnapshot;
  GraphMethods.prototype._setChartSplits.call(target, [["sensor.room_temperature"]]);
  assert.deepEqual(target._activeSnapshot.splits, [["sensor.room_temperature"]]);
  assert.equal(original.splits, undefined);
  GraphMethods.prototype._setChartSplits.call(target, []);
  assert.deepEqual(target._activeSnapshot, original);
  assert.equal(renders, 2);
});

test("splitting either side of an overlay keeps Y2 independent with the correct heading", () => {
  const target = context();
  const series = ["sensor.room_temperature", "sensor.room_humidity"];
  target._y2ResolvedEntityIds = new Set([series[1]]);
  for (const key of series) {
    target._activeSnapshot.splits = [[key]];
    const charts = GraphMethods.prototype._numericSeriesGroups.call(target, series);
    assert.deepEqual(charts[1].series, [key]);
    assert.deepEqual(charts.find((group) => group.unit === "%").series, [series[1]]);
    assert.deepEqual(charts.find((group) => group.unit === "°C").series, [series[0]]);
  }
});
