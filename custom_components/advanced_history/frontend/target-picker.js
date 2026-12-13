import { TARGET_KEYS, PARENT_TARGET_KEYS, normalizeTargets, parentTargetMatcher } from "./target-utils.js";
import { TARGET_SIDEBAR_STATE_STORAGE_KEY } from "./constants.js";
import { withBooleanStateColors } from "./state-colors.js";

const TARGET_SOURCE_FILTERS = [
  ["types", "ha-filter-entity-types"],
  ["integrations", "ha-filter-integrations"],
];
const RETAINED_STATISTICS_SECTION = "advanced-history-retained-statistics";
const retainedStatisticsPickerItems = new WeakMap();

const TARGET_SOURCES_ICON_PATH = "M8 13C6.14 13 4.59 14.28 4.14 16H2V18H4.14C4.59 19.72 6.14 21 8 21S11.41 19.72 11.86 18H22V16H11.86C11.41 14.28 9.86 13 8 13M8 19C6.9 19 6 18.1 6 17C6 15.9 6.9 15 8 15S10 15.9 10 17C10 18.1 9.1 19 8 19M19.86 6C19.41 4.28 17.86 3 16 3S12.59 4.28 12.14 6H2V8H12.14C12.59 9.72 14.14 11 16 11S19.41 9.72 19.86 8H22V6H19.86M16 9C14.9 9 14 8.1 14 7C14 5.9 14.9 5 16 5S18 5.9 18 7C18 8.1 17.1 9 16 9Z";

export class TargetPickerMethods {
  _homeAssistantVersionAtLeast(year, month) {
    const match = String(this._hass?.config?.version || "").match(/^(\d{4})\.(\d+)/);
    if (!match) return false;
    const installed = [Number(match[1]), Number(match[2])];
    return installed[0] > year || (installed[0] === year && installed[1] >= month);
  }

  _useTargetSidebar() {
    return !this.config.use_legacy_target_picker
      && this._homeAssistantVersionAtLeast(2026, 9);
  }

  _targetSidebarShown(axis = "primary") {
    const state = axis === "secondary"
      ? this._targetSecondarySourcesShown
      : this._targetPrimarySourcesShown;
    return typeof state === "boolean"
      ? state
      : !this._narrow;
  }

  _restoreTargetSidebarState() {
    try {
      const saved = JSON.parse(
        localStorage.getItem(TARGET_SIDEBAR_STATE_STORAGE_KEY) || "null"
      );
      if (typeof saved?.primary === "boolean") {
        this._targetPrimarySourcesShown = saved.primary;
      }
      if (typeof saved?.secondary === "boolean") {
        this._targetSecondarySourcesShown = saved.secondary;
      }
    } catch (_) { /* Keep the responsive defaults when storage is unavailable or invalid. */ }
  }

  _saveTargetSidebarState() {
    try {
      localStorage.setItem(TARGET_SIDEBAR_STATE_STORAGE_KEY, JSON.stringify({
        primary: this._targetSidebarShown("primary"),
        secondary: this._targetSidebarShown("secondary"),
      }));
    } catch (_) { /* Sidebar interaction must still work when storage is unavailable. */ }
  }

  _captureTargetSidebarPanelState() {
    return {
      primary: this._targetSidebarShown("primary"),
      secondary: this._targetSidebarShown("secondary"),
    };
  }

  _restoreTargetSidebarPanelState(state) {
    if (
      typeof state?.primary === "boolean"
      && typeof state?.secondary === "boolean"
    ) {
      this._targetPrimarySourcesShown = state.primary;
      this._targetSecondarySourcesShown = state.secondary;
      return;
    }
    this._targetPrimarySourcesShown = undefined;
    this._targetSecondarySourcesShown = undefined;
    this._restoreTargetSidebarState();
  }

  _setTargetSidebarShown(axis, shown) {
    if (axis === "secondary") this._targetSecondarySourcesShown = Boolean(shown);
    else this._targetPrimarySourcesShown = Boolean(shown);
    this._saveTargetSidebarState();
    this._persistPanelTabs?.();
  }

  _collapseTargetSidebars() {
    if (!this._useTargetSidebar()) return;
    this._setTargetSidebarShown("primary", false);
    this._setTargetSidebarShown("secondary", false);
    this._syncTargetSidebars();
  }

  _targetSourceFilters(axis = "primary") {
    return axis === "secondary"
      ? this._targetSecondarySourceFilters || {}
      : this._targetPrimarySourceFilters || {};
  }

  _normalizeTargetSourceFilters(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(
      TARGET_SOURCE_FILTERS.flatMap(([key]) => {
        const items = value[key];
        if (!Array.isArray(items)) return [];
        const normalized = [...new Set(
          items.filter((item) => typeof item === "string" && item.length <= 255)
        )];
        return normalized.length ? [[key, normalized]] : [];
      })
    );
  }

  _restoreTargetSourceFilters(snapshot) {
    this._targetPrimarySourceFilters = this._normalizeTargetSourceFilters(
      snapshot?.target_filters
    );
    this._targetSecondarySourceFilters = this._normalizeTargetSourceFilters(
      snapshot?.y2_target_filters
    );
  }

  _targetSourceFilterCount(axis = "primary") {
    return Object.values(this._targetSourceFilters(axis))
      .filter((value) => Array.isArray(value) && value.length).length;
  }

  _setTargetSourceFilters(value, axis = "primary") {
    const filters = this._normalizeTargetSourceFilters(value);
    if (axis === "secondary") this._targetSecondarySourceFilters = filters;
    else this._targetPrimarySourceFilters = filters;
    const picker = axis === "secondary"
      ? this._nativeY2TargetPicker
      : this._nativeTargetPicker;
    if (picker?.localName === "ha-sources-picker") {
      picker.filters = structuredClone(filters);
      picker.requestUpdate?.();
    }
    this._syncTargetSidebars();
    this._notice = "";
    this.shadowRoot?.querySelector(".notice")?.remove();
    this._recordChange(null, true);
    this._renderGraphs();
  }

  _syncTargetSourceFilterControls(axis = "primary") {
    if (!this._useTargetSidebar()) return;
    const host = this.shadowRoot?.getElementById(
      axis === "secondary" ? "y2-target-picker-host" : "target-picker-host",
    );
    if (!host?.querySelector("ha-sources-picker")) return;
    // History loads these controls. Older versions can omit either one.
    const availableFilters = TARGET_SOURCE_FILTERS.filter(([, tag]) => customElements.get(tag));
    if (!availableFilters.length) return;
    let filtersHost = host.querySelector(".target-source-filters");
    if (!filtersHost) {
      filtersHost = document.createElement("div");
      filtersHost.className = "target-source-filters";
      host.append(filtersHost);
    }
    const filters = this._targetSourceFilters(axis);
    const expanded = this._targetExpandedSourceFilters?.[axis];
    for (const [key, tag] of availableFilters) {
      let control = filtersHost.querySelector(tag);
      if (!control) {
        control = document.createElement(tag);
        control.addEventListener("data-table-filter-changed", (event) => {
          event.stopPropagation();
          this._setTargetSourceFilters({
            ...this._targetSourceFilters(axis), [key]: event.detail?.value,
          }, axis);
        });
        control.addEventListener("expanded-changed", (event) => {
          event.stopPropagation();
          this._targetExpandedSourceFilters ||= {};
          if (event.detail?.expanded) this._targetExpandedSourceFilters[axis] = key;
          else if (this._targetExpandedSourceFilters[axis] === key) {
            delete this._targetExpandedSourceFilters[axis];
          }
          this._syncTargetSourceFilterControls(axis);
        });
        filtersHost.append(control);
      }
      control.hass = this._hass;
      control.narrow = this._narrow;
      control.value = filters[key];
      control.expanded = expanded === key;
    }
    filtersHost.classList.toggle("expanded", Boolean(expanded));
  }

  _entityMatchesSourceFilters(entityId, axis = "primary") {
    const filters = this._targetSourceFilters(axis);
    const types = Array.isArray(filters.types) ? filters.types : [];
    if (types.length) {
      const separator = entityId.indexOf(".");
      const domain = separator === -1 ? entityId : entityId.slice(0, separator);
      const state = this._hass?.states?.[entityId];
      const deviceClass = state?.attributes?.device_class || "none";
      if (!types.includes(domain) && (!state || !types.includes(`${domain}/${deviceClass}`))) {
        return false;
      }
    }

    const integrations = Array.isArray(filters.integrations)
      ? filters.integrations
      : [];
    if (integrations.length) {
      const registry = this._hass?.entities?.[entityId]
        || this._entities.find((entity) => entity.entity_id === entityId);
      if (!registry?.platform || !integrations.includes(registry.platform)) {
        return false;
      }
    }
    return true;
  }

  async _requestClearTargetSources(axis = "primary") {
    const targets = axis === "secondary" ? this._y2Targets : this._targets;
    if (!this._targetCount(targets) && !this._targetSourceFilterCount(axis)) return true;
    if (typeof window.loadCardHelpers !== "function") return false;
    const helpers = await window.loadCardHelpers();
    if (typeof helpers.showConfirmationDialog !== "function") return false;
    const title = this._customLocalize("clear_axis_targets_title");
    let closed = false;
    const dialogPromise = helpers.showConfirmationDialog(this, {
      title,
      text: this._customLocalize("clear_axis_targets_message"),
      dismissText: this._localize("ui.common.cancel", "Cancel"),
      confirmText: this._localize("ui.common.clear", "Clear"),
      destructive: true,
    });
    const stopCloseButtonSearch = this._addNativeConfirmationCloseButton(
      title,
      () => { closed = true; },
    );
    const confirmed = await dialogPromise;
    stopCloseButtonSearch();
    if (closed || !confirmed) return false;
    this._clearTargetSources(axis);
    return true;
  }

