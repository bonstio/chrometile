import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { createChromeTileManager } from "../src/manager.js";

function createFakeStorage(initialData = {}) {
    const store = new Map(Object.entries(initialData));
    let setCalls = 0;

    return {
        async get(keys) {
            if (keys === null || keys === undefined) {
                return Object.fromEntries(store.entries());
            }
            if (typeof keys === "string") {
                return store.has(keys) ? { [keys]: structuredClone(store.get(keys)) } : {};
            }
            if (Array.isArray(keys)) {
                const out = {};
                for (const key of keys) {
                    if (store.has(key)) {
                        out[key] = structuredClone(store.get(key));
                    }
                }
                return out;
            }
            const out = {};
            for (const [key, defaultValue] of Object.entries(keys)) {
                out[key] = store.has(key) ? structuredClone(store.get(key)) : structuredClone(defaultValue);
            }
            return out;
        },
        async set(values) {
            setCalls++;
            for (const [key, value] of Object.entries(values)) {
                store.set(key, structuredClone(value));
            }
        },
        getSetCallCount() {
            return setCalls;
        },
        resetSetCallCount() {
            setCalls = 0;
        },
        dump() {
            return Object.fromEntries(store.entries());
        },
    };
}

function createFakeChromeEnv({
    os = "cros",
    displays = [],
    windows = [],
    localStorage = createFakeStorage(),
    sessionStorage = createFakeStorage(),
    minWidth = 0,
    updateDelayMs = 0,
    failUpdateWindowIds = new Set(),
} = {}) {
    let displayList = displays.map(d => structuredClone(d));
    let windowList = windows.map(w => structuredClone(w));
    let focusedWindowId = windowList.length > 0 ? windowList[0].id : null;
    let nextCreatedWindowId = 900;
    let getAllOrderReversed = false;
    const updateCalls = [];
    const tabMoveCalls = [];
    const tabUpdateCalls = [];
    const windowCreateCalls = [];

    function findTabOwner(tabId) {
        for (const win of windowList) {
            const idx = (win.tabs || []).findIndex(t => t.id === tabId);
            if (idx >= 0) {
                return { win, idx };
            }
        }
        return null;
    }

    function reindexTabs(win) {
        (win.tabs || []).forEach((tab, idx) => {
            tab.index = idx;
            tab.windowId = win.id;
        });
    }

    const chromeApi = {
        runtime: {
            async getPlatformInfo() {
                return { os };
            },
        },
        storage: {
            local: localStorage,
            session: sessionStorage,
        },
        system: {
            display: {
                async getInfo() {
                    return displayList.map(d => structuredClone(d));
                },
            },
        },
        tabs: {
            async query(queryInfo = {}) {
                const results = [];
                for (const win of windowList) {
                    if (queryInfo.windowId === undefined || queryInfo.windowId === win.id) {
                        for (const tab of (win.tabs || [])) {
                            const matchesHighlighted = queryInfo.highlighted === undefined
                                || Boolean(tab.highlighted) === queryInfo.highlighted;
                            if (matchesHighlighted) {
                                results.push(structuredClone(tab));
                            }
                        }
                    }
                }
                return results;
            },
            async move(tabIdsInput, moveProps) {
                const tabIds = Array.isArray(tabIdsInput) ? tabIdsInput : [tabIdsInput];
                tabMoveCalls.push({ tabIds: [...tabIds], moveProps: structuredClone(moveProps) });
                const targetWin = windowList.find(w => w.id === moveProps.windowId);
                if (targetWin === undefined) {
                    throw new Error(`No target window ${moveProps.windowId}`);
                }
                const movedTabs = [];
                for (const tabId of tabIds) {
                    const owner = findTabOwner(tabId);
                    if (owner) {
                        const [tab] = owner.win.tabs.splice(owner.idx, 1);
                        // Chrome unpins tabs when moving them across windows.
                        if (owner.win.id !== targetWin.id) {
                            tab.pinned = false;
                        }
                        targetWin.tabs.push(tab);
                        movedTabs.push(tab);
                        reindexTabs(owner.win);
                        if (owner.win.tabs.length === 0) {
                            windowList = windowList.filter(w => w.id !== owner.win.id);
                        }
                    }
                }
                reindexTabs(targetWin);
                return movedTabs.map(t => structuredClone(t));
            },
            async update(tabId, props) {
                tabUpdateCalls.push({ tabId, props: structuredClone(props) });
                const owner = findTabOwner(tabId);
                if (owner) {
                    const tab = owner.win.tabs[owner.idx];
                    if (props.pinned !== undefined) {
                        tab.pinned = props.pinned;
                    }
                    if (props.active === true) {
                        for (const sibling of owner.win.tabs) {
                            sibling.active = sibling.id === tabId;
                            sibling.highlighted = sibling.id === tabId;
                        }
                    }
                    return structuredClone(tab);
                }
                throw new Error(`No tab with id: ${tabId}`);
            },
        },
        windows: {
            WindowType: {
                NORMAL: "normal",
                POPUP: "popup",
                PANEL: "panel",
                APP: "app",
                DEVTOOLS: "devtools",
            },
            async getAll() {
                const snapshot = windowList.map(w => structuredClone(w));
                return getAllOrderReversed ? snapshot.reverse() : snapshot;
            },
            async getLastFocused() {
                const win = windowList.find(w => w.id === focusedWindowId) || windowList[0];
                if (win) {
                    return structuredClone(win);
                }
                throw new Error("No focused window");
            },
            async create(createData = {}) {
                windowCreateCalls.push(structuredClone(createData));
                const newWinId = nextCreatedWindowId++;
                let initialTabs = [];
                let left = 50;
                let top = 50;
                if (typeof createData.tabId === "number") {
                    const owner = findTabOwner(createData.tabId);
                    if (owner) {
                        left = owner.win.left;
                        top = owner.win.top;
                        const [tab] = owner.win.tabs.splice(owner.idx, 1);
                        tab.pinned = false;
                        tab.active = true;
                        tab.highlighted = true;
                        initialTabs = [tab];
                        reindexTabs(owner.win);
                        if (owner.win.tabs.length === 0) {
                            windowList = windowList.filter(w => w.id !== owner.win.id);
                        }
                    }
                }
                const created = {
                    id: newWinId,
                    left,
                    top,
                    width: 800,
                    height: 600,
                    state: "normal",
                    type: "normal",
                    tabs: initialTabs,
                };
                reindexTabs(created);
                windowList.push(created);
                if (createData.focused !== false) {
                    focusedWindowId = newWinId;
                }
                return structuredClone(created);
            },
            async update(windowId, updateInfo) {
                updateCalls.push({ windowId, updateInfo: structuredClone(updateInfo) });
                if (updateDelayMs > 0) {
                    await new Promise(resolve => setTimeout(resolve, updateDelayMs));
                }
                if (failUpdateWindowIds.has(windowId)) {
                    throw new Error(`No window with id: ${windowId}`);
                }
                const target = windowList.find(w => w.id === windowId);
                if (target) {
                    if (updateInfo.state !== undefined) {
                        target.state = updateInfo.state;
                    }
                    if (updateInfo.left !== undefined) {
                        target.left = updateInfo.left;
                    }
                    if (updateInfo.top !== undefined) {
                        target.top = updateInfo.top;
                    }
                    if (updateInfo.width !== undefined) {
                        target.width = Math.max(minWidth, updateInfo.width);
                    }
                    if (updateInfo.height !== undefined) {
                        target.height = updateInfo.height;
                    }
                    if (updateInfo.focused === true) {
                        focusedWindowId = windowId;
                    }
                    return structuredClone(target);
                }
                throw new Error(`No window with id: ${windowId}`);
            },
        },
    };

    return {
        chromeApi,
        localStorage,
        sessionStorage,
        updateCalls,
        tabMoveCalls,
        tabUpdateCalls,
        windowCreateCalls,
        clearUpdateCalls() {
            updateCalls.length = 0;
        },
        getFocusedWindowId() {
            return focusedWindowId;
        },
        setFocusedWindowId(id) {
            focusedWindowId = id;
        },
        setGetAllOrderReversed(reversed) {
            getAllOrderReversed = reversed;
        },
        setWindowState(id, patch) {
            const target = windowList.find(w => w.id === id);
            if (target) {
                Object.assign(target, patch);
            }
        },
        addWindow(win) {
            windowList.push(structuredClone(win));
        },
        removeWindow(id) {
            windowList = windowList.filter(w => w.id !== id);
        },
        getWindow(id) {
            return windowList.find(w => w.id === id);
        },
        setDisplays(nextDisplays) {
            displayList = nextDisplays.map(d => structuredClone(d));
        },
    };
}

