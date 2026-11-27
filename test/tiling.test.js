import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { DenyList } from "../src/options/deny_list.js";
import {
    Change,
    LAYOUTS,
    Rotation,
    WindowState,
    assignDisplaySignatures,
    boundsMatch,
    captureTopologySnapshot,
    computeDisplayPlan,
    computeLayoutBounds,
    computeNextLayout,
    computeNextMainWins,
    computeNextSplitPct,
    computeOverlapArea,
    computeRotatedFocusWindowId,
    computeTabMoveTargetWindowId,
    filterUsableDisplays,
    findDisplayForWindow,
    getTopologyKey,
    isInSingleTabIgnoreList,
    isTileableWindow,
    moveWindowToDisplayOrder,
    normalizeDisplaySettings,
    parseMargin,
    planDisplayTopologyTransition,
    reconcileDisplayState,
    recordTopologySnapshots,
    rotateWindowInOrder,
    selectTabsToMove,
    shouldUpdateWindowBounds,
    swapWindowWithMainInOrder,
    updateExcludedWindowIds,
} from "../src/tiling.js";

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

describe("LAYOUTS geometry and overhang protection", () => {
    const areas = [
        { name: "1080p primary", area: { left: 0, top: 0, width: 1920, height: 1080 } },
        { name: "offset secondary", area: { left: 1920, top: 0, width: 2560, height: 1400 } },
        { name: "odd-width ultrawide", area: { left: 0, top: 0, width: 3439, height: 1441 } },
    ];

    for (const layoutName of LAYOUTS.keys()) {
        it(`${layoutName} keeps all windows strictly within display workArea for 1..7 windows`, () => {
            for (const { name, area } of areas) {
                for (const margin of [0, 2, 10]) {
                    for (let count = 1; count <= 7; count++) {
                        for (const mainWins of [1, 2, 4]) {
                            for (let index = 0; index < count; index++) {
                                const b = computeLayoutBounds(layoutName, index, count, mainWins, area, margin, 0.5);
                                assert.ok(
                                    Number.isInteger(b.left) && Number.isInteger(b.top)
                                        && Number.isInteger(b.width) && Number.isInteger(b.height),
                                    `${layoutName} (${name}, n=${count}, i=${index}) should return integer bounds`,
                                );
                                assert.ok(
                                    b.left >= area.left,
                                    `${layoutName} (${name}, n=${count}, i=${index}) left ${b.left} should be >= ${area.left}`,
                                );
                                assert.ok(
                                    b.top >= area.top,
                                    `${layoutName} (${name}, n=${count}, i=${index}) top ${b.top} should be >= ${area.top}`,
                                );
                                assert.ok(
                                    b.left + b.width <= area.left + area.width - margin,
                                    `${layoutName} (${name}, n=${count}, i=${index}) right ${b.left + b.width} should not overhang ${area.left + area.width - margin}`,
                                );
                                assert.ok(
                                    b.top + b.height <= area.top + area.height - margin,
                                    `${layoutName} (${name}, n=${count}, i=${index}) bottom ${b.top + b.height} should not overhang ${area.top + area.height - margin}`,
                                );
                                assert.ok(
                                    b.width >= 1 && b.height >= 1,
                                    `${layoutName} (${name}, n=${count}, i=${index}) should have positive dimensions`,
                                );
                            }
                        }
                    }
                }
            }
        });
    }

    it("Tall fills full height when mWindowCount exceeds windowCount", () => {
        const area = { left: 0, top: 0, width: 1920, height: 1080 };
        const single = computeLayoutBounds("Tall", 0, 1, 3, area, 2, 0.5);
        assert.deepStrictEqual(
            single,
            { top: 2, left: 2, width: 1916, height: 1076 },
            "Single window in Tall with mainWins=3 should fill full workArea minus margins",
        );
    });

    it("Ultrawide places window 0 in center and alternates left/right side windows", () => {
        const area = { left: 0, top: 0, width: 3440, height: 1400 };
        const center = computeLayoutBounds("Ultrawide", 0, 3, 1, area, 2, 0.6);
        const left = computeLayoutBounds("Ultrawide", 1, 3, 1, area, 2, 0.6);
        const right = computeLayoutBounds("Ultrawide", 2, 3, 1, area, 2, 0.6);

        assert.ok(
            left.left < center.left && center.left < right.left,
            "Ultrawide should place left < center < right horizontally",
        );
        assert.ok(
            left.left + left.width <= center.left,
            "Ultrawide left pane should not overlap center pane",
        );
        assert.ok(
            center.left + center.width <= right.left,
            "Ultrawide center pane should not overlap right pane",
        );
    });
});

