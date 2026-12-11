import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installFakeChrome } from '@/test/fakeChrome'
import { SERVER, fakeSyncServer, type FakeSyncServer } from '@/test/fakeSyncServer'
import { VERSION_KEY_PREFIX } from '@/lib/library/blobs'
import type { SessionContent } from '@papaya/features/sessions/library/model'
import { readIndex } from '@/lib/library/persist'
import { DEVICE_KEY } from '@/lib/library/state'
import {
	createSession,
	getSession,
	referencedEntries,
	setContent,
} from '@papaya/features/sessions/library/store'
import { createLibraryWriter, type LibraryWriter } from '@/lib/library/writer'
import { syncApi } from '@papaya/protocol/promise'
import { UPLOAD_BATCH_BYTES, pushLibrary } from './push'
import { CONNECTION_KEY, SYNC_STATE_KEY, syncStatus, type SyncState } from './state'
import {
	AFTER_CHANGE_MS,
	AT_START_MS,
	PUSH_ALARM,
	PUSH_EVERY_MS,
	RETRY_MS,
	createSyncWorker,
	type SyncWorker,
} from './worker'

const data = (...urls: string[]): SessionContent => ({
	tabs: urls.map((url) => ({
		url,
		title: url,
		favIconUrl: '',
		windowId: 1,
		groupId: -1,
		active: false,
	})),
	groups: [],
	windows: [{ id: 1 }],
})

const settle = async () => {
	for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 2))
}

let fake: ReturnType<typeof installFakeChrome>
let writer: LibraryWriter
let server: FakeSyncServer
let browserId = ''

beforeEach(async () => {
	fake = installFakeChrome()
	writer = createLibraryWriter()
	server = fakeSyncServer()
	await writer.library()
	browserId = (fake.storage.get(DEVICE_KEY) as { browserId: string }).browserId
})

afterEach(() => fake.stopWorker())

const add = (name: string, ...urls: string[]) =>
	writer.enqueue((lib) => createSession(lib, { name }, data(...urls)))

const api = () => syncApi(SERVER, server.signIn(browserId), server.fetchImpl)

