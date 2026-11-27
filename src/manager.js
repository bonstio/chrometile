import { DenyList } from "./options/deny_list.js";
import {
    Change,
    DEFAULT_LAYOUT,
    DEFAULT_MAIN_WINS,
    DEFAULT_MARGIN,
    DEFAULT_SPLIT_PCT,
    Rotation,
    TEARDOWN_ROLLBACK_MS,
    WindowState,
    assignDisplaySignatures,
    captureTopologySnapshot,
    computeDisplayPlan,
    computeNextLayout,
    computeNextMainWins,
    computeNextSplitPct,
    computeRotatedFocusWindowId,
    computeTabMoveTargetWindowId,
    extractBounds,
    filterUsableDisplays,
    findDisplayForWindow,
    moveWindowToDisplayOrder,
    normalizeDisplaySettings,
    parseMargin,
    planDisplayTopologyTransition,
    reconcileDisplayState,
    recordTopologySnapshots,
    rotateWindowInOrder,
    selectTabsToMove,
    swapWindowWithMainInOrder,
    updateExcludedWindowIds,
} from "./tiling.js";

export const SESSION_STATE_KEY = "chrometile_session_state";
export const TAB_DETACH_CORRELATION_MS = 500;
export const DRAG_SETTLE_MS = 650;

function emptySessionState() {
    return {
        windowOrderByDisplay: {},
        excludedWindowIds: [],
        lastAppliedBounds: {},
        activeTopologyKey: null,
        activeDisplayIds: [],
        activeDisplaySignatures: [],
        topologySnapshots: {},
        displaySnapshots: {},
    };
}

function getWindowTypesFilter(chromeApi) {
    const types = chromeApi.windows && chromeApi.windows.WindowType
        ? Object.values(chromeApi.windows.WindowType)
        : ["normal", "popup", "panel", "app", "devtools"];
    return { populate: true, windowTypes: types };
}

function getActiveTabTitle(win) {
    if (win && Array.isArray(win.tabs) && win.tabs.length > 0) {
        const activeTab = win.tabs.find(tab => tab && tab.active) || win.tabs[0];
        if (activeTab && typeof activeTab.title === "string" && activeTab.title.length > 0) {
            return activeTab.title;
        }
        if (activeTab && typeof activeTab.url === "string" && activeTab.url.length > 0) {
            return activeTab.url;
        }
    }
    return "Chrome Window";
}

