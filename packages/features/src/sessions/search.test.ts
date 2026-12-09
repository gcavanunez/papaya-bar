import { describe, expect, it } from 'vitest'
import { hasWords, highlight, searchWords, tabMatches, withSearch } from './search'

describe('searching saved tabs', () => {
	it('matches every word, in any order, whatever the case', () => {
		const tab = {
			title: 'Generative AI guidelines | Apple Developer',
			url: 'https://developer.apple.com/design/macos',
		}
		expect(tabMatches(tab, searchWords('  macOS  AI guidelines '))).toBe(true)
		expect(tabMatches(tab, searchWords('guidelines windows'))).toBe(false)
		expect(hasWords('anything', searchWords(''))).toBe(true)
	})

	it('marks where the words are, for highlighting', () => {
		expect(highlight('macOS AI guidelines', ['ai', 'macos'])).toEqual([
			{ text: 'macOS', hit: true },
			{ text: ' ', hit: false },
			{ text: 'AI', hit: true },
			{ text: ' guidelines', hit: false },
		])
		// Overlapping words make one run
		expect(highlight('banana', ['ana', 'nan'])).toEqual([
			{ text: 'b', hit: false },
			{ text: 'anana', hit: true },
		])
		expect(highlight('plain', [])).toEqual([{ text: 'plain', hit: false }])
	})

	it('keeps the search in a route, with what the route already asks', () => {
		expect(
			withSearch({ name: 'sessions.show', query: { browser: 'b1' } }, ' macos ai '),
		).toEqual({
			name: 'sessions.show',
			query: { browser: 'b1', q: 'macos ai' },
		})
		expect(withSearch('/browsers/b1/sessions/home', 'macos')).toBe(
			'/browsers/b1/sessions/home?q=macos',
		)
		expect(withSearch({ name: 'sessions' }, '')).toEqual({ name: 'sessions' })
	})
})
