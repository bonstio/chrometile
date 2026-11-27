export const Rotation = Object.freeze({
    CW: 1,
    CCW: -1,
});

export const Change = Object.freeze({
    INCREASE: 1,
    DECREASE: -1,
});

export const WindowState = Object.freeze({
    TILED: "tiled",
    FLOATING: "floating",
});

export const DEFAULT_LAYOUT = "Tall";
export const DEFAULT_MAIN_WINS = 1;
export const DEFAULT_SPLIT_PCT = 0.5;
export const DEFAULT_MARGIN = 2;
export const MIN_SPLIT_PCT = 0.1;
export const MAX_SPLIT_PCT = 0.9;
export const SPLIT_STEP = 0.05;
export const TEARDOWN_ROLLBACK_MS = 2000;

function clampBoundsToArea(bounds, area, margin) {
    const safeMargin = Math.max(0, Math.round(margin));
    const minLeft = Math.round(area.left);
    const minTop = Math.round(area.top);
    const maxRight = Math.round(area.left + area.width - safeMargin);
    const maxBottom = Math.round(area.top + area.height - safeMargin);

    const left = Math.max(minLeft, Math.round(bounds.left));
    const top = Math.max(minTop, Math.round(bounds.top));
    const maxWidth = Math.max(1, maxRight - left);
    const maxHeight = Math.max(1, maxBottom - top);
    const width = Math.max(1, Math.min(Math.round(bounds.width), maxWidth));
    const height = Math.max(1, Math.min(Math.round(bounds.height), maxHeight));

    return { top, left, width, height };
}

export const LAYOUTS = new Map([
    ["Tall", function(windowIndex, windowCount, mWindowCount, area, margin, splitPct) {
        const effectiveMain = Math.min(Math.max(1, mWindowCount), windowCount);
        const hasSecondaryPane = effectiveMain < windowCount;
        const lWidth = hasSecondaryPane
            ? Math.round((area.width + margin) * splitPct)
            : area.width;
        const lHeight = Math.round((area.height - margin) / effectiveMain);

        if (windowIndex < effectiveMain) {
            return clampBoundsToArea({
                top: area.top + margin + (lHeight * windowIndex),
                left: area.left + margin,
                width: lWidth - (2 * margin),
                height: lHeight - margin,
            }, area, margin);
        } else {
            const secondaryCount = windowCount - effectiveMain;
            const rHeight = Math.round((area.height - margin) / secondaryCount);
            const rLeft = area.left + lWidth;
            const rWidth = area.width - lWidth - margin;
            return clampBoundsToArea({
                top: area.top + margin + (rHeight * (windowIndex - effectiveMain)),
                left: rLeft,
                width: rWidth,
                height: rHeight - margin,
            }, area, margin);
        }
    }],
    ["Wide", function(windowIndex, windowCount, mWindowCount, area, margin, splitPct) {
        const effectiveMain = Math.min(Math.max(1, mWindowCount), windowCount);
        const hasSecondaryPane = effectiveMain < windowCount;
        const tHeight = hasSecondaryPane
            ? Math.round((area.height + margin) * splitPct)
            : area.height;
        const tWidth = Math.round((area.width - margin) / effectiveMain);

        if (windowIndex < effectiveMain) {
            return clampBoundsToArea({
                top: area.top + margin,
                left: area.left + margin + (tWidth * windowIndex),
                width: tWidth - margin,
                height: tHeight - (2 * margin),
            }, area, margin);
        } else {
            const secondaryCount = windowCount - effectiveMain;
            const bWidth = Math.round((area.width - margin) / secondaryCount);
            const bTop = area.top + tHeight;
            const bHeight = area.height - tHeight - margin;
            return clampBoundsToArea({
                top: bTop,
                left: area.left + margin + (bWidth * (windowIndex - effectiveMain)),
                width: bWidth - margin,
                height: bHeight,
            }, area, margin);
        }
    }],
    ["Columns", function(windowIndex, windowCount, mWindowCount, area, margin, splitPct) {
        const height = area.height - margin;
        const width = Math.round((area.width - margin) / windowCount);
        return clampBoundsToArea({
            top: area.top + margin,
            left: area.left + margin + (width * windowIndex),
            width: width - (2 * margin),
            height: height - (2 * margin),
        }, area, margin);
    }],
    ["Ultrawide", function(windowIndex, windowCount, mWindowCount, area, margin, splitPct) {
        const effectiveMain = Math.min(Math.max(1, mWindowCount), windowCount);
        const centerWidth = Math.round((area.width + margin) * splitPct);
        const sideWidth = Math.round((area.width + margin) * (1 - splitPct) / 2);

        if (windowIndex < effectiveMain) {
            const cHeight = Math.round((area.height - margin) / effectiveMain);
            return clampBoundsToArea({
                top: area.top + margin + (cHeight * windowIndex),
                left: area.left + sideWidth,
                width: centerWidth - (2 * margin),
                height: cHeight - margin,
            }, area, margin);
        }

        const sideWindows = windowCount - effectiveMain;
        const leftWindows = Math.ceil(sideWindows / 2);
        const rightWindows = Math.floor(sideWindows / 2);
        const isLeft = (windowIndex - effectiveMain) % 2 === 0;
        const sideIndex = Math.floor((windowIndex - effectiveMain) / 2);

        if (isLeft) {
            const cols = leftWindows > 2 ? 2 : 1;
            const rows = Math.ceil(leftWindows / cols);
            const col = sideIndex % cols;
            const row = Math.floor(sideIndex / cols);

            const lWidth = Math.round(sideWidth / cols);
            const lHeight = Math.round((area.height - margin) / rows);

            let finalWidth = lWidth;
            if (cols === 2 && sideIndex === leftWindows - 1 && leftWindows % 2 === 1) {
                finalWidth = sideWidth;
            }

            return clampBoundsToArea({
                top: area.top + margin + (lHeight * row),
                left: area.left + margin + (lWidth * col),
                width: finalWidth - (2 * margin),
                height: lHeight - margin,
            }, area, margin);
        } else {
            const cols = rightWindows > 2 ? 2 : 1;
            const rows = Math.ceil(rightWindows / cols);
            const col = sideIndex % cols;
            const row = Math.floor(sideIndex / cols);

            const rightOrigin = area.left + sideWidth + centerWidth;
            const rightAvailable = Math.max(1, (area.left + area.width + margin) - rightOrigin);
            const rWidth = Math.round(rightAvailable / cols);
            const rHeight = Math.round((area.height - margin) / rows);

            let finalWidth = rWidth;
            if (cols === 2 && sideIndex === rightWindows - 1 && rightWindows % 2 === 1) {
                finalWidth = rightAvailable;
            }

            return clampBoundsToArea({
                top: area.top + margin + (rHeight * row),
                left: rightOrigin + (rWidth * col),
                width: finalWidth - (2 * margin),
                height: rHeight - margin,
            }, area, margin);
        }
    }],
]);

