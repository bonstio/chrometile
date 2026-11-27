const MAP_WIDTH_PX = 336;
const MIN_MAP_HEIGHT_PX = 120;
const MAX_MAP_HEIGHT_PX = 190;
const TILE_INSET_PX = 3;

let currentState = null;

function formatTabCount(count) {
    return count === 1 ? "1 tab" : `${count} tabs`;
}

async function moveTabsToWindow(targetWindowId) {
    if (currentState) {
        const response = await chrome.runtime.sendMessage({
            type: "MOVE_TABS_TO_WINDOW",
            targetWindowId,
            sourceWindowId: currentState.currentWindowId,
        });
        if (response && response.ok) {
            window.close();
        }
    }
}

async function detachTabsToNewWindow() {
    if (currentState && currentState.canDetach) {
        const response = await chrome.runtime.sendMessage({
            type: "DETACH_TABS_TO_NEW_WINDOW",
            sourceWindowId: currentState.currentWindowId,
        });
        if (response && response.ok) {
            window.close();
        }
    }
}

async function retileNow() {
    await chrome.runtime.sendMessage({ retile: true, force: true });
    window.close();
}

function createTileButton(win, workArea, mapHeight) {
    const $btn = document.createElement("button");
    $btn.type = "button";
    $btn.className = win.isCurrent ? "tile is-current" : "tile";
    $btn.disabled = win.isCurrent;
    $btn.title = win.isCurrent
        ? `Current window: ${win.title}`
        : `Move tab(s) to slot ${win.slotNumber}: ${win.title}`;

    const bounds = win.bounds || workArea;
    const scaleX = MAP_WIDTH_PX / Math.max(1, workArea.width);
    const scaleY = mapHeight / Math.max(1, workArea.height);

    const rawLeft = (bounds.left - workArea.left) * scaleX;
    const rawTop = (bounds.top - workArea.top) * scaleY;
    const rawWidth = bounds.width * scaleX;
    const rawHeight = bounds.height * scaleY;

    const clampedLeft = Math.max(0, Math.min(MAP_WIDTH_PX - 24, rawLeft));
    const clampedTop = Math.max(0, Math.min(mapHeight - 24, rawTop));
    const clampedWidth = Math.max(24, Math.min(MAP_WIDTH_PX - clampedLeft, rawWidth));
    const clampedHeight = Math.max(24, Math.min(mapHeight - clampedTop, rawHeight));

    $btn.style.left = `${Math.round(clampedLeft + TILE_INSET_PX)}px`;
    $btn.style.top = `${Math.round(clampedTop + TILE_INSET_PX)}px`;
    $btn.style.width = `${Math.max(20, Math.round(clampedWidth - (TILE_INSET_PX * 2)))}px`;
    $btn.style.height = `${Math.max(20, Math.round(clampedHeight - (TILE_INSET_PX * 2)))}px`;

    const $top = document.createElement("div");
    $top.className = "tile-top";

    const $slot = document.createElement("span");
    $slot.className = "slot-badge";
    $slot.textContent = String(win.slotNumber);
    $top.appendChild($slot);

    if (win.isCurrent) {
        const $pill = document.createElement("span");
        $pill.className = "current-pill";
        $pill.textContent = "Current";
        $top.appendChild($pill);
    }

    const $title = document.createElement("div");
    $title.className = "tile-title";
    $title.textContent = win.title;

    const $meta = document.createElement("div");
    $meta.className = "tile-meta";
    $meta.textContent = formatTabCount(win.tabCount);

    $btn.appendChild($top);
    $btn.appendChild($title);
    $btn.appendChild($meta);

    if (win.isCurrent === false) {
        $btn.addEventListener("click", async () => {
            try {
                await moveTabsToWindow(win.id);
            } catch (err) {
                console.error("Failed to move tabs:", err);
            }
        });
    }

    return $btn;
}

function createFloatingButton(win) {
    const $btn = document.createElement("button");
    $btn.type = "button";
    $btn.className = win.isCurrent ? "floating-item is-current" : "floating-item";
    $btn.disabled = win.isCurrent;

    const $title = document.createElement("span");
    $title.className = "tile-title";
    $title.textContent = win.title;

    const $meta = document.createElement("span");
    $meta.className = "tile-meta";
    $meta.textContent = win.isCurrent ? "Current" : formatTabCount(win.tabCount);

    $btn.appendChild($title);
    $btn.appendChild($meta);

    if (win.isCurrent === false) {
        $btn.addEventListener("click", async () => {
            try {
                await moveTabsToWindow(win.id);
            } catch (err) {
                console.error("Failed to move tabs to floating window:", err);
            }
        });
    }

    return $btn;
}

