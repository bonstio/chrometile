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

function makeDisplay(id, left, top, width, height, isPrimary = false) {
    return {
        id,
        isPrimary,
        workArea: { left, top, width, height },
        bounds: { left, top, width, height },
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
});
