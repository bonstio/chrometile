import { isChromebook } from "../is_chromebook.js";
import { DenyList } from "./deny_list.js";

function hideElement(id) {
    const $el = document.getElementById(id);
    if ($el) {
        $el.style.display = "none";
    } else {
        console.error(`Can't find ${id}`);
    }
}

function showElement(id) {
    const $el = document.getElementById(id);
    if ($el) {
        $el.style.display = "block";
    } else {
        console.error(`Can't find ${id}`);
    }
}

function appendKeyBadges(container, shortcutText) {
    const parts = shortcutText.split("+").map(part => part.trim()).filter(part => part.length > 0);
    for (const part of parts) {
        const $kbd = document.createElement("kbd");
        $kbd.textContent = part;
        container.appendChild($kbd);
    }
}

async function notifyBackground(payload) {
    try {
        await chrome.runtime.sendMessage(payload);
    } catch (err) {
        console.warn("Unable to notify background service worker:", err);
    }
}

async function loadSetupOption(settingName, defaultValue, onSettingChanged) {
    const $setting = document.getElementById(settingName);
    if ($setting) {
        const settings = await chrome.storage.local.get({ [settingName]: defaultValue });
        $setting.value = settings[settingName];
        $setting.addEventListener("change", async () => {
            await chrome.storage.local.set({ [settingName]: $setting.value });
            if (typeof onSettingChanged === "function") {
                await onSettingChanged();
            }
        });
    }
}

let optionsLoaded = false;

async function loadSetupOptions() {
    if (optionsLoaded) {
        return;
    }
    optionsLoaded = true;

    await Promise.all([
        loadSetupOption("margin", 2, () => notifyBackground({ retile: true })),
        loadSetupOption("denylist", DenyList.defaults(), () => notifyBackground({ denylist_updated: true })),
    ]);

    const $tbody = document.getElementById("keys");
    const commands = await chrome.commands.getAll();
    for (const command of commands) {
        const $row = document.createElement("tr");

        const $scut = document.createElement("td");
        if (command.shortcut) {
            appendKeyBadges($scut, command.shortcut);
        } else {
            $scut.textContent = "<none>";
        }

        const $desc = document.createElement("td");
        if (command.description) {
            $desc.textContent = command.description.replace(/ \(Recommended.+/, "");
        } else if (command.name === "_execute_action") {
            $desc.textContent = "Open ChromeTile tab mover popup";
        } else {
            $desc.textContent = command.name;
        }

        const $recom = document.createElement("td");
        const recommendedMatch = command.description
            ? command.description.match(/Recommended:\s*(.+?)\)/)
            : null;
        if (recommendedMatch) {
            appendKeyBadges($recom, recommendedMatch[1]);
        }

        $row.appendChild($scut);
        $row.appendChild($desc);
        $row.appendChild($recom);

        $tbody.appendChild($row);
    }

    const $configure = document.getElementById("configure");
    if ($configure) {
        $configure.addEventListener("click", async (event) => {
            event.preventDefault();
            await chrome.tabs.create({ url: "chrome://extensions/configureCommands" });
        });
    }
}

async function initOptionsPage() {
    hideElement("options");

    const isCrOS = await isChromebook();
    if (isCrOS) {
        hideElement("warning");
    } else {
        showElement("warning");
    }

    const $enabled = document.getElementById("enabled");
    if ($enabled) {
        const settings = await chrome.storage.local.get({ enabled: isCrOS });
        $enabled.checked = Boolean(settings.enabled);

        if ($enabled.checked) {
            await loadSetupOptions();
            showElement("options");
        }

        $enabled.addEventListener("change", async () => {
            const nextEnabled = $enabled.checked;
            await chrome.storage.local.set({ enabled: nextEnabled });
            await notifyBackground({ enabled: nextEnabled });
            if (nextEnabled) {
                await loadSetupOptions();
                showElement("options");
            } else {
                hideElement("options");
            }
        });
    }
}

(async () => {
    try {
        await initOptionsPage();
    } catch (err) {
        console.error("Failed to initialize options page:", err);
    }
})();
