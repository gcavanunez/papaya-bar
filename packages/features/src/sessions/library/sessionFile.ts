/**
 * One session as a file of its own, as the Sessions page downloads it: its name and notes
 * with its windows, groups and tabs. Reading one takes only what a session's content holds,
 * of the right types, so a hand-edited or older file still opens.
 */
import { MAX_FAVICON_CHARS, NO_GROUP, type SavedTab, type SessionContent } from './model'

export interface SessionFile {
	title?: string
	description?: string
	tabs?: {
		url?: string
		title?: string
		favIconUrl?: string
		windowId?: number
		groupId?: number
		active?: boolean
	}[]
	groups?: {
		id: number
		title?: string
		color?: string
		collapsed?: boolean
		windowId?: number
	}[]
	windows?: { id?: number; left?: number; top?: number; width?: number; height?: number }[]
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')
const num = (v: unknown, fallback = 0) =>
	typeof v === 'number' && Number.isFinite(v) ? v : fallback

/**
 * A session file's content. A tab in a group the file doesn't have is left ungrouped,
 * a data-URL favicon too big to keep is dropped, and groups no tab is in are left out.
 */
export function readSessionFile(file: SessionFile): SessionContent {
	if (!Array.isArray(file?.tabs)) throw new Error('That file doesn’t look like a saved session')
	const groups = (file.groups ?? [])
		.filter((g) => typeof g?.id === 'number')
		.map((g) => ({
			id: g.id,
			title: str(g.title),
			color: str(g.color) || 'grey',
			collapsed: !!g.collapsed,
			windowId: num(g.windowId),
		}))
	const groupIds = new Set(groups.map((g) => g.id))
	const tabs: SavedTab[] = file.tabs.map((t) => {
		const groupId = num(t.groupId, NO_GROUP)
		const favIconUrl = str(t.favIconUrl)
		return {
			url: str(t.url),
			title: str(t.title),
			favIconUrl:
				favIconUrl.startsWith('data:') && favIconUrl.length > MAX_FAVICON_CHARS
					? ''
					: favIconUrl,
			windowId: num(t.windowId),
			groupId: groupIds.has(groupId) ? groupId : NO_GROUP,
			active: !!t.active,
		}
	})
	const used = new Set(tabs.map((t) => t.groupId))
	return {
		tabs,
		groups: groups.filter((g) => used.has(g.id)),
		windows: (file.windows ?? []).map((w) => ({
			id: num(w.id),
			left: w.left,
			top: w.top,
			width: w.width,
			height: w.height,
		})),
	}
}
