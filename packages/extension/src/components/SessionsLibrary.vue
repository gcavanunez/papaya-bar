<script setup lang="ts">
/**
 * Provides the library the Sessions pages show: this browser's own, or (`browserId`) another
 * browser's latest push, read-only. Keyed by the browser above it, so switching remounts the
 * pages with the other library.
 */
import { toRef } from 'vue'
import { useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import { useSync } from '@/hooks/useSync'
import { localView } from '@/hooks/localView'
import { provideLibraryView, pushedView, type BrowserChoice } from '@papaya/features/sessions/view'
import { pluralize } from '@papaya/features/format'
import { openCopy as openCopyOf } from '@/lib/library/actions'
import { sendCommand } from '@/lib/library/client'
import {
	getCheckpointData,
	getSession,
	getSessionData,
} from '@papaya/features/sessions/library/store'
import { liveSocketUrl, syncApi, type BrowserInfo } from '@papaya/protocol/promise'
import { followLive } from '@papaya/features/sessions/live'
import { openPushedLibrary } from '@papaya/features/sessions/pushed'

const props = defineProps<{
	browserId?: string
	choices: BrowserChoice[]
	/** Your browsers as the switcher lists them, each with its latest push */
	listed?: ReadonlyArray<BrowserInfo> | null
}>()
const router = useRouter()
const choices = toRef(props, 'choices')
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

if (!props.browserId) {
	provideLibraryView(localView(choices))
} else {
	const browserId = props.browserId
	const sync = useSync()
	let browserName = ''
	provideLibraryView(
		pushedView({
			async load() {
				await sync.ready()
				const { server, token } = sync.connection.value
				if (!token) throw new Error('Sign in on Account to see your other browsers')
				const api = syncApi(server, token)
				// The list the switcher shows already names its latest push: open that at once
				const listed = props.listed ?? (await api.browsers())
				const browser = listed.find((b) => b.id === browserId)
				if (!browser) throw new Error("That browser isn't one of yours")
				if (!browser.head) throw new Error(`${browser.name} hasn't pushed yet`)
				browserName = browser.name
				return { ...(await openPushedLibrary(api, browser.head.id)), browser }
			},
			sessionRoute: (id) => ({
				name: 'sessions.show',
				params: { uid: id },
				query: { browser: browserId },
			}),
			indexRoute: () => ({ name: 'sessions', query: { browser: browserId } }),
			browsers: choices,
			// That browser's live library, as it changes there
			follow: (onUpdate) =>
				followLive({
					async url() {
						const { server, token } = sync.connection.value
						const { path } = await syncApi(server, token).liveTicket(browserId)
						return liveSocketUrl(server, path)
					},
					onUpdate,
				}),
			async openCopy(lib, id, checkpointId) {
				try {
					const windowId = (await chrome.windows.getCurrent().catch(() => null))?.id
					const result = await openCopyOf(lib, id, checkpointId, windowId)
					if (result?.failed.length)
						toast.warning(
							`Chrome wouldn't reopen ${pluralize(result.failed.length, 'tab')}`,
						)
				} catch (error) {
					toast.error(`Couldn't open it: ${errorText(error)}`)
				}
			},
			async copyHere(lib, id, checkpointId) {
				const session = getSession(lib, id)
				if (!session) return
				try {
					const data = checkpointId
						? await getCheckpointData(lib, checkpointId)
						: await getSessionData(lib, id)
					const copy = await sendCommand('createSession', {
						fields: {
							name: session.name,
							description: session.description || `Copied from ${browserName}`,
						},
						...(data ? { data } : {}),
					})
					toast(`Copied ${session.name} to this browser`, {
						description:
							'It is one of your sessions now, closed, to switch to when you like.',
						action: {
							label: 'Show it',
							onClick: () =>
								void router.push({ name: 'sessions.show', params: { uid: copy } }),
						},
					})
				} catch (error) {
					toast.error(`Couldn't copy it: ${errorText(error)}`)
				}
			},
		}),
	)
}
</script>

<template>
	<router-view />
</template>