  _clearTargetSources(axis = "primary") {
    const secondary = axis === "secondary";
    if (secondary) {
      this._y2Targets = normalizeTargets();
      this._hiddenY2Targets = normalizeTargets();
      this._targetSecondarySourceFilters = {};
      this._excludeY2Comparison = false;
    } else {
      this._targets = normalizeTargets();
      this._hiddenTargets = normalizeTargets();
      this._targetPrimarySourceFilters = {};
    }
    const picker = axis === "secondary"
      ? this._nativeY2TargetPicker
      : this._nativeTargetPicker;
    if (picker?.localName === "ha-sources-picker") {
      picker.filters = {};
      picker.value = normalizeTargets();
      picker.requestUpdate?.();
    }
    if (!this._targetCount()) this._resetPeriodSelection();
    this._saveTargets();
    this._incomingTargetOverride = true;
    this._recordChange(null, true);
    this._clearUndoRedoHistory();
    this._notice = "";
    const removeAll = this.shadowRoot.getElementById("remove-all");
    if (removeAll) removeAll.hidden = !this._targetCount();
    this._syncAxisTargetLayout();
    this._syncY2ComparisonToggle();
    this._syncY1ComparisonToggle();
    this._syncNativeTargetVisibility(axis);
    this._syncTargetSidebars();
    this.shadowRoot.querySelector(".notice")?.remove();
    this._renderGraphs();
  }

  _syncTargetSidebars() {
    if (!this._useTargetSidebar()) return;
    const hasTargets = Boolean(
      this._targetCount(this._targets) || this._targetCount(this._y2Targets)
    );
    const resolvedEntityIds = hasTargets ? this._resolvedEntityIds() : [];
    const y2EntityIds = this._y2ResolvedEntityIds || new Set();
    const entityCounts = {
      primary: resolvedEntityIds.filter((id) => !y2EntityIds.has(id)).length,
      secondary: resolvedEntityIds.filter((id) => y2EntityIds.has(id)).length,
    };
    for (const axis of ["primary", "secondary"]) {
      this._syncTargetSourceFilterControls?.(axis);
      const secondary = axis === "secondary";
      const pane = this.shadowRoot?.getElementById(`target-sources-pane-${axis}`);
      const chip = this.shadowRoot?.getElementById(`target-sources-chip-${axis}`);
      const targetCount = this._targetCount(secondary ? this._y2Targets : this._targets);
      const filterCount = this._targetSourceFilterCount(axis);
      const count = targetCount + filterCount;
      const entityCount = entityCounts[axis];
      const shown = this._targetSidebarShown(axis);
      const axisLabel = this._customLocalize(secondary ? "secondary_axis" : "primary_axis");
      // Match Home Assistant's native History chip: the selected source total
      // is part of the label, while the blue badge is reserved for filters.
      const label = count ? `${axisLabel}: ${entityCount}` : axisLabel;
      const themeMode = this._hass?.themes?.darkMode ? "dark" : "light";
      if (pane) {
        // A narrow ha-filter-pane always renders an open adaptive dialog.
        // Keep closed mobile panes in their desktop render mode while hidden
        // so they do not leave an invisible dialog backdrop intercepting taps.
        pane.narrow = this._narrow && shown;
        pane.label = label;
        pane.path = TARGET_SOURCES_ICON_PATH;
        pane.count = count;
        pane.resultCount = targetCount ? entityCount : undefined;
        pane.dataset.advancedHistoryThemeMode = themeMode;
        if (targetCount > 0) pane.dataset.advancedHistoryHasTargets = "";
        else delete pane.dataset.advancedHistoryHasTargets;
        void this._syncTargetSidebarChipWeight(pane, targetCount > 0);
        void this._syncTargetSidebarHeader(pane, secondary);
        pane.hidden = !shown;
        if (!pane.dataset.advancedHistoryBound) {
          pane.dataset.advancedHistoryBound = "true";
          pane.addEventListener("close-filter-pane", () => {
            this._setTargetSidebarShown(axis, false);
            this._syncTargetSidebars();
          });
          pane.addEventListener(
            "clear-filter",
            () => this._requestClearTargetSources(axis),
          );
        }
      }
      if (chip) {
        chip.label = label;
        chip.path = TARGET_SOURCES_ICON_PATH;
        chip.count = filterCount;
        chip.active = count > 0;
        chip.dataset.advancedHistoryThemeMode = themeMode;
        if (targetCount > 0) chip.dataset.advancedHistoryHasTargets = "";
        else delete chip.dataset.advancedHistoryHasTargets;
        void this._syncTargetSidebarChipWeight(chip, targetCount > 0);
        chip.hidden = shown && !this._narrow;
        if (!chip.dataset.advancedHistoryBound) {
          chip.dataset.advancedHistoryBound = "true";
          chip.addEventListener("click", () => {
            const shown = this._targetSidebarShown(axis);
            this._setTargetSidebarShown(axis, this._narrow ? !shown : true);
            this._syncTargetSidebars();
          });
        }
      }
    }
    const toolbar = this.shadowRoot?.querySelector(".target-sidebar-toolbar");
    if (toolbar) {
      toolbar.hidden = !this._narrow
        && this._targetSidebarShown("primary")
        && (!this._secondaryAxisEditable() || this._targetSidebarShown("secondary"));
    }
  }

  async _syncTargetSidebarChipWeight(host, bold) {
    await host?.updateComplete;
    const chip = host?.localName === "ha-filter-pane"
      ? host.shadowRoot?.querySelector("ha-filter-pane-chip")
      : host;
    await chip?.updateComplete;
    const assistChip = chip?.shadowRoot?.querySelector("ha-assist-chip");
    if (!assistChip) return;
    if (bold) {
      // ha-filter-pane may reset its nested chip after the pane transition.
      // A populated axis must remain natively active in either layout state.
      assistChip.active = true;
      assistChip.style.setProperty(
        "--md-assist-chip-label-text-weight",
        "var(--ha-font-weight-bold,700)",
      );
      assistChip.style.setProperty(
        "--ha-chip-label-weight",
        "var(--ha-font-weight-bold,700)",
      );
      assistChip.requestUpdate?.();
    } else {
      assistChip.style.removeProperty("--md-assist-chip-label-text-weight");
      assistChip.style.removeProperty("--ha-chip-label-weight");
    }
  }

  async _syncTargetSidebarHeader(pane, mirrored) {
    await pane?.updateComplete;
    if (!pane?.shadowRoot) return;
    let style = pane.shadowRoot.querySelector(
      "style[data-advanced-history-header-layout]"
    );
    if (!style) {
      style = document.createElement("style");
      style.dataset.advancedHistoryHeaderLayout = "";
      pane.shadowRoot.append(style);
    }
    style.textContent = mirrored ? ".header{flex-direction:row-reverse}" : "";
  }

  _secondaryAxisEditable() {
    // The native 2026.9 filter pane presents each axis in its own mobile
    // sheet, so Y2 no longer needs to be suppressed on narrow layouts. Keep
    // the established single-axis behavior for the legacy inline picker.
    if (this._narrow) return this._useTargetSidebar();
    return typeof globalThis.matchMedia !== "function"
      || globalThis.matchMedia("(min-width: 769px)").matches;
  }

  _secondaryAxisVisible() {
    return this._secondaryAxisEditable()
      || Boolean(this._loadedBookmarkId || this._loadedExternalBookmark);
  }

  async _loadNativeHistoryPicker(requireHistoryPanel = false) {
    if (
      customElements.get("ha-target-picker")
      && (!requireHistoryPanel || (
        customElements.get("ha-panel-history")
        && customElements.get("ha-filter-pane")
        && customElements.get("ha-filter-pane-chip")
        && customElements.get("ha-sources-picker")
      ))
    ) return;

    let node = this;
    let resolver = null;
    while (node) {
      if (node.localName === "partial-panel-resolver") {
        resolver = node;
        break;
      }
      const root = node.getRootNode?.();
      if (root instanceof ShadowRoot) {
        node = root.host;
      } else {
        node = node.parentElement;
      }
    }

    const resolverCandidates = resolver ? [resolver] : [];
    if (customElements.get("partial-panel-resolver")) {
      const standaloneResolver = document.createElement("partial-panel-resolver");
      standaloneResolver.hass = this._hass;
      resolverCandidates.push(standaloneResolver);
    }

    let historyRoute = null;
    for (const candidate of resolverCandidates) {
      const optionCandidates = [];
      for (const key of ["routerOptions", "_routerOptions"]) {
        try {
          if (candidate[key]?.routes) optionCandidates.push(candidate[key]);
        } catch (_) { /* A frontend version may expose this through a guarded getter. */ }
      }
      for (const key of Object.getOwnPropertyNames(candidate)) {
        try {
          const value = candidate[key];
          if (value?.routes && !optionCandidates.includes(value)) optionCandidates.push(value);
        } catch (_) { /* Ignore unrelated private frontend state. */ }
      }

      const panels = { ...(this._hass?.panels || {}) };
      if (!Object.values(panels).some((panel) => panel?.component_name === "history")) {
        panels.__advanced_history_native_loader = {
          component_name: "history",
          url_path: "__advanced_history_native_loader",
        };
      }
      for (const method of ["_getRoutes", "getRoutes"]) {
        try {
          if (typeof candidate[method] === "function") {
            const options = candidate[method](panels);
            if (options?.routes) optionCandidates.push(options);
          }
        } catch (_) { /* Try the next resolver API shape. */ }
      }

      for (const options of optionCandidates) {
        historyRoute = Object.values(options.routes).find(
          (route) => typeof route === "object" && route?.tag === "ha-panel-history" && typeof route.load === "function"
        );
        if (historyRoute) break;
      }
      if (historyRoute) break;
    }

    if (!historyRoute?.load) {
      throw new Error("Home Assistant's History panel loader is unavailable");
    }

    await historyRoute.load();
    await customElements.whenDefined("ha-target-picker");
    if (requireHistoryPanel) {
      await customElements.whenDefined("ha-panel-history");
      await customElements.whenDefined("ha-filter-pane");
      await customElements.whenDefined("ha-filter-pane-chip");
      await customElements.whenDefined("ha-sources-picker");
    }
  }

