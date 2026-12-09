/**
 * Searching saved tabs, the same way on the Sessions list and on a session's page: a tab
 * matches when its title and address hold every word searched, in any order, whatever
 * their case. So "macos ai guidelines" finds "AI guidelines … | macOS" as well.
 */
import type { LocationQuery, RouteLocationRaw } from 'vue-router'
import type { SavedTab } from './library/model'

/** The words searched, lowercased; none for an empty search */
export const searchWords = (query: string): string[] =>
	query.trim().toLowerCase().split(/\s+/).filter(Boolean)

/** Whether text holds every word (true when there are none) */
export const hasWords = (text: string, words: readonly string[]) => {
	const lower = text.toLowerCase()
	return words.every((word) => lower.includes(word))
}

/** What a tab is searched by: its title and its address */
export const tabMatches = (tab: Pick<SavedTab, 'title' | 'url'>, words: readonly string[]) =>
	hasWords(`${tab.title} ${tab.url}`, words)

export interface Piece {
	readonly text: string
	readonly hit: boolean
}

/** Text in pieces, each marked when it's one of the words searched, for highlighting */
export function highlight(text: string, words: readonly string[]): Piece[] {
	if (!words.length || !text) return [{ text, hit: false }]
	const lower = text.toLowerCase()
	const hits = new Array<boolean>(text.length).fill(false)
	for (const word of words) {
		for (let at = lower.indexOf(word); at !== -1; at = lower.indexOf(word, at + 1))
			hits.fill(true, at, at + word.length)
	}
	const pieces: Piece[] = []
	let start = 0
	for (let i = 1; i <= text.length; i++) {
		if (i < text.length && hits[i] === hits[start]) continue
		pieces.push({ text: text.slice(start, i), hit: hits[start] === true })
		start = i
	}
	return pieces
}

/** A page's query with the search as its `q` (none when empty), keeping what else it holds */
export function querySearch(query: LocationQuery, search: string): LocationQuery {
	const { q: _old, ...rest } = query
	const q = search.trim()
	return q ? { ...rest, q } : rest
}

/** The search a page was opened with, from its `q` */
export const searchOf = (query: LocationQuery) => (typeof query.q === 'string' ? query.q : '')

/** A route with the search kept in its `q`, so the page it opens can show the same */
export function withSearch(route: RouteLocationRaw, query: string): RouteLocationRaw {
	const q = query.trim()
	if (!q) return route
	if (typeof route === 'string')
		return `${route}${route.includes('?') ? '&' : '?'}q=${encodeURIComponent(q)}`
	return { ...route, query: { ...('query' in route ? route.query : {}), q } }
}
