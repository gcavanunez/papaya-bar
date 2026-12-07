<script setup lang="ts">
/**
 * Looking at another browser's sessions: whose, as of when, and that they're read-only here.
 * One line whatever it says (opening, as pushed, live), so the page under it never moves.
 */
import { computed } from 'vue'
import { format } from 'date-fns'
import { CloudArrowUpIcon, SignalIcon } from '@heroicons/vue/16/solid'
import type { PushedBrowser } from './view'
import { timeAgo } from '../format'

const props = defineProps<{
	/** Null while its sessions are still opening */
	pushed: PushedBrowser | null
	/** Whose they are, known before they open */
	name: string
}>()

const when = computed(() => {
	const pushed = props.pushed
	if (!pushed) return null
	const at = pushed.liveAt ?? Date.parse(pushed.push.at)
	return { ago: timeAgo(at), exact: format(at, 'EEE, MMM d yyyy · h:mm a') }
})
</script>

<template>
	<p
		class="dark:border-vercel-accents-2 dark:text-vercel-accents-6 flex h-9 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-600 dark:bg-black"
	>
		<SignalIcon
			v-if="pushed?.liveAt"
			class="size-3.5 shrink-0 text-green-600 dark:text-green-500"
			aria-hidden="true"
		/>
		<CloudArrowUpIcon
			v-else
			class="size-3.5 shrink-0"
			:class="pushed ? 'opacity-70' : 'animate-pulse opacity-40'"
			aria-hidden="true"
		/>
		<span v-if="!pushed || !when" class="truncate">
			{{ name ? `Opening ${name}’s sessions…` : 'Opening its sessions…' }}
		</span>
		<span v-else-if="pushed.liveAt" class="truncate">
			Live from {{ pushed.name }}, updated <time :title="when.exact">{{ when.ago }}</time
			>. Read-only here.
		</span>
		<span v-else class="truncate">
			As {{ pushed.name }} pushed it <time :title="when.exact">{{ when.ago }}</time
			>. Read-only here.
		</span>
	</p>
</template>
