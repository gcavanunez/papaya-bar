/**
 * Copying a tab's link: as `[Title](url)` when "Copy links as Markdown" is on, otherwise its
 * title and URL on separate lines. The pages and the copy-link shortcut both copy this way.
 */
import { formatTabAsMarkdown } from '@/utils'
import { readSettings } from './settings'

type Linkable = { title?: string; url?: string }

export const formatLink = (tab: Linkable, markdown: boolean) =>
	markdown ? formatTabAsMarkdown(tab) : `${tab.title}\n${tab.url}`

/**
 * The copy-link shortcut (⌘⇧1 / Ctrl+Shift+1), from the background worker: the active tab's
 * link, as the settings say. The background worker has no clipboard, so the page's content
 * script writes it; a page without one (chrome://, the Web Store) copies nothing.
 */
export async function copyActiveTabLink(): Promise<void> {
	const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
	if (tab?.id == null) return
	const { copyLinksInMarkdownFormat } = await readSettings()
	await chrome.tabs
		.sendMessage(tab.id, {
			message: 'copyText',
			textToCopy: formatLink(tab, copyLinksInMarkdownFormat),
		})
		.catch(() => undefined)
}