function renderPopup(state) {
    currentState = state;

    const $title = document.getElementById("title");
    if ($title) {
        $title.textContent = state.selectedTabCount > 1
            ? `Move ${state.selectedTabCount} selected tabs`
            : "Move tab to window";
    }

    const $banner = document.getElementById("disabled-banner");
    if ($banner) {
        $banner.hidden = state.enabled;
    }

    const $detachBtn = document.getElementById("detach-btn");
    if ($detachBtn) {
        $detachBtn.disabled = state.canDetach === false;
    }

    const $retileBtn = document.getElementById("retile-btn");
    if ($retileBtn) {
        $retileBtn.disabled = state.enabled === false;
    }

    const $displays = document.getElementById("displays");
    if ($displays) {
        $displays.textContent = "";

        const multiDisplay = state.displays.length > 1;
        let hasAnyWindow = false;

        for (const display of state.displays) {
            const $section = document.createElement("section");
            $section.className = "display-section";

            const $header = document.createElement("div");
            $header.className = "display-header";

            const $label = document.createElement("span");
            $label.textContent = multiDisplay ? `Display ${display.index + 1}` : "Current display";

            const $badge = document.createElement("span");
            $badge.className = "layout-badge";
            $badge.textContent = display.layout;

            $header.appendChild($label);
            $header.appendChild($badge);
            $section.appendChild($header);

            if (display.windows.length > 0) {
                hasAnyWindow = true;
                const aspect = display.workArea.height / Math.max(1, display.workArea.width);
                const mapHeight = Math.round(
                    Math.max(MIN_MAP_HEIGHT_PX, Math.min(MAX_MAP_HEIGHT_PX, MAP_WIDTH_PX * aspect)),
                );

                const $map = document.createElement("div");
                $map.className = "display-map";
                $map.style.height = `${mapHeight}px`;

                for (const win of display.windows) {
                    $map.appendChild(createTileButton(win, display.workArea, mapHeight));
                }
                $section.appendChild($map);
            }

            if (display.floatingWindows.length > 0) {
                hasAnyWindow = true;
                const $floatingGroup = document.createElement("div");
                $floatingGroup.className = "floating-group";

                const $floatingLabel = document.createElement("span");
                $floatingLabel.className = "floating-label";
                $floatingLabel.textContent = "Floating windows";
                $floatingGroup.appendChild($floatingLabel);

                for (const win of display.floatingWindows) {
                    $floatingGroup.appendChild(createFloatingButton(win));
                }
                $section.appendChild($floatingGroup);
            }

            $displays.appendChild($section);
        }

        if (hasAnyWindow === false) {
            const $empty = document.createElement("div");
            $empty.className = "empty-state";
            $empty.textContent = "No tileable Chrome windows found.";
            $displays.appendChild($empty);
        }
    }
}

function findWindowBySlot(state, slotNumber) {
    for (const display of state.displays) {
        const match = display.windows.find(win => win.slotNumber === slotNumber);
        if (match) {
            return match;
        }
    }
    return null;
}

async function initPopup() {
    const $optionsBtn = document.getElementById("open-options");
    if ($optionsBtn) {
        $optionsBtn.addEventListener("click", async () => {
            await chrome.runtime.openOptionsPage();
            window.close();
        });
    }

    const $detachBtn = document.getElementById("detach-btn");
    if ($detachBtn) {
        $detachBtn.addEventListener("click", async () => {
            try {
                await detachTabsToNewWindow();
            } catch (err) {
                console.error("Failed to detach tabs:", err);
            }
        });
    }

    const $retileBtn = document.getElementById("retile-btn");
    if ($retileBtn) {
        $retileBtn.addEventListener("click", async () => {
            try {
                await retileNow();
            } catch (err) {
                console.error("Failed to retile:", err);
            }
        });
    }

    document.addEventListener("keydown", async (event) => {
        if (currentState) {
            if (event.key >= "1" && event.key <= "9") {
                const slot = Number.parseInt(event.key, 10);
                const target = findWindowBySlot(currentState, slot);
                if (target && target.isCurrent === false) {
                    event.preventDefault();
                    await moveTabsToWindow(target.id);
                }
            } else if (event.key === "n" || event.key === "N") {
                if (currentState.canDetach) {
                    event.preventDefault();
                    await detachTabsToNewWindow();
                }
            } else if (event.key === "r" || event.key === "R") {
                if (currentState.enabled) {
                    event.preventDefault();
                    await retileNow();
                }
            }
        }
    });

    const currentWindow = await chrome.windows.getCurrent();
    const state = await chrome.runtime.sendMessage({
        type: "GET_POPUP_STATE",
        windowId: currentWindow ? currentWindow.id : null,
    });
    if (state && state.ok) {
        renderPopup(state);
    }
}

(async () => {
    try {
        await initPopup();
    } catch (err) {
        console.error("Failed to initialize ChromeTile popup:", err);
    }
})();
