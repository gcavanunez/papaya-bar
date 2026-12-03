<script setup lang="ts">
/** Your browsers, to look at one: this one, or another as it pushed its sessions */
import { ComputerDesktopIcon } from '@heroicons/vue/16/solid'
import type { BrowserChoice } from '@/hooks/useLibraryView'

defineProps<{ choices: BrowserChoice[] }>()
</script>

<template>
	<nav v-if="choices.length > 1" aria-label="Browsers" class="flex flex-wrap gap-2">
		<router-link
			v-for="choice in choices"
			:key="choice.id"
			:to="choice.to"
			:title="choice.detail"
			:aria-current="choice.current ? 'page' : undefined"
			:class="[
				'inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
				choice.current
					? 'border-slate-900 bg-slate-900 text-white dark:border-white dark:bg-white dark:text-black'
					: 'dark:border-vercel-accents-2 dark:text-vercel-accents-6 border-slate-200 text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:hover:text-white',
			]"
		>
			<ComputerDesktopIcon class="size-3.5 opacity-70" aria-hidden="true" />
			{{ choice.name }}
		</router-link>
	</nav>
</template>
