/**
 * useSync — pushing to papaya-sync, for pages: where this browser stands, signing in with an
 * emailed code, your browsers, and Push now. Pushing itself runs in the background worker
 * (lib/sync/worker.ts); a page only reads how it's going and asks.
 */
import { computed, ref } from 'vue'
import { format, isToday } from 'date-fns'
import { timeAgo } from '@papaya/features/format'
import { getLibrary } from '@/lib/library/client'
import { INDEX_KEY, parseIndex, readIndex } from '@/lib/library/persist'
import { chromeDevice } from '@/lib/library/state'
import { SyncApiError, normalizeServer, syncApi, type BrowserInfo } from '@papaya/protocol/promise'
import { sendSync } from '@/lib/sync/client'
import {
	CONNECTION_DEFAULTS,
	STALE_MESSAGE,
	SYNC_DEFAULTS,
	chromeConnection,
	chromeSyncState,
	syncStatus,
	type SyncConnection,
	type SyncState,
} from '@/lib/sync/state'

// ==================== Shared (per-document) state ====================

const connection = ref<SyncConnection>({ ...CONNECTION_DEFAULTS })
const state = ref<SyncState>({ ...SYNC_DEFAULTS })
/** The library index stored now, as far as pushing cares */
const stored = ref<{ epoch: string; revision: number } | undefined>()
/** This browser's name now, which its next push carries */
const browserName = ref<string | undefined>()
/** Ticks so "2 minutes ago" stays true */
const now = ref(Date.now())
let starting: Promise<void> | null = null

const versionOf = (raw: unknown) => {
	const index = parseIndex(raw)
	return index && { epoch: index.epoch, revision: index.revision }
}

function start(): Promise<void> {
	starting ??= (async () => {
		const [c, s, d] = await Promise.all([
			chromeConnection({ readOnly: true }),
			chromeSyncState({ readOnly: true }),
			chromeDevice({ readOnly: true }),
		])
		connection.value = c.get()
		state.value = s.get()
		browserName.value = d.get().browserName
		c.subscribe((value) => (connection.value = value))
		s.subscribe((value) => (state.value = value))
		d.subscribe((value) => (browserName.value = value.browserName))
		const index = await readIndex()
		stored.value = index && { epoch: index.epoch, revision: index.revision }
		chrome.storage.onChanged.addListener((changes, area) => {
			if (area === 'local' && INDEX_KEY in changes)
				stored.value = versionOf(changes[INDEX_KEY].newValue)
		})
		setInterval(() => (now.value = Date.now()), 30_000)
	})()
	return starting
}

/** "3:10 pm", or "Nov 28, 3:10 pm" before today */
const clock = (at: number) => format(at, isToday(at) ? 'h:mm a' : 'MMM d, h:mm a')

/** A sign-in under way: the code was emailed, and is to be typed */
export interface PendingSignIn {
	server: string
	email: string
	pending: string
}

// ==================== Composable ====================

export function useSync() {
	void start().catch((error) => console.warn('[papaya] sync', error))

	const signedIn = computed(() => !!connection.value.token)
	const status = computed(() =>
		syncStatus(connection.value, state.value, stored.value, browserName.value),
	)

	/** One line on where this browser stands, for the account menu and page */
	const summary = computed(() => {
		const s = state.value
		void now.value
		switch (status.value) {
			case 'off':
				return 'Not signed in'
			case 'pushed':
				return `Pushed ${timeAgo(s.pushedAt)}`
			case 'behind':
				if (s.pushing) return 'Pushing…'
				if (!s.head) return 'Not pushed yet'
				return `Changed since ${clock(s.pushedAt)}; ${s.nextAt ? `pushes at ${clock(s.nextAt)}` : 'pushes soon'}`
			case 'problem':
				return s.pushedAt ? `Not pushed since ${clock(s.pushedAt)}` : 'Not pushed yet'
		}
		return ''
	})

	/** The problem's own words, and when Papaya tries again if it does */
	const problem = computed(() => {
		const p = state.value.problem
		if (!p) return ''
		const retry = state.value.nextAt
			? ` Papaya tries again at ${clock(state.value.nextAt)}.`
			: ''
		const message = p.kind === 'stale' ? STALE_MESSAGE : p.message
		return `${message.replace(/\.?$/, '.')}${retry}`
	})

	const api = () => syncApi(connection.value.server, connection.value.token)

	/** This browser as Papaya knows it: its id, and its name */
	async function thisBrowser() {
		const { browserId, browserName } = (await getLibrary()).device.get()
		return { id: browserId, name: browserName }
	}

	/** Step one: email a code. The server answers the same whether or not you're on its list. */
	async function requestCode(server: string, email: string): Promise<PendingSignIn> {
		const address = normalizeServer(server)
		const browser = await thisBrowser()
		const sent = await syncApi(address).requestCode(email.trim(), browser.name)
		return { server: address, email: email.trim(), pending: sent.pending }
	}

	/** Step two: the code from the email. This browser gets a token of its own, and pushes. */
	async function verify(signIn: PendingSignIn, code: string) {
		const browser = await thisBrowser()
		const answer = await syncApi(signIn.server).verify(signIn.pending, code, browser)
		return sendSync('connect', {
			server: signIn.server,
			token: answer.token,
			email: answer.user.email,
			browserId: browser.id,
		})
	}

	const browsers = ref<ReadonlyArray<BrowserInfo> | null>(null)
	const browsersError = ref('')
	async function loadBrowsers() {
		browsersError.value = ''
		try {
			browsers.value = await api().browsers()
		} catch (error) {
			browsersError.value = error instanceof Error ? error.message : String(error)
			// Signed out from another browser: the worker finds out, and this page shows sign-in
			if (error instanceof SyncApiError && error.status === 401) await sendSync('pushNow')
		}
	}

	/** Sign another browser out; it stops pushing at once */
	async function revoke(browserId: string) {
		await api().revoke(browserId)
		await loadBrowsers()
	}

	return {
		ready: start,
		connection,
		state,
		status,
		signedIn,
		summary,
		problem,
		requestCode,
		verify,
		browsers,
		browsersError,
		loadBrowsers,
		revoke,
		pushNow: () => sendSync('pushNow'),
		signOut: () => sendSync('signOut'),
		newIdentity: () => sendSync('newIdentity'),
		continueHere: () => sendSync('continueHere'),
		clock,
	}
}