  async _loadRetainedStatistics() {
    try {
      const rows = await this._hass.callWS({ type: "recorder/list_statistic_ids" });
      this._retainedStatistics = new Map(rows
        .filter(({ statistic_id: id }) => /^[a-z0-9_]+\.[a-z0-9_]+$/.test(id))
        .map((row) => [row.statistic_id, row]));
    } catch (error) {
      console.debug("Advanced History: retained statistics lookup failed", error);
    }
  }

  _retainedStatistic(entityId) {
    return this._hass.states[entityId] ? undefined : this._retainedStatistics?.get(entityId);
  }

  _retainedStatisticChoices() {
    if (!this._retainedStatistics?.size) return [];
    const enabledRegistryIds = new Set(
      this._entities.filter((entity) => !entity.disabled_by).map((entity) => entity.entity_id)
    );
    return [...this._retainedStatistics.keys()]
      .filter((id) => !enabledRegistryIds.has(id) && this._retainedStatistic(id))
      .sort((left, right) => left.localeCompare(right));
  }

  _syncRetainedStatisticFilter(genericPicker, targetPicker) {
    if (!Array.isArray(genericPicker.sections) || typeof genericPicker.getItems !== "function") return;
    const previous = retainedStatisticsPickerItems.get(genericPicker);
    const hasSection = genericPicker.sections.some((section) => section?.id === RETAINED_STATISTICS_SECTION);
    if (hasSection && previous === genericPicker.getItems) return;
    if (!this._retainedStatisticChoices().length) return;
    const label = this._customLocalize("retained_statistics");
    if (!hasSection) {
      genericPicker.sections = [
        ...genericPicker.sections,
        { id: RETAINED_STATISTICS_SECTION, label },
      ];
    }

    if (previous === genericPicker.getItems) return;
    if (!previous) {
      // The target picker may restore its own properties on a later render.
      genericPicker.addEventListener("picker-opened", () => {
        this._syncRetainedStatisticFilter(genericPicker, targetPicker);
      });
    }
    const nativeGetItems = genericPicker.getItems.bind(genericPicker);
    const getItems = (search, section) => {
      const retainedOnly = section === RETAINED_STATISTICS_SECTION;
      const query = (search || "").trim().toLocaleLowerCase();
      if (!retainedOnly && (section || !query)) return nativeGetItems(search, section);
      const selected = normalizeTargets(targetPicker.value).entity_id;
      const matches = this._retainedStatisticChoices().flatMap((id) => {
        if (selected.includes(id)) return [];
        const name = this._entityName(id);
        if (!`${name} ${id}`.toLocaleLowerCase().includes(query)) return [];
        return [{
          // Use the same value format as native entity results so the
          // target picker handles both adding and replacing selections.
          id: `entity________${id}`,
          primary: name,
          secondary: name === id ? undefined : id,
          icon: "mdi:chart-line",
        }];
      });
      if (retainedOnly) return matches;
      const nativeItems = nativeGetItems(search, section);
      return matches.length ? [...(nativeItems || []), label, ...matches] : nativeItems;
    };
    retainedStatisticsPickerItems.set(genericPicker, getItems);
    genericPicker.getItems = getItems;
    void genericPicker.updateComplete?.then(() => {
      if (genericPicker.getItems === getItems) genericPicker.refreshItems?.();
    });
  }

  async _renderNativeTargetPicker(axis = "primary") {
    const secondary = axis === "secondary";
    const host = this.shadowRoot.getElementById(
      secondary ? "y2-target-picker-host" : "target-picker-host"
    );
    if (!host) return;
    try {
      await this._loadNativeHistoryPicker(this._useTargetSidebar());
      if (!host.isConnected) return;
      this._syncTargetSidebars();
      const useSourcesPicker = this._useTargetSidebar();
      const picker = document.createElement(
        useSourcesPicker ? "ha-sources-picker" : "ha-target-picker"
      );
      picker.hass = this._targetPickerHass();
      picker.value = structuredClone(secondary ? this._y2Targets : this._targets);
      if (useSourcesPicker) {
        picker.filters = structuredClone(this._targetSourceFilters(axis));
        picker.entitySources = Object.fromEntries(
          this._entities
            .filter((entity) => entity.entity_id && entity.platform)
            .map((entity) => [entity.entity_id, { domain: entity.platform }]),
        );
      } else {
        picker.narrow = this._narrow;
        picker.setAttribute("add-on-top", "");
        picker.setAttribute("compact", "");
      }
      picker.addEventListener("value-changed", (event) => this._nativeTargetsChanged(event, axis));
      picker.addEventListener("click", (event) => this._nativeTargetChipClicked(event, axis));
      picker.addEventListener("dblclick", (event) => this._nativeTargetChipDoubleClicked(event, axis));
      host.replaceChildren(picker);
      if (secondary) this._nativeY2TargetPicker = picker;
      else this._nativeTargetPicker = picker;
      this._syncTargetSourceFilterControls(axis);
      await picker.updateComplete;
      this._syncNativeTargetVisibility(axis);
    } catch (error) {
      console.error("Advanced History: native target picker could not be loaded", error);
      if (host.isConnected) {
        const message = this._customLocalize("native_picker_error", { error: error.message || error });
        host.innerHTML = `<div class="native-picker-status">${this._escape(message)}</div>`;
      }
    }
  }

  _nativeTargetsChanged(event, axis = "primary") {
    const secondary = axis === "secondary";
    const currentTargets = secondary ? this._y2Targets : this._targets;
    const otherTargets = secondary ? this._targets : this._y2Targets;
    const picker = secondary ? this._nativeY2TargetPicker : this._nativeTargetPicker;
    const otherPicker = secondary ? this._nativeTargetPicker : this._nativeY2TargetPicker;
    const incomingTargets = event.detail?.value || {};
    const warnAboutBroadY2Target = this._shouldWarnAboutBroadTarget(
      axis,
      currentTargets,
      incomingTargets,
    );
    const nextTargets = this._normalizeTargets(incomingTargets);
    const clearedAxis = Boolean(this._targetCount(currentTargets) && !this._targetCount(nextTargets));
    const clearedChart = clearedAxis && !this._targetCount(otherTargets);
    if (clearedChart) {
      if (picker) {
        picker.value = structuredClone(currentTargets);
        picker.requestUpdate?.();
      }
      this._requestClearCurrentChart();
      return;
    }

    // A target belongs to one axis. Selecting it in the other picker moves it.
    for (const kind of TARGET_KEYS) {
      otherTargets[kind] = (otherTargets[kind] || []).filter((id) => !nextTargets[kind].includes(id));
    }
    if (secondary) this._y2Targets = nextTargets;
    else this._targets = nextTargets;
    this._pruneHiddenTargets();
    if (!this._targetCount()) this._resetPeriodSelection();
    if (picker) {
      picker.value = structuredClone(nextTargets);
      picker.requestUpdate?.();
    }
    if (otherPicker) {
      otherPicker.value = structuredClone(otherTargets);
      otherPicker.requestUpdate?.();
    }
    this._saveTargets();
    this._recordChange(null, true);
    if (warnAboutBroadY2Target) {
      this.dispatchEvent(new CustomEvent("hass-notification", {
        detail: { message: this._customLocalize("y2_broad_target_warning") },
        bubbles: true,
        composed: true,
      }));
    }
    this._notice = "";
    const removeAll = this.shadowRoot.getElementById("remove-all");
    if (removeAll) removeAll.hidden = !this._targetCount();
    this._syncAxisTargetLayout();
    this._syncY2ComparisonToggle();
    this._syncY1ComparisonToggle();
    this._syncNativeTargetVisibility(axis);
    this._syncNativeTargetVisibility(secondary ? "primary" : "secondary");
    this._syncTargetSidebars();
    this.shadowRoot.querySelector(".notice")?.remove();
    this._renderGraphs();
  }

  _broadTargetAdded(currentTargets, incomingTargets) {
    const list = (value) => value == null ? [] : Array.isArray(value) ? value : [value];
    return Object.keys(incomingTargets || {}).some((kind) => {
      if (kind === "entity_id" || !kind.endsWith("_id")) return false;
      const current = new Set(list(currentTargets?.[kind]));
      return list(incomingTargets[kind]).some((id) => !current.has(id));
    });
  }

  _shouldWarnAboutBroadTarget(axis, currentTargets, incomingTargets) {
    return axis === "secondary"
      && this._broadTargetAdded(currentTargets, incomingTargets);
  }

