import { ref, watch } from 'vue'
import { DEFAULT_SETTINGS, SETTINGS_KEY, readSettings, type Settings } from '@/lib/settings'

const settings = ref<Settings>({ ...DEFAULT_SETTINGS })

const loadSettings = async () => {
	try {
		settings.value = await readSettings()
	} catch (error) {
		console.warn('Failed to load settings:', error)
	}
}

const saveSettings = async () => {
	try {
		await chrome.storage.local.set({ [SETTINGS_KEY]: settings.value })
	} catch (error) {
		console.warn('Failed to save settings:', error)
	}
}

watch(settings, saveSettings, { deep: true })

export const useSettings = () => {
	return {
		settings,
		loadSettings,
		saveSettings,
	}
}
