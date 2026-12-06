/**
 * What the Sessions pages show: this browser's own library, or another browser's as it
 * pushed it. The pages read either the same way. Only this browser's own can be changed
 * (switch, edit, archive…); another's is read-only, though the extension can still open
 * its tabs here, or copy a session over.
 *
 * The extension's pages and the dashboard at papaya-sync's address are the same pages: the
 * dashboard provides a pushed library for each browser (pushedView), the extension its own
 * (with what only it can do, and the parts it shows) or, when you pick another browser,
 * that one's.
 */
import {
	computed,
	getCurrentScope,
	inject,
	onScopeDispose,
	provide,
	ref,
	type Component,
	type ComputedRef,
	type InjectionKey,
	type Ref,
} from 'vue'
import type { RouteLocationRaw } from 'vue-router'
import type { SessionContent } from './library/model'
import {
	getCheckpointData,
	getSessionData,
	lastUsed,
	listCheckpoints,
	listSessions,
	type CheckpointSummary,
	type Library,
	type SessionSummary,
} from './library/store'
import type { PushInfo } from '@papaya/protocol/promise'
import { LIBRARY_SCHEMA_VERSION } from './library/upgrade'
import { isNewer, type LiveIndex } from './live'
import type { PushedLibrary } from './pushed'

/** A browser to look at, for the switcher */
export interface BrowserChoice {
	id: string
	name: string
	/** "Pushed 2 h ago", say */
	detail: string
	/** The one shown now */
	current: boolean
	to: RouteLocationRaw
}

export interface PushedBrowser {
	id: string
	name: string
	push: PushInfo
	/** When its live library last changed what's shown, if it has since the push */
	liveAt?: number
}

/** The extension's own parts the pages show with its library; Chrome is theirs alone */
export interface LocalParts {
	/** Why this browser's library didn't open, and what to do about it */
	LibraryError: Component
	/** This browser's windows aren't its open session's tabs */
	UnlinkedBanner: Component
	/** Whether the open session's latest changes are saved */
	SavedStatus: Component
}

/** What only this browser's own library can do, from the Sessions pages */
export interface LocalLibrary {
	switchTo(id: string): Promise<void>
	/** Save what's open as a new session */
	saveCopy(): Promise<unknown>
	createSession(
		fields: { name: string; description?: string },
		data?: SessionContent,
	): Promise<string>
	rename(id: string, name: string): Promise<void>
	setNotes(id: string, description: string): Promise<void>
	saveEdits(id: string, data: SessionContent): Promise<void>
	restoreCheckpoint(id: string, checkpointId: string): Promise<void>
	archive(id: string): Promise<void>
	unarchive(id: string): Promise<void>
	remove(id: string): Promise<void>
	parts: LocalParts
}

export interface LibraryView {
	/** Another browser's library, as it pushed it (read-only); null for this browser's own */
	pushed: Ref<PushedBrowser | null>
	ready: Ref<boolean>
	sessions: Ref<SessionSummary[]>
	openSession: ComputedRef<SessionSummary | null>
	archived: ComputedRef<SessionSummary[]>
	/** Bumps on every change, for what reads checkpoints */
	revision: Ref<number>
	needsChoice: Ref<boolean>
	openError: Ref<string>
	lastUsed: typeof lastUsed
	library: () => Promise<Library>
	getData: (id: string) => Promise<SessionContent | null>
	/** The tabs in a stored entry: a session's content, or a checkpoint */
	getContent: (entryId: string) => Promise<SessionContent | null>
	listCheckpoints: (id: string) => CheckpointSummary[]
	/** Where a session's page is, and the list's, keeping which browser */
	sessionRoute: (id: string) => RouteLocationRaw
	indexRoute: () => RouteLocationRaw
	/** This browser's own library, with everything that changes it; null for another's */
	local: LocalLibrary | null
	/** Open a session's tabs (or a checkpoint's) in this browser; absent on the web */
	openCopy?: (id: string, checkpointId?: string) => Promise<void>
	/** Copy another browser's session (or a checkpoint of it) into this browser's library */
	copyHere?: (id: string, checkpointId?: string) => Promise<void>
	/** Browsers to switch between; empty when there's only this one */
	browsers: Ref<BrowserChoice[]>
}