describe('a push', () => {
	it('uploads every saved tab the index refers to, then commits the index', async () => {
		await add('Trip', 'https://flights.com', 'https://hotel.com')
		await add('Taxes', 'https://irs.gov')
		const outcome = await pushLibrary(api(), { head: '', epoch: '', revision: 0, name: '' })
		expect(outcome.kind).toBe('pushed')
		const stored = (await readIndex())!
		const pushed = server.latest(browserId)!
		expect(pushed).toMatchObject({
			parent: null,
			epoch: stored.epoch,
			revision: stored.revision,
			schemaVersion: Number(stored.content[1].schemaVersion) || 0,
			sessions: 2,
			tabs: 3,
		})
		expect(pushed.name).toMatch(/on|Chrome/)
		expect(pushed.index).toEqual({ tables: stored.content[0], values: stored.content[1] })
		// Every entry the index refers to, as stored
		const lib = await writer.library()
		for (const id of referencedEntries(lib))
			expect(server.entries.get(id)).toEqual(
				JSON.parse(fake.storage.get(VERSION_KEY_PREFIX + id) as string),
			)
		// Saved tabs first, the commit last
		expect(server.requests).toEqual([
			'POST /api/entries/missing',
			'POST /api/entries',
			'POST /api/pushes',
		])
	})

	it('the next uploads only what is new, following the last push', async () => {
		await add('Trip', 'https://flights.com')
		const first = await pushLibrary(api(), { head: '', epoch: '', revision: 0, name: '' })
		if (first.kind !== 'pushed') throw new Error(first.kind)
		await add('Taxes', 'https://irs.gov')
		server.requests.length = 0
		const uploaded = server.entries.size
		const second = await pushLibrary(api(), {
			head: first.push.id,
			epoch: first.epoch,
			revision: first.revision,
			name: first.name,
		})
		if (second.kind !== 'pushed') throw new Error(second.kind)
		expect(second.push.parent).toBe(first.push.id)
		expect(second.uploaded).toBe(1)
		expect(server.entries.size).toBe(uploaded + 1)
		// Nothing changed since: nothing to do, and nothing asked of the server
		server.requests.length = 0
		const again = await pushLibrary(api(), {
			head: second.push.id,
			epoch: second.epoch,
			revision: second.revision,
			name: second.name,
		})
		expect(again).toEqual({ kind: 'unchanged' })
		expect(server.requests).toEqual([])
	})

	it('uploads big libraries in batches', async () => {
		const big = (n: number) =>
			data(
				...Array.from(
					{ length: 400 },
					(_, i) => `https://example.com/${n}/${'x'.repeat(3000)}/${i}`,
				),
			)
		for (let n = 0; n < 6; n++)
			await writer.enqueue((lib) => createSession(lib, { name: `S${n}` }, big(n)))
		await pushLibrary(api(), { head: '', epoch: '', revision: 0, name: '' })
		const uploads = server.requests.filter((r) => r === 'POST /api/entries').length
		expect(uploads).toBeGreaterThan(1)
		const total = [...server.entries.values()].reduce(
			(n: number, e) => n + JSON.stringify(e).length,
			0,
		)
		expect(uploads).toBeGreaterThanOrEqual(Math.ceil(total / UPLOAD_BATCH_BYTES))
	})

	it('sends saved tabs the server lost track of, and commits again', async () => {
		await add('Trip', 'https://flights.com')
		const lib = await writer.library()
		server.forgetBeforeCommit([...referencedEntries(lib)])
		const outcome = await pushLibrary(api(), { head: '', epoch: '', revision: 0, name: '' })
		expect(outcome.kind).toBe('pushed')
		expect(server.requests.filter((r) => r === 'POST /api/pushes')).toHaveLength(2)
	})

	it('starts again when the library changes under it', async () => {
		const id = await add('Trip', 'https://flights.com')
		const lib = await writer.library()
		const entry = getSession(lib, id)!.contentId
		// The entry it's about to upload is replaced (and deleted) by an autosave
		const fetchImpl = server.fetchImpl
		const racing = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const answer = await fetchImpl(input, init)
			if (String(input).endsWith('/api/entries/missing')) {
				await writer.enqueue((l) => setContent(l, id, data('https://cafe.com'), 'never'))
				expect(fake.storage.has(VERSION_KEY_PREFIX + entry)).toBe(false)
			}
			return answer
		}) as typeof fetch
		const token = server.signIn(browserId)
		const outcome = await pushLibrary(syncApi(SERVER, token, racing), {
			head: '',
			epoch: '',
			revision: 0,
			name: '',
		})
		expect(outcome).toEqual({ kind: 'changed' })
		expect(server.pushes.size).toBe(0)
	})

	it('has nothing to push before the library is stored', async () => {
		fake = installFakeChrome()
		expect(await pushLibrary(api(), { head: '', epoch: '', revision: 0, name: '' })).toEqual({
			kind: 'nothing',
		})
	})
})