describe("Single-display ownership (findDisplayForWindow)", () => {
    const leftDisplay = makeDisplay("d1", 0, 0, 1920, 1080, true);
    const rightDisplay = makeDisplay("d2", 1920, 0, 1920, 1080, false);
    const displays = [leftDisplay, rightDisplay];

    it("assigns a window flush against the shared monitor border solely to the left display", () => {
        const flushWin = makeWindow(1, 960, 0, 960, 1080);
        assert.strictEqual(
            computeOverlapArea(flushWin, rightDisplay.workArea),
            0,
            "Flush window should have zero overlap area with adjacent right display",
        );
        const owner = findDisplayForWindow(flushWin, displays);
        assert.strictEqual(
            owner.id,
            "d1",
            "Window flush with right edge of d1 must be owned exclusively by d1",
        );
    });

    it("assigns a slightly overhanging window to the display with largest overlap", () => {
        // Window is 900px on d1 and overhangs 60px into d2 (e.g. from OS min-width clamp).
        const overhangingWin = makeWindow(2, 1020, 10, 960, 1000);
        const owner = findDisplayForWindow(overhangingWin, displays);
        assert.strictEqual(
            owner.id,
            "d1",
            "Window mostly on d1 with slight overhang into d2 should remain on d1",
        );
    });

    it("assigns a window dragged mostly onto d2 to d2", () => {
        const movedWin = makeWindow(3, 1800, 10, 960, 1000);
        const owner = findDisplayForWindow(movedWin, displays);
        assert.strictEqual(
            owner.id,
            "d2",
            "Window with majority overlap on d2 should be assigned to d2",
        );
    });

    it("falls back to nearest display for off-screen windows", () => {
        const offscreenWin = makeWindow(4, 4200, 100, 800, 600);
        const owner = findDisplayForWindow(offscreenWin, displays);
        assert.strictEqual(
            owner.id,
            "d2",
            "Off-screen window past d2 should fall back to nearest display d2",
        );
    });
});

describe("Window filtering and single-tab deny list", () => {
    const denyList = DenyList.parse(DenyList.defaults());

    it("ignores Google Meet PiP (about:blank), CRD, pending CRD, and DevTools windows", () => {
        const meetPip = makeWindow(1, 0, 0, 400, 300, { tabs: [{ url: "about:blank" }] });
        const crdLoaded = makeWindow(2, 0, 0, 800, 600, {
            tabs: [{ url: "https://remotedesktop.google.com/access/session/123" }],
        });
        const crdPending = makeWindow(3, 0, 0, 800, 600, {
            tabs: [{ url: "", pendingUrl: "https://remotedesktop.google.com/access" }],
        });
        const devtoolsWin = makeWindow(4, 0, 0, 800, 600, { type: "devtools", tabs: [] });

        assert.strictEqual(
            isInSingleTabIgnoreList(meetPip, denyList),
            true,
            "Single-tab about:blank window should match deny list",
        );
        assert.strictEqual(
            isInSingleTabIgnoreList(crdLoaded, denyList),
            true,
            "Single-tab CRD window should match deny list",
        );
        assert.strictEqual(
            isInSingleTabIgnoreList(crdPending, denyList),
            true,
            "Single-tab window with pendingUrl matching CRD should be ignored immediately",
        );
        assert.strictEqual(
            isTileableWindow(devtoolsWin, new Set(), denyList),
            false,
            "Detached DevTools window should not be tileable",
        );
    });

    it("does not crash when tab.url is undefined and does not ignore multi-tab windows or pending normal navigations", () => {
        const undefinedUrl = makeWindow(10, 0, 0, 800, 600, { tabs: [{}] });
        const multiTabWithCrd = makeWindow(11, 0, 0, 800, 600, {
            tabs: [
                { url: "https://remotedesktop.google.com/" },
                { url: "https://example.com/" },
            ],
        });
        const navigatingFromBlank = makeWindow(12, 0, 0, 800, 600, {
            tabs: [{ url: "about:blank", pendingUrl: "https://example.com/" }],
        });
        const pwaWindow = makeWindow(13, 0, 0, 800, 600, {
            type: "app",
            tabs: [{ url: "https://mail.google.com/" }],
        });

        assert.strictEqual(
            isTileableWindow(undefinedUrl, new Set(), denyList),
            true,
            "Window with undefined tab.url should not throw and should be tileable",
        );
        assert.strictEqual(
            isTileableWindow(multiTabWithCrd, new Set(), denyList),
            true,
            "Multi-tab window containing a deny-listed tab should still be tiled",
        );
        assert.strictEqual(
            isTileableWindow(navigatingFromBlank, new Set(), denyList),
            true,
            "Window navigating from about:blank to a normal pendingUrl should be tiled",
        );
        assert.strictEqual(
            isTileableWindow(pwaWindow, new Set(), denyList),
            true,
            "ChromeOS PWA app window should remain tileable",
        );
    });
});

