import { describe, it } from "node:test";
import assert from "node:assert/strict";

function createEventEmitter() {
    const listeners = [];
    return {
        addListener(fn) {
            listeners.push(fn);
        },
        getListeners() {
            return listeners;
        },
        emit(...args) {
            return listeners.map(fn => fn(...args));
        },
    };
}

describe("MV3 background.js top-level listener wiring", () => {
    it("registers all required MV3 event listeners synchronously at top level and handles messages/storage cleanly", async () => {
        let windowsGetAllCalls = 0;

        const events = {
            onInstalled: createEventEmitter(),
            onStartup: createEventEmitter(),
            onMessage: createEventEmitter(),
            onDisplayChanged: createEventEmitter(),
            onTabDetached: createEventEmitter(),
            onTabAttached: createEventEmitter(),
            onCreated: createEventEmitter(),
            onBoundsChanged: createEventEmitter(),
            onRemoved: createEventEmitter(),
            onFocusChanged: createEventEmitter(),
            onCommand: createEventEmitter(),
            onStorageChanged: createEventEmitter(),
        };

        const store = { local: new Map(), session: new Map() };
        function makeArea(map) {
            return {
                async get(keys) {
                    const out = {};
                    for (const [k, v] of Object.entries(keys)) {
                        out[k] = map.has(k) ? map.get(k) : v;
                    }
                    return out;
                },
                async set(values) {
                    for (const [k, v] of Object.entries(values)) {
                        map.set(k, v);
                    }
                },
            };
        }

        globalThis.chrome = {
            runtime: {
                onInstalled: events.onInstalled,
                onStartup: events.onStartup,
                onMessage: events.onMessage,
                async getPlatformInfo() {
                    return { os: "cros" };
                },
            },
            storage: {
                local: makeArea(store.local),
                session: makeArea(store.session),
                onChanged: events.onStorageChanged,
            },
            system: {
                display: {
                    onDisplayChanged: events.onDisplayChanged,
                    async getInfo() {
                        return [{
                            id: "d1",
                            isPrimary: true,
                            workArea: { left: 0, top: 0, width: 1920, height: 1080 },
                            bounds: { left: 0, top: 0, width: 1920, height: 1080 },
                        }];
                    },
                },
            },
            tabs: {
                onDetached: events.onTabDetached,
                onAttached: events.onTabAttached,
            },
            windows: {
                WindowType: { NORMAL: "normal", POPUP: "popup", PANEL: "panel", APP: "app", DEVTOOLS: "devtools" },
                onCreated: events.onCreated,
                onBoundsChanged: events.onBoundsChanged,
                onRemoved: events.onRemoved,
                onFocusChanged: events.onFocusChanged,
                async getAll() {
                    windowsGetAllCalls++;
                    return [];
                },
                async getLastFocused() {
                    throw new Error("none");
                },
                async update() {
                    return null;
                },
            },
            commands: {
                onCommand: events.onCommand,
            },
        };

        // Import background.js and verify every listener was registered synchronously.
        await import("../src/background.js");

        assert.strictEqual(events.onInstalled.getListeners().length, 1, "onInstalled must be registered synchronously");
        assert.strictEqual(events.onStartup.getListeners().length, 1, "onStartup must be registered synchronously");
        assert.strictEqual(events.onDisplayChanged.getListeners().length, 1, "onDisplayChanged must be registered synchronously");
        assert.strictEqual(events.onTabDetached.getListeners().length, 1, "tabs.onDetached must be registered synchronously");
        assert.strictEqual(events.onTabAttached.getListeners().length, 1, "tabs.onAttached must be registered synchronously");
        assert.strictEqual(events.onCreated.getListeners().length, 1, "onCreated must be registered synchronously");
        assert.strictEqual(events.onBoundsChanged.getListeners().length, 1, "windows.onBoundsChanged must be registered synchronously");
        assert.strictEqual(events.onRemoved.getListeners().length, 1, "onRemoved must be registered synchronously");
        assert.strictEqual(events.onFocusChanged.getListeners().length, 1, "onFocusChanged must be registered synchronously");
        assert.strictEqual(events.onCommand.getListeners().length, 1, "onCommand must be registered synchronously");
        assert.strictEqual(events.onMessage.getListeners().length, 1, "onMessage must be registered synchronously");
        assert.strictEqual(events.onStorageChanged.getListeners().length, 1, "storage.onChanged must be registered synchronously");

        // Verify session storage changes do NOT trigger a retile feedback loop.
        windowsGetAllCalls = 0;
        events.onStorageChanged.emit({ chrometile_session_state: { newValue: {} } }, "session");
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.strictEqual(
            windowsGetAllCalls,
            0,
            "Session storage updates must NOT trigger storage.onChanged retiling",
        );

        // Verify onMessage returns true synchronously and calls sendResponse({ ok: true }).
        let responsePayload = null;
        const returnValues = events.onMessage.emit(
            { retile: true },
            {},
            (resp) => { responsePayload = resp; },
        );
        assert.strictEqual(
            returnValues[0],
            true,
            "onMessage listener must return true to keep the MV3 message channel open",
        );
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.deepStrictEqual(
            responsePayload,
            { ok: true },
            "onMessage listener should asynchronously respond with { ok: true }",
        );
        assert.ok(
            windowsGetAllCalls >= 1,
            "retile message should trigger a tiling pass",
        );
    });
});