  _syncAxisTargetLayout() {
    const hasY1Targets = Boolean(this._targetCount(this._targets));
    const hasY2Targets = Boolean(this._targetCount(this._y2Targets));
    this.shadowRoot.querySelector(".axis-target-primary")?.classList.toggle(
      "axis-target-compact",
      !hasY1Targets && hasY2Targets,
    );
    this.shadowRoot.querySelector(".axis-target-secondary")?.classList.toggle(
      "axis-target-compact",
      !hasY2Targets && hasY1Targets,
    );
    this._syncY1ComparisonToggle?.();
  }

  _targetPickerHass() {
    const hass = this._hass;
    if (!hass?.states) return hass;

    const areaNames = new Map(this._areas.map((area) => [area.area_id, area.name]));
    const deviceAreas = new Map(this._devices.map((device) => [device.id, device.area_id]));
    const entityAreas = new Map();
    for (const entity of this._entities) {
      const areaId = entity.area_id || (entity.device_id ? deviceAreas.get(entity.device_id) : null);
      const areaName = areaId ? areaNames.get(areaId) : null;
      if (areaName) entityAreas.set(entity.entity_id, areaName);
    }

    // Home Assistant's target picker builds its entity list from hass.states.
    // An enabled registry entity can temporarily have no state while its
    // integration/device is unavailable, which otherwise makes an existing
    // selection disappear from the picker completely. Give the picker only a
    // synthetic unavailable state; the graph continues to use the real hass.
    const pickerStates = { ...hass.states };
    const now = new Date().toISOString();
    const addUnavailablePickerState = (entityId, registry = null) => {
      if (pickerStates[entityId]) return;
      const objectName = entityId
        .split(".")
        .pop()
        .replaceAll("_", " ");
      pickerStates[entityId] = {
        entity_id: entityId,
        state: "unavailable",
        attributes: {
          friendly_name: registry?.name || registry?.original_name
            || this._retainedStatistic?.(entityId)?.name || objectName,
          ...(registry?.icon ? { icon: registry.icon } : {}),
        },
        context: { id: null, parent_id: null, user_id: null },
        last_changed: now,
        last_updated: now,
      };
    };
    for (const entity of this._entities) {
      if (
        pickerStates[entity.entity_id]
        || entity.disabled_by
        || (!this.config.include_hidden && entity.hidden_by)
      ) continue;
      addUnavailablePickerState(entity.entity_id, entity);
    }
    // Renamed or removed entities no longer have either a state or registry
    // entry. Preserve IDs saved in either axis so older HA picker versions do
    // not silently discard their chips during validation.
    for (const entityId of [
      ...(this._targets?.entity_id || []),
      ...(this._y2Targets?.entity_id || []),
    ]) {
      addUnavailablePickerState(entityId);
    }

    const displayStateCache = new Map();
    const customEntityNames = new Map(
      Object.entries(this._effectiveEntityOptionsConfig?.() || {})
        .filter(([, options]) => (
          options
          && typeof options === "object"
          && !Array.isArray(options)
          && String(options.name || "").trim()
        ))
        .map(([entityId, options]) => [entityId, String(options.name).trim()])
    );
    const states = new Proxy(pickerStates, {
      get(target, property, receiver) {
        const state = Reflect.get(target, property, receiver);
        if (typeof property !== "string" || !state) return state;
        const customName = customEntityNames.get(property);
        if (customName) {
          const cached = displayStateCache.get(property);
          if (cached?.source === state && cached?.customName === customName) return cached.display;
          const display = {
            ...state,
            attributes: { ...state.attributes, friendly_name: customName },
          };
          displayStateCache.set(property, { source: state, customName, display });
          return display;
        }
        const areaName = entityAreas.get(property);
        if (!areaName) return state;

        const friendlyName = String(
          state.attributes?.friendly_name ?? property.split(".").pop().replaceAll("_", " ")
        );
        if (friendlyName.toLocaleLowerCase().includes(areaName.toLocaleLowerCase())) return state;

        const cached = displayStateCache.get(property);
        if (cached?.source === state) return cached.display;
        const display = {
          ...state,
          attributes: {
            ...state.attributes,
            friendly_name: `${friendlyName} · ${areaName}`,
          },
        };
        displayStateCache.set(property, { source: state, display });
        return display;
      },
    });
    return { ...hass, states };
  }

  _nativeTargetChipClicked(event, axis = "primary") {
    const details = this._nativeTargetChipEventDetails(event, axis);
    if (!details) return;
    const { chip, kind, itemId } = details;
    this._targetChipClickTimers ||= new WeakMap();
    const pending = this._targetChipClickTimers.get(chip);
    if (pending) window.clearTimeout(pending);
    if (event.detail > 1) {
      this._targetChipClickTimers.delete(chip);
      return;
    }
    const timer = window.setTimeout(() => {
      this._targetChipClickTimers.delete(chip);
      this._toggleTargetVisibility(axis, kind, itemId);
    }, 240);
    this._targetChipClickTimers.set(chip, timer);
  }

  _nativeTargetChipEventDetails(event, axis = "primary") {
    const path = event.composedPath();
    const chipIndex = path.findIndex(
      (node) => [
        "ha-target-picker-value-chip",
        "ha-target-picker-item-row",
      ].includes(node?.localName)
    );
    if (chipIndex < 0) return;
    const usedChipControl = path.slice(0, chipIndex).some((node) => (
      node?.dataset?.advancedHistoryControls !== undefined
      || node?.dataset?.advancedHistorySeries !== undefined
      || node?.dataset?.advancedHistoryRunningTotal !== undefined
      || node?.dataset?.advancedHistoryNameInput !== undefined
      || node?.localName === "ha-icon-button"
      || node?.classList?.contains("expand-btn")
      || String(node?.getAttribute?.("part") || "").includes("remove")
    ));
    if (usedChipControl) return;
    const chip = path[chipIndex];
    const type = chip?.type
      || chip?.getAttribute?.("type")
      || chip?.dataset?.advancedHistoryItemType;
    const itemId = chip?.itemId
      || chip?.dataset?.advancedHistoryItemId
      || chip?.shadowRoot?.querySelector?.("[data-advanced-history-series]")
        ?.dataset?.advancedHistorySeries
      || chip?.shadowRoot?.querySelector?.("[data-advanced-history-running-total]")
        ?.dataset?.advancedHistoryRunningTotal;
    if (!type || !itemId) return;
    const kind = `${type}_id`;
    const targets = axis === "secondary" ? this._y2Targets : this._targets;
    if (!targets[kind]) return;
    return { chip, kind, itemId, targets };
  }

  _nativeTargetChipDoubleClicked(event, axis = "primary") {
    const details = this._nativeTargetChipEventDetails(event, axis);
    if (!details || details.kind !== "entity_id") return;
    const pending = this._targetChipClickTimers?.get(details.chip);
    if (pending) window.clearTimeout(pending);
    this._targetChipClickTimers?.delete(details.chip);
    event.preventDefault();
    event.stopPropagation();
    void this._beginTargetNameEdit(details.chip, details.itemId);
  }

  _setTargetDisplayName(entity, value) {
    const chart = this._activeSnapshot
      ? this._clone(this._activeSnapshot)
      : this._captureSnapshot().chart;
    const entityOptions = this._clone(chart.entity_options || {});
    const existing = entityOptions[entity];
    const options = existing && typeof existing === "object" && !Array.isArray(existing)
      ? { ...existing }
      : {};
    const name = String(value || "").trim();
    if (name) options.name = name;
    else delete options.name;
    if (Object.keys(options).length) entityOptions[entity] = options;
    else delete entityOptions[entity];
    chart.entity_options = entityOptions;
    this._activeSnapshot = chart;
    this._recordChange(null, true);
    for (const [picker, axis] of [
      [this._nativeTargetPicker, "primary"],
      [this._nativeY2TargetPicker, "secondary"],
    ]) {
      if (!picker) continue;
      picker.hass = this._targetPickerHass();
      picker.requestUpdate?.();
      this._syncNativeTargetVisibility(axis);
    }
    this._renderGraphs();
  }

