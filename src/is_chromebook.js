export async function isChromebook() {
    const info = await chrome.runtime.getPlatformInfo();
    return info.os === "cros";
}
