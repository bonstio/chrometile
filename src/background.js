import { isChromebook } from "./is_chromebook.js";
import { createChromeTileManager } from "./manager.js";

const manager = createChromeTileManager(chrome, { isChromebookFn: isChromebook });

let displayChangeTimer = null;

function scheduleDisplayRetile() {
    if (displayChangeTimer !== null) {
        clearTimeout(displayChangeTimer);
    }
    displayChangeTimer = setTimeout(async () => {
        displayChangeTimer = null;
        try {
            await manager.tileWindows({ force: false });
        } catch (err) {
            console.error("Failed to retile after display change:", err);
        }
    }, 400);
}

async function runSafely(label, fn) {
    try {
        await fn();
    } catch (err) {
        console.error(`ChromeTile ${label} failed:`, err);
    }
}

// Register all MV3 event listeners synchronously at the top level so Chrome
// reliably wakes the service worker and replays events after idle suspension.
chrome.runtime.onInstalled.addListener(() => {
    runSafely("onInstalled", () => manager.tileWindows({ force: false }));
});

chrome.runtime.onStartup.addListener(() => {
    runSafely("onStartup", () => manager.tileWindows({ force: false }));
});

chrome.system.display.onDisplayChanged.addListener(() => {
    scheduleDisplayRetile();
});

chrome.tabs.onDetached.addListener((tabId, detachInfo) => {
    manager.handleTabDetached(tabId, detachInfo);
});

chrome.tabs.onAttached.addListener((tabId, attachInfo) => {
    manager.handleTabAttached(tabId, attachInfo);
});

chrome.windows.onCreated.addListener((win) => {
    runSafely("onCreated", () => manager.handleWindowCreated(win));
});

chrome.windows.onBoundsChanged.addListener((win) => {
    manager.handleWindowBoundsChanged(win);
});

chrome.windows.onRemoved.addListener((windowId) => {
    runSafely("onRemoved", () => manager.handleWindowRemoved(windowId));
});

chrome.windows.onFocusChanged.addListener((windowId) => {
    runSafely("onFocusChanged", () => manager.handleFocusChanged(windowId));
});

chrome.commands.onCommand.addListener((command) => {
    console.log(command);
    runSafely(`onCommand(${command})`, () => manager.handleCommand(command));
});

// Events sent by options page and toolbar popup
chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
    (async () => {
        try {
            const result = await manager.handleMessage(request);
            sendResponse(result);
        } catch (err) {
            console.error("ChromeTile onMessage failed:", err);
            sendResponse({ ok: false, error: String(err) });
        }
    })();
    return true;
});

chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local") {
        const relevantChange = Object.prototype.hasOwnProperty.call(changes, "margin")
            || Object.prototype.hasOwnProperty.call(changes, "denylist")
            || Object.prototype.hasOwnProperty.call(changes, "enabled");
        if (relevantChange) {
            runSafely("storage.onChanged", () => manager.tileWindows({ force: false }));
        }
    }
});