export function createChromeTileManager(chromeApi, options = {}) {
    const isChromebookFn = options.isChromebookFn || (async () => {
        const info = await chromeApi.runtime.getPlatformInfo();
        return info.os === "cros";
    });
    const nowFn = options.nowFn || (() => Date.now());
    const setTimeoutFn = options.setTimeoutFn || setTimeout;
    const clearTimeoutFn = options.clearTimeoutFn || clearTimeout;
    const dragSettleMs = typeof options.dragSettleMs === "number" ? options.dragSettleMs : DRAG_SETTLE_MS;
    const tabDetachCorrelationMs = typeof options.tabDetachCorrelationMs === "number"
        ? options.tabDetachCorrelationMs
        : TAB_DETACH_CORRELATION_MS;
    const teardownRollbackMs = typeof options.teardownRollbackMs === "number"
        ? options.teardownRollbackMs
        : TEARDOWN_ROLLBACK_MS;

    const sessionStorage = (chromeApi.storage && chromeApi.storage.session)
        ? chromeApi.storage.session
        : chromeApi.storage.local;
    const winTypes = getWindowTypesFilter(chromeApi);

    // Transient drag-protection state: freezes tiling while a user is dragging
    // a torn-off tab across windows so target windows don't jump away mid-drag.
    let recentTabDetachAt = 0;
    let internalTabMoveDepth = 0;
    const recentlyCreatedWindows = new Map();
    const dragTimers = new Map();

    // Serialize all tiling and command operations so concurrent events
    // (e.g. onCreated + onFocusChanged) cannot interleave state mutations.
    let activeDrain = null;
    const pendingTasks = [];

    async function drainQueue() {
        while (pendingTasks.length > 0) {
            const entry = pendingTasks.shift();
            try {
                const result = await entry.task();
                entry.resolve(result);
            } catch (err) {
                entry.reject(err);
            }
        }
        activeDrain = null;
    }

    function enqueue(task, metadata = {}) {
        return new Promise((resolve, reject) => {
            pendingTasks.push({ task, resolve, reject, metadata });
            if (activeDrain === null) {
                activeDrain = drainQueue();
            }
        });
    }

    function markWindowDragging(windowId) {
        if (dragTimers.has(windowId)) {
            clearTimeoutFn(dragTimers.get(windowId));
        }
        const timerId = setTimeoutFn(async () => {
            dragTimers.delete(windowId);
            try {
                await scheduleTile({ force: false });
            } catch (err) {
                console.error("Failed to retile after tab drag settled:", err);
            }
        }, dragSettleMs);
        dragTimers.set(windowId, timerId);
    }

    function clearWindowDragging(windowId) {
        if (dragTimers.has(windowId)) {
            clearTimeoutFn(dragTimers.get(windowId));
            dragTimers.delete(windowId);
        }
    }

    function clearAllDragging() {
        for (const timerId of dragTimers.values()) {
            clearTimeoutFn(timerId);
        }
        dragTimers.clear();
    }

    function pruneRecentlyCreatedWindows(now) {
        for (const [winId, createdAt] of recentlyCreatedWindows.entries()) {
            if ((now - createdAt) > tabDetachCorrelationMs) {
                recentlyCreatedWindows.delete(winId);
            }
        }
    }

    async function isEnabled() {
        // By default we set enabled true only for Chromebooks™, but this
        // can be overridden in the settings.
        const isCrOs = await isChromebookFn();
        const settings = await chromeApi.storage.local.get({ enabled: isCrOs });
        return Boolean(settings.enabled);
    }

    async function loadSessionState() {
        const stored = await sessionStorage.get({ [SESSION_STATE_KEY]: null });
        const value = stored[SESSION_STATE_KEY];
        if (value && typeof value === "object") {
            return {
                windowOrderByDisplay: value.windowOrderByDisplay || {},
                excludedWindowIds: Array.isArray(value.excludedWindowIds) ? value.excludedWindowIds : [],
                lastAppliedBounds: value.lastAppliedBounds || {},
                activeTopologyKey: typeof value.activeTopologyKey === "string" ? value.activeTopologyKey : null,
                activeDisplayIds: Array.isArray(value.activeDisplayIds) ? value.activeDisplayIds : [],
                activeDisplaySignatures: Array.isArray(value.activeDisplaySignatures) ? value.activeDisplaySignatures : [],
                topologySnapshots: value.topologySnapshots || {},
                displaySnapshots: value.displaySnapshots || {},
            };
        }
        return emptySessionState();
    }

    async function saveSessionState(nextState, previousSerialized = null) {
        const serialized = JSON.stringify(nextState);
        if (previousSerialized === null || serialized !== previousSerialized) {
            await sessionStorage.set({ [SESSION_STATE_KEY]: nextState });
        }
    }

    async function loadLocalSettings(displays) {
        const defaults = {
            margin: DEFAULT_MARGIN,
            denylist: DenyList.defaults(),
        };
        for (const display of displays) {
            defaults[`layout_${display.id}`] = DEFAULT_LAYOUT;
            defaults[`main_wins_${display.id}`] = DEFAULT_MAIN_WINS;
            defaults[`split_pct_${display.id}`] = DEFAULT_SPLIT_PCT;
        }
        return await chromeApi.storage.local.get(defaults);
    }

    async function migrateDisplayLocalSettingsIfNeeded(displayEntries, savedDisplays, localSettings) {
        if (Array.isArray(savedDisplays) && savedDisplays.length > 0) {
            const existingRaw = await chromeApi.storage.local.get(null);
            const updates = {};

            for (const entry of displayEntries) {
                const hasOwnLayout = Object.prototype.hasOwnProperty.call(existingRaw, `layout_${entry.id}`);
                if (hasOwnLayout === false) {
                    const savedMatch = savedDisplays.find(
                        saved => saved.signature === entry.signature && saved.id !== entry.id,
                    );
                    if (savedMatch) {
                        const oldLayoutKey = `layout_${savedMatch.id}`;
                        const oldMainKey = `main_wins_${savedMatch.id}`;
                        const oldSplitKey = `split_pct_${savedMatch.id}`;
                        if (Object.prototype.hasOwnProperty.call(existingRaw, oldLayoutKey)) {
                            updates[`layout_${entry.id}`] = existingRaw[oldLayoutKey];
                            localSettings[`layout_${entry.id}`] = existingRaw[oldLayoutKey];
                        }
                        if (Object.prototype.hasOwnProperty.call(existingRaw, oldMainKey)) {
                            updates[`main_wins_${entry.id}`] = existingRaw[oldMainKey];
                            localSettings[`main_wins_${entry.id}`] = existingRaw[oldMainKey];
                        }
                        if (Object.prototype.hasOwnProperty.call(existingRaw, oldSplitKey)) {
                            updates[`split_pct_${entry.id}`] = existingRaw[oldSplitKey];
                            localSettings[`split_pct_${entry.id}`] = existingRaw[oldSplitKey];
                        }
                    }
                }
            }

            if (Object.keys(updates).length > 0) {
                await chromeApi.storage.local.set(updates);
            }
        }
    }

    async function executeCrossDisplayRestoreMoves(movesToApply, lastAppliedBounds) {
        if (movesToApply.length === 0) {
            return;
        }
        await Promise.all(movesToApply.map(async (move) => {
            delete lastAppliedBounds[String(move.windowId)];
            try {
                if (move.kind === "maximized") {
                    await chromeApi.windows.update(move.windowId, { state: "normal" });
                    await chromeApi.windows.update(move.windowId, move.bounds);
                    await chromeApi.windows.update(move.windowId, { state: move.restoreState });
                } else {
                    await chromeApi.windows.update(move.windowId, move.bounds);
                }
            } catch (err) {
                console.warn(`Failed to restore window ${move.windowId} to display ${move.targetDisplayId}:`, err);
            }
        }));
    }

    async function loadSnapshot({ allowTopologyRestore = false } = {}) {
        const rawDisplays = await chromeApi.system.display.getInfo();
        const displays = filterUsableDisplays(rawDisplays);
        if (displays.length === 0) {
            return null;
        }
        const [initialOpenWindows, localSettings, sessionState] = await Promise.all([
            chromeApi.windows.getAll(winTypes),
            loadLocalSettings(displays),
            loadSessionState(),
        ]);
        const previousSerialized = JSON.stringify(sessionState);
        const margin = parseMargin(localSettings.margin);
        const denyList = DenyList.parse(localSettings.denylist);

        let openWindows = initialOpenWindows;
        let effectiveSessionState = sessionState;
        const nowMs = nowFn();
        const transition = planDisplayTopologyTransition(
            displays,
            openWindows,
            sessionState,
            margin,
            nowMs,
            teardownRollbackMs,
        );

        if (allowTopologyRestore && transition.restored) {
            const exactSaved = transition.topologySnapshots[transition.currentTopologyKey]
                ? transition.topologySnapshots[transition.currentTopologyKey].latest
                : null;
            const savedDisplays = exactSaved && Array.isArray(exactSaved.displays)
                ? exactSaved.displays
                : Object.values(transition.displaySnapshots)
                    .map(entry => entry && entry.latest)
                    .filter(Boolean);
            await migrateDisplayLocalSettingsIfNeeded(transition.displayEntries, savedDisplays, localSettings);

            const nextLastApplied = { ...(sessionState.lastAppliedBounds || {}) };
            await executeCrossDisplayRestoreMoves(transition.movesToApply, nextLastApplied);
            if (transition.movesToApply.length > 0) {
                openWindows = await chromeApi.windows.getAll(winTypes);
            }

            effectiveSessionState = {
                ...sessionState,
                windowOrderByDisplay: transition.restoredWindowOrderByDisplay || sessionState.windowOrderByDisplay,
                lastAppliedBounds: nextLastApplied,
                activeTopologyKey: transition.currentTopologyKey,
                activeDisplayIds: transition.currentDisplayIds,
                activeDisplaySignatures: transition.currentDisplaySignatures,
                topologySnapshots: transition.topologySnapshots,
                displaySnapshots: transition.displaySnapshots,
            };
        } else if (allowTopologyRestore) {
            effectiveSessionState = {
                ...sessionState,
                activeTopologyKey: transition.currentTopologyKey,
                activeDisplayIds: transition.currentDisplayIds,
                activeDisplaySignatures: transition.currentDisplaySignatures,
                topologySnapshots: transition.topologySnapshots,
                displaySnapshots: transition.displaySnapshots,
            };
        }

        const transientExcludedIds = new Set(dragTimers.keys());
        const reconciled = reconcileDisplayState(
            displays,
            openWindows,
            effectiveSessionState,
            denyList,
            transientExcludedIds,
        );

        return {
            displays,
            displayEntries: transition.displayEntries || assignDisplaySignatures(displays),
            openWindows,
            localSettings,
            margin,
            denyList,
            previousSerialized,
            sessionMeta: {
                activeTopologyKey: effectiveSessionState.activeTopologyKey,
                activeDisplayIds: effectiveSessionState.activeDisplayIds,
                activeDisplaySignatures: effectiveSessionState.activeDisplaySignatures,
                topologySnapshots: effectiveSessionState.topologySnapshots,
                displaySnapshots: effectiveSessionState.displaySnapshots,
            },
            reconciled,
        };
    }

    function buildSessionPayload(reconciled, sessionMeta) {
        return {
            windowOrderByDisplay: reconciled.windowOrderByDisplay,
            excludedWindowIds: reconciled.excludedWindowIds,
            lastAppliedBounds: reconciled.lastAppliedBounds,
            activeTopologyKey: sessionMeta.activeTopologyKey,
            activeDisplayIds: sessionMeta.activeDisplayIds,
            activeDisplaySignatures: sessionMeta.activeDisplaySignatures,
            topologySnapshots: sessionMeta.topologySnapshots,
            displaySnapshots: sessionMeta.displaySnapshots,
        };
    }

    async function applyTiling(snapshot, force = false) {
        const {
            displays,
            displayEntries,
            openWindows,
            localSettings,
            margin,
            previousSerialized,
            sessionMeta,
            reconciled,
        } = snapshot;

        const {
            windowOrderByDisplay,
            activeWindowsByDisplay,
            excludedWindowIds,
            lastAppliedBounds,
        } = reconciled;

        const updatedWindowById = new Map(openWindows.map(win => [win.id, win]));
        const updateTasks = [];
        for (const display of displays) {
            const displaySettings = normalizeDisplaySettings(localSettings, display.id);
            const activeWindows = activeWindowsByDisplay[display.id] || [];
            const plan = computeDisplayPlan(
                display,
                activeWindows,
                displaySettings,
                margin,
                lastAppliedBounds,
                force,
            );

            for (const item of plan) {
                updateTasks.push(async () => {
                    try {
                        const updated = await chromeApi.windows.update(item.windowId, item.targetBounds);
                        if (updated) {
                            updatedWindowById.set(item.windowId, updated);
                            lastAppliedBounds[String(item.windowId)] = {
                                requested: item.targetBounds,
                                actual: extractBounds(updated),
                            };
                        }
                    } catch (err) {
                        console.warn(`Failed to update window ${item.windowId}:`, err);
                    }
                });
            }
        }

        if (updateTasks.length > 0) {
            await Promise.all(updateTasks.map(fn => fn()));
        }

        const nowMs = nowFn();
        const latestSnapshot = captureTopologySnapshot(
            displayEntries,
            Array.from(updatedWindowById.values()),
            reconciled,
            nowMs,
        );
        const updatedHistory = recordTopologySnapshots(
            sessionMeta,
            sessionMeta.activeTopologyKey,
            latestSnapshot,
            nowMs,
            teardownRollbackMs,
        );

        await saveSessionState(
            {
                windowOrderByDisplay,
                excludedWindowIds,
                lastAppliedBounds,
                activeTopologyKey: sessionMeta.activeTopologyKey,
                activeDisplayIds: sessionMeta.activeDisplayIds,
                activeDisplaySignatures: sessionMeta.activeDisplaySignatures,
                topologySnapshots: updatedHistory.topologySnapshots,
                displaySnapshots: updatedHistory.displaySnapshots,
            },
            previousSerialized,
        );
    }

    async function tileWindowsInternal(force = false) {
        if (force) {
            clearAllDragging();
        }
        if (dragTimers.size === 0 && (await isEnabled())) {
            const snapshot = await loadSnapshot({ allowTopologyRestore: true });
            if (snapshot) {
                await applyTiling(snapshot, force);
            }
        }
    }

    function scheduleTile({ force = false } = {}) {
        // Coalesce consecutive pending tile requests so rapid bursts
        // (e.g. onCreated + onFocusChanged) collapse into a single follow-up pass.
        const lastPending = pendingTasks.length > 0 ? pendingTasks[pendingTasks.length - 1] : null;
        if (lastPending && lastPending.metadata.kind === "tile") {
            if (force) {
                lastPending.metadata.force = true;
            }
            return lastPending.promise;
        }

        const metadata = { kind: "tile", force };
        let entryRef = null;
        const promise = new Promise((resolve, reject) => {
            entryRef = {
                task: () => tileWindowsInternal(metadata.force),
                resolve,
                reject,
                metadata,
                promise: null,
            };
            pendingTasks.push(entryRef);
            if (activeDrain === null) {
                activeDrain = drainQueue();
            }
        });
        entryRef.promise = promise;
        return promise;
    }

    async function getFocusedContext(snapshot, preferredWindowId = null) {
        let focusedWin = null;
        if (typeof preferredWindowId === "number") {
            focusedWin = snapshot.openWindows.find(win => win.id === preferredWindowId) || null;
        } else {
            try {
                focusedWin = await chromeApi.windows.getLastFocused(winTypes);
            } catch (err) {
                console.warn("Unable to query last focused window:", err);
                return null;
            }
        }

        if (focusedWin && typeof focusedWin.id === "number") {
            const ownerDisplayId = snapshot.reconciled.displayByWindowId.get(focusedWin.id);
            let display = null;
            if (ownerDisplayId) {
                display = snapshot.displays.find(d => d.id === ownerDisplayId) || null;
            } else {
                display = findDisplayForWindow(focusedWin, snapshot.displays);
            }
            if (display) {
                return { win: focusedWin, display };
            }
        }
        return null;
    }

    async function resolveSelectedTabs(sourceWin) {
        if (chromeApi.tabs && typeof chromeApi.tabs.query === "function") {
            const queried = await chromeApi.tabs.query({ windowId: sourceWin.id, highlighted: true });
            const fromQuery = selectTabsToMove(queried);
            if (fromQuery.length > 0) {
                return fromQuery;
            }
        }
        return selectTabsToMove(sourceWin.tabs);
    }

    async function restorePinnedTabs(tabs) {
        if (chromeApi.tabs && typeof chromeApi.tabs.update === "function") {
            for (const tab of tabs) {
                if (tab.pinned) {
                    await chromeApi.tabs.update(tab.id, { pinned: true });
                }
            }
        }
    }

    async function moveTabsToTargetWindowInternal(targetWindowId, sourceWindowId = null) {
        const snapshot = await loadSnapshot();
        if (snapshot) {
            const focused = await getFocusedContext(snapshot, sourceWindowId);
            const targetExists = snapshot.openWindows.some(win => win.id === targetWindowId);
            if (focused && targetExists && focused.win.id !== targetWindowId) {
                const tabsToMove = await resolveSelectedTabs(focused.win);
                if (tabsToMove.length > 0) {
                    const tabIds = tabsToMove.map(tab => tab.id);
                    const activeTab = tabsToMove.find(tab => tab.active) || tabsToMove[0];

                    internalTabMoveDepth++;
                    try {
                        await chromeApi.tabs.move(tabIds, { windowId: targetWindowId, index: -1 });
                        await restorePinnedTabs(tabsToMove);
                        if (chromeApi.tabs && typeof chromeApi.tabs.update === "function") {
                            await chromeApi.tabs.update(activeTab.id, { active: true });
                        }
                        await chromeApi.windows.update(targetWindowId, { focused: true });
                    } finally {
                        internalTabMoveDepth--;
                    }

                    await tileWindowsInternal(false);
                    return { ok: true, movedCount: tabIds.length, targetWindowId };
                }
            }
        }
        return { ok: false, movedCount: 0 };
    }

    async function runMoveTabRotate(direction) {
        const snapshot = await loadSnapshot();
        if (snapshot) {
            const focused = await getFocusedContext(snapshot);
            if (focused) {
                const targetWindowId = computeTabMoveTargetWindowId(
                    snapshot.displays,
                    snapshot.reconciled.activeWindowsByDisplay,
                    focused.display.id,
                    focused.win.id,
                    direction,
                );
                if (targetWindowId !== null) {
                    await moveTabsToTargetWindowInternal(targetWindowId, focused.win.id);
                }
            }
        }
    }

    async function runMoveTabToMain() {
        const snapshot = await loadSnapshot();
        if (snapshot) {
            const focused = await getFocusedContext(snapshot);
            if (focused) {
                const activeWindows = snapshot.reconciled.activeWindowsByDisplay[focused.display.id] || [];
                if (activeWindows.length > 0) {
                    const mainWindowId = activeWindows[0].id;
                    if (mainWindowId !== focused.win.id) {
                        await moveTabsToTargetWindowInternal(mainWindowId, focused.win.id);
                    }
                }
            }
        }
    }

    async function detachTabsToNewWindowInternal(sourceWindowId = null) {
        const snapshot = await loadSnapshot();
        if (snapshot) {
            const focused = await getFocusedContext(snapshot, sourceWindowId);
            if (focused) {
                const totalTabs = Array.isArray(focused.win.tabs) ? focused.win.tabs.length : 0;
                const tabsToMove = await resolveSelectedTabs(focused.win);
                if (tabsToMove.length > 0 && totalTabs > tabsToMove.length) {
                    const firstTab = tabsToMove[0];
                    const remainingTabIds = tabsToMove.slice(1).map(tab => tab.id);
                    const activeTab = tabsToMove.find(tab => tab.active) || firstTab;

                    let createdWindow = null;
                    internalTabMoveDepth++;
                    try {
                        createdWindow = await chromeApi.windows.create({
                            tabId: firstTab.id,
                            focused: true,
                        });
                        if (createdWindow && typeof createdWindow.id === "number") {
                            if (remainingTabIds.length > 0) {
                                await chromeApi.tabs.move(remainingTabIds, {
                                    windowId: createdWindow.id,
                                    index: -1,
                                });
                            }
                            await restorePinnedTabs(tabsToMove);
                            if (chromeApi.tabs && typeof chromeApi.tabs.update === "function") {
                                await chromeApi.tabs.update(activeTab.id, { active: true });
                            }
                        }
                    } finally {
                        internalTabMoveDepth--;
                    }

                    if (createdWindow && typeof createdWindow.id === "number") {
                        const displayId = focused.display.id;
                        const currentOrder = snapshot.reconciled.windowOrderByDisplay[displayId] || [];
                        const sourceIndex = currentOrder.indexOf(focused.win.id);
                        const nextOrder = currentOrder.filter(id => id !== createdWindow.id);
                        if (sourceIndex >= 0) {
                            nextOrder.splice(sourceIndex + 1, 0, createdWindow.id);
                        } else {
                            nextOrder.push(createdWindow.id);
                        }
                        snapshot.reconciled.windowOrderByDisplay[displayId] = nextOrder;

                        await saveSessionState(
                            buildSessionPayload(snapshot.reconciled, snapshot.sessionMeta),
                        );

                        await tileWindowsInternal(false);
                        return { ok: true, movedCount: tabsToMove.length, newWindowId: createdWindow.id };
                    }
                }
            }
        }
        return { ok: false, movedCount: 0, newWindowId: null };
    }

    async function buildPopupStateInternal(preferredWindowId = null) {
        const enabled = await isEnabled();
        const snapshot = await loadSnapshot();
        if (snapshot) {
            const focused = await getFocusedContext(snapshot, preferredWindowId);
            const currentWindowId = focused ? focused.win.id : null;
            let selectedTabCount = 0;
            let canDetach = false;

            if (focused) {
                const selectedTabs = await resolveSelectedTabs(focused.win);
                selectedTabCount = selectedTabs.length;
                const totalTabs = Array.isArray(focused.win.tabs) ? focused.win.tabs.length : 0;
                canDetach = selectedTabCount > 0 && totalTabs > selectedTabCount;
            }

            const excludedSet = new Set(snapshot.reconciled.excludedWindowIds);
            let globalSlotNumber = 1;
            const displays = snapshot.displays.map((display, displayIndex) => {
                const displaySettings = normalizeDisplaySettings(snapshot.localSettings, display.id);
                const activeWindows = snapshot.reconciled.activeWindowsByDisplay[display.id] || [];
                const activeIds = new Set(activeWindows.map(win => win.id));

                const tiledEntries = activeWindows.map((win) => {
                    const entry = {
                        id: win.id,
                        slotNumber: globalSlotNumber,
                        title: getActiveTabTitle(win),
                        tabCount: Array.isArray(win.tabs) ? win.tabs.length : 0,
                        bounds: extractBounds(win),
                        isCurrent: win.id === currentWindowId,
                        isFloating: false,
                    };
                    globalSlotNumber++;
                    return entry;
                });

                const floatingEntries = snapshot.openWindows
                    .filter(win => {
                        const onDisplay = snapshot.reconciled.displayByWindowId.get(win.id) === display.id;
                        const isNormal = win.state === "normal" && win.type !== "devtools";
                        const isNotActive = activeIds.has(win.id) === false;
                        return onDisplay && isNormal && isNotActive && excludedSet.has(win.id);
                    })
                    .map(win => ({
                        id: win.id,
                        slotNumber: null,
                        title: getActiveTabTitle(win),
                        tabCount: Array.isArray(win.tabs) ? win.tabs.length : 0,
                        bounds: extractBounds(win),
                        isCurrent: win.id === currentWindowId,
                        isFloating: true,
                    }));

                return {
                    id: display.id,
                    index: displayIndex,
                    workArea: display.workArea,
                    layout: displaySettings.layout,
                    windows: tiledEntries,
                    floatingWindows: floatingEntries,
                };
            });

            return {
                ok: true,
                enabled,
                currentWindowId,
                selectedTabCount,
                canDetach,
                displays,
            };
        }

        return {
            ok: true,
            enabled,
            currentWindowId: null,
            selectedTabCount: 0,
            canDetach: false,
            displays: [],
        };
    }

    async function runChangeSplit(direction) {
        const snapshot = await loadSnapshot();
        if (snapshot) {
            const focused = await getFocusedContext(snapshot);
            if (focused) {
                const settings = normalizeDisplaySettings(snapshot.localSettings, focused.display.id);
                const nextSplitPct = computeNextSplitPct(settings.splitPct, direction);
                await chromeApi.storage.local.set({ [`split_pct_${focused.display.id}`]: nextSplitPct });
                snapshot.localSettings[`split_pct_${focused.display.id}`] = nextSplitPct;
                await applyTiling(snapshot, false);
            }
        }
    }

    async function runChangeMainWins(direction) {
        const snapshot = await loadSnapshot();
        if (snapshot) {
            const focused = await getFocusedContext(snapshot);
            if (focused) {
                const settings = normalizeDisplaySettings(snapshot.localSettings, focused.display.id);
                const activeWindows = snapshot.reconciled.activeWindowsByDisplay[focused.display.id] || [];
                const nextMainWins = computeNextMainWins(settings.mainWins, activeWindows.length, direction);
                await chromeApi.storage.local.set({ [`main_wins_${focused.display.id}`]: nextMainWins });
                snapshot.localSettings[`main_wins_${focused.display.id}`] = nextMainWins;
                await applyTiling(snapshot, false);
            }
        }
    }

    async function runChangeLayout(direction) {
        const snapshot = await loadSnapshot();
        if (snapshot) {
            const focused = await getFocusedContext(snapshot);
            if (focused) {
                const settings = normalizeDisplaySettings(snapshot.localSettings, focused.display.id);
                const nextLayout = computeNextLayout(settings.layout, direction);
                await chromeApi.storage.local.set({ [`layout_${focused.display.id}`]: nextLayout });
                snapshot.localSettings[`layout_${focused.display.id}`] = nextLayout;
                await applyTiling(snapshot, false);
            }
        }
    }

    async function runFocusRotate(direction) {
        const snapshot = await loadSnapshot();
        if (snapshot) {
            const focused = await getFocusedContext(snapshot);
            if (focused) {
                const activeWindowIds = (snapshot.reconciled.activeWindowsByDisplay[focused.display.id] || [])
                    .map(win => win.id);
                const targetId = computeRotatedFocusWindowId(activeWindowIds, focused.win.id, direction);
                if (targetId !== null) {
                    await chromeApi.windows.update(targetId, { focused: true });
                }
            }
        }
    }

    async function runWindowRotate(direction) {
        const snapshot = await loadSnapshot();
        if (snapshot) {
            const focused = await getFocusedContext(snapshot);
            if (focused) {
                const displayId = focused.display.id;
                const currentOrder = snapshot.reconciled.windowOrderByDisplay[displayId] || [];
                const activeWindowIds = (snapshot.reconciled.activeWindowsByDisplay[displayId] || [])
                    .map(win => win.id);
                const nextOrder = rotateWindowInOrder(currentOrder, activeWindowIds, focused.win.id, direction);
                snapshot.reconciled.windowOrderByDisplay[displayId] = nextOrder;
                snapshot.reconciled.activeWindowsByDisplay[displayId] = nextOrder
                    .filter(id => activeWindowIds.includes(id))
                    .map(id => snapshot.openWindows.find(win => win.id === id))
                    .filter(Boolean);
                await applyTiling(snapshot, false);
            }
        }
    }

    async function runWindowSwapMain() {
        const snapshot = await loadSnapshot();
        if (snapshot) {
            const focused = await getFocusedContext(snapshot);
            if (focused) {
                const displayId = focused.display.id;
                const currentOrder = snapshot.reconciled.windowOrderByDisplay[displayId] || [];
                const activeWindowIds = (snapshot.reconciled.activeWindowsByDisplay[displayId] || [])
                    .map(win => win.id);
                const nextOrder = swapWindowWithMainInOrder(currentOrder, activeWindowIds, focused.win.id);
                snapshot.reconciled.windowOrderByDisplay[displayId] = nextOrder;
                snapshot.reconciled.activeWindowsByDisplay[displayId] = nextOrder
                    .filter(id => activeWindowIds.includes(id))
                    .map(id => snapshot.openWindows.find(win => win.id === id))
                    .filter(Boolean);
                await applyTiling(snapshot, false);
            }
        }
    }

    async function runFocusDisplay(index) {
        const snapshot = await loadSnapshot();
        if (snapshot && index >= 0 && index < snapshot.displays.length) {
            const targetDisplay = snapshot.displays[index];
            const activeWindows = snapshot.reconciled.activeWindowsByDisplay[targetDisplay.id] || [];
            if (activeWindows.length > 0) {
                await chromeApi.windows.update(activeWindows[0].id, { focused: true });
            }
        }
    }

    async function runMoveToDisplay(index) {
        const snapshot = await loadSnapshot();
        if (snapshot && index >= 0 && index < snapshot.displays.length) {
            const targetDisplay = snapshot.displays[index];
            const focused = await getFocusedContext(snapshot);
            if (focused && focused.display.id !== targetDisplay.id) {
                const nextOrders = moveWindowToDisplayOrder(
                    snapshot.reconciled.windowOrderByDisplay,
                    focused.win.id,
                    targetDisplay.id,
                );
                delete snapshot.reconciled.lastAppliedBounds[String(focused.win.id)];

                snapshot.reconciled.windowOrderByDisplay = nextOrders;
                await saveSessionState(
                    buildSessionPayload(snapshot.reconciled, snapshot.sessionMeta),
                );

                const area = targetDisplay.workArea;
                const safeWidth = Number.isFinite(focused.win.width)
                    ? Math.min(focused.win.width, Math.max(1, area.width - (2 * snapshot.margin)))
                    : Math.max(1, area.width - (2 * snapshot.margin));
                const safeHeight = Number.isFinite(focused.win.height)
                    ? Math.min(focused.win.height, Math.max(1, area.height - (2 * snapshot.margin)))
                    : Math.max(1, area.height - (2 * snapshot.margin));

                if (focused.win.state === "maximized" || focused.win.state === "fullscreen") {
                    await chromeApi.windows.update(focused.win.id, { state: "normal" });
                }

                await chromeApi.windows.update(focused.win.id, {
                    left: Math.round(area.left + snapshot.margin),
                    top: Math.round(area.top + snapshot.margin),
                    width: Math.round(safeWidth),
                    height: Math.round(safeHeight),
                });

                await tileWindowsInternal(false);
            }
        }
    }

    async function runChangeWindowState(state) {
        const snapshot = await loadSnapshot();
        if (snapshot) {
            const focused = await getFocusedContext(snapshot);
            if (focused) {
                const nextExcluded = updateExcludedWindowIds(
                    snapshot.reconciled.excludedWindowIds,
                    focused.win.id,
                    state,
                );
                delete snapshot.reconciled.lastAppliedBounds[String(focused.win.id)];

                snapshot.reconciled.excludedWindowIds = nextExcluded;
                await saveSessionState(
                    buildSessionPayload(snapshot.reconciled, snapshot.sessionMeta),
                );

                await tileWindowsInternal(false);
            }
        }
    }

    const commandHandlers = new Map([
        ["001-shrink-main-pane", () => runChangeSplit(Change.DECREASE)],
        ["002-expand-main-pane", () => runChangeSplit(Change.INCREASE)],
        ["010-focus-next-win-ccw", () => runFocusRotate(Rotation.CCW)],
        ["011-focus-next-win-cw", () => runFocusRotate(Rotation.CW)],
        ["020-focus-dsp-1", () => runFocusDisplay(0)],
        ["021-focus-dsp-2", () => runFocusDisplay(1)],
        ["022-focus-dsp-3", () => runFocusDisplay(2)],
        ["100-move-focused-win-1-win-ccw", () => runWindowRotate(Rotation.CCW)],
        ["101-move-focused-win-1-win-cw", () => runWindowRotate(Rotation.CW)],
        ["110-move-focused-win-1-dsp-1", () => runMoveToDisplay(0)],
        ["111-move-focused-win-1-dsp-2", () => runMoveToDisplay(1)],
        ["112-move-focused-win-1-dsp-3", () => runMoveToDisplay(2)],
        ["120-swap-focused-win-main", () => runWindowSwapMain()],
        ["130-float-focused-win", () => runChangeWindowState(WindowState.FLOATING)],
        ["131-tile-focused-win", () => runChangeWindowState(WindowState.TILED)],
        ["200-increase-main-wins", () => runChangeMainWins(Change.INCREASE)],
        ["201-decrease-main-wins", () => runChangeMainWins(Change.DECREASE)],
        ["300-next-layout", () => runChangeLayout(Change.INCREASE)],
        ["301-prev-layout", () => runChangeLayout(Change.DECREASE)],
        ["400-move-tab-win-ccw", () => runMoveTabRotate(Rotation.CCW)],
        ["401-move-tab-win-cw", () => runMoveTabRotate(Rotation.CW)],
        ["402-move-tab-main-win", () => runMoveTabToMain()],
        ["403-detach-tab-new-win", () => detachTabsToNewWindowInternal()],
        ["900-reevaluate-wins", () => tileWindowsInternal(true)],
    ]);

    function handleTabDetached() {
        if (internalTabMoveDepth === 0) {
            recentTabDetachAt = nowFn();
        }
    }

    function handleTabAttached(_tabId, attachInfo) {
        if (internalTabMoveDepth === 0 && attachInfo && typeof attachInfo.newWindowId === "number") {
            const winId = attachInfo.newWindowId;
            if (dragTimers.has(winId)) {
                markWindowDragging(winId);
            } else if (recentlyCreatedWindows.has(winId)) {
                const createdAt = recentlyCreatedWindows.get(winId);
                if ((nowFn() - createdAt) <= tabDetachCorrelationMs) {
                    markWindowDragging(winId);
                }
            }
        }
    }

    function handleWindowCreated(win) {
        if (win && typeof win.id === "number") {
            const now = nowFn();
            pruneRecentlyCreatedWindows(now);
            recentlyCreatedWindows.set(win.id, now);

            if (internalTabMoveDepth === 0 && (now - recentTabDetachAt) <= tabDetachCorrelationMs) {
                recentTabDetachAt = 0;
                markWindowDragging(win.id);
                return Promise.resolve();
            }
        }
        return scheduleTile({ force: false });
    }

    function handleWindowBoundsChanged(win) {
        if (win && typeof win.id === "number" && dragTimers.has(win.id)) {
            markWindowDragging(win.id);
        }
    }

    function handleWindowRemoved(windowId) {
        recentlyCreatedWindows.delete(windowId);
        clearWindowDragging(windowId);
        if (dragTimers.size === 0) {
            return scheduleTile({ force: false });
        }
        return Promise.resolve();
    }

    function handleFocusChanged() {
        if (dragTimers.size > 0) {
            return Promise.resolve();
        }
        return scheduleTile({ force: false });
    }

    function handleCommand(command) {
        return enqueue(async () => {
            if (await isEnabled()) {
                const handler = commandHandlers.get(command);
                if (handler) {
                    await handler();
                }
            }
        }, { kind: "command", command });
    }

    function handleMessage(request) {
        return enqueue(async () => {
            if (request && typeof request === "object") {
                if (request.type === "GET_POPUP_STATE") {
                    const preferredWinId = typeof request.windowId === "number" ? request.windowId : null;
                    return await buildPopupStateInternal(preferredWinId);
                }
                if (request.type === "MOVE_TABS_TO_WINDOW" && typeof request.targetWindowId === "number") {
                    const sourceWinId = typeof request.sourceWindowId === "number" ? request.sourceWindowId : null;
                    return await moveTabsToTargetWindowInternal(request.targetWindowId, sourceWinId);
                }
                if (request.type === "DETACH_TABS_TO_NEW_WINDOW") {
                    const sourceWinId = typeof request.sourceWindowId === "number" ? request.sourceWindowId : null;
                    return await detachTabsToNewWindowInternal(sourceWinId);
                }
                if (Object.prototype.hasOwnProperty.call(request, "retile")
                    || Object.prototype.hasOwnProperty.call(request, "denylist_updated")
                    || Object.prototype.hasOwnProperty.call(request, "enabled")) {
                    const force = Boolean(request.force);
                    await tileWindowsInternal(force);
                }
            }
            return { ok: true };
        }, { kind: "message" });
    }

    return {
        isEnabled,
        tileWindows: (optionsArg) => scheduleTile(optionsArg),
        handleTabDetached,
        handleTabAttached,
        handleWindowCreated,
        handleWindowBoundsChanged,
        handleWindowRemoved,
        handleFocusChanged,
        handleCommand,
        handleMessage,
        loadSessionState,
        isWindowDragging: (windowId) => dragTimers.has(windowId),
    };
}
