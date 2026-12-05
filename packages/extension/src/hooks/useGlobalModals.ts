import { Tab } from '@/types'
import { ref } from 'vue'
import { GROUP_COLOR_NAMES, chromeGroupHex } from '@papaya/features/groupColors'

type GroupFormMode = 'create' | 'edit'

const groupModalToggle = ref(false)

const groupModalForm = ref<{
	/**
	 * @see chrome.tabGroups.UpdateProperties
	 */
	collapsed?: boolean

	color: chrome.tabGroups.Color

	title: string
}>({ color: chrome.tabGroups.Color.BLUE, title: '' })

const mode = ref<GroupFormMode>('create')
const editingGroupId = ref<number>(0)
const groupSelection = ref<Tab[]>([])

/** The colors a group can be given, in Chrome's order, as Chrome paints them */
export const groupColors: { value: chrome.tabGroups.Color; hex: string }[] =
	GROUP_COLOR_NAMES.map((name) => ({
		value: name as chrome.tabGroups.Color,
		hex: chromeGroupHex(name),
	}))

export const useGlobalModals = () => {
	const createGroup = async ({
		tabs,
		form,
	}: {
		tabs: Tab[]
		form: chrome.tabGroups.UpdateProperties
	}) => {
		const ids: number[] = []
		for (const tab of tabs) {
			if (tab.id) {
				ids.push(tab.id)
			}
		}
		if (ids.length === 0) return
		const groupId = await chrome.tabs.group({ tabIds: ids as [number, ...number[]] })
		return chrome.tabGroups.update(groupId, { ...form, collapsed: true })
	}

	const onGroupFormSummit = async () => {
		if (mode.value === 'create') {
			await createGroup({ tabs: groupSelection.value, form: groupModalForm.value })
		} else {
			chrome.tabGroups.update(editingGroupId.value, {
				...groupModalForm.value,
				collapsed: true,
			})
			editingGroupId.value = 0
		}
		groupModalToggle.value = false
	}
	const onEditGroup = async ({ tabs }: { tabs: Tab[] }) => {
		const groupId = tabs[0].groupId
		if (groupId) {
			editingGroupId.value = groupId
			const groupData = await chrome.tabGroups.get(groupId)
			const editState: typeof groupModalForm.value = { 
				color: groupData.color as chrome.tabGroups.Color, 
				title: groupData.title || '' 
			}
			groupModalForm.value = editState
			mode.value = 'edit'
			groupModalToggle.value = true
		}
	}
	const onCreateNewGroup = ({ tabs }: { tabs: Tab[] }) => {
		resetForm()
		editingGroupId.value = 0
		mode.value = 'create'
		groupSelection.value = tabs
		groupModalToggle.value = true
	}
	const resetForm = () => {
		groupModalForm.value = { color: chrome.tabGroups.Color.BLUE, title: '' }
	}
	// watch route change to reset globals to initial state?
	return {
		createGroup,
		onGroupFormSummit,
		onEditGroup,
		onCreateNewGroup,
		mode,
		groupModalForm,
		editingGroupId,
		groupSelection,
		groupModalToggle,
		groupColors,
	}
}