export function parseMargin(rawMargin) {
    const parsed = Number.parseInt(rawMargin, 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
        return parsed;
    }
    return DEFAULT_MARGIN;
}

export function normalizeDisplaySettings(rawSettings, displayId) {
    const rawLayout = rawSettings[`layout_${displayId}`];
    const layout = LAYOUTS.has(rawLayout) ? rawLayout : DEFAULT_LAYOUT;

    const rawMainWins = rawSettings[`main_wins_${displayId}`];
    const mainWins = Number.isInteger(rawMainWins) && rawMainWins >= 1
        ? rawMainWins
        : DEFAULT_MAIN_WINS;

    const rawSplitPct = rawSettings[`split_pct_${displayId}`];
    const splitPct = typeof rawSplitPct === "number"
        && Number.isFinite(rawSplitPct)
        && rawSplitPct >= MIN_SPLIT_PCT
        && rawSplitPct <= MAX_SPLIT_PCT
        ? rawSplitPct
        : DEFAULT_SPLIT_PCT;

    return { layout, mainWins, splitPct };
}

export function computeLayoutBounds(layoutName, windowIndex, windowCount, mainWins, area, margin, splitPct) {
    const resolvedLayout = LAYOUTS.has(layoutName) ? layoutName : DEFAULT_LAYOUT;
    const layoutFn = LAYOUTS.get(resolvedLayout);
    return layoutFn(windowIndex, windowCount, mainWins, area, margin, splitPct);
}

export function computeOverlapArea(rectA, rectB) {
    if (rectA && rectB) {
        const aLeft = rectA.left;
        const aTop = rectA.top;
        const aWidth = rectA.width;
        const aHeight = rectA.height;
        const bLeft = rectB.left;
        const bTop = rectB.top;
        const bWidth = rectB.width;
        const bHeight = rectB.height;

        const hasValidCoords = Number.isFinite(aLeft) && Number.isFinite(aTop)
            && Number.isFinite(aWidth) && Number.isFinite(aHeight)
            && Number.isFinite(bLeft) && Number.isFinite(bTop)
            && Number.isFinite(bWidth) && Number.isFinite(bHeight);

        if (hasValidCoords) {
            const xOverlap = Math.max(0, Math.min(aLeft + aWidth, bLeft + bWidth) - Math.max(aLeft, bLeft));
            const yOverlap = Math.max(0, Math.min(aTop + aHeight, bTop + bHeight) - Math.max(aTop, bTop));
            return xOverlap * yOverlap;
        }
    }
    return 0;
}

function centerDistanceSquared(rectA, rectB) {
    const ax = rectA.left + (rectA.width / 2);
    const ay = rectA.top + (rectA.height / 2);
    const bx = rectB.left + (rectB.width / 2);
    const by = rectB.top + (rectB.height / 2);
    const dx = ax - bx;
    const dy = ay - by;
    return (dx * dx) + (dy * dy);
}

/**
 * Determine which single display owns a window using largest workArea overlap
 * (falling back to full display bounds overlap, then nearest display center)
 * so a window touching or overhanging a display edge never matches two displays.
 */
export function findDisplayForWindow(win, displays) {
    if (displays.length === 0) {
        return null;
    }
    if (win) {
        let bestDisplay = null;
        let bestOverlap = 0;

        for (const display of displays) {
            const overlap = computeOverlapArea(win, display.workArea);
            if (overlap > bestOverlap) {
                bestOverlap = overlap;
                bestDisplay = display;
            }
        }
        if (bestDisplay) {
            return bestDisplay;
        }

        // Fallback to full display bounds (for windows overlapping shelves/bars).
        for (const display of displays) {
            const bounds = display.bounds || display.workArea;
            const overlap = computeOverlapArea(win, bounds);
            if (overlap > bestOverlap) {
                bestOverlap = overlap;
                bestDisplay = display;
            }
        }
        if (bestDisplay) {
            return bestDisplay;
        }

        // Final fallback: nearest display center if window is completely off-screen.
        const hasWinCoords = Number.isFinite(win.left) && Number.isFinite(win.top)
            && Number.isFinite(win.width) && Number.isFinite(win.height);
        if (hasWinCoords) {
            let nearestDisplay = displays[0];
            let nearestDist = Infinity;
            for (const display of displays) {
                const dist = centerDistanceSquared(win, display.workArea);
                if (dist < nearestDist) {
                    nearestDist = dist;
                    nearestDisplay = display;
                }
            }
            return nearestDisplay;
        }
    }

    const primary = displays.find(display => display.isPrimary);
    return primary || displays[0];
}

