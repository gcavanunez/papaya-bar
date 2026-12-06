/** Pages that belong to this extension (the manager itself, the side panel, …). */
export function isOwnExtensionUrl(url?: string): boolean {
	if (!url || typeof chrome === 'undefined' || !chrome.runtime?.id) return false
	return url.startsWith(`chrome-extension://${chrome.runtime.id}/`)
}
