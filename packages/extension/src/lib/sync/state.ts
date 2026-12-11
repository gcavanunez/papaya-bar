/**
 * What Papaya keeps about pushing, outside the library (so it's never in a backup, and never
 * pushed): which server this browser signed in to with what token, and how its last push
 * went. The background worker writes both; pages read them.
 */
import { chromeState, type ChromeStateOptions } from '@/lib/library/state'
import { type StateStore } from '@papaya/features/sessions/library/state'

/**
 * Your papaya-sync's address, filled in on the Account page: VITE_PAPAYA_SYNC_URL when built
 * (in packages/extension/.env.local, which git ignores), or nothing to fill in.
 */
export const DEFAULT_SERVER: string = import.meta.env.VITE_PAPAYA_SYNC_URL ?? ''

export const CONNECTION_KEY = 'sync:connection'

export interface SyncConnection {
	/** The papaya-sync this browser pushes to, e.g. https://sync.example.com */
	server: string
	/** This browser's own token (pb_…); '' when signed out */
	token: string
	/** Whose account */
	email: string
	/** The browser id the token was given to */
	browserId: string
	signedInAt: number
}

export const CONNECTION_DEFAULTS: SyncConnection = {
	server: '',
	token: '',
	email: '',
	browserId: '',
	signedInAt: 0,
}

export type ProblemKind =
	/** The server couldn't be reached; Papaya tries again */
	| 'offline'
	/** The server refused the token: signed out from another browser, or removed */
	| 'signed-out'
	/** Something else pushed as this browser since its last push (a copied profile) */
	| 'stale'
	/** Any other answer; Papaya tries again */
	| 'server'

export interface SyncProblem {
	kind: ProblemKind
	message: string
}

export const SYNC_STATE_KEY = 'sync:state'

export interface SyncState {
	/** This browser's latest push, which its next one follows; '' before the first */
	head: string
	/** The library index that push held, and when the server took it */
	pushedEpoch: string
	pushedRevision: number
	/** The browser's name that push carried; a rename is pushed too */
	pushedName: string
	pushedAt: number
	/** When the last push ended, well or not */
	attemptAt: number
	/** Why the last push didn't go through; null when it did */
	problem: SyncProblem | null
	/** Pushes that failed in a row, for spacing out the retries */
	failures: number
	/** When the next push is due; 0 when none is planned */
	nextAt: number
	/** A push is under way */
	pushing: boolean
	/**
	 * The push last sent whose answer hasn't come: what it followed and the index it held.
	 * If the answer never comes (the laptop slept mid-push), the server may have taken it;
	 * the next push checks, and carries on from it rather than calling it a copy's.
	 */
	sent: SentPush | null
}

/**
 * What a stale push means, in Papaya's words: shown from what's stored now, so a browser that
 * stopped on an older build reads the current words beside the current choices
 */
export const STALE_MESSAGE =
	"Something pushed as this browser since its last push here: another copy of it (a copied Chrome profile?), or this browser itself, if a push's answer never came back. Continue if it was this one; otherwise start this one as a new browser."

export interface SentPush {
	/** The push it followed; '' for the first */
	parent: string
	epoch: string
	revision: number
}

export const SYNC_DEFAULTS: SyncState = {
	head: '',
	pushedEpoch: '',
	pushedRevision: 0,
	pushedName: '',
	pushedAt: 0,
	attemptAt: 0,
	problem: null,
	failures: 0,
	nextAt: 0,
	pushing: false,
	sent: null,
}

export function chromeConnection(
	options: ChromeStateOptions = {},
): Promise<StateStore<SyncConnection>> {
	return chromeState('local', CONNECTION_KEY, CONNECTION_DEFAULTS, options)
}

export function chromeSyncState(options: ChromeStateOptions = {}): Promise<StateStore<SyncState>> {
	return chromeState('local', SYNC_STATE_KEY, SYNC_DEFAULTS, options)
}

export type SyncStatus =
	/** Not signed in */
	| 'off'
	/** What's stored is what was last pushed */
	| 'pushed'
	/** The library changed since its last push; the next one is planned */
	| 'behind'
	/** The last push failed, or can't happen until you act */
	| 'problem'

/**
 * Where this browser stands, from the push state, the library index stored now and, when
 * known, the browser's name now
 */
export function syncStatus(
	connection: SyncConnection,
	state: SyncState,
	stored: { epoch: string; revision: number } | undefined,
	name?: string,
): SyncStatus {
	if (!connection.token) return state.problem?.kind === 'signed-out' ? 'problem' : 'off'
	if (state.problem) return 'problem'
	if (
		state.head &&
		stored &&
		stored.epoch === state.pushedEpoch &&
		stored.revision === state.pushedRevision &&
		(name === undefined || name === state.pushedName)
	)
		return 'pushed'
	return 'behind'
}