export function isInSingleTabIgnoreList(win, denyList) {
    if (win && Array.isArray(win.tabs) && win.tabs.length === 1) {
        const tab = win.tabs[0];
        if (tab) {
            const effectiveUrl = tab.pendingUrl || tab.url || "";
            if (effectiveUrl.length > 0) {
                return denyList.some(ignoredUrl => effectiveUrl.startsWith(ignoredUrl));
            }
        }
    }
    return false;
}

export function isTileableWindow(win, excludedWindowIds, denyList) {
    if (win && typeof win.id === "number") {
        const isNormalState = win.state === "normal";
        const isSupportedType = win.type !== "devtools";
        const isExcluded = excludedWindowIds.has(win.id);
        const isIgnoredUrl = isInSingleTabIgnoreList(win, denyList);
        return isNormalState && isSupportedType && (isExcluded === false) && (isIgnoredUrl === false);
    }
    return false;
}

export function extractBounds(win) {
    if (win) {
        return {
            left: win.left,
            top: win.top,
            width: win.width,
            height: win.height,
        };
    }
    return null;
}

export function boundsMatch(a, b) {
    if (a && b) {
        return a.left === b.left
            && a.top === b.top
            && a.width === b.width
            && a.height === b.height;
    }
    return false;
}

export function shouldUpdateWindowBounds(win, targetBounds, lastApplied, force = false) {
    if (force) {
        return true;
    }
    if (boundsMatch(win, targetBounds)) {
        return false;
    }
    // If Chrome clamped our previous update for this exact target (e.g. min width
    // or HiDPI rounding) and the window is still at those clamped bounds, skip
    // re-applying to prevent flicker/jumping on focus changes.
    if (lastApplied && boundsMatch(lastApplied.requested, targetBounds) && boundsMatch(win, lastApplied.actual)) {
        return false;
    }
    return true;
}

/**
 * Reconcile persisted per-display window order and floating state against
 * currently open Chrome windows and active displays.
 *
 * - Closed windows are pruned.
 * - Non-normal windows (minimized/maximized/fullscreen) retain their remembered
 *   display and slot order so restoring them returns them to their original tile.
 * - Normal windows are assigned to exactly one display via overlap area.
 * - Newly discovered tileable windows are appended in deterministic ascending
 *   window-id order rather than chrome.windows.getAll() focus/Z-order.
 */
export function reconcileDisplayState(
    displays,
    openWindows,
    sessionState,
    denyList,
    transientExcludedIds = new Set(),
) {
    const openWindowById = new Map();
    for (const win of openWindows) {
        if (win && typeof win.id === "number") {
            openWindowById.set(win.id, win);
        }
    }

    const displayIds = new Set(displays.map(display => display.id));
    const storedOrders = (sessionState && sessionState.windowOrderByDisplay) || {};
    const storedExcluded = (sessionState && Array.isArray(sessionState.excludedWindowIds))
        ? sessionState.excludedWindowIds
        : [];
    const storedLastApplied = (sessionState && sessionState.lastAppliedBounds) || {};

    const excludedWindowIds = [];
    const excludedSet = new Set();
    for (const id of storedExcluded) {
        if (openWindowById.has(id) && (excludedSet.has(id) === false)) {
            excludedSet.add(id);
            excludedWindowIds.push(id);
        }
    }

    const lastAppliedBounds = {};
    for (const [key, value] of Object.entries(storedLastApplied)) {
        const numericId = Number(key);
        if (openWindowById.has(numericId) && value && value.requested && value.actual) {
            lastAppliedBounds[key] = value;
        }
    }

    // Build initial pruned order per current display and track remembered display ownership.
    const windowOrderByDisplay = {};
    const rememberedDisplayByWinId = new Map();
    for (const display of displays) {
        const existing = Array.isArray(storedOrders[display.id]) ? storedOrders[display.id] : [];
        const pruned = [];
        for (const id of existing) {
            if (openWindowById.has(id) && (rememberedDisplayByWinId.has(id) === false)) {
                rememberedDisplayByWinId.set(id, display.id);
                pruned.push(id);
            }
        }
        windowOrderByDisplay[display.id] = pruned;
    }

    // Assign every open window to exactly one display.
    const displayByWindowId = new Map();
    const tileableByDisplay = new Map(displays.map(display => [display.id, new Set()]));
    const newWindowsByDisplay = new Map(displays.map(display => [display.id, []]));

    for (const win of openWindowById.values()) {
        const rememberedDisplayId = rememberedDisplayByWinId.get(win.id);
        let ownerDisplayId = null;

        if (win.state === "normal") {
            const ownerDisplay = findDisplayForWindow(win, displays);
            ownerDisplayId = ownerDisplay ? ownerDisplay.id : null;
        } else if (rememberedDisplayId && displayIds.has(rememberedDisplayId)) {
            ownerDisplayId = rememberedDisplayId;
        } else {
            const ownerDisplay = findDisplayForWindow(win, displays);
            ownerDisplayId = ownerDisplay ? ownerDisplay.id : null;
        }

        if (ownerDisplayId && displayIds.has(ownerDisplayId)) {
            displayByWindowId.set(win.id, ownerDisplayId);

            // If a normal window moved to a different display, remove it from its old display's order.
            if (rememberedDisplayId && rememberedDisplayId !== ownerDisplayId) {
                windowOrderByDisplay[rememberedDisplayId] = windowOrderByDisplay[rememberedDisplayId]
                    .filter(id => id !== win.id);
            }

            const isTransientExcluded = transientExcludedIds.has(win.id);
            const tileable = (isTransientExcluded === false) && isTileableWindow(win, excludedSet, denyList);
            if (tileable) {
                tileableByDisplay.get(ownerDisplayId).add(win.id);
                const alreadyOrdered = windowOrderByDisplay[ownerDisplayId].includes(win.id);
                if (alreadyOrdered === false) {
                    newWindowsByDisplay.get(ownerDisplayId).push(win.id);
                }
            }
        }
    }

    // Append newly discovered tileable windows in stable ascending window ID order.
    const activeWindowsByDisplay = {};
    for (const display of displays) {
        const newIds = newWindowsByDisplay.get(display.id).sort((a, b) => a - b);
        for (const id of newIds) {
            windowOrderByDisplay[display.id].push(id);
        }

        const tileableSet = tileableByDisplay.get(display.id);
        activeWindowsByDisplay[display.id] = windowOrderByDisplay[display.id]
            .filter(id => tileableSet.has(id))
            .map(id => openWindowById.get(id));
    }

    return {
        windowOrderByDisplay,
        activeWindowsByDisplay,
        excludedWindowIds,
        lastAppliedBounds,
        displayByWindowId,
    };
}