const KEY: InjectionKey<LibraryView> = Symbol('library view')

export const provideLibraryView = (view: LibraryView) => provide(KEY, view)

/**
 * A browser's library as it pushed it. It opens in the background; the pages show it once
 * `ready`, or `openError`.
 */
export function pushedView(options: {
	load: () => Promise<PushedLibrary & { browser: { id: string; name: string } }>
	sessionRoute: (id: string) => RouteLocationRaw
	indexRoute: () => RouteLocationRaw
	browsers?: Ref<BrowserChoice[]>
	openCopy?: (lib: Library, id: string, checkpointId?: string) => Promise<void>
	copyHere?: (lib: Library, id: string, checkpointId?: string) => Promise<void>
	/**
	 * Follow that browser's live library once the push is open (followLive): each update
	 * newer than what's shown replaces it. Returns a function that stops following, which
	 * runs when the pages go.
	 */
	follow?: (onUpdate: (live: LiveIndex) => void) => () => void
}): LibraryView {
	const pushed = ref<PushedBrowser | null>(null)
	const ready = ref(false)
	const sessions = ref<SessionSummary[]>([])
	const revision = ref(0)
	const openError = ref('')
	let opened: Library | null = null
	let stopFollowing: (() => void) | undefined
	let stopped = false
	if (getCurrentScope())
		onScopeDispose(() => {
			stopped = true
			stopFollowing?.()
		})
	/** What's shown now, as its epoch, revision and time: the push, then each live update */
	let shown = { epoch: '', revision: 0, at: '' }
	const loading = options.load().then(
		({ lib, push, browser }) => {
			opened = lib
			pushed.value = { id: browser.id, name: browser.name, push }
			sessions.value = listSessions(lib)
			revision.value++
			ready.value = true
			shown = { epoch: push.epoch, revision: push.revision, at: push.at }
			if (options.follow && !stopped)
				stopFollowing = options.follow(async (live) => {
					if (!isNewer(live, shown) || !pushed.value) return
					// Its browser runs a Papaya at another schema: only its pushes show, brought up to this one
					if (Number(live.content[1].schemaVersion) !== LIBRARY_SCHEMA_VERSION) return
					shown = {
						epoch: live.epoch,
						revision: live.revision,
						at: new Date(live.at).toISOString(),
					}
					lib.store.setContent(live.content)
					await lib.device.set({ openSessionId: live.openSessionId })
					pushed.value = { ...pushed.value, liveAt: Date.now() }
					sessions.value = listSessions(lib)
					revision.value++
				})
			return lib
		},
		(error) => {
			openError.value = error instanceof Error ? error.message : String(error)
			throw error
		},
	)
	// A failure shows in openError; nothing else waits on it unless asked
	loading.catch(() => undefined)
	const withLib =
		<A extends unknown[]>(action?: (lib: Library, ...args: A) => Promise<void>) =>
		(...args: A) =>
			action ? loading.then((lib) => action(lib, ...args)) : Promise.resolve()
	return {
		pushed,
		ready,
		sessions,
		openSession: computed(() => sessions.value.find((s) => s.status === 'open') ?? null),
		archived: computed(() => sessions.value.filter((s) => s.status === 'archived')),
		revision,
		needsChoice: ref(false),
		openError,
		lastUsed,
		library: () => loading,
		getData: async (id) => getSessionData(await loading, id),
		getContent: async (entryId) => getCheckpointData(await loading, entryId),
		listCheckpoints: (id) => (opened ? listCheckpoints(opened, id) : []),
		sessionRoute: options.sessionRoute,
		indexRoute: options.indexRoute,
		local: null,
		...(options.openCopy ? { openCopy: withLib(options.openCopy) } : {}),
		...(options.copyHere ? { copyHere: withLib(options.copyHere) } : {}),
		browsers: options.browsers ?? ref([]),
	}
}

/** What the Sessions pages show: the library a page above provides */
export function useLibraryView(): LibraryView {
	const view = inject(KEY, null)
	if (!view) throw new Error('The Sessions pages need a library: provideLibraryView above them')
	return view
}
