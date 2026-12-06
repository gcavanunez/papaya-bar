/**
 * papaya-sync's API from its own dashboard: same origin, signed in by the dashboard's
 * cookie rather than a browser's token. Who's signed in is kept here: a signed-out answer
 * from anything but signing in shows the sign-in screen again.
 */
import { computed, ref } from 'vue'
import { SyncApiError, syncApi, type BrowserInfo } from '@papaya/protocol/promise'
import { timeAgo } from '@papaya/features/format'
import { forgetReadPushes } from '@papaya/features/sessions/pushed'
import type { BrowserChoice } from '@papaya/features/sessions/view'

/** Who's signed in: undefined while checking, null when nobody is */
export const user = ref<{ readonly email: string } | null | undefined>(undefined)

const browsers = ref<ReadonlyArray<BrowserInfo> | null>(null)
let loading: Promise<ReadonlyArray<BrowserInfo>> | null = null

/** Forget what the last person saw */
function forget() {
	browsers.value = null
	loading = null
	forgetReadPushes()
}

const sameOrigin: typeof fetch = async (input, init) => {
	const response = await fetch(input, { ...init, credentials: 'same-origin' })
	// The session ended (signed out elsewhere, or 30 days unused): sign in again
	if (
		response.status === 401 &&
		!new URL(String(input), location.href).pathname.startsWith('/api/web/')
	) {
		forget()
		user.value = null
	}
	return response
}

export const api = syncApi(location.origin, '', sameOrigin)

/** Whether this page is signed in, as the cookie says */
export async function checkSignedIn() {
	try {
		user.value = (await api.me()).user
	} catch (error) {
		if (error instanceof SyncApiError && error.status === 401) user.value = null
		else throw error
	}
}

export async function signIn(code: string) {
	const answer = await api.webVerify(code)
	forget()
	user.value = answer.user
}

export async function signOut() {
	await api.webSignOut()
	forget()
	user.value = null
}

/**
 * Your browsers that have pushed, most recently pushed first: as last loaded, or (`fresh`)
 * asked again, keeping the last list until the new one comes
 */
export function loadBrowsers(fresh = false): Promise<ReadonlyArray<BrowserInfo>> {
	if (fresh && browsers.value) loading = null
	loading ??= api.browsers().then(
		(list) => {
			browsers.value = list
				.filter((b) => b.head)
				.sort((a, b) => Date.parse(b.head!.at) - Date.parse(a.head!.at))
			return browsers.value
		},
		(error) => {
			loading = null
			throw error
		},
	)
	return loading
}

export const browserChoices = (current: () => string | undefined) =>
	computed<BrowserChoice[]>(() =>
		(browsers.value ?? []).map((b) => ({
			id: b.id,
			name: b.name,
			detail: `Pushed ${timeAgo(Date.parse(b.head!.at))}`,
			current: current() === b.id,
			to: { name: 'sessions', params: { browser: b.id } },
		})),
	)

export const errorText = (error: unknown) =>
	error instanceof SyncApiError || error instanceof Error ? error.message : String(error)