export function computeDisplayPlan(display, activeWindows, settings, margin, lastAppliedBounds, force = false) {
    const updates = [];
    const windowCount = activeWindows.length;
    for (let windowIndex = 0; windowIndex < windowCount; windowIndex++) {
        const win = activeWindows[windowIndex];
        const targetBounds = computeLayoutBounds(
            settings.layout,
            windowIndex,
            windowCount,
            settings.mainWins,
            display.workArea,
            margin,
            settings.splitPct,
        );
        const lastApplied = lastAppliedBounds[String(win.id)];
        if (shouldUpdateWindowBounds(win, targetBounds, lastApplied, force)) {
            updates.push({ windowId: win.id, targetBounds });
        }
    }
    return updates;
}

export function computeNextSplitPct(currentPct, direction) {
    const delta = direction === Change.INCREASE ? SPLIT_STEP : -SPLIT_STEP;
    const rawNext = Math.round((currentPct + delta) * 100) / 100;
    return Math.min(MAX_SPLIT_PCT, Math.max(MIN_SPLIT_PCT, rawNext));
}

export function computeNextMainWins(currentMainWins, activeCount, direction) {
    const maxWins = Math.max(1, activeCount);
    if (direction === Change.INCREASE) {
        return Math.min(maxWins, currentMainWins + 1);
    }
    return Math.max(1, currentMainWins - 1);
}

export function computeNextLayout(currentLayout, direction) {
    const layoutNames = Array.from(LAYOUTS.keys());
    const currentIndex = layoutNames.indexOf(currentLayout);
    const baseIndex = currentIndex >= 0 ? currentIndex : 0;
    const step = direction === Change.DECREASE ? -1 : 1;
    const nextIndex = (baseIndex + step + layoutNames.length) % layoutNames.length;
    return layoutNames[nextIndex];
}

export function computeRotatedFocusWindowId(activeWindowIds, focusedWindowId, direction) {
    if (activeWindowIds.length === 0) {
        return null;
    }
    const currentIndex = activeWindowIds.indexOf(focusedWindowId);
    if (currentIndex >= 0) {
        const nextIndex = (currentIndex + direction + activeWindowIds.length) % activeWindowIds.length;
        return activeWindowIds[nextIndex];
    }
    return activeWindowIds[0];
}

export function rotateWindowInOrder(windowOrder, activeWindowIds, focusedWindowId, direction) {
    const nextOrder = [...windowOrder];
    if (activeWindowIds.length > 1) {
        const activeIndex = activeWindowIds.indexOf(focusedWindowId);
        if (activeIndex >= 0) {
            const targetActiveIndex = (activeIndex + direction + activeWindowIds.length) % activeWindowIds.length;
            const targetWindowId = activeWindowIds[targetActiveIndex];
            const orderIndexA = nextOrder.indexOf(focusedWindowId);
            const orderIndexB = nextOrder.indexOf(targetWindowId);
            if (orderIndexA >= 0 && orderIndexB >= 0) {
                nextOrder[orderIndexA] = targetWindowId;
                nextOrder[orderIndexB] = focusedWindowId;
            }
        }
    }
    return nextOrder;
}

export function swapWindowWithMainInOrder(windowOrder, activeWindowIds, focusedWindowId) {
    const nextOrder = [...windowOrder];
    if (activeWindowIds.length > 1) {
        const activeIndex = activeWindowIds.indexOf(focusedWindowId);
        if (activeIndex > 0) {
            const mainWindowId = activeWindowIds[0];
            const orderIndexFocused = nextOrder.indexOf(focusedWindowId);
            const orderIndexMain = nextOrder.indexOf(mainWindowId);
            if (orderIndexFocused >= 0 && orderIndexMain >= 0) {
                nextOrder[orderIndexFocused] = mainWindowId;
                nextOrder[orderIndexMain] = focusedWindowId;
            }
        }
    }
    return nextOrder;
}