describe("State reconciliation and slot preservation", () => {
    const d1 = makeDisplay("d1", 0, 0, 1920, 1080, true);
    const d2 = makeDisplay("d2", 1920, 0, 1920, 1080, false);
    const denyList = DenyList.parse(DenyList.defaults());

    it("preserves stored window order regardless of chrome.windows.getAll() ordering", () => {
        const session = {
            windowOrderByDisplay: { d1: [30, 10, 20] },
            excludedWindowIds: [],
            lastAppliedBounds: {},
        };
        const openWindows = [
            makeWindow(20, 100, 100, 600, 600),
            makeWindow(10, 100, 100, 600, 600),
            makeWindow(30, 100, 100, 600, 600),
        ];

        const result = reconcileDisplayState([d1], openWindows, session, denyList);
        assert.deepStrictEqual(
            result.activeWindowsByDisplay.d1.map(w => w.id),
            [30, 10, 20],
            "Stored order [30, 10, 20] must not reshuffle when getAll returns [20, 10, 30]",
        );
    });

    it("appends newly opened windows in ascending ID order regardless of getAll order", () => {
        const openWindows = [
            makeWindow(55, 100, 100, 600, 600),
            makeWindow(12, 100, 100, 600, 600),
            makeWindow(33, 100, 100, 600, 600),
        ];
        const result = reconcileDisplayState([d1], openWindows, {}, denyList);
        assert.deepStrictEqual(
            result.windowOrderByDisplay.d1,
            [12, 33, 55],
            "Unordered windows should be appended in deterministic ascending window ID order",
        );
    });

    it("retains a minimized window's original display and slot when restored", () => {
        const session = {
            windowOrderByDisplay: { d1: [1], d2: [2, 3, 4] },
            excludedWindowIds: [],
            lastAppliedBounds: {},
        };

        // Window 2 is minimized and reports (0, 0) bounds that look like d1.
        const minimizedPass = reconcileDisplayState(
            [d1, d2],
            [
                makeWindow(1, 10, 10, 900, 1000),
                makeWindow(2, 0, 0, 100, 100, { state: "minimized" }),
                makeWindow(3, 1930, 10, 900, 1000),
                makeWindow(4, 2880, 10, 900, 1000),
            ],
            session,
            denyList,
        );

        assert.deepStrictEqual(
            minimizedPass.activeWindowsByDisplay.d2.map(w => w.id),
            [3, 4],
            "Minimized window 2 should be omitted from active tiling on d2",
        );
        assert.deepStrictEqual(
            minimizedPass.windowOrderByDisplay.d2,
            [2, 3, 4],
            "Minimized window 2 should keep its remembered slot 0 on d2",
        );

        // Now restore window 2 back to normal state on d2.
        const restoredPass = reconcileDisplayState(
            [d1, d2],
            [
                makeWindow(1, 10, 10, 900, 1000),
                makeWindow(2, 1930, 10, 900, 1000, { state: "normal" }),
                makeWindow(3, 1930, 10, 900, 1000),
                makeWindow(4, 2880, 10, 900, 1000),
            ],
            minimizedPass,
            denyList,
        );

        assert.deepStrictEqual(
            restoredPass.activeWindowsByDisplay.d2.map(w => w.id),
            [2, 3, 4],
            "Restored window 2 should return to its original slot 0 on d2 instead of jumping to the end",
        );
    });

    it("prunes closed windows from order, floating list, and lastAppliedBounds", () => {
        const session = {
            windowOrderByDisplay: { d1: [1, 2, 3] },
            excludedWindowIds: [2, 99],
            lastAppliedBounds: {
                "1": { requested: { left: 2, top: 2, width: 956, height: 1076 }, actual: { left: 2, top: 2, width: 956, height: 1076 } },
                "3": { requested: { left: 960, top: 2, width: 956, height: 1076 }, actual: { left: 960, top: 2, width: 956, height: 1076 } },
            },
        };
        const result = reconcileDisplayState([d1], [makeWindow(1, 2, 2, 956, 1076)], session, denyList);
        assert.deepStrictEqual(result.windowOrderByDisplay.d1, [1], "Closed windows 2 and 3 should be pruned from order");
        assert.deepStrictEqual(result.excludedWindowIds, [], "Closed floating windows should be pruned");
        assert.deepStrictEqual(Object.keys(result.lastAppliedBounds), ["1"], "Closed window bounds cache should be pruned");
    });
});

