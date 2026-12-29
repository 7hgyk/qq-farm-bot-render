<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import { useAccountStore } from '@/stores/account'
import { useSettingStore } from '@/stores/setting'
import { useToastStore } from '@/stores/toast'

const accountStore = useAccountStore()
const settingStore = useSettingStore()
const toast = useToastStore()
const { currentAccountId } = storeToRefs(accountStore)
const { settings, loading: settingsLoading, loadedAccountId } = storeToRefs(settingStore)
const model = ref<any>({ automation: {} })
const saving = ref(false)
const error = ref('')
const ready = computed(() => !!currentAccountId.value && loadedAccountId.value === currentAccountId.value)

function syncFromStore() {
  model.value = settings.value ? JSON.parse(JSON.stringify(settings.value)) : { automation: {} }
}
function restaurantAutomationOnly(automation: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(automation || {}).filter(([key]) => key.startsWith('restaurant_')))
}
async function load() {
  error.value = ''
  const accountId = currentAccountId.value
  if (!accountId) return
  try {
    const loaded = await settingStore.fetchSettings(accountId)
    if (!loaded) throw new Error('餐厅策略读取失败')
    syncFromStore()
  }
  catch (cause: any) { error.value = String(cause?.message || cause || '餐厅策略读取失败') }
}
async function save() {
  const accountId = currentAccountId.value
  if (!accountId || saving.value || !ready.value) return
  saving.value = true
  error.value = ''
  try {
    const result = await settingStore.saveSettings(accountId, { automation: restaurantAutomationOnly(model.value.automation) })
    if (!result.ok) throw new Error(result.error || '保存失败')
    syncFromStore()
    toast.success('餐厅策略已保存')
  }
  catch (cause: any) { error.value = String(cause?.message || cause || '保存失败') }
  finally { saving.value = false }
}

watch(currentAccountId, () => { model.value = { automation: {} }; void load() })
watch(settings, () => { if (ready.value && !saving.value) syncFromStore() })
onMounted(() => { void load() })
</script>

<template>
  <div class="page-stack flex flex-col gap-4">
    <EmptyState v-if="!currentAccountId" title="请先选择账号" description="在左侧选择账号后配置餐厅自动化" icon="i-carbon-user-avatar" />
    <template v-else>
      <p v-if="error" class="text-sm text-red-600" role="alert">{{ error }}</p>
      <p v-if="settingsLoading" class="py-8 text-center text-sm text-gray-500"><span class="i-carbon-circle-dash mx-auto mb-2 inline-block animate-spin text-2xl" />加载中...</p>
      <BaseButton v-else-if="!ready" variant="secondary" size="sm" @click="load">重新读取策略</BaseButton>
      <template v-else>
        <section class="farm-card rounded-2xl p-4">
          <h3 class="text-lg font-bold"><span class="i-carbon-settings-adjust mr-2" />餐厅自动经营</h3>
          <p class="mt-1 text-xs text-gray-500">餐厅现在和农场/牧场一样全自动运行：每日任务、每日礼包、每日分享礼包、限时活动、订单、补货、研发、偷师、员工、装修、换肤都会自动完成，无需逐个开开关。</p>
          <div class="mt-4 grid gap-3 sm:grid-cols-2">
            <label class="flex flex-col gap-1 text-sm"><span>自动巡查间隔（秒，5–300）</span><input v-model.number="model.automation.restaurant_check_seconds" type="number" min="5" max="300" step="5" class="rounded border border-gray-300 bg-white px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-900"></label>
            <label class="flex flex-col gap-1 text-sm"><span>库存低于（%）时补货</span><input v-model.number="model.automation.restaurant_restock_threshold_percent" type="number" min="1" max="100" class="rounded border border-gray-300 bg-white px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-900"></label>
          </div>
          <p class="mt-3 text-xs text-gray-500">每天自动完成：任务奖励、每日礼包、每日分享礼包、活动奖励、订单上菜/结账、补货、研发、偷师、员工工资、自动雇佣、外卖使用、摆放桌椅、家具升级、扩建和最高装扮分换肤。资源不足或前置条件不满足时自动跳过。</p>
          <div class="mt-4"><BaseButton :loading="saving" @click="save">保存餐厅策略</BaseButton></div>
        </section>
      </template>
    </template>
  </div>
</template>