export function moveWindowToDisplayOrder(windowOrderByDisplay, windowId, targetDisplayId) {
    const nextOrders = {};
    for (const [displayId, ids] of Object.entries(windowOrderByDisplay)) {
        nextOrders[displayId] = ids.filter(id => id !== windowId);
    }
    const targetList = Array.isArray(nextOrders[targetDisplayId]) ? nextOrders[targetDisplayId] : [];
    // Make it the first in the list
    nextOrders[targetDisplayId] = [windowId, ...targetList];
    return nextOrders;
}

export function updateExcludedWindowIds(excludedWindowIds, windowId, state) {
    const isPresent = excludedWindowIds.includes(windowId);
    if (state === WindowState.FLOATING) {
        return isPresent ? [...excludedWindowIds] : [...excludedWindowIds, windowId];
    }
    if (state === WindowState.TILED) {
        return excludedWindowIds.filter(id => id !== windowId);
    }
    return [...excludedWindowIds];
}

/**
 * Pick the target window ID when moving tab(s) clockwise/counterclockwise
 * across tiled windows. Prefers cycling within the focused display; if that
 * display has fewer than 2 tiled windows, falls back to cycling across all
 * displays' tiled windows so multi-monitor 1-window setups still work.
 */
export function computeTabMoveTargetWindowId(
    displays,
    activeWindowsByDisplay,
    focusedDisplayId,
    focusedWindowId,
    direction,
) {
    const currentDisplayIds = (activeWindowsByDisplay[focusedDisplayId] || []).map(win => win.id);
    if (currentDisplayIds.length > 1) {
        const currentIndex = currentDisplayIds.indexOf(focusedWindowId);
        if (currentIndex >= 0) {
            const nextIndex = (currentIndex + direction + currentDisplayIds.length) % currentDisplayIds.length;
            return currentDisplayIds[nextIndex];
        }
        return direction === Rotation.CCW
            ? currentDisplayIds[currentDisplayIds.length - 1]
            : currentDisplayIds[0];
    }

    const allTiledIds = [];
    for (const display of displays) {
        const ids = (activeWindowsByDisplay[display.id] || []).map(win => win.id);
        for (const id of ids) {
            allTiledIds.push(id);
        }
    }

    if (allTiledIds.length > 1) {
        const currentIndex = allTiledIds.indexOf(focusedWindowId);
        if (currentIndex >= 0) {
            const nextIndex = (currentIndex + direction + allTiledIds.length) % allTiledIds.length;
            return allTiledIds[nextIndex];
        }
        return direction === Rotation.CCW
            ? allTiledIds[allTiledIds.length - 1]
            : allTiledIds[0];
    }

    if (allTiledIds.length === 1 && allTiledIds[0] !== focusedWindowId) {
        return allTiledIds[0];
    }
    return null;
}

export function selectTabsToMove(tabs) {
    if (Array.isArray(tabs) && tabs.length > 0) {
        const highlighted = tabs
            .filter(tab => tab && typeof tab.id === "number" && tab.highlighted)
            .sort((a, b) => a.index - b.index);
        if (highlighted.length > 0) {
            return highlighted;
        }
        const active = tabs.filter(tab => tab && typeof tab.id === "number" && tab.active);
        if (active.length > 0) {
            return active;
        }
        const firstValid = tabs.find(tab => tab && typeof tab.id === "number");
        return firstValid ? [firstValid] : [];
    }
    return [];
}

/**
 * Filter to active displays with valid work areas so disabled or 0x0 displays
 * are never treated as layout targets.
 */
export function filterUsableDisplays(displays) {
    if (Array.isArray(displays)) {
        return displays.filter(display => {
            const enabled = display && display.isEnabled !== false;
            const area = display && display.workArea;
            const hasSize = area && Number.isFinite(area.width) && Number.isFinite(area.height)
                && area.width > 0 && area.height > 0;
            return Boolean(enabled && hasSize);
        });
    }
    return [];
}

/**
 * Assign a stable signature to each display based on internal/external kind,
 * hardware name, and bounds dimensions (plus spatial occurrence index for
 * identical dual monitors) so reconnected monitors still match even if ChromeOS
 * allocates a fresh display.id after DP/HDMI power-cycling.
 */
export function assignDisplaySignatures(displays) {
    const sortedForIndexing = displays
        .map((display, originalIndex) => ({ display, originalIndex }))
        .sort((a, b) => {
            const aBounds = a.display.bounds || a.display.workArea;
            const bBounds = b.display.bounds || b.display.workArea;
            if (aBounds.left !== bBounds.left) {
                return aBounds.left - bBounds.left;
            }
            if (aBounds.top !== bBounds.top) {
                return aBounds.top - bBounds.top;
            }
            return String(a.display.id).localeCompare(String(b.display.id));
        });

    const seenBaseCounts = new Map();
    const signaturesByIndex = new Array(displays.length);

    for (const item of sortedForIndexing) {
        const display = item.display;
        const kind = display.isInternal ? "int" : "ext";
        const name = typeof display.name === "string" ? display.name.trim() : "";
        const bounds = display.bounds || display.workArea;
        const base = `${kind}|${name}|${bounds.width}x${bounds.height}`;
        const count = seenBaseCounts.get(base) || 0;
        seenBaseCounts.set(base, count + 1);
        signaturesByIndex[item.originalIndex] = `${base}#${count}`;
    }

    return displays.map((display, idx) => ({
        display,
        id: display.id,
        signature: signaturesByIndex[idx],
    }));
}

export function getTopologyKey(displayEntries) {
    return displayEntries
        .map(entry => entry.signature)
        .sort()
        .join("::");
}