describe("Diffed bounds updates and OS clamping", () => {
    it("skips updates when window already matches target or matches clamped actual bounds", () => {
        const target = { left: 2, top: 2, width: 450, height: 1076 };
        const matchingWin = makeWindow(1, 2, 2, 450, 1076);
        assert.strictEqual(
            shouldUpdateWindowBounds(matchingWin, target, undefined, false),
            false,
            "Exact matching bounds should skip update",
        );

        const clampedActual = { left: 2, top: 2, width: 500, height: 1076 };
        const clampedWin = makeWindow(1, 2, 2, 500, 1076);
        const lastApplied = { requested: target, actual: clampedActual };
        assert.strictEqual(
            shouldUpdateWindowBounds(clampedWin, target, lastApplied, false),
            false,
            "Window still at OS-clamped bounds for the same requested target should skip update",
        );
        assert.strictEqual(
            shouldUpdateWindowBounds(clampedWin, target, lastApplied, true),
            true,
            "Forced reevaluation should always update even when clamped bounds match",
        );

        const draggedWin = makeWindow(1, 200, 100, 500, 1076);
        assert.strictEqual(
            shouldUpdateWindowBounds(draggedWin, target, lastApplied, false),
            true,
            "Manually dragged window should be updated back to target bounds",
        );
    });

    it("computeDisplayPlan emits zero updates for an already-tiled display", () => {
        const d1 = makeDisplay("d1", 0, 0, 1920, 1080, true);
        const settings = normalizeDisplaySettings({}, "d1");
        const b0 = computeLayoutBounds(settings.layout, 0, 2, settings.mainWins, d1.workArea, 2, settings.splitPct);
        const b1 = computeLayoutBounds(settings.layout, 1, 2, settings.mainWins, d1.workArea, 2, settings.splitPct);

        const plan = computeDisplayPlan(
            d1,
            [
                makeWindow(1, b0.left, b0.top, b0.width, b0.height),
                makeWindow(2, b1.left, b1.top, b1.width, b1.height),
            ],
            settings,
            2,
            {},
            false,
        );
        assert.deepStrictEqual(plan, [], "Already-tiled windows should produce zero updates");
        assert.strictEqual(boundsMatch(b0, b0), true, "boundsMatch should confirm identical rects match");
    });
});

