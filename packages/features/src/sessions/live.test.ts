import { effectScope, nextTick } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PushInfo } from '@papaya/protocol/promise'
import type { Content } from 'tinybase'
import { followLive, isNewer, liveContent, readLive, type LiveIndex } from './live'
import { forgetReadPushes, openPushedLibrary } from './pushed'
import { pushedView } from './view'

const push: PushInfo = {
	id: 'psh_1',
	browserId: 'b-mac',
	seq: 1,
	parent: null,
	at: '2026-12-05T12:00:00.000Z',
	name: 'MacBook',
	epoch: 'e1',
	revision: 5,
	schemaVersion: 4,
	openSessionId: 'trip',
	sessions: 1,
	tabs: 2,
	bytes: 100,
}

const index = (names: Record<string, string>): Content => [
	{ sessions: Object.fromEntries(Object.entries(names).map(([id, name]) => [id, { name }])) },
	{ schemaVersion: 4 },
]

const live = (over: Partial<LiveIndex> & { content: Content }): LiveIndex => ({
	epoch: 'e1',
	revision: 6,
	at: Date.parse(push.at) + 60_000,
	openSessionId: 'trip',
	...over,
})

describe('a live library', () => {
	it('holds the index, how new it is and which session is open, and reads back as it was', () => {
		const written = liveContent(live({ content: index({ trip: 'Trip' }) }))
		expect(written[1]).toMatchObject({ schemaVersion: 4, liveEpoch: 'e1', liveRevision: 6 })
		expect(readLive(written)).toEqual(live({ content: index({ trip: 'Trip' }) }))
		expect(readLive(index({ trip: 'Trip' }))).toBeUndefined()
	})

	it('is newer than a push by revision in the same index, by time once started afresh', () => {
		expect(isNewer(live({ content: [{}, {}], revision: 5 }), push)).toBe(true)
		expect(isNewer(live({ content: [{}, {}], revision: 4 }), push)).toBe(false)
		expect(isNewer(live({ content: [{}, {}], epoch: 'e2', revision: 1 }), push)).toBe(true)
		const before = Date.parse(push.at) - 1
		expect(isNewer(live({ content: [{}, {}], epoch: 'e2', at: before }), push)).toBe(false)
	})
})

describe('following another browser', () => {
	beforeEach(() => forgetReadPushes())
	const api = {
		read: async () => ({
			push,
			index: {
				tables: { sessions: { trip: { name: 'Trip' } } },
				values: { schemaVersion: 4 },
			},
		}),
		readEntries: async () => ({ entries: {}, missing: [] }),
	}

	it('shows each update newer than what it shows, and stops with the pages', async () => {
		let send: ((live: LiveIndex) => void) | undefined
		const stop = vi.fn()
		const scope = effectScope()
		const view = scope.run(() =>
			pushedView({
				load: async () => ({
					...(await openPushedLibrary(api, 'psh_1')),
					browser: { id: 'b-mac', name: 'MacBook' },
				}),
				sessionRoute: () => '/',
				indexRoute: () => '/',
				follow: (onUpdate) => {
					send = onUpdate
					return stop
				},
			}),
		)!
		await view.library()
		expect(view.sessions.value.map((s) => s.name)).toEqual(['Trip'])
		expect(view.pushed.value?.liveAt).toBeUndefined()

		send!(
			live({
				content: index({ trip: 'Trip to Lisbon', home: 'Home' }),
				openSessionId: 'home',
			}),
		)
		await nextTick()
		await vi.waitFor(() =>
			expect(view.sessions.value.map((s) => s.name).sort()).toEqual([
				'Home',
				'Trip to Lisbon',
			]),
		)
		expect(view.openSession.value?.id).toBe('home')
		expect(view.pushed.value?.liveAt).toBeGreaterThan(0)

		// One older than what's shown changes nothing, nor one at another schema
		send!(live({ content: index({ old: 'Old' }), revision: 5 }))
		send!(live({ content: [index({ newer: 'Newer' })[0], { schemaVersion: 5 }], revision: 9 }))
		await nextTick()
		expect(view.sessions.value.map((s) => s.name).sort()).toEqual(['Home', 'Trip to Lisbon'])

		scope.stop()
		expect(stop).toHaveBeenCalledOnce()
	})

	it("asks for a new WebSocket while it can't reach one, and stops when told", async () => {
		const url = vi.fn(async () => 'ws://127.0.0.1:9/nobody-here')
		const stop = followLive({ url, onUpdate: () => undefined, retryMs: 20 })
		await vi.waitFor(() => expect(url.mock.calls.length).toBeGreaterThanOrEqual(3), {
			timeout: 3000,
		})
		stop()
		const calls = url.mock.calls.length
		await new Promise((resolve) => setTimeout(resolve, 300))
		expect(url.mock.calls.length).toBe(calls)
	})
})