describe('pushing from the worker', () => {
	let clock = 1_800_000_000_000
	let planned: number | null = null
	let worker: SyncWorker
	const alarms = {
		create: (name: string, info: { when: number }) => {
			expect(name).toBe(PUSH_ALARM)
			planned = info.when
		},
		clear: () => void (planned = null),
	}
	const state = () => fake.storage.get(SYNC_STATE_KEY) as SyncState

	beforeEach(async () => {
		clock = 1_800_000_000_000
		planned = null
		worker = createSyncWorker({ fetchImpl: server.fetchImpl, now: () => clock, alarms })
		await worker.start()
	})
	afterEach(() => worker.stop())

	async function connect() {
		const token = server.signIn(browserId)
		return worker.commands.connect({
			server: SERVER,
			token,
			email: 'me@example.com',
			browserId,
		})
	}

	it('pushes once signed in, and is pushed until the library changes', async () => {
		await add('Trip', 'https://flights.com')
		const result = await connect()
		expect(result.kind).toBe('pushed')
		const stored = (await readIndex())!
		expect(state()).toMatchObject({
			head: server.latest(browserId)!.id,
			pushedRevision: stored.revision,
			pushedAt: clock,
			problem: null,
			pushing: false,
		})
		const connection = fake.storage.get(CONNECTION_KEY) as { token: string; email: string }
		expect(connection).toMatchObject({ email: 'me@example.com', token: `pb_${browserId}` })
		expect(syncStatus(connection as never, state(), stored)).toBe('pushed')

		// A change: behind, with a push planned no sooner than 10 minutes after the last
		clock += 60_000
		await add('Taxes', 'https://irs.gov')
		await settle()
		expect(syncStatus(connection as never, state(), await readIndex())).toBe('behind')
		expect(planned).toBe(state().pushedAt + PUSH_EVERY_MS)
		// More changes don't move it later
		clock += 60_000
		await add('Work', 'https://jira.com')
		await settle()
		expect(planned).toBe(state().pushedAt + PUSH_EVERY_MS)

		// The alarm goes off
		clock = planned!
		worker.onAlarm({ name: PUSH_ALARM })
		await settle()
		await worker.push()
		expect(server.latest(browserId)!.sessions).toBe(3)
		expect(syncStatus(connection as never, state(), await readIndex())).toBe('pushed')
		expect(planned).toBeNull()
	})

	it('a rename is pushed too, though the library did not change', async () => {
		await add('Trip', 'https://flights.com')
		await connect()
		clock += 3 * PUSH_EVERY_MS
		await writer.run('renameBrowser', { name: 'Test Mac' })
		await settle()
		expect(planned).toBe(clock + AFTER_CHANGE_MS)
		const connection = fake.storage.get(CONNECTION_KEY) as never
		expect(syncStatus(connection, state(), await readIndex(), 'Test Mac')).toBe('behind')
		const result = await worker.push()
		expect(result.kind).toBe('pushed')
		expect(server.latest(browserId)!.name).toBe('Test Mac')
		expect(state().pushedName).toBe('Test Mac')
		expect(syncStatus(connection, state(), await readIndex(), 'Test Mac')).toBe('pushed')
	})

	it('a change long after the last push goes a minute later', async () => {
		await add('Trip', 'https://flights.com')
		await connect()
		clock += 3 * PUSH_EVERY_MS
		await add('Taxes', 'https://irs.gov')
		await settle()
		expect(planned).toBe(clock + AFTER_CHANGE_MS)
	})

	it('signing in again as a browser that pushed carries on from its latest push', async () => {
		await add('Trip', 'https://flights.com')
		await connect()
		const head = server.latest(browserId)!.id
		await worker.commands.signOut()
		expect(state().head).toBe('')
		const again = await connect()
		expect(again).toEqual({ kind: 'unchanged' })
		expect(state().head).toBe(head)
	})

	it("retries further apart while the server can't be reached, and changes don't hurry it", async () => {
		await add('Trip', 'https://flights.com')
		await connect()
		await add('Taxes', 'https://irs.gov')
		server.setOffline(true)
		const failed = await worker.push()
		expect(failed).toMatchObject({ kind: 'failed', problem: { kind: 'offline' } })
		expect(planned).toBe(clock + RETRY_MS[0]!)
		expect(state().problem?.message).toMatch(/Couldn't reach sync.test/)
		await add('Work', 'https://jira.com')
		await settle()
		expect(planned).toBe(clock + RETRY_MS[0]!)
		await worker.push()
		expect(planned).toBe(clock + RETRY_MS[1]!)
		server.setOffline(false)
		expect((await worker.push()).kind).toBe('pushed')
		expect(state()).toMatchObject({ problem: null, failures: 0 })
	})

	it('signed out elsewhere: stops, forgets its token, and plans nothing', async () => {
		await add('Trip', 'https://flights.com')
		await connect()
		server.signOut(browserId)
		await add('Taxes', 'https://irs.gov')
		const failed = await worker.push()
		expect(failed).toMatchObject({ kind: 'failed', problem: { kind: 'signed-out' } })
		expect((fake.storage.get(CONNECTION_KEY) as { token: string }).token).toBe('')
		expect(planned).toBeNull()
		expect(await worker.push()).toEqual({ kind: 'off' })
	})

	it('Push now with nothing new still finds out this browser was signed out', async () => {
		await add('Trip', 'https://flights.com')
		await connect()
		server.signOut(browserId)
		// Planned pushes with nothing to send ask nothing of the server
		expect(await worker.push()).toEqual({ kind: 'unchanged' })
		const failed = await worker.commands.pushNow()
		expect(failed).toMatchObject({ kind: 'failed', problem: { kind: 'signed-out' } })
		expect((fake.storage.get(CONNECTION_KEY) as { token: string }).token).toBe('')
	})

	it("a push whose answer was lost: the next carries on from it, as this browser's own", async () => {
		await add('Trip', 'https://flights.com')
		await connect()
		const first = state().head
		await add('Taxes', 'https://irs.gov')
		server.loseNextReply()
		const lost = await worker.push()
		// The server took it, but this browser never heard
		expect(lost).toMatchObject({ kind: 'failed', problem: { kind: 'offline' } })
		const taken = server.latest(browserId)!
		expect(taken.parent).toBe(first)
		expect(state()).toMatchObject({ head: first, sent: { parent: first } })

		await add('Work', 'https://jira.com')
		const next = await worker.push()
		expect(next.kind).toBe('pushed')
		// It followed the push whose answer was lost, rather than calling it a copy's
		expect(server.latest(browserId)!.parent).toBe(taken.id)
		expect(state()).toMatchObject({
			head: server.latest(browserId)!.id,
			problem: null,
			sent: null,
		})
	})

	it('a copy that pushed after a lost answer is still a copy', async () => {
		await add('Trip', 'https://flights.com')
		await connect()
		await add('Taxes', 'https://irs.gov')
		server.loseNextReply()
		await worker.push()
		// Another copy of this profile pushes on top of it
		server.pushElsewhere(browserId)
		await add('Work', 'https://jira.com')
		expect(await worker.push()).toMatchObject({ kind: 'failed', problem: { kind: 'stale' } })
		expect(state().sent).toBeNull()
	})

	it('Continue as this browser carries on from its latest push, and pushes', async () => {
		await add('Trip', 'https://flights.com')
		await connect()
		server.pushElsewhere(browserId)
		await add('Taxes', 'https://irs.gov')
		expect(await worker.push()).toMatchObject({ kind: 'failed', problem: { kind: 'stale' } })
		const latest = server.latest(browserId)!.id
		// It goes on changing while it waits
		await add('Work', 'https://jira.com')

		expect((await worker.commands.continueHere()).kind).toBe('pushed')
		expect(server.latest(browserId)!.parent).toBe(latest)
		expect(state()).toMatchObject({ head: server.latest(browserId)!.id, problem: null })
	})

	it('a copy of this browser pushed as it: waits, until started as a new browser', async () => {
		await add('Trip', 'https://flights.com')
		await connect()
		server.pushElsewhere(browserId)
		await add('Taxes', 'https://irs.gov')
		const failed = await worker.push()
		expect(failed).toMatchObject({ kind: 'failed', problem: { kind: 'stale' } })
		expect(planned).toBeNull()
		await add('Work', 'https://jira.com')
		await settle()
		expect(planned).toBeNull()

		await worker.commands.newIdentity()
		const device = fake.storage.get(DEVICE_KEY) as { browserId: string }
		expect(device.browserId).not.toBe(browserId)
		expect((fake.storage.get(CONNECTION_KEY) as { token: string }).token).toBe('')
		expect(state()).toMatchObject({ head: '', problem: null })
	})

	it('Chrome starting plans a push soon; a worker stopped mid-push picks up', async () => {
		await add('Trip', 'https://flights.com')
		await connect()
		await add('Taxes', 'https://irs.gov')
		await worker.chromeStarted()
		expect(planned).toBe(clock + AT_START_MS)

		// Stopped mid-push, with nothing planned
		await chrome.storage.local.set({
			[SYNC_STATE_KEY]: { ...state(), pushing: true, nextAt: 0 },
		})
		planned = null
		worker.stop()
		worker = createSyncWorker({ fetchImpl: server.fetchImpl, now: () => clock, alarms })
		await worker.start()
		expect(state().pushing).toBe(false)
		expect(planned).not.toBeNull()
	})

	it('signing out tells the server and forgets the token', async () => {
		await add('Trip', 'https://flights.com')
		await connect()
		await worker.commands.signOut()
		expect(server.browsers.get(browserId)!.signedOut).toBe(true)
		expect(fake.storage.get(CONNECTION_KEY)).toMatchObject({
			token: '',
			email: 'me@example.com',
		})
		expect(state()).toMatchObject({ head: '', nextAt: 0 })
	})
})