describe("Settings normalization and command transition helpers", () => {
    it("sanitizes null/corrupt local settings cleanly without clobbering", () => {
        const normalized = normalizeDisplaySettings(
            { layout_d1: null, main_wins_d1: 0, split_pct_d1: null },
            "d1",
        );
        assert.deepStrictEqual(
            normalized,
            { layout: "Tall", mainWins: 1, splitPct: 0.5 },
            "Null/invalid stored display settings should fall back to safe defaults",
        );
        assert.strictEqual(parseMargin("not-a-number"), 2, "Invalid margin string should default to 2");
        assert.strictEqual(parseMargin("-5"), 2, "Negative margin should default to 2");
        assert.strictEqual(parseMargin("8"), 8, "Valid margin string should parse cleanly");
    });

    it("cycles layouts cleanly both forward and backward with wraparound", () => {
        assert.strictEqual(computeNextLayout("Tall", Change.INCREASE), "Wide", "Next layout from Tall should be Wide");
        assert.strictEqual(computeNextLayout("Ultrawide", Change.INCREASE), "Tall", "Next layout from Ultrawide should wrap to Tall");
        assert.strictEqual(computeNextLayout("Tall", Change.DECREASE), "Ultrawide", "Prev layout from Tall should wrap to Ultrawide");
        assert.strictEqual(computeNextLayout("Wide", Change.DECREASE), "Tall", "Prev layout from Wide should be Tall");
    });

    it("clamps split percentages without floating-point drift", () => {
        assert.strictEqual(computeNextSplitPct(0.5, Change.INCREASE), 0.55, "Expanding split from 0.5 should yield 0.55");
        assert.strictEqual(computeNextSplitPct(0.5, Change.DECREASE), 0.45, "Shrinking split from 0.5 should yield 0.45");
        assert.strictEqual(computeNextSplitPct(0.1, Change.DECREASE), 0.1, "Split should clamp at 0.1 minimum");
        assert.strictEqual(computeNextSplitPct(0.9, Change.INCREASE), 0.9, "Split should clamp at 0.9 maximum");
        assert.strictEqual(computeNextMainWins(1, 3, Change.INCREASE), 2, "Main wins should increment up to activeCount");
        assert.strictEqual(computeNextMainWins(3, 3, Change.INCREASE), 3, "Main wins should not exceed activeCount");
        assert.strictEqual(computeNextMainWins(1, 3, Change.DECREASE), 1, "Main wins should not drop below 1");
    });

    it("rotates focus, rotates windows, swaps main, moves displays, and floats/tiles cleanly", () => {
        assert.strictEqual(
            computeRotatedFocusWindowId([10, 20, 30], 10, Rotation.CCW),
            30,
            "CCW focus rotation from slot 0 should wrap to last active window",
        );
        assert.strictEqual(
            computeRotatedFocusWindowId([], 10, Rotation.CW),
            null,
            "Focus rotation with no active windows should return null",
        );

        // Window 99 is minimized in slot 1; rotating active windows [10, 20, 30] keeps 99 untouched.
        assert.deepStrictEqual(
            rotateWindowInOrder([10, 99, 20, 30], [10, 20, 30], 20, Rotation.CW),
            [10, 99, 30, 20],
            "Window rotation should swap adjacent active windows without disturbing hidden slots",
        );
        assert.deepStrictEqual(
            swapWindowWithMainInOrder([10, 99, 20, 30], [10, 20, 30], 30),
            [30, 99, 20, 10],
            "Swap with main should swap focused active window with first active window",
        );
        assert.deepStrictEqual(
            swapWindowWithMainInOrder([10], [10], 999),
            [10],
            "Swap with main should not corrupt order if focused window is not tiled",
        );
        assert.deepStrictEqual(
            moveWindowToDisplayOrder({ d1: [10, 20], d2: [30] }, 20, "d2"),
            { d1: [10], d2: [20, 30] },
            "Moving window 20 to d2 should remove from d1 and prepend to d2",
        );

        const floated = updateExcludedWindowIds([10], 20, WindowState.FLOATING);
        assert.deepStrictEqual(floated, [10, 20], "Floating window 20 should append to excluded list");
        const retiledFirst = updateExcludedWindowIds([10, 20, 30], 10, WindowState.TILED);
        assert.deepStrictEqual(
            retiledFirst,
            [20, 30],
            "Re-tiling window at index 0 should remove only window 10 and keep 20 and 30 floating",
        );
    });

    it("selects tab-move targets within a display and across displays when a display has 1 window", () => {
        const d1 = makeDisplay("d1", 0, 0, 1920, 1080, true);
        const d2 = makeDisplay("d2", 1920, 0, 1920, 1080, false);

        const sameDisplayActive = {
            d1: [makeWindow(10, 0, 0, 960, 1080), makeWindow(20, 960, 0, 960, 1080)],
            d2: [makeWindow(30, 1920, 0, 1920, 1080)],
        };
        assert.strictEqual(
            computeTabMoveTargetWindowId([d1, d2], sameDisplayActive, "d1", 10, Rotation.CW),
            20,
            "CW tab move on d1 should target the next tiled window on d1",
        );
        assert.strictEqual(
            computeTabMoveTargetWindowId([d1, d2], sameDisplayActive, "d1", 10, Rotation.CCW),
            20,
            "CCW tab move from slot 0 should wrap to the last tiled window on d1",
        );
        assert.strictEqual(
            computeTabMoveTargetWindowId([d1, d2], sameDisplayActive, "d2", 30, Rotation.CW),
            10,
            "CW tab move from a 1-window display should fall back to cycling across displays",
        );

        const singleWin = { d1: [makeWindow(10, 0, 0, 1920, 1080)] };
        assert.strictEqual(
            computeTabMoveTargetWindowId([d1], singleWin, "d1", 10, Rotation.CW),
            null,
            "Tab move with only 1 tiled window total should return null",
        );

        const selected = selectTabsToMove([
            { id: 102, index: 2, highlighted: true, active: false },
            { id: 100, index: 0, highlighted: false, active: false },
            { id: 101, index: 1, highlighted: true, active: true },
        ]);
        assert.deepStrictEqual(
            selected.map(t => t.id),
            [101, 102],
            "selectTabsToMove should return highlighted tabs sorted in ascending index order",
        );
    });

    it("excludes transient dragging windows without persisting them to excludedWindowIds", () => {
        const d1 = makeDisplay("d1", 0, 0, 1920, 1080, true);
        const result = reconcileDisplayState(
            [d1],
            [
                makeWindow(1, 0, 0, 960, 1080),
                makeWindow(2, 960, 0, 960, 1080),
                makeWindow(99, 500, 300, 800, 600),
            ],
            { windowOrderByDisplay: { d1: [1, 2] }, excludedWindowIds: [], lastAppliedBounds: {} },
            DenyList.parse(DenyList.defaults()),
            new Set([99]),
        );

        assert.deepStrictEqual(
            result.activeWindowsByDisplay.d1.map(w => w.id),
            [1, 2],
            "Actively dragged window 99 should not be tiled while dragging",
        );
        assert.deepStrictEqual(
            result.excludedWindowIds,
            [],
            "Transient dragging window 99 must not be permanently added to excludedWindowIds",
        );
    });
});

