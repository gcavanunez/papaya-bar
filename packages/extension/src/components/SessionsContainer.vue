<script setup lang="ts">
/**
 * The Sessions pages, for this browser or (`?browser=`) another of yours, with a switcher
 * between them once you're signed in to papaya-sync and another browser has pushed.
 */
import { computed, watch } from 'vue'
import { useRoute } from 'vue-router'
import type { BrowserChoice } from '@papaya/features/sessions/view'
import { useSync } from '@/hooks/useSync'
import { timeAgo } from '@papaya/features/format'
import SessionsLibrary from './SessionsLibrary.vue'

const route = useRoute()
const { signedIn, browsers, loadBrowsers } = useSync()

const browserId = computed(() =>
	typeof route.query.browser === 'string' && route.query.browser
		? route.query.browser
		: undefined,
)

watch(signedIn, (on) => on && void loadBrowsers(), { immediate: true })
// Each switch opens the latest push the list knows; it's refreshed for the next one
watch(browserId, () => signedIn.value && void loadBrowsers())

const choices = computed<BrowserChoice[]>(() => {
	const others = (browsers.value ?? []).filter((b) => !b.current && b.head)
	if (!signedIn.value || !others.length) return []
	return [
		{
			id: '',
			name: 'This browser',
			detail: 'Your own sessions',
			current: !browserId.value,
			to: { name: 'sessions' },
		},
		...others.map((b) => ({
			id: b.id,
			name: b.name,
			detail: `Pushed ${timeAgo(Date.parse(b.head!.at))}`,
			current: browserId.value === b.id,
			to: { name: 'sessions', query: { browser: b.id } },
		})),
	]
})
</script>

<template>
	<SessionsLibrary
		:key="browserId ?? ''"
		:browser-id="browserId"
		:choices="choices"
		:listed="browsers"
	/>
</template>