function clampFloatingBoundsToArea(savedFloating, area, margin) {
    const safeMargin = Math.max(0, Math.round(margin));
    const width = Math.max(1, Math.min(Math.round(savedFloating.width), Math.max(1, area.width - (2 * safeMargin))));
    const height = Math.max(1, Math.min(Math.round(savedFloating.height), Math.max(1, area.height - (2 * safeMargin))));
    const maxLeft = area.left + Math.max(0, area.width - width);
    const maxTop = area.top + Math.max(0, area.height - height);
    const left = Math.max(area.left, Math.min(maxLeft, Math.round(area.left + savedFloating.relLeft)));
    const top = Math.max(area.top, Math.min(maxTop, Math.round(area.top + savedFloating.relTop)));
    return { left, top, width, height };
}

function snapshotLayoutsEqual(a, b) {
    if (a && b && Array.isArray(a.displays) && Array.isArray(b.displays)) {
        if (a.displays.length !== b.displays.length) {
            return false;
        }
        for (let i = 0; i < a.displays.length; i++) {
            const da = a.displays[i];
            const db = b.displays[i];
            if (da.signature !== db.signature) {
                return false;
            }
            if (JSON.stringify(da.windowOrder) !== JSON.stringify(db.windowOrder)) {
                return false;
            }
            if (JSON.stringify(da.floatingWindows) !== JSON.stringify(db.floatingWindows)) {
                return false;
            }
            if (JSON.stringify(da.maximizedWindowIds) !== JSON.stringify(db.maximizedWindowIds)) {
                return false;
            }
        }
        return true;
    }
    return false;
}

function displaySnapshotsEqual(a, b) {
    if (a && b) {
        return a.signature === b.signature
            && JSON.stringify(a.windowOrder) === JSON.stringify(b.windowOrder)
            && JSON.stringify(a.floatingWindows) === JSON.stringify(b.floatingWindows)
            && JSON.stringify(a.maximizedWindowIds) === JSON.stringify(b.maximizedWindowIds);
    }
    return false;
}

export function captureTopologySnapshot(
    displayEntries,
    openWindows,
    reconciled,
    nowMs,
) {
    const openWindowById = new Map();
    for (const win of openWindows) {
        if (win && typeof win.id === "number") {
            openWindowById.set(win.id, win);
        }
    }
    const excludedSet = new Set(reconciled.excludedWindowIds || []);

    const displayRecords = displayEntries.map(entry => {
        const displayId = entry.id;
        const area = entry.display.workArea;
        const windowOrder = [...(reconciled.windowOrderByDisplay[displayId] || [])];
        const floatingWindows = [];
        const maximizedWindowIds = [];

        for (const win of openWindowById.values()) {
            const ownerId = reconciled.displayByWindowId.get(win.id);
            if (ownerId === displayId) {
                if (excludedSet.has(win.id) && win.state === "normal" && win.type !== "devtools") {
                    floatingWindows.push({
                        id: win.id,
                        relLeft: Number.isFinite(win.left) ? Math.round(win.left - area.left) : 0,
                        relTop: Number.isFinite(win.top) ? Math.round(win.top - area.top) : 0,
                        width: Number.isFinite(win.width) ? Math.round(win.width) : area.width,
                        height: Number.isFinite(win.height) ? Math.round(win.height) : area.height,
                    });
                } else if (win.state === "maximized" || win.state === "fullscreen") {
                    maximizedWindowIds.push(win.id);
                }
            }
        }

        return {
            id: displayId,
            signature: entry.signature,
            windowOrder,
            floatingWindows,
            maximizedWindowIds,
        };
    });

    return {
        savedAt: nowMs,
        displays: displayRecords,
    };
}

/**
 * Update topology and per-display snapshot history with teardown-burst protection:
 * keeps `previous` pinned to the last stable layout if rapid changes happen
 * within `teardownRollbackMs` so an OS display-disconnect cascade can be rolled back.
 */
export function recordTopologySnapshots(
    sessionState,
    topologyKey,
    snapshotEntry,
    nowMs,
    teardownRollbackMs = TEARDOWN_ROLLBACK_MS,
) {
    const nextTopologySnapshots = { ...(sessionState.topologySnapshots || {}) };
    const existingTopology = nextTopologySnapshots[topologyKey];

    if (existingTopology && existingTopology.latest) {
        if (snapshotLayoutsEqual(existingTopology.latest, snapshotEntry) === false) {
            const ageSinceLatest = nowMs - existingTopology.latest.savedAt;
            if (ageSinceLatest >= teardownRollbackMs) {
                nextTopologySnapshots[topologyKey] = {
                    latest: snapshotEntry,
                    previous: existingTopology.latest,
                };
            } else {
                nextTopologySnapshots[topologyKey] = {
                    latest: snapshotEntry,
                    previous: existingTopology.previous || existingTopology.latest,
                };
            }
        }
    } else {
        nextTopologySnapshots[topologyKey] = {
            latest: snapshotEntry,
            previous: null,
        };
    }

    const nextDisplaySnapshots = { ...(sessionState.displaySnapshots || {}) };
    for (const dispRecord of snapshotEntry.displays) {
        const nextSingle = {
            savedAt: nowMs,
            ...dispRecord,
        };
        const existingSingle = nextDisplaySnapshots[dispRecord.signature];
        if (existingSingle && existingSingle.latest) {
            if (displaySnapshotsEqual(existingSingle.latest, nextSingle) === false) {
                const ageSinceLatest = nowMs - existingSingle.latest.savedAt;
                if (ageSinceLatest >= teardownRollbackMs) {
                    nextDisplaySnapshots[dispRecord.signature] = {
                        latest: nextSingle,
                        previous: existingSingle.latest,
                    };
                } else {
                    nextDisplaySnapshots[dispRecord.signature] = {
                        latest: nextSingle,
                        previous: existingSingle.previous || existingSingle.latest,
                    };
                }
            }
        } else {
            nextDisplaySnapshots[dispRecord.signature] = {
                latest: nextSingle,
                previous: null,
            };
        }
    }

    return {
        topologySnapshots: nextTopologySnapshots,
        displaySnapshots: nextDisplaySnapshots,
    };
}