describe("Display topology signatures, teardown rollback, and restore planning", () => {
    it("filters disabled or zero-sized displays and uniquely indexes identical dual monitors", () => {
        const usable = filterUsableDisplays([
            { id: "ok", isEnabled: true, workArea: { left: 0, top: 0, width: 1920, height: 1080 } },
            { id: "off", isEnabled: false, workArea: { left: 1920, top: 0, width: 1920, height: 1080 } },
            { id: "zero", isEnabled: true, workArea: { left: 0, top: 0, width: 0, height: 0 } },
        ]);
        assert.deepStrictEqual(
            usable.map(d => d.id),
            ["ok"],
            "filterUsableDisplays should exclude disabled and zero-sized displays",
        );

        const dualIdentical = [
            {
                id: "right",
                name: "DELL U2723QE",
                isInternal: false,
                workArea: { left: 2560, top: 0, width: 2560, height: 1400 },
                bounds: { left: 2560, top: 0, width: 2560, height: 1440 },
            },
            {
                id: "left",
                name: "DELL U2723QE",
                isInternal: false,
                workArea: { left: 0, top: 0, width: 2560, height: 1400 },
                bounds: { left: 0, top: 0, width: 2560, height: 1440 },
            },
        ];
        const signed = assignDisplaySignatures(dualIdentical);
        const byId = new Map(signed.map(e => [e.id, e.signature]));
        assert.strictEqual(
            byId.get("left"),
            "ext|DELL U2723QE|2560x1440#0",
            "Leftmost identical monitor should receive occurrence index #0",
        );
        assert.strictEqual(
            byId.get("right"),
            "ext|DELL U2723QE|2560x1440#1",
            "Rightmost identical monitor should receive occurrence index #1",
        );
    });

    it("rolls back a rapid multi-event teardown burst right before a monitor disconnects", () => {
        const laptop = {
            id: "int",
            name: "Built-in",
            isInternal: true,
            isPrimary: true,
            workArea: { left: 0, top: 0, width: 1440, height: 900 },
            bounds: { left: 0, top: 0, width: 1440, height: 900 },
        };
        const ext = {
            id: "ext",
            name: "DELL U3421WE",
            isInternal: false,
            isPrimary: false,
            workArea: { left: 1440, top: 0, width: 3440, height: 1400 },
            bounds: { left: 1440, top: 0, width: 3440, height: 1440 },
        };
        const dualDisplays = [laptop, ext];
        const dualEntries = assignDisplaySignatures(dualDisplays);
        const dualKey = getTopologyKey(dualEntries);

        const stableWindows = [
            makeWindow(1, 0, 0, 1440, 900),
            makeWindow(2, 1440, 0, 1700, 1400),
            makeWindow(3, 3140, 0, 1700, 1400),
        ];
        const stableRec = reconcileDisplayState(dualDisplays, stableWindows, {}, []);
        const stableSnap = captureTopologySnapshot(dualEntries, stableWindows, stableRec, 10000);
        let history = recordTopologySnapshots({}, dualKey, stableSnap, 10000, 2000);

        // OS evacuates window 2 at t=20010, then window 3 at t=20040 while ext is still listed.
        const mid1Windows = [
            makeWindow(1, 0, 0, 720, 900),
            makeWindow(2, 720, 0, 720, 900),
            makeWindow(3, 1440, 0, 3440, 1400),
        ];
        const mid1Rec = reconcileDisplayState(dualDisplays, mid1Windows, {}, []);
        history = recordTopologySnapshots(
            history,
            dualKey,
            captureTopologySnapshot(dualEntries, mid1Windows, mid1Rec, 20010),
            20010,
            2000,
        );

        const mid2Windows = [
            makeWindow(1, 0, 0, 480, 900),
            makeWindow(2, 480, 0, 480, 900),
            makeWindow(3, 960, 0, 480, 900),
        ];
        const mid2Rec = reconcileDisplayState(dualDisplays, mid2Windows, {}, []);
        history = recordTopologySnapshots(
            history,
            dualKey,
            captureTopologySnapshot(dualEntries, mid2Windows, mid2Rec, 20040),
            20040,
            2000,
        );

        // At t=20100 ext vanishes -> transition to laptop-only rolls back dual snapshot to t=10000.
        const disconnectPlan = planDisplayTopologyTransition(
            [laptop],
            mid2Windows,
            {
                activeTopologyKey: dualKey,
                activeDisplayIds: ["int", "ext"],
                activeDisplaySignatures: dualEntries.map(e => e.signature),
                topologySnapshots: history.topologySnapshots,
                displaySnapshots: history.displaySnapshots,
            },
            2,
            20100,
            2000,
        );

        const savedDualExt = disconnectPlan.topologySnapshots[dualKey].latest.displays.find(d => d.id === "ext");
        assert.deepStrictEqual(
            savedDualExt.windowOrder,
            [2, 3],
            "Rapid teardown burst before monitor disconnect must roll back to the pre-burst layout [2, 3]",
        );
    });
});