  async _beginTargetNameEdit(chip, entity) {
    await chip.updateComplete;
    const host = this._nativeTargetItemControlHost(chip);
    if (!host || host.querySelector("[data-advanced-history-name-input]")) return;
    const rowHost = chip.localName === "ha-target-picker-item-row";
    const currentName = this._entityName(entity);
    const controls = host.querySelector("[data-advanced-history-controls]");
    const label = rowHost
      ? host.querySelector("[slot='headline']")
      : [...host.childNodes].find((node) => {
        if (node === controls || !String(node.textContent || "").trim()) return false;
        if (node.nodeType === 3) return true;
        return !node.matches?.("button, ha-icon, input, [data-advanced-history-controls]");
      });
    const previousDisplay = label?.style?.display;
    const previousText = label?.textContent || "";
    if (label?.nodeType === 3) label.textContent = "";
    else if (label?.style) label.style.display = "none";

    const input = document.createElement("input");
    input.type = "text";
    input.value = currentName;
    input.maxLength = 100;
    input.dataset.advancedHistoryNameInput = "";
    if (rowHost) input.slot = "headline";
    input.setAttribute("aria-label", this._localize("ui.common.rename", "Rename"));
    input.style.cssText = [
      `width:${Math.min(260, Math.max(90, (currentName.length + 1) * 8.5))}px`,
      "min-width:70px",
      "height:30px",
      "box-sizing:border-box",
      "padding:0 6px",
      "color:var(--primary-text-color)",
      "background:var(--card-background-color)",
      "border:1px solid var(--primary-color)",
      "border-radius:4px",
      "outline:0",
      "font:inherit",
    ].join(";");
    host.insertBefore(input, rowHost ? label : (controls || null));

    let finished = false;
    const finish = (save) => {
      if (finished) return;
      finished = true;
      const value = input.value.trim();
      const changed = save && value !== currentName;
      input.remove();
      if (changed) this._setTargetDisplayName(entity, value);
      const displayName = changed
        ? value || this._entityDisplayName(entity)
        : previousText;
      if (label) label.textContent = displayName;
      if (label?.style) label.style.display = previousDisplay;
    };
    for (const type of ["pointerdown", "click", "dblclick"]) {
      input.addEventListener(type, (event) => event.stopPropagation());
    }
    input.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Enter") {
        event.preventDefault();
        input.blur();
      } else if (event.key === "Escape") {
        event.preventDefault();
        finish(false);
        chip.focus();
      }
    });
    input.addEventListener("keyup", (event) => event.stopPropagation());
    input.addEventListener("blur", () => finish(true), { once: true });
    input.focus();
    input.select();
  }

  _syncNativeTargetVisibility(axis = "primary") {
    this._syncRunningTotalAxisButtons();
    const secondary = axis === "secondary";
    const picker = secondary ? this._nativeY2TargetPicker : this._nativeTargetPicker;
    const targets = secondary ? this._y2Targets : this._targets;
    const hiddenTargets = secondary ? this._hiddenY2Targets : this._hiddenTargets;
    if (!picker) return;
    const syncKey = secondary ? "_nativeY2TargetSyncId" : "_nativeTargetSyncId";
    const pickerKey = secondary ? "_nativeY2TargetPicker" : "_nativeTargetPicker";
    const syncId = (this[syncKey] || 0) + 1;
    this[syncKey] = syncId;
    const apply = async () => {
      await picker.updateComplete;
      const targetPicker = picker.localName === "ha-sources-picker"
        ? picker.shadowRoot?.querySelector("ha-target-picker")
        : picker;
      if (!targetPicker) return;
      await targetPicker.updateComplete;
      if (picker !== this[pickerKey] || syncId !== this[syncKey]) return;
      const genericPicker = targetPicker.shadowRoot?.querySelector("ha-generic-picker");
      if (genericPicker) this._syncRetainedStatisticFilter(genericPicker, targetPicker);
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve))
      );
      if (
        picker !== this[pickerKey] ||
        syncId !== this[syncKey] ||
        !targetPicker.shadowRoot
      ) return;
      const useResolvedEntityRows = this._useTargetSidebar();
      const resolvedEntityIds = useResolvedEntityRows
        ? this._resolvedEntityIdsForAxis(axis)
        : [...(targets.entity_id || [])];
      const resolvedEntityIdSet = new Set(resolvedEntityIds);
      if (useResolvedEntityRows) {
        await this._syncResolvedEntityTargetGroup(
          targetPicker,
          axis,
          resolvedEntityIds,
        );
      }
      if (picker !== this[pickerKey] || syncId !== this[syncKey]) return;
      let axisStyle = targetPicker.shadowRoot.querySelector("style[data-advanced-history-axis]");
      if (!axisStyle) {
        axisStyle = document.createElement("style");
        axisStyle.dataset.advancedHistoryAxis = axis;
        targetPicker.shadowRoot.append(axisStyle);
      }
      axisStyle.textContent = [
        "ha-generic-picker{--ha-generic-picker-width:min(800px,calc(100vw - 32px));--ha-generic-picker-max-width:calc(100vw - 32px)}",
        useResolvedEntityRows
          ? "ha-target-picker-item-group[type='entity']:not([data-advanced-history-resolved-axis]){display:none}"
          : "",
        secondary ? ".add-target-wrapper,.items{justify-content:flex-end}" : "",
      ].join("");
      if (genericPicker) {
        await genericPicker.updateComplete;
        if (picker !== this[pickerKey] || syncId !== this[syncKey]) return;
        let buttonStyle = genericPicker.shadowRoot?.querySelector(
          "style[data-advanced-history-axis]"
        );
        if (secondary && genericPicker.shadowRoot && !buttonStyle) {
          buttonStyle = document.createElement("style");
          buttonStyle.dataset.advancedHistoryAxis = axis;
          genericPicker.shadowRoot.append(buttonStyle);
        }
        if (buttonStyle) {
          buttonStyle.textContent = secondary
            ? "#picker{display:flex;justify-content:flex-end}"
            : "";
        }
      }
      const entityIds = new Set(targets.entity_id || []);
      await Promise.all(
        [...targetPicker.shadowRoot.querySelectorAll("ha-target-picker-item-group")]
          .map((group) => group.updateComplete)
      );
      if (picker !== this[pickerKey] || syncId !== this[syncKey]) return;
      const nativeParentEntityIds = new Set([
        ...this._nativeParentResolvedEntityIds(targetPicker),
        ...await this._resolvedParentEntityIds(axis, targets),
      ]);
      if (picker !== this[pickerKey] || syncId !== this[syncKey]) return;
      if (secondary) this._nativeSecondaryParentEntityIds = nativeParentEntityIds;
      else this._nativePrimaryParentEntityIds = nativeParentEntityIds;
      const chips = this._nativeTargetPickerItems(targetPicker);
      targetPicker.shadowRoot
        .querySelectorAll(
          "[data-advanced-history-series], [data-advanced-history-running-total]"
        )
        .forEach((button) => button.remove());
      chips.forEach((chip) => chip.shadowRoot?.querySelectorAll(
        "[data-advanced-history-controls], [data-advanced-history-series], [data-advanced-history-running-total]"
      ).forEach((button) => button.remove()));
      const axisRunningTotalActive = this._axisRunningTotalActive(axis);
      chips.forEach((chip) => {
        const type = chip.type || chip.getAttribute?.("type");
        const itemId = chip.itemId;
        if (type) chip.dataset.advancedHistoryItemType = type;
        if (itemId) chip.dataset.advancedHistoryItemId = itemId;
        this._bindNativeTargetRowVisibility(chip, axis);
        const kind = `${type}_id`;
        const hidden = Boolean(hiddenTargets[kind]?.includes(itemId));
        const unavailable = kind === "entity_id" && !this._retainedStatistic?.(itemId) && (
          !this._hass.states[itemId]
          || this._hass.states[itemId].state === "unavailable"
        );
        const name = kind === "floor_id"
          ? this._floorName(itemId)
          : kind === "label_id"
            ? this._labelName(itemId)
            : kind === "area_id"
              ? this._areaName(itemId)
              : kind === "device_id"
                ? this._deviceName(itemId)
                : this._entityName(itemId);
        const resolvedEntity = (
          kind === "entity_id"
          && resolvedEntityIdSet.has(itemId)
        );
        chip.style.cursor = "pointer";
        chip.style.opacity = hidden ? ".45" : "";
        chip.style.filter = hidden ? "grayscale(1)" : "";
        chip.setAttribute("role", "button");
        chip.setAttribute("aria-pressed", hidden ? "true" : "false");
        const title = this._customLocalize(hidden ? "show_target" : "hide_target", { target: name });
        if (resolvedEntity) {
          chip.setAttribute(
            "title",
            `${title}. ${this._customLocalize("double_click_rename_target")}`,
          );
        } else {
          chip.setAttribute("title", title);
        }
        const applyAxisColor = async () => {
          await chip.updateComplete;
          if (picker !== this[pickerKey] || syncId !== this[syncKey]) return;
          const tag = chip.shadowRoot?.querySelector("wa-tag");
          const row = chip.shadowRoot?.querySelector(
            "ha-list-item-button, ha-list-item-base"
          );
          if (!tag && !row) return;
          const icon = chip.shadowRoot?.querySelector(
            "ha-state-icon, ha-icon, [slot='start'], [slot='prefix'], [slot='icon'], [part~='icon']"
          );
          const axisColor = unavailable
            ? "var(--state-unavailable-color, var(--error-color, #db4437))"
            : secondary
              ? "var(--primary-color)"
              : null;
          if (tag && axisColor) {
            tag.style.borderColor = axisColor;
            tag.style.setProperty("--background-color", axisColor);
          } else if (tag) {
            tag.style.removeProperty("border-color");
            tag.style.removeProperty("--background-color");
          }
          if (row && icon) {
            if (axisColor) icon.style.color = axisColor;
            else icon.style.removeProperty("color");
          }
          const removeButton = chip.shadowRoot?.querySelector(
            "ha-icon-button[slot='end']"
          );
          if (removeButton) {
            if (
              resolvedEntity
              && (
                !entityIds.has(itemId)
                || nativeParentEntityIds.has(itemId)
                || this._entityResolvedByParentTarget(targets, itemId)
              )
            ) {
              removeButton.style.display = "none";
            } else {
              removeButton.style.removeProperty("display");
            }
          }
        };
        void applyAxisColor();
        const showSeries = resolvedEntity && this._seriesChoices(itemId).length > 1;
        const showRunningTotal = (
          !axisRunningTotalActive
          && resolvedEntity
          && this._runningTotalEligible(itemId)
        );
        if (showSeries || showRunningTotal) {
          void this._syncTargetChipControls(
            chip,
            name,
            axis,
            showSeries,
            showRunningTotal,
          );
        }
      });
    };
    void apply();
  }

  _bindNativeTargetRowVisibility(chip, axis = "primary") {
    if (
      chip?.localName !== "ha-target-picker-item-row"
      || chip.dataset.advancedHistoryVisibilityBound !== undefined
    ) return;
    chip.dataset.advancedHistoryVisibilityBound = axis;
    chip.addEventListener(
      "click",
      (event) => this._nativeTargetChipClicked(event, axis),
      { capture: true },
    );
    chip.addEventListener(
      "dblclick",
      (event) => this._nativeTargetChipDoubleClicked(event, axis),
      { capture: true },
    );
  }

  _nativeTargetPickerItems(targetPicker) {
    const root = targetPicker?.shadowRoot;
    if (!root) return [];
    const items = [...root.querySelectorAll("ha-target-picker-value-chip")];
    for (const group of root.querySelectorAll("ha-target-picker-item-group")) {
      if (!group.shadowRoot) continue;
      items.push(...group.shadowRoot.querySelectorAll(
        "ha-target-picker-item-row:not([sub-entry])"
      ));
    }
    return [...new Set(items)];
  }

  _nativeParentResolvedEntityIds(targetPicker) {
    const ids = new Set();
    const root = targetPicker?.shadowRoot;
    if (!root) return ids;
    for (const group of root.querySelectorAll("ha-target-picker-item-group")) {
      if (group.dataset.advancedHistoryResolvedAxis !== undefined) continue;
      for (const row of group.shadowRoot?.querySelectorAll(
        "ha-target-picker-item-row:not([sub-entry])"
      ) || []) {
        if (row.type === "entity") continue;
        for (const entityId of row._entries?.referenced_entities || []) {
          ids.add(entityId);
        }
      }
    }
    return ids;
  }

  async _resolvedParentEntityIds(axis, targets) {
    const target = Object.fromEntries(
      PARENT_TARGET_KEYS.flatMap((kind) => {
        const ids = Array.isArray(targets?.[kind]) ? targets[kind] : [];
        return ids.length ? [[kind, ids]] : [];
      })
    );
    const key = JSON.stringify(target);
    this._resolvedParentEntityCache ||= {};
    const cached = this._resolvedParentEntityCache[axis];
    if (cached?.key === key) return cached.promise;
    const promise = Object.keys(target).length
      ? this._hass.callWS({
        type: "extract_from_target",
        target,
        expand_group: false,
        primary_entities_only: false,
      }).then((result) => new Set(result?.referenced_entities || []))
        .catch((error) => {
          console.warn("Advanced History: parent target resolution failed", error);
          return new Set();
        })
      : Promise.resolve(new Set());
    this._resolvedParentEntityCache[axis] = { key, promise };
    return promise;
  }

  async _syncResolvedEntityTargetGroup(
    targetPicker,
    axis,
    entityIds,
  ) {
    const host = targetPicker.shadowRoot?.querySelector(".item-groups");
    if (!host) return null;
    let group = host.querySelector(
      `ha-target-picker-item-group[data-advanced-history-resolved-axis="${axis}"]`
    );
    if (!entityIds.length) {
      group?.remove();
      return null;
    }
    if (!group) {
      group = document.createElement("ha-target-picker-item-group");
      group.dataset.advancedHistoryResolvedAxis = axis;
      group.type = "entity";
      group.addEventListener("remove-target-item", (event) => {
        event.stopPropagation();
        const id = event.detail?.id;
        const targets = axis === "secondary" ? this._y2Targets : this._targets;
        const nativeParentEntityIds = axis === "secondary"
          ? this._nativeSecondaryParentEntityIds
          : this._nativePrimaryParentEntityIds;
        if (
          !targets.entity_id.includes(id)
          || nativeParentEntityIds?.has(id)
          || this._entityResolvedByParentTarget(targets, id)
        ) return;
        this._nativeTargetsChanged({
          detail: {
            value: {
              ...targets,
              entity_id: targets.entity_id.filter((entityId) => entityId !== id),
            },
          },
        }, axis);
      });
      host.prepend(group);
    }
    const entitySignature = JSON.stringify(entityIds);
    if (group.dataset.advancedHistoryEntitySignature !== entitySignature) {
      group.dataset.advancedHistoryEntitySignature = entitySignature;
      group.hass = this._targetPickerHass();
      group.items = { entity: entityIds };
      group.requestUpdate?.();
    }
    await group.updateComplete;
    return group;
  }

  _nativeTargetItemControlHost(item) {
    return item?.shadowRoot?.querySelector(
      "wa-tag, ha-list-item-button, ha-list-item-base"
    ) || null;
  }

  async _syncTargetChipControls(
    chip,
    name,
    axis,
    showSeries,
    showRunningTotal,
  ) {
    await chip.updateComplete;
    const host = this._nativeTargetItemControlHost(chip);
    if (!host) return;
    host.querySelectorAll(
      "[data-advanced-history-controls], [data-advanced-history-series], [data-advanced-history-running-total]"
    ).forEach((button) => button.remove());
    const controls = document.createElement("span");
    controls.dataset.advancedHistoryControls = "";
    const rowHost = chip.localName === "ha-target-picker-item-row";
    if (rowHost) controls.slot = "end";
    controls.style.cssText = [
      "display:inline-flex",
      // HA treats slotted spans as decorative and puts them below the row's
      // stretched hit area. These contain buttons and must receive clicks.
      ...(rowHost ? ["position:relative", "z-index:1"] : []),
      "align-items:center",
      "gap:0",
      `margin-inline:${rowHost ? "0" : "-5px -3px"}`,
      "padding:0",
      "line-height:0",
    ].join(";");
    if (showSeries) this._syncSeriesButton(chip, name, axis, controls);
    if (showRunningTotal) this._syncRunningTotalButton(chip, name, axis, controls);
    const removeButton = rowHost
      ? host.querySelector("ha-icon-button[slot='end']")
      : null;
    host.insertBefore(controls, removeButton);
  }

  _syncSeriesButton(chip, name, axis = "primary", host = null) {
    const entity = chip.itemId;
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.advancedHistorySeries = entity;
    button.setAttribute(
      "aria-label",
      this._customLocalize("configure_attributes", { target: name })
    );
    button.title = this._customLocalize("configure_attributes", { target: name });
    button.innerHTML = '<ha-icon icon="mdi:tune-variant"></ha-icon>';
    button.style.cssText = [
      "width:24px",
      "height:24px",
      "margin:0",
      "padding:3px 4px",
      "display:inline-grid",
      "place-items:center",
      "align-self:center",
      "border:0",
      "border-radius:12px",
      "color:var(--secondary-text-color)",
      "background:transparent",
      "cursor:pointer",
    ].join(";");
    button.querySelector("ha-icon").style.cssText = "display:block;width:18px;height:18px;line-height:0;--mdc-icon-size:18px";
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this._openSeriesDialog(entity, axis);
    });
    if (host) host.append(button);
    else chip.insertAdjacentElement("afterend", button);
  }

  _runningTotalEligible(entity) {
    const stateClass = this._hass.states[entity]?.attributes?.state_class;
    if (!["total", "total_increasing"].includes(stateClass)) return false;
    return this._seriesDescriptors([entity]).some((item) => !item.attribute);
  }

  _runningTotalActive(entity) {
    return this._activeSnapshot?.series_transforms?.[entity] === "running_total";
  }

  _axisRunningTotalActive(axis = "primary") {
    return this._activeSnapshot?.running_total_axes?.[axis] === true;
  }

  _syncRunningTotalButton(chip, name, axis = "primary", host = null) {
    const entity = chip.itemId;
    const active = this._runningTotalActive(entity);
    const secondary = axis === "secondary";
    const activeColor = secondary
      ? "var(--primary-color)"
      : "var(--ha-color-green-80,var(--success-color))";
    const label = this._customLocalize(
      active ? "disable_running_total" : "enable_running_total",
      { target: name },
    );
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.advancedHistoryRunningTotal = entity;
    button.setAttribute("role", "switch");
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-checked", String(active));
    button.title = label;
    button.innerHTML = '<ha-icon icon="mdi:sigma"></ha-icon>';
    button.style.cssText = [
      "width:24px",
      "height:24px",
      "margin:0",
      "padding:3px 4px",
      "display:inline-grid",
      "place-items:center",
      "align-self:center",
      `color:${active ? "var(--text-primary-color,var(--primary-text-color))" : "var(--secondary-text-color)"}!important`,
      `background:${active ? activeColor : "transparent"}!important`,
      `border:1px solid ${active ? activeColor : "transparent"}!important`,
      "border-radius:12px",
      "box-shadow:none!important",
      "cursor:pointer",
    ].join(";");
    button.querySelector("ha-icon").style.cssText = "display:block;width:18px;height:18px;line-height:0;transform:translateY(-1px);--mdc-icon-size:18px";
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this._toggleRunningTotal(entity);
    });
    if (host) host.append(button);
    else chip.insertAdjacentElement("afterend", button);
  }

  _toggleRunningTotal(entity) {
    if (!this._runningTotalEligible(entity)) return;
    const chart = this._activeSnapshot
      ? this._clone(this._activeSnapshot)
      : this._captureSnapshot().chart;
    const transforms = { ...(chart.series_transforms || {}) };
    if (transforms[entity] === "running_total") delete transforms[entity];
    else transforms[entity] = "running_total";
    if (Object.keys(transforms).length) chart.series_transforms = transforms;
    else delete chart.series_transforms;
    this._activeSnapshot = chart;
    this._recordChange(null, true);
    this._syncNativeTargetVisibility("primary");
    this._syncNativeTargetVisibility("secondary");
    this._renderGraphs();
  }

  _axisRunningTotalEntities(axis = "primary") {
    const secondary = axis === "secondary";
    const resolved = this._resolvedEntityIds();
    const secondaryEntities = this._y2ResolvedEntityIds || new Set();
    return resolved.filter((entity) => (
      (secondary ? secondaryEntities.has(entity) : !secondaryEntities.has(entity))
      && this._runningTotalEligible(entity)
    ));
  }

  _syncRunningTotalAxisButtons() {
    for (const axis of ["primary", "secondary"]) {
      const button = this.shadowRoot?.getElementById(
        axis === "secondary"
          ? "toggle-y2-running-total"
          : "toggle-y1-running-total"
      );
      if (!button) continue;
      const entities = this._axisRunningTotalEntities(axis);
      const active = Boolean(entities.length && this._axisRunningTotalActive(axis));
      const axisName = axis === "secondary" ? "Y2" : "Y1";
      const label = this._customLocalize(
        active ? "disable_axis_running_total" : "enable_axis_running_total",
        { axis: axisName },
      );
      button.hidden = !entities.length;
      button.classList.toggle("active", active);
      button.setAttribute("aria-checked", String(active));
      button.setAttribute("aria-label", label);
      button.title = label;
    }
  }

  _toggleAxisRunningTotal(axis = "primary") {
    const entities = this._axisRunningTotalEntities(axis);
    if (!entities.length) return;
    const chart = this._activeSnapshot
      ? this._clone(this._activeSnapshot)
      : this._captureSnapshot().chart;
    const axes = { ...(chart.running_total_axes || {}) };
    if (axes[axis] === true) delete axes[axis];
    else axes[axis] = true;
    if (Object.keys(axes).length) chart.running_total_axes = axes;
    else delete chart.running_total_axes;
    this._activeSnapshot = chart;
    this._recordChange(null, true);
    this._syncRunningTotalAxisButtons();
    this._syncNativeTargetVisibility("primary");
    this._syncNativeTargetVisibility("secondary");
    this._renderGraphs();
  }

  _seriesChoiceValue(entity, attribute) {
    const state = this._hass.states[entity];
    const value = attribute ? this._attributeValue(state, attribute) : state?.state;
    if (value == null || value === "") {
      return this._localize("state.default.unknown", "Unknown");
    }
    if (typeof value === "object") return "";
    return String(value);
  }

  _seriesStateMap(entity, attribute) {
    const options = this._effectiveEntityOptionsConfig()?.[
      this._seriesKey(entity, attribute)
    ];
    return Array.isArray(options?.state_map) ? options.state_map : [];
  }

  _seriesStateMapValues(entity, attribute) {
    const values = this._seriesStateMap(entity, attribute)
      .map((item) => item?.value)
      .filter((value) => value != null && value !== "")
      .map(String);
    const current = this._attributeValue(this._hass.states[entity], attribute);
    if (typeof current === "boolean") {
      values.push(String(current), String(!current));
      return [...new Set(values)];
    }
    if (
      current != null &&
      current !== "" &&
      typeof current !== "object" &&
      !["unknown", "unavailable"].includes(String(current).toLowerCase())
    ) {
      values.push(String(current));
    }
    return [...new Set(values)];
  }

  _seriesStateLabel(value) {
    return String(value)
      .replaceAll("_", " ")
      .replace(/\b\w/g, (letter) => letter.toUpperCase());
  }

  _seriesChoices(entity) {
    const state = this._hass.states[entity];
    if (!state) return [];
    const selected = new Set(
      this._seriesDescriptors([entity]).map((item) => item.attribute || "state")
    );
    const configuredAttributes = Object.entries(this._effectiveEntityOptionsConfig() || {})
      .filter(([key, options]) =>
        key.startsWith(`${entity}::`) &&
        options &&
        typeof options === "object" &&
        typeof options.attribute === "string"
      )
      .map(([, options]) => options.attribute);
    const nativeAttributes = this._nativeHistorySeries(entity)
      .map((item) => item.attribute)
      .filter((attribute) => typeof attribute === "string" && attribute);
    const metadataAttributes = new Set([
      "assumed_state",
      "attribution",
      "device_class",
      "editable",
      "entity_picture",
      "friendly_name",
      "icon",
      "restored",
      "state_class",
      "supported_features",
      "unit_of_measurement",
    ]);
    const availableAttributes = Object.entries(state.attributes || {})
      .filter(([attribute, value]) =>
        !metadataAttributes.has(attribute) &&
        value !== "" &&
        ["string", "number", "boolean"].includes(typeof value)
      );
    const numericAttributes = availableAttributes
      .filter(([, value]) =>
        typeof value !== "boolean" && Number.isFinite(Number(value))
      )
      .map(([attribute]) => attribute);
    const categoricalAttributes = availableAttributes
      .filter(([, value]) =>
        typeof value === "boolean" || !Number.isFinite(Number(value))
      )
      .map(([attribute]) => attribute);
    const attributes = [...new Set([
      ...nativeAttributes,
      ...configuredAttributes,
      ...numericAttributes,
      ...categoricalAttributes,
      ...[...selected].filter((value) => value !== "state"),
    ])];
    return [
      {
        value: "state",
        label: this._localize("ui.dialogs.more_info_control.state", "Entity state"),
        current: this._seriesChoiceValue(entity, null),
        detail: entity,
        selected: selected.has("state"),
      },
      ...attributes.map((attribute) => {
        const numeric = numericAttributes.includes(attribute) ||
          nativeAttributes.includes(attribute);
        const categorical = !numeric && (
          categoricalAttributes.includes(attribute) ||
          this._seriesStateMap(entity, attribute).length > 0
        );
        return {
          value: attribute,
          label: this._attributeDisplayName(entity, attribute),
          current: this._seriesChoiceValue(entity, attribute),
          detail: attribute,
          selected: selected.has(attribute),
          categorical,
          mapValues: categorical
            ? this._seriesStateMapValues(entity, attribute)
            : [],
        };
      }),
    ];
  }

  _openSeriesDialog(entity, axis = "primary") {
    if (!this._seriesTargetAvailable(entity, axis)) return;
    this.shadowRoot.querySelector(".series-backdrop")?.remove();
    const name = this._entityDisplayName(entity);
    const choices = this._seriesChoices(entity);
    const cancel = this._localize("ui.common.cancel", "Cancel");
    const apply = this._localize("ui.common.apply", "Apply");
    const close = this._localize("ui.common.close", "Close");
    const backdrop = document.createElement("div");
    backdrop.className = "backdrop series-backdrop";
    backdrop.innerHTML = `<section class="dialog series-dialog" role="dialog" aria-modal="true" aria-label="${this._escape(this._customLocalize("attributes_settings", { target: name }))}">
      <header class="dialog-title"><button class="dialog-close" data-action="close-dialog" title="${this._escape(close)}" aria-label="${this._escape(close)}"><ha-icon icon="mdi:close"></ha-icon></button><h2>${this._escape(this._customLocalize("attributes_settings", { target: name }))}</h2></header>
      <p class="series-note">${this._escape(this._customLocalize("attributes_settings_note"))}</p>
      <div class="target-list series-list">
        ${choices.map((choice) => `<div class="series-choice">
          <label class="target-row series-row">
            <input type="checkbox" data-series="${this._escape(choice.value)}" ${choice.selected ? "checked" : ""}>
            <ha-icon icon="${choice.value === "state" ? "mdi:information-outline" : choice.categorical ? "mdi:format-list-bulleted" : "mdi:chart-line"}"></ha-icon>
            <span class="row-name">${this._escape(choice.label)}<span class="row-secondary">${this._escape(choice.detail)} · ${this._escape(choice.current)}</span></span>
          </label>
          ${choice.categorical ? `<label class="series-map" ${choice.selected ? "" : "hidden"}>
            <span>${this._escape(this._customLocalize("categorical_attribute_values"))}</span>
            <input type="text" data-state-map="${this._escape(choice.value)}" value="${this._escape(choice.mapValues.join(", "))}" placeholder="${this._escape(this._customLocalize("categorical_attribute_values_hint"))}">
          </label>` : ""}
        </div>`).join("")}
      </div>
      <footer class="dialog-actions"><button data-action="cancel">${this._escape(cancel)}</button><button class="primary" data-action="apply">${this._escape(apply)}</button></footer>
    </section>`;
    const applyButton = backdrop.querySelector('[data-action="apply"]');
    const updateApply = () => {
      const selected = [...backdrop.querySelectorAll("[data-series]:checked")];
      const missingMap = selected.some((checkbox) => {
        const input = backdrop.querySelector(
          `[data-state-map="${CSS.escape(checkbox.dataset.series)}"]`
        );
        return input && !input.value.split(",").some((value) => value.trim());
      });
      applyButton.disabled = !selected.length || missingMap;
    };
    backdrop.querySelectorAll("[data-series]").forEach((checkbox) => {
      checkbox.addEventListener("change", () => {
        const map = backdrop.querySelector(
          `[data-state-map="${CSS.escape(checkbox.dataset.series)}"]`
        )?.closest(".series-map");
        if (map) map.hidden = !checkbox.checked;
        updateApply();
      });
    });
    backdrop.querySelectorAll("[data-state-map]").forEach((input) =>
      input.addEventListener("input", updateApply)
    );
    backdrop.addEventListener("click", (event) => {
      if (event.target === backdrop) backdrop.remove();
    });
    backdrop.querySelector('[data-action="cancel"]').addEventListener("click", () => backdrop.remove());
    backdrop.querySelector('[data-action="close-dialog"]').addEventListener("click", () => backdrop.remove());
    applyButton.addEventListener("click", () => {
      const selection = [...backdrop.querySelectorAll("[data-series]:checked")]
        .map((checkbox) => checkbox.dataset.series);
      const chart = this._activeSnapshot
        ? this._clone(this._activeSnapshot)
        : this._captureSnapshot().chart;
      chart.attribute_selection = {
        ...(chart.attribute_selection || {}),
        [entity]: selection,
      };
      const entityOptions = this._clone(
        chart.entity_options || this._effectiveEntityOptionsConfig() || {}
      );
      const choicesByValue = new Map(
        choices.map((choice) => [choice.value, choice])
      );
      for (const attribute of selection) {
        if (attribute === "state" || choicesByValue.get(attribute)?.categorical) continue;
        const key = this._seriesKey(entity, attribute);
        const existing = entityOptions[key];
        if (
          existing &&
          typeof existing === "object" &&
          !Array.isArray(existing) &&
          Object.prototype.hasOwnProperty.call(existing, "state_map")
        ) {
          entityOptions[key] = { ...existing };
          delete entityOptions[key].state_map;
        }
      }
      for (const input of backdrop.querySelectorAll("[data-state-map]")) {
        if (!selection.includes(input.dataset.stateMap)) continue;
        const attribute = input.dataset.stateMap;
        const key = this._seriesKey(entity, attribute);
        const existing = entityOptions[key] || {};
        const existingByValue = new Map(
          this._seriesStateMap(entity, attribute)
            .map((item) => [String(item?.value), item])
        );
        const values = [...new Set(
          input.value.split(",").map((value) => value.trim()).filter(Boolean)
        )];
        const stateMap = values.map((value) => ({
          ...(existingByValue.get(value) || {}),
          value,
          label: existingByValue.get(value)?.label || this._seriesStateLabel(value),
        }));
        entityOptions[key] = {
          ...existing,
          attribute,
          state_map: typeof this._attributeValue(
            this._hass.states[entity],
            attribute,
          ) === "boolean"
            ? withBooleanStateColors(stateMap)
            : stateMap,
        };
      }
      chart.entity_options = entityOptions;
      this._activeSnapshot = chart;
      this._recordChange(null, true);
      backdrop.remove();
      this._renderGraphs();
    });
    updateApply();
    this.shadowRoot.append(backdrop);
  }

  _seriesTargetAvailable(entity, axis = "primary") {
    const targets = axis === "secondary" ? this._y2Targets : this._targets;
    return this._targetsResolveItem(targets, "entity_id", entity);
  }

  _toggleTargetVisibility(axis, kind, id) {
    const secondary = axis === "secondary";
    const targets = secondary ? this._y2Targets : this._targets;
    const hiddenTargets = secondary ? this._hiddenY2Targets : this._hiddenTargets;
    if (!this._targetsResolveItem(targets, kind, id)) return;
    const hidden = new Set(hiddenTargets[kind] || []);
    if (hidden.has(id)) hidden.delete(id);
    else hidden.add(id);
    hiddenTargets[kind] = [...hidden];
    this._recordChange(null, true);
    this._syncNativeTargetVisibility(axis);
    this._renderGraphs();
  }

  _pruneHiddenTargets() {
    for (const [targetsKey, hiddenKey] of [
      ["_targets", "_hiddenTargets"],
      ["_y2Targets", "_hiddenY2Targets"],
    ]) {
      const hidden = this._normalizeTargets(this[hiddenKey] || {});
      for (const kind of PARENT_TARGET_KEYS) {
        hidden[kind] = (hidden[kind] || []).filter((id) => (this[targetsKey][kind] || []).includes(id));
      }
      if (this._entities.length) {
        hidden.entity_id = hidden.entity_id.filter((id) => (
          this._targetsResolveItem(this[targetsKey], "entity_id", id)
        ));
      }
      this[hiddenKey] = hidden;
    }
  }

  _targetsResolveItem(targets, kind, id) {
    if (targets[kind]?.includes(id)) return true;
    if (kind !== "entity_id") return false;
    return this._entityResolvedByParentTarget(targets, id);
  }

  _entityResolvedByParentTarget(targets, id) {
    const entity = this._entities.find((item) => item.entity_id === id);
    if (!entity) return false;
    return parentTargetMatcher(targets, this._devices, this._areas)(entity);
  }

  _targetCount(targets) {
    const count = (value) => TARGET_KEYS.reduce((total, key) => total + (value?.[key]?.length || 0), 0);
    return targets
      ? count(targets)
      : count(this._targets) + (this._secondaryAxisVisible() ? count(this._y2Targets) : 0);
  }

  _snapshotTargetCount(snapshot) {
    return this._targetCount(this._normalizeTargets(snapshot?.targets || {}))
      + this._targetCount(this._normalizeTargets(snapshot?.y2_targets || {}));
  }

  _resolvedEntityIds() {
    const resolve = (targets, hiddenTargets, axis) => {
      const hidden = this._normalizeTargets(hiddenTargets || {});
      const ids = new Set();
      const enabled = new Set();
      const selectedParent = parentTargetMatcher(targets, this._devices, this._areas);
      const enabledTargets = Object.fromEntries(TARGET_KEYS.map((key) => [
        key, (targets[key] || []).filter((id) => !(hidden[key] || []).includes(id)),
      ]));
      const enabledParent = parentTargetMatcher(enabledTargets, this._devices, this._areas);
      for (const entity of this._entities) {
        if (entity.disabled_by || (!this.config.include_hidden && entity.hidden_by)) continue;
        const directlySelected = targets.entity_id.includes(entity.entity_id);
        if (
          directlySelected
          || selectedParent(entity)
        ) ids.add(entity.entity_id);
        if (
          (
            directlySelected
            || enabledParent(entity)
          )
          && !hidden.entity_id.includes(entity.entity_id)
        ) enabled.add(entity.entity_id);
      }
      // Retain unavailable or removed explicit entities after the registry
      // entries, while keeping parent-target expansion in one stable order.
      for (const entityId of targets.entity_id) {
        ids.add(entityId);
        if (!hidden.entity_id.includes(entityId)) enabled.add(entityId);
      }
      return {
        ids: new Set([...ids].filter((id) => (
          (this._hass.states[id] || (targets.entity_id.includes(id) && this._retainedStatistic(id)))
          && this._entityMatchesSourceFilters(id, axis)
        ))),
        enabled: new Set(
          [...enabled].filter((id) => this._entityMatchesSourceFilters(id, axis))
        ),
      };
    };
    const primary = resolve(this._targets, this._hiddenTargets, "primary");
    const secondary = this._secondaryAxisVisible()
      ? resolve(this._y2Targets, this._hiddenY2Targets, "secondary")
      : { ids: new Set(), enabled: new Set() };
    const available = [...new Set([...primary.ids, ...secondary.ids])];
    this._enabledResolvedEntityIds = new Set([...primary.enabled, ...secondary.enabled]);
    this._y2ResolvedEntityIds = secondary.ids;
    if (available.length > this.maxEntities) {
      this._notice = this._customLocalize("entity_limit", { count: available.length, max: this.maxEntities });
      const limited = available.slice(0, this.maxEntities);
      this._y2ResolvedEntityIds = new Set(limited.filter((id) => this._y2ResolvedEntityIds.has(id)));
      return limited;
    }
    return available;
  }

  _resolvedEntityIdsForAxis(axis = "primary") {
    const available = this._resolvedEntityIds();
    return axis === "secondary"
      ? available.filter((id) => this._y2ResolvedEntityIds.has(id))
      : available.filter((id) => !this._y2ResolvedEntityIds.has(id));
  }

  _floorName(id) { return this._floors?.find((floor) => floor.floor_id === id)?.name || id; }
  _labelName(id) { return this._labels?.find((label) => label.label_id === id)?.name || id; }
  _areaName(id) { return this._areas.find((area) => area.area_id === id)?.name || id || this._localize("ui.components.device-picker.no_area", "No area"); }
  _deviceName(id) { const device = this._devices.find((item) => item.id === id); return device?.name_by_user || device?.name || id; }
  _baseEntityName(id) {
    const state = this._hass.states[id];
    const registry = this._entities.find((item) => item.entity_id === id);
    return registry?.name || state?.attributes?.friendly_name || this._retainedStatistic(id)?.name || id;
  }
  _entityName(id) {
    const customName = this._effectiveEntityOptionsConfig?.()?.[id]?.name;
    return String(customName || "").trim() || this._baseEntityName(id);
  }
  _entityDisplayName(id) {
    const name = this._entityName(id);
    const entity = this._entities.find((item) => item.entity_id === id);
    const device = entity?.device_id
      ? this._devices.find((item) => item.id === entity.device_id)
      : null;
    const areaId = entity?.area_id || device?.area_id;
    const areaName = areaId
      ? this._areas.find((area) => area.area_id === areaId)?.name
      : null;
    if (!areaName || name.toLocaleLowerCase().includes(areaName.toLocaleLowerCase())) {
      return name;
    }
    return `${name} · ${areaName}`;
  }
}
