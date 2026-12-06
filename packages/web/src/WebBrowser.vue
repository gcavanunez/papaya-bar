<script setup lang="ts">
/**
 * One browser's sessions on the dashboard, on the extension's own pages: its latest push,
 * then its live library as it changes there
 */
import { followLive } from '@papaya/features/sessions/live'
import { openPushedLibrary } from '@papaya/features/sessions/pushed'
import { provideLibraryView, pushedView } from '@papaya/features/sessions/view'
import { liveSocketUrl } from '@papaya/protocol/promise'
import { api, browserChoices, loadBrowsers } from './api'

const props = defineProps<{ browser: string }>()
const browserId = props.browser

provideLibraryView(
	pushedView({
		async load() {
			const browser = (await loadBrowsers()).find((b) => b.id === browserId)
			if (!browser) throw new Error("That browser isn't one of yours, or hasn't pushed yet")
			return { ...(await openPushedLibrary(api, browser.head!.id)), browser }
		},
		sessionRoute: (id) => ({ name: 'sessions.show', params: { browser: browserId, uid: id } }),
		indexRoute: () => ({ name: 'sessions', params: { browser: browserId } }),
		browsers: browserChoices(() => browserId),
		follow: (onUpdate) =>
			followLive({
				url: async () =>
					liveSocketUrl(location.origin, (await api.liveTicket(browserId)).path),
				onUpdate,
			}),
	}),
)
// It opened from the list as last loaded, at once; the list is asked again for the next switch
void loadBrowsers(true).catch(() => undefined)
</script>

<template>
	<router-view />
</template>
