<script setup lang="ts">
/** Looking at another browser's sessions: whose, as of when, and that they're read-only here */
import { format } from 'date-fns'
import { CloudArrowUpIcon } from '@heroicons/vue/16/solid'
import type { PushedBrowser } from '@/hooks/useLibraryView'
import { timeAgo } from '@/lib/format'

const props = defineProps<{ pushed: PushedBrowser }>()
const at = () => Date.parse(props.pushed.push.at)
</script>

<template>
	<p
		class="dark:border-vercel-accents-2 dark:text-vercel-accents-6 flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600 dark:bg-black"
	>
		<CloudArrowUpIcon class="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
		<span>
			As {{ pushed.name }} pushed it
			<time :title="format(at(), 'EEE, MMM d yyyy · h:mm a')">{{ timeAgo(at()) }}</time
			>. Read-only here: it changes on {{ pushed.name }}, and shows here when it pushes again.
		</span>
	</p>
</template>
