/**
 * papaya-sync's API from its own dashboard: same origin, signed in by the dashboard's
 * cookie rather than a browser's token. A signed-out answer sends you to sign in again.
 */
import { computed, ref } from 'vue'
import { SyncApiError, syncApi, type BrowserInfo } from '@/lib/sync/api'
import { timeAgo } from '@/lib/format'
import type { BrowserChoice } from '@/hooks/useLibraryView'

const signOutOnExpiry: typeof fetch = async (input, init) => {
	const response = await fetch(input, { ...init, credentials: 'same-origin' })
	// The session ended (signed out elsewhere, or 30 days unused): the page signs you in again
	if (response.status === 401) location.assign('/')
	return response
}

export const api = syncApi(location.origin, '', signOutOnExpiry)

const browsers = ref<BrowserInfo[] | null>(null)
let loading: Promise<BrowserInfo[]> | null = null

/** Your browsers that have pushed, most recently pushed first */
export function loadBrowsers(): Promise<BrowserInfo[]> {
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