function makeDisplay(id, left, top, width, height, isPrimary = false, extra = {}) {
    return {
        id,
        isPrimary,
        isInternal: isPrimary,
        name: extra.name || (isPrimary ? "Built-in Display" : `External ${id}`),
        workArea: { left, top, width, height },
        bounds: { left, top, width, height },
        ...extra,
    };
}

function makeWindow(id, left, top, width, height, overrides = {}) {
    return {
        id,
        left,
        top,
        width,
        height,
        state: "normal",
        type: "normal",
        tabs: [{ url: "https://example.com/" }],
        ...overrides,
    };
}

describe("ChromeTileManager MV3 stability", () => {
    it("survives MV3 service worker termination without reshuffling slots or losing floating state", async () => {
        const localStorage = createFakeStorage();
        const sessionStorage = createFakeStorage();
        const env = createFakeChromeEnv({
            displays: [makeDisplay("d1", 0, 0, 1920, 1080, true)],
            windows: [
                makeWindow(1, 50, 50, 800, 600),
                makeWindow(2, 100, 100, 800, 600),
                makeWindow(3, 150, 150, 800, 600),
            ],
            localStorage,
            sessionStorage,
        });

        // Service Worker instance #1 tiles, swaps window 3 to main, and floats window 2.
        const sw1 = createChromeTileManager(env.chromeApi);
        await sw1.tileWindows();

        env.setFocusedWindowId(3);
        await sw1.handleCommand("120-swap-focused-win-main");

        env.setFocusedWindowId(2);
        await sw1.handleCommand("130-float-focused-win");

        const win3MainBounds = { ...env.getWindow(3) };
        const win1SecondaryBounds = { ...env.getWindow(1) };

        assert.strictEqual(win3MainBounds.left, 2, "Window 3 should be in the left main pane");
        assert.strictEqual(win1SecondaryBounds.left, 961, "Window 1 should be in the right secondary pane");

        // Simulate MV3 ~30s idle kill: discard sw1 and create brand new sw2,
        // while Chrome returns windows in reversed focus/Z-order.
        env.clearUpdateCalls();
        sessionStorage.resetSetCallCount();
        env.setGetAllOrderReversed(true);
        env.setFocusedWindowId(1);

        const sw2 = createChromeTileManager(env.chromeApi);
        await sw2.tileWindows();

        assert.strictEqual(
            env.updateCalls.length,
            0,
            "Restarted service worker on focus click must make ZERO window updates when slots already match",
        );
        assert.strictEqual(
            sessionStorage.getSetCallCount(),
            0,
            "No-op focus click after SW restart should avoid redundant session storage writes",
        );
        assert.strictEqual(
            env.getWindow(3).left,
            2,
            "Window 3 must remain in the main pane after SW restart",
        );
        assert.strictEqual(
            env.getWindow(1).left,
            961,
            "Window 1 must remain in the secondary pane after SW restart",
        );
    });

    it("does not trigger window updates when clicking repeatedly between windows", async () => {
        const env = createFakeChromeEnv({
            displays: [makeDisplay("d1", 0, 0, 1920, 1080, true)],
            windows: [
                makeWindow(10, 0, 0, 800, 600),
                makeWindow(20, 100, 100, 800, 600),
                makeWindow(30, 200, 200, 800, 600),
            ],
        });
        const manager = createChromeTileManager(env.chromeApi);
        await manager.tileWindows();
        assert.strictEqual(env.updateCalls.length, 3, "Initial tiling should place all 3 windows");

        env.clearUpdateCalls();
        for (const id of [20, 30, 10, 30, 20]) {
            env.setFocusedWindowId(id);
            env.setGetAllOrderReversed(id % 20 === 0);
            await manager.tileWindows();
        }
        assert.strictEqual(
            env.updateCalls.length,
            0,
            "Clicking between already-tiled windows should produce zero chrome.windows.update calls",
        );
    });

    it("avoids jitter loops when OS clamps a window's minimum width, while still honoring forced reevaluate", async () => {
        const env = createFakeChromeEnv({
            displays: [makeDisplay("d1", 0, 0, 1200, 800, true)],
            windows: [
                makeWindow(1, 0, 0, 700, 700),
                makeWindow(2, 100, 0, 700, 700),
                makeWindow(3, 200, 0, 700, 700),
            ],
            localStorage: createFakeStorage({ layout_d1: "Columns" }),
            minWidth: 500, // Layout requests ~395px, Chrome clamps to 500px
        });
        const manager = createChromeTileManager(env.chromeApi);
        await manager.tileWindows();

        assert.strictEqual(env.getWindow(1).width, 500, "Fake OS should clamp window 1 to minWidth=500");

        env.clearUpdateCalls();
        await manager.tileWindows();
        await manager.tileWindows();
        assert.strictEqual(
            env.updateCalls.length,
            0,
            "Subsequent focus events should skip updates when windows remain at recorded clamped bounds",
        );

        await manager.handleCommand("900-reevaluate-wins");
        assert.strictEqual(
            env.updateCalls.length,
            3,
            "Explicit 900-reevaluate-wins command should force updating all tiled windows",
        );
    });

    it("keeps multi-display windows on their own monitor and supports moveToDisplay cleanly", async () => {
        const env = createFakeChromeEnv({
            displays: [
                makeDisplay("d1", 0, 0, 1920, 1080, true),
                makeDisplay("d2", 1920, 0, 1920, 1080, false),
            ],
            windows: [
                makeWindow(1, 0, 0, 960, 1080),
                makeWindow(2, 960, 0, 960, 1080), // Flush against x=1920 border
                makeWindow(3, 1920, 0, 1920, 1080),
            ],
        });
        const manager = createChromeTileManager(env.chromeApi);
        await manager.tileWindows();

        assert.ok(env.getWindow(1).left < 1920, "Window 1 should stay on d1");
        assert.ok(env.getWindow(2).left < 1920, "Border-flush window 2 should stay on d1 and not jump to d2");
        assert.ok(env.getWindow(3).left >= 1920, "Window 3 should stay on d2");

        // Move focused window 2 from d1 to d2 (slot 0).
        env.setFocusedWindowId(2);
        await manager.handleCommand("111-move-focused-win-1-dsp-2");

        assert.strictEqual(
            env.getWindow(1).width,
            1916,
            "Remaining window 1 on d1 should expand to full d1 width",
        );
        assert.strictEqual(
            env.getWindow(2).left,
            1922,
            "Moved window 2 should become the main (left) pane on d2",
        );
        assert.strictEqual(
            env.getWindow(3).left,
            2881,
            "Existing window 3 on d2 should shift to the secondary (right) pane on d2",
        );
    });

    it("restores minimized windows back to their original slot instead of jumping to the end", async () => {
        const env = createFakeChromeEnv({
            displays: [makeDisplay("d1", 0, 0, 1920, 1080, true)],
            windows: [
                makeWindow(1, 0, 0, 600, 600),
                makeWindow(2, 100, 0, 600, 600),
                makeWindow(3, 200, 0, 600, 600),
            ],
        });
        const manager = createChromeTileManager(env.chromeApi);
        await manager.tileWindows();
        const originalWin1Left = env.getWindow(1).left;
        assert.strictEqual(originalWin1Left, 2, "Window 1 starts in main pane (slot 0)");

        // Minimize window 1.
        env.setWindowState(1, { state: "minimized" });
        await manager.tileWindows();
        assert.strictEqual(env.getWindow(2).left, 2, "Window 2 temporarily occupies main pane while window 1 is minimized");

        // Restore window 1.
        env.setWindowState(1, { state: "normal" });
        await manager.tileWindows();
        assert.strictEqual(env.getWindow(1).left, 2, "Restored window 1 should return to main pane (slot 0)");
        assert.strictEqual(env.getWindow(2).left, 961, "Window 2 should return to secondary pane");
    });

    it("handles floating and re-tiling multiple windows without clearing other floating windows", async () => {
        const env = createFakeChromeEnv({
            displays: [makeDisplay("d1", 0, 0, 1920, 1080, true)],
            windows: [
                makeWindow(1, 0, 0, 600, 600),
                makeWindow(2, 100, 0, 600, 600),
                makeWindow(3, 200, 0, 600, 600),
            ],
        });
        const manager = createChromeTileManager(env.chromeApi);
        await manager.tileWindows();

        env.setFocusedWindowId(1);
        await manager.handleCommand("130-float-focused-win");
        env.setFocusedWindowId(2);
        await manager.handleCommand("130-float-focused-win");

        assert.strictEqual(env.getWindow(3).width, 1916, "Only window 3 should be tiled when 1 and 2 are floating");

        // Re-tile window 1 only (regression test for old splice(indexOf(id, 1)) bug).
        env.setFocusedWindowId(1);
        await manager.handleCommand("131-tile-focused-win");

        const state = await manager.loadSessionState();
        assert.deepStrictEqual(
            state.excludedWindowIds,
            [2],
            "Re-tiling window 1 must leave window 2 floating",
        );
        assert.strictEqual(env.getWindow(1).left, 2, "Re-tiled window 1 should return to its original slot 0");
        assert.strictEqual(env.getWindow(3).left, 961, "Window 3 should share screen with re-tiled window 1");
    });

    it("applies split changes immediately and cycles layouts in both directions", async () => {
        const env = createFakeChromeEnv({
            displays: [makeDisplay("d1", 0, 0, 1920, 1080, true)],
            windows: [
                makeWindow(1, 0, 0, 600, 600),
                makeWindow(2, 100, 0, 600, 600),
            ],
        });
        const manager = createChromeTileManager(env.chromeApi);
        await manager.tileWindows();
        const initialMainWidth = env.getWindow(1).width;

        env.setFocusedWindowId(1);
        await manager.handleCommand("002-expand-main-pane");
        assert.ok(
            env.getWindow(1).width > initialMainWidth,
            "002-expand-main-pane should immediately widen the main pane",
        );

        await manager.handleCommand("001-shrink-main-pane");
        assert.strictEqual(
            env.getWindow(1).width,
            initialMainWidth,
            "001-shrink-main-pane should immediately return main pane to original width",
        );

        await manager.handleCommand("301-prev-layout");
        const storedAfterPrev = await env.localStorage.get("layout_d1");
        assert.strictEqual(
            storedAfterPrev.layout_d1,
            "Ultrawide",
            "301-prev-layout from Tall should wrap backward to Ultrawide",
        );

        await manager.handleCommand("300-next-layout");
        const storedAfterNext = await env.localStorage.get("layout_d1");
        assert.strictEqual(
            storedAfterNext.layout_d1,
            "Tall",
            "300-next-layout from Ultrawide should wrap forward to Tall",
        );
    });

    it("serializes and coalesces concurrent burst events cleanly", async () => {
        const env = createFakeChromeEnv({
            displays: [makeDisplay("d1", 0, 0, 1920, 1080, true)],
            windows: [
                makeWindow(1, 0, 0, 600, 600),
                makeWindow(2, 100, 0, 600, 600),
            ],
            updateDelayMs: 10,
        });
        const manager = createChromeTileManager(env.chromeApi);

        await Promise.all([
            manager.tileWindows(),
            manager.tileWindows(),
            manager.tileWindows(),
            manager.tileWindows(),
        ]);

        assert.strictEqual(
            env.updateCalls.length,
            2,
            "Concurrent burst of 4 tileWindows calls should coalesce cleanly and update each window once",
        );
    });

    it("stays disabled by default on non-ChromeOS until enabled in storage.local", async () => {
        const env = createFakeChromeEnv({
            os: "linux",
            displays: [makeDisplay("d1", 0, 0, 1920, 1080, true)],
            windows: [makeWindow(1, 50, 50, 600, 600)],
        });
        const manager = createChromeTileManager(env.chromeApi);
        await manager.tileWindows();
        assert.strictEqual(env.updateCalls.length, 0, "Extension should not tile by default on Linux");

        await env.localStorage.set({ enabled: true });
        await manager.handleMessage({ enabled: true });
        assert.strictEqual(env.updateCalls.length, 1, "Enabling via settings should immediately allow tiling");
    });

    it("continues tiling remaining windows if one window disappears mid-update", async () => {
        const env = createFakeChromeEnv({
            displays: [makeDisplay("d1", 0, 0, 1920, 1080, true)],
            windows: [
                makeWindow(1, 0, 0, 600, 600),
                makeWindow(2, 100, 0, 600, 600),
            ],
            failUpdateWindowIds: new Set([1]),
        });
        const manager = createChromeTileManager(env.chromeApi);
        await manager.tileWindows();

        assert.strictEqual(
            env.getWindow(2).left,
            961,
            "Window 2 should still be tiled even if window 1 closed mid-update",
        );
    });

    it("freezes tiling while dragging a torn-off tab to another window so target windows never jump", async () => {
        let nowMs = 1000;
        const scheduledTimers = new Map();
        let nextTimerId = 1;

        const env = createFakeChromeEnv({
            displays: [makeDisplay("d1", 0, 0, 1920, 1080, true)],
            windows: [
                makeWindow(1, 0, 0, 800, 600, {
                    tabs: [
                        { id: 101, index: 0, active: true, highlighted: true, title: "A1", url: "https://a.test" },
                        { id: 102, index: 1, active: false, highlighted: false, title: "A2", url: "https://a2.test" },
                    ],
                }),
                makeWindow(2, 960, 0, 800, 600, {
                    tabs: [{ id: 201, index: 0, active: true, highlighted: true, title: "B1", url: "https://b.test" }],
                }),
            ],
        });

        const manager = createChromeTileManager(env.chromeApi, {
            nowFn: () => nowMs,
            setTimeoutFn: (fn) => {
                const id = nextTimerId++;
                scheduledTimers.set(id, fn);
                return id;
            },
            clearTimeoutFn: (id) => {
                scheduledTimers.delete(id);
            },
        });

        await manager.tileWindows();
        env.clearUpdateCalls();

        // User tears tab 102 out of window 1 into temporary dragged window 99.
        manager.handleTabDetached(102, { oldWindowId: 1, oldPosition: 1 });
        nowMs += 20;
        const draggedWin = makeWindow(99, 400, 200, 800, 600, {
            tabs: [{ id: 102, index: 0, active: true, highlighted: true, title: "A2", url: "https://a2.test" }],
        });
        env.addWindow(draggedWin);
        await manager.handleWindowCreated(draggedWin);
        manager.handleTabAttached(102, { newWindowId: 99, newPosition: 0 });
        await manager.handleFocusChanged(99);

        // User moves mouse across the screen (bounds change repeatedly).
        nowMs += 300;
        manager.handleWindowBoundsChanged({ id: 99, left: 700, top: 200, width: 800, height: 600 });
        nowMs += 300;
        manager.handleWindowBoundsChanged({ id: 99, left: 1100, top: 200, width: 800, height: 600 });

        assert.strictEqual(
            manager.isWindowDragging(99),
            true,
            "Torn-off tab window 99 should be tracked as actively dragging",
        );
        assert.strictEqual(
            env.updateCalls.length,
            0,
            "Target windows 1 and 2 must NOT move or resize while the user is dragging a tab",
        );

        // User drops tab 102 onto window 2; Chrome removes temporary dragged window 99.
        env.removeWindow(99);
        await manager.handleWindowRemoved(99);

        assert.strictEqual(
            manager.isWindowDragging(99),
            false,
            "Dropping tab should clear dragging state for removed temporary window 99",
        );
        assert.strictEqual(
            env.updateCalls.length,
            0,
            "Dropping tab into existing window 2 should leave windows 1 and 2 completely undisturbed",
        );
    });

    it("tiles a torn-off tab window cleanly once the user releases it on the desktop", async () => {
        let nowMs = 5000;
        const scheduledTimers = new Map();
        let nextTimerId = 1;

        const env = createFakeChromeEnv({
            displays: [makeDisplay("d1", 0, 0, 1920, 1080, true)],
            windows: [
                makeWindow(1, 0, 0, 800, 600),
                makeWindow(2, 960, 0, 800, 600),
            ],
        });

        const manager = createChromeTileManager(env.chromeApi, {
            nowFn: () => nowMs,
            setTimeoutFn: (fn) => {
                const id = nextTimerId++;
                scheduledTimers.set(id, fn);
                return id;
            },
            clearTimeoutFn: (id) => {
                scheduledTimers.delete(id);
            },
        });

        await manager.tileWindows();
        env.clearUpdateCalls();

        manager.handleTabDetached(500, { oldWindowId: 1, oldPosition: 1 });
        nowMs += 15;
        const standaloneWin = makeWindow(50, 500, 250, 800, 600);
        env.addWindow(standaloneWin);
        await manager.handleWindowCreated(standaloneWin);

        assert.strictEqual(
            env.updateCalls.length,
            0,
            "Dragged window should not be tiled immediately before settle timer fires",
        );

        // Fire the settle timer (simulating user releasing mouse button).
        const timers = Array.from(scheduledTimers.values());
        scheduledTimers.clear();
        for (const fn of timers) {
            await fn();
        }

        assert.ok(
            env.updateCalls.length >= 2,
            "Once torn-off tab settles, it should be tiled cleanly alongside existing windows",
        );
        assert.strictEqual(
            env.getWindow(50).left,
            961,
            "Settled torn-off window 50 should take its secondary tile slot",
        );
    });

    it("moves multi-selected and pinned tabs via keyboard commands and detaches tabs to a new tile", async () => {
        const env = createFakeChromeEnv({
            displays: [makeDisplay("d1", 0, 0, 1920, 1080, true)],
            windows: [
                makeWindow(1, 0, 0, 800, 600, {
                    tabs: [
                        { id: 10, index: 0, pinned: true, highlighted: true, active: false, title: "Pinned", url: "https://p.test" },
                        { id: 11, index: 1, pinned: false, highlighted: true, active: true, title: "Active", url: "https://a.test" },
                        { id: 12, index: 2, pinned: false, highlighted: false, active: false, title: "Stay", url: "https://s.test" },
                    ],
                }),
                makeWindow(2, 960, 0, 800, 600, {
                    tabs: [
                        { id: 20, index: 0, pinned: false, highlighted: true, active: true, title: "Right", url: "https://r.test" },
                    ],
                }),
            ],
        });

        const manager = createChromeTileManager(env.chromeApi);
        await manager.tileWindows();

        // Move both highlighted tabs (10 pinned + 11 active) from window 1 -> window 2.
        env.setFocusedWindowId(1);
        await manager.handleCommand("401-move-tab-win-cw");

        assert.deepStrictEqual(
            env.getWindow(1).tabs.map(t => t.id),
            [12],
            "Only non-selected tab 12 should remain in source window 1",
        );
        assert.deepStrictEqual(
            env.getWindow(2).tabs.map(t => t.id),
            [20, 10, 11],
            "Both highlighted tabs should move in original order to destination window 2",
        );
        assert.strictEqual(
            env.getWindow(2).tabs.find(t => t.id === 10).pinned,
            true,
            "Pinned state should be restored on moved pinned tab 10",
        );
        assert.strictEqual(
            env.getWindow(2).tabs.find(t => t.id === 11).active,
            true,
            "Active moved tab 11 should be activated in destination window 2",
        );
        assert.strictEqual(
            env.getFocusedWindowId(),
            2,
            "Destination window 2 should be focused after moving tabs",
        );

        // Detach active tab 11 from window 2 into a brand-new tiled window.
        await manager.handleCommand("403-detach-tab-new-win");
        assert.strictEqual(
            env.windowCreateCalls.length,
            1,
            "403-detach-tab-new-win should create a new window for the detached tab",
        );
        const createdWin = env.getWindow(900);
        assert.ok(createdWin, "Newly detached window 900 should exist");
        assert.strictEqual(
            createdWin.left,
            961,
            "Detached window 900 should be tiled immediately without drag deferral",
        );
    });

    it("serves popup state and handles 1-click tab moves even when auto-tiling is disabled", async () => {
        const env = createFakeChromeEnv({
            os: "linux",
            displays: [makeDisplay("d1", 0, 0, 1920, 1080, true)],
            windows: [
                makeWindow(1, 0, 0, 960, 1080, {
                    tabs: [
                        { id: 10, index: 0, highlighted: true, active: true, title: "Docs", url: "https://docs.test" },
                        { id: 11, index: 1, highlighted: false, active: false, title: "Mail", url: "https://mail.test" },
                    ],
                }),
                makeWindow(2, 960, 0, 960, 1080, {
                    tabs: [
                        { id: 20, index: 0, highlighted: true, active: true, title: "GitHub", url: "https://github.com" },
                    ],
                }),
            ],
        });

        const manager = createChromeTileManager(env.chromeApi);
        const state = await manager.handleMessage({ type: "GET_POPUP_STATE", windowId: 1 });

        assert.strictEqual(state.ok, true, "GET_POPUP_STATE should succeed");
        assert.strictEqual(state.enabled, false, "Popup state should report enabled=false on Linux by default");
        assert.strictEqual(state.canDetach, true, "Window 1 with 2 tabs should allow detaching active tab");
        assert.strictEqual(state.displays[0].windows.length, 2, "Popup state should include both windows");
        assert.strictEqual(state.displays[0].windows[0].title, "Docs", "Popup should report active tab title for slot 1");
        assert.strictEqual(state.displays[0].windows[1].slotNumber, 2, "Popup should number second tile as slot 2");

        const moveRes = await manager.handleMessage({
            type: "MOVE_TABS_TO_WINDOW",
            sourceWindowId: 1,
            targetWindowId: 2,
        });
        assert.strictEqual(moveRes.ok, true, "Popup MOVE_TABS_TO_WINDOW should move tab even when auto-tiling is disabled");
        assert.deepStrictEqual(
            env.getWindow(2).tabs.map(t => t.id),
            [20, 10],
            "Tab 10 should move into window 2 via popup action",
        );
    });

    it("restores tiled, floating, and maximized windows to external monitor after power-off/on and SW restart", async () => {
        let nowMs = 10000;
        const localStorage = createFakeStorage({ layout_d_ext: "Ultrawide", split_pct_d_ext: 0.6 });
        const sessionStorage = createFakeStorage();

        const laptop = makeDisplay("d_laptop", 0, 0, 1440, 900, true, { isInternal: true, name: "Built-in" });
        const ext = makeDisplay("d_ext", 1440, 0, 3440, 1400, false, { isInternal: false, name: "DELL U3421WE" });

        const env = createFakeChromeEnv({
            displays: [laptop, ext],
            windows: [
                makeWindow(1, 0, 0, 700, 880),
                makeWindow(2, 720, 0, 700, 880),
                makeWindow(3, 2100, 0, 2000, 1400),
                makeWindow(4, 1450, 0, 680, 1400),
                makeWindow(5, 4200, 0, 680, 1400),
                makeWindow(6, 1640, 120, 900, 700), // Will be floated on d_ext
                makeWindow(7, 1440, 0, 3440, 1400, { state: "maximized" }),
            ],
            localStorage,
            sessionStorage,
        });

        const sw1 = createChromeTileManager(env.chromeApi, { nowFn: () => nowMs });
        await sw1.tileWindows();

        // Float window 6 on d_ext at offset (200, 120) relative to d_ext.workArea.
        env.setFocusedWindowId(6);
        await sw1.handleCommand("130-float-focused-win");
        env.setWindowState(6, { left: 1640, top: 120, width: 900, height: 700 });
        nowMs += 5000;
        await sw1.tileWindows();

        // Swap window 5 into center main slot of d_ext so slot order is custom: [5, 4, 3].
        env.setFocusedWindowId(5);
        await sw1.handleCommand("120-swap-focused-win-main");
        nowMs += 5000;
        await sw1.tileWindows();

        // External monitor powers off: ChromeOS dumps ALL windows onto laptop (0..1440).
        nowMs += 10000;
        env.setDisplays([laptop]);
        for (const id of [3, 4, 5, 6, 7]) {
            env.setWindowState(id, { left: 40, top: 40, width: 1000, height: 800 });
        }
        await sw1.tileWindows();

        assert.ok(env.getWindow(5).left < 1440, "While monitor is off, window 5 should be tiled onto laptop");
        assert.ok(env.getWindow(3).left < 1440, "While monitor is off, window 3 should be tiled onto laptop");

        // While monitor is off, user closes window 4 and opens new window 8 on laptop.
        nowMs += 5000;
        env.removeWindow(4);
        env.addWindow(makeWindow(8, 200, 100, 800, 700));
        await sw1.tileWindows();

        // Simulate 30-minute sleep (MV3 SW killed and restarted fresh) when monitor powers back on!
        nowMs += 1800000;
        env.setDisplays([laptop, ext]);
        const sw2 = createChromeTileManager(env.chromeApi, { nowFn: () => nowMs });
        await sw2.tileWindows();

        // Windows 5 (slot 0 = center) and 3 (slot 1 = left) return to d_ext in exact order!
        assert.ok(env.getWindow(5).left >= 1440, "Window 5 must automatically return to external monitor");
        assert.ok(env.getWindow(3).left >= 1440, "Window 3 must automatically return to external monitor");
        assert.ok(
            env.getWindow(3).left < env.getWindow(5).left,
            "In Ultrawide layout, restored slot 0 (win 5, center) should be to the right of slot 1 (win 3, left)",
        );

        // Floating window 6 returns to d_ext at its saved relative offset (1440+200, 0+120).
        assert.strictEqual(env.getWindow(6).left, 1640, "Floating window 6 should return to its saved x on d_ext");
        assert.strictEqual(env.getWindow(6).top, 120, "Floating window 6 should return to its saved y on d_ext");

        // Maximized window 7 returns to d_ext and stays maximized.
        assert.ok(env.getWindow(7).left >= 1440, "Maximized window 7 should return to d_ext");
        assert.strictEqual(env.getWindow(7).state, "maximized", "Maximized window 7 should stay maximized");

        // Original laptop windows 1 & 2 AND newly opened window 8 stay on laptop.
        assert.ok(env.getWindow(1).left < 1440, "Window 1 should remain on laptop");
        assert.ok(env.getWindow(2).left < 1440, "Window 2 should remain on laptop");
        assert.ok(env.getWindow(8).left < 1440, "Window 8 opened during sleep should stay on laptop");
    });

    it("restores windows and migrates display layout settings even when ChromeOS allocates a new display ID on wake", async () => {
        let nowMs = 10000;
        const localStorage = createFakeStorage({
            layout_ext_v1: "Ultrawide",
            main_wins_ext_v1: 1,
            split_pct_ext_v1: 0.6,
        });
        const sessionStorage = createFakeStorage();

        const laptop = makeDisplay("laptop", 0, 0, 1440, 900, true, { isInternal: true, name: "Built-in" });
        const extV1 = makeDisplay("ext_v1", 1440, 0, 3440, 1400, false, { isInternal: false, name: "DELL U3421WE" });

        const env = createFakeChromeEnv({
            displays: [laptop, extV1],
            windows: [
                makeWindow(1, 0, 0, 1440, 900),
                makeWindow(2, 2000, 0, 1800, 1400),
                makeWindow(3, 1450, 0, 680, 1400),
            ],
            localStorage,
            sessionStorage,
        });

        const manager = createChromeTileManager(env.chromeApi, { nowFn: () => nowMs });
        await manager.tileWindows();

        // Monitor powers off -> laptop only.
        nowMs += 10000;
        env.setDisplays([laptop]);
        env.setWindowState(2, { left: 10, top: 10, width: 700, height: 800 });
        env.setWindowState(3, { left: 720, top: 10, width: 700, height: 800 });
        await manager.tileWindows();

        // Monitor powers back on with brand-new ID "ext_v2" but same name & resolution!
        nowMs += 10000;
        const extV2 = makeDisplay("ext_v2", 1440, 0, 3440, 1400, false, { isInternal: false, name: "DELL U3421WE" });
        env.setDisplays([laptop, extV2]);
        await manager.tileWindows();

        assert.ok(env.getWindow(2).left >= 1440, "Window 2 should return to reconnected monitor with new ID ext_v2");
        assert.ok(env.getWindow(3).left >= 1440, "Window 3 should return to reconnected monitor with new ID ext_v2");

        const migrated = await localStorage.get(["layout_ext_v2", "split_pct_ext_v2"]);
        assert.strictEqual(migrated.layout_ext_v2, "Ultrawide", "Ultrawide layout should migrate from ext_v1 to ext_v2");
        assert.strictEqual(migrated.split_pct_ext_v2, 0.6, "Split percentage should migrate from ext_v1 to ext_v2");
    });

    it("restores windows cleanly even when OS evacuates them to laptop 50ms before removing the display", async () => {
        let nowMs = 10000;
        const laptop = makeDisplay("laptop", 0, 0, 1440, 900, true, { isInternal: true, name: "Built-in" });
        const ext = makeDisplay("ext", 1440, 0, 2560, 1400, false, { isInternal: false, name: "LG 27" });

        const env = createFakeChromeEnv({
            displays: [laptop, ext],
            windows: [
                makeWindow(1, 0, 0, 1440, 900),
                makeWindow(2, 1440, 0, 1280, 1400),
                makeWindow(3, 2720, 0, 1280, 1400),
            ],
        });

        const manager = createChromeTileManager(env.chromeApi, { nowFn: () => nowMs });
        await manager.tileWindows();

        // Teardown race: at t=20000 OS evacuates wins 2 & 3 onto laptop while ext is still in getInfo().
        nowMs = 20000;
        env.setWindowState(2, { left: 10, top: 10, width: 700, height: 800 });
        env.setWindowState(3, { left: 720, top: 10, width: 700, height: 800 });
        await manager.tileWindows();

        // 50ms later, ext disappears from getInfo().
        nowMs = 20050;
        env.setDisplays([laptop]);
        await manager.tileWindows();

        // Later, ext powers back on.
        nowMs = 60000;
        env.setDisplays([laptop, ext]);
        await manager.tileWindows();

        assert.ok(env.getWindow(2).left >= 1440, "Window 2 should restore to ext despite OS teardown race");
        assert.ok(env.getWindow(3).left >= 1440, "Window 3 should restore to ext despite OS teardown race");
        assert.ok(env.getWindow(1).left < 1440, "Window 1 should remain on laptop");
    });

    it("restores a partially reconnected display (3 -> 1 -> 2 monitors) via per-display snapshot", async () => {
        let nowMs = 10000;
        const laptop = makeDisplay("laptop", 0, 0, 1440, 900, true, { isInternal: true, name: "Built-in" });
        const leftMon = makeDisplay("left", -1920, 0, 1920, 1080, false, { isInternal: false, name: "Left Mon" });
        const rightMon = makeDisplay("right", 1440, 0, 2560, 1400, false, { isInternal: false, name: "Right Mon" });

        const env = createFakeChromeEnv({
            displays: [laptop, leftMon, rightMon],
            windows: [
                makeWindow(1, 0, 0, 1440, 900),
                makeWindow(2, -1900, 0, 1900, 1080),
                makeWindow(3, 1450, 0, 2500, 1400),
            ],
        });

        const manager = createChromeTileManager(env.chromeApi, { nowFn: () => nowMs });
        await manager.tileWindows();

        // Both external monitors power off -> laptop only.
        nowMs += 10000;
        env.setDisplays([laptop]);
        env.setWindowState(2, { left: 20, top: 20, width: 700, height: 800 });
        env.setWindowState(3, { left: 720, top: 20, width: 700, height: 800 });
        await manager.tileWindows();

        // Only rightMon powers back on (unseen 2-monitor combo {laptop, rightMon}).
        nowMs += 10000;
        env.setDisplays([laptop, rightMon]);
        await manager.tileWindows();

        assert.ok(env.getWindow(3).left >= 1440, "Window 3 should restore back to rightMon on partial reconnect");
        assert.ok(env.getWindow(1).left < 1440 && env.getWindow(1).left >= 0, "Window 1 should stay on laptop");
        assert.ok(env.getWindow(2).left < 1440 && env.getWindow(2).left >= 0, "Window 2 from still-off leftMon stays on laptop");
    });
});