function rollbackIfRecentTeardown(historyEntry, nowMs, teardownRollbackMs) {
    if (historyEntry && historyEntry.latest && historyEntry.previous) {
        const age = nowMs - historyEntry.latest.savedAt;
        if (age >= 0 && age <= teardownRollbackMs) {
            return {
                latest: historyEntry.previous,
                previous: null,
            };
        }
    }
    return historyEntry;
}

function matchSavedDisplaysToCurrent(savedDisplays, currentEntries) {
    const matched = new Map(); // currentDisplayId -> savedDisplayRecord
    const usedSavedIndices = new Set();

    // Pass 1: exact display.id match.
    for (const entry of currentEntries) {
        const savedIdx = savedDisplays.findIndex(
            (saved, idx) => (usedSavedIndices.has(idx) === false) && saved.id === entry.id,
        );
        if (savedIdx >= 0) {
            usedSavedIndices.add(savedIdx);
            matched.set(entry.id, savedDisplays[savedIdx]);
        }
    }

    // Pass 2: signature fallback when ChromeOS allocates a new display.id on wake.
    for (const entry of currentEntries) {
        if (matched.has(entry.id) === false) {
            const savedIdx = savedDisplays.findIndex(
                (saved, idx) => (usedSavedIndices.has(idx) === false) && saved.signature === entry.signature,
            );
            if (savedIdx >= 0) {
                usedSavedIndices.add(savedIdx);
                matched.set(entry.id, savedDisplays[savedIdx]);
            }
        }
    }

    return matched;
}

/**
 * Detect display topology transitions (monitor power-off / power-on / reconnect)
 * and compute any cross-display window restoration moves needed to return windows
 * back to their pre-disconnect displays and exact slot order.
 */
export function planDisplayTopologyTransition(
    displays,
    openWindows,
    sessionState,
    margin,
    nowMs,
    teardownRollbackMs = TEARDOWN_ROLLBACK_MS,
) {
    const displayEntries = assignDisplaySignatures(displays);
    const currentTopologyKey = getTopologyKey(displayEntries);
    const currentDisplayIds = displayEntries.map(entry => entry.id);
    const currentDisplaySignatures = displayEntries.map(entry => entry.signature);

    const previousTopologyKey = sessionState.activeTopologyKey || null;
    const previousDisplayIds = new Set(
        Array.isArray(sessionState.activeDisplayIds) ? sessionState.activeDisplayIds : [],
    );
    const previousDisplaySignatures = new Set(
        Array.isArray(sessionState.activeDisplaySignatures) ? sessionState.activeDisplaySignatures : [],
    );

    const topologySnapshots = { ...(sessionState.topologySnapshots || {}) };
    const displaySnapshots = { ...(sessionState.displaySnapshots || {}) };

    if (previousTopologyKey === null || previousTopologyKey === currentTopologyKey) {
        return {
            transitioned: false,
            restored: false,
            displayEntries,
            currentTopologyKey,
            currentDisplayIds,
            currentDisplaySignatures,
            topologySnapshots,
            displaySnapshots,
            restoredWindowOrderByDisplay: null,
            movesToApply: [],
        };
    }

    // Roll back any snapshot updated inside the OS display-teardown window right before disconnect.
    if (topologySnapshots[previousTopologyKey]) {
        topologySnapshots[previousTopologyKey] = rollbackIfRecentTeardown(
            topologySnapshots[previousTopologyKey],
            nowMs,
            teardownRollbackMs,
        );
    }
    for (const prevSig of previousDisplaySignatures) {
        if (currentDisplaySignatures.includes(prevSig) === false && displaySnapshots[prevSig]) {
            displaySnapshots[prevSig] = rollbackIfRecentTeardown(
                displaySnapshots[prevSig],
                nowMs,
                teardownRollbackMs,
            );
        }
    }

    // Identify displays that just powered on / reconnected.
    const reconnectedEntries = displayEntries.filter(
        entry => (previousDisplayIds.has(entry.id) === false)
            && (previousDisplaySignatures.has(entry.signature) === false),
    );

    if (reconnectedEntries.length === 0) {
        return {
            transitioned: true,
            restored: false,
            displayEntries,
            currentTopologyKey,
            currentDisplayIds,
            currentDisplaySignatures,
            topologySnapshots,
            displaySnapshots,
            restoredWindowOrderByDisplay: null,
            movesToApply: [],
        };
    }

    const openWindowById = new Map();
    for (const win of openWindows) {
        if (win && typeof win.id === "number") {
            openWindowById.set(win.id, win);
        }
    }
    const excludedSet = new Set(
        Array.isArray(sessionState.excludedWindowIds) ? sessionState.excludedWindowIds : [],
    );

    const currentEntryById = new Map(displayEntries.map(entry => [entry.id, entry]));
    const restoredWindowOrderByDisplay = {};
    for (const entry of displayEntries) {
        restoredWindowOrderByDisplay[entry.id] = [];
    }

    const movesToApply = [];
    const claimedWindowIds = new Set();

    function applySavedRecordToDisplay(entry, savedRecord) {
        const targetDisplay = entry.display;
        const area = targetDisplay.workArea;

        for (const winId of (savedRecord.windowOrder || [])) {
            const win = openWindowById.get(winId);
            if (win && (claimedWindowIds.has(winId) === false)) {
                claimedWindowIds.add(winId);
                restoredWindowOrderByDisplay[entry.id].push(winId);

                const currentOwner = findDisplayForWindow(win, displays);
                const onDifferentDisplay = currentOwner && currentOwner.id !== entry.id;
                const isFloating = excludedSet.has(winId);
                if (onDifferentDisplay && win.state === "normal" && (isFloating === false)) {
                    const safeWidth = Number.isFinite(win.width)
                        ? Math.min(win.width, Math.max(1, area.width - (2 * margin)))
                        : Math.max(1, area.width - (2 * margin));
                    const safeHeight = Number.isFinite(win.height)
                        ? Math.min(win.height, Math.max(1, area.height - (2 * margin)))
                        : Math.max(1, area.height - (2 * margin));
                    movesToApply.push({
                        kind: "tiled",
                        windowId: winId,
                        targetDisplayId: entry.id,
                        bounds: {
                            left: Math.round(area.left + margin),
                            top: Math.round(area.top + margin),
                            width: Math.round(safeWidth),
                            height: Math.round(safeHeight),
                        },
                    });
                }
            }
        }

        for (const savedFloat of (savedRecord.floatingWindows || [])) {
            const win = openWindowById.get(savedFloat.id);
            if (win && excludedSet.has(win.id) && win.state === "normal") {
                const currentOwner = findDisplayForWindow(win, displays);
                if (currentOwner && currentOwner.id !== entry.id) {
                    movesToApply.push({
                        kind: "floating",
                        windowId: win.id,
                        targetDisplayId: entry.id,
                        bounds: clampFloatingBoundsToArea(savedFloat, area, margin),
                    });
                }
            }
        }

        for (const winId of (savedRecord.maximizedWindowIds || [])) {
            const win = openWindowById.get(winId);
            if (win && (win.state === "maximized" || win.state === "fullscreen")) {
                const currentOwner = findDisplayForWindow(win, displays);
                if (currentOwner && currentOwner.id !== entry.id) {
                    const safeWidth = Math.max(1, Math.round(area.width * 0.8));
                    const safeHeight = Math.max(1, Math.round(area.height * 0.8));
                    movesToApply.push({
                        kind: "maximized",
                        windowId: win.id,
                        targetDisplayId: entry.id,
                        restoreState: win.state,
                        bounds: {
                            left: Math.round(area.left + margin),
                            top: Math.round(area.top + margin),
                            width: safeWidth,
                            height: safeHeight,
                        },
                    });
                }
            }
        }
    }

    const exactTopologySnapshot = topologySnapshots[currentTopologyKey]
        ? topologySnapshots[currentTopologyKey].latest
        : null;

    let restored = false;

    if (exactTopologySnapshot && Array.isArray(exactTopologySnapshot.displays)) {
        const matched = matchSavedDisplaysToCurrent(exactTopologySnapshot.displays, displayEntries);
        if (matched.size > 0) {
            restored = true;
            for (const entry of displayEntries) {
                const savedRecord = matched.get(entry.id);
                if (savedRecord) {
                    applySavedRecordToDisplay(entry, savedRecord);
                }
            }
        }
    } else {
        // Partial reconnect (e.g. 3 -> 1 -> 2 displays): restore each reconnected display from its own snapshot.
        for (const entry of reconnectedEntries) {
            const savedSingle = displaySnapshots[entry.signature]
                ? displaySnapshots[entry.signature].latest
                : null;
            if (savedSingle) {
                restored = true;
                applySavedRecordToDisplay(entry, savedSingle);
            }
        }
        // Keep existing displays' remaining window order intact (minus windows reclaimed by reconnected displays).
        if (restored) {
            const storedOrders = (sessionState && sessionState.windowOrderByDisplay) || {};
            for (const entry of displayEntries) {
                if (reconnectedEntries.includes(entry) === false) {
                    const existing = Array.isArray(storedOrders[entry.id]) ? storedOrders[entry.id] : [];
                    for (const winId of existing) {
                        if (openWindowById.has(winId) && (claimedWindowIds.has(winId) === false)) {
                            claimedWindowIds.add(winId);
                            restoredWindowOrderByDisplay[entry.id].push(winId);
                        }
                    }
                }
            }
        }
    }

    // Preserve any windows created while the monitor was off on whichever display they currently occupy.
    if (restored) {
        const storedOrders = (sessionState && sessionState.windowOrderByDisplay) || {};
        for (const [dispId, ids] of Object.entries(storedOrders)) {
            if (currentEntryById.has(dispId) && Array.isArray(ids)) {
                for (const winId of ids) {
                    if (openWindowById.has(winId) && (claimedWindowIds.has(winId) === false)) {
                        claimedWindowIds.add(winId);
                        restoredWindowOrderByDisplay[dispId].push(winId);
                    }
                }
            }
        }
    }

    return {
        transitioned: true,
        restored,
        displayEntries,
        currentTopologyKey,
        currentDisplayIds,
        currentDisplaySignatures,
        topologySnapshots,
        displaySnapshots,
        restoredWindowOrderByDisplay: restored ? restoredWindowOrderByDisplay : null,
        movesToApply,
    };
}


