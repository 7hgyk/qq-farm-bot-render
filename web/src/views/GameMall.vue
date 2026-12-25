<script setup lang="ts">
import { NTab } from 'naive-ui/es/tabs'
import { storeToRefs } from 'pinia'
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import GameShopPanel from '@/components/commerce/GameShopPanel.vue'
import MallCatalogPanel from '@/components/commerce/MallCatalogPanel.vue'
import MysteryShopPanel from '@/components/commerce/MysteryShopPanel.vue'
import PageTabs from '@/components/PageTabs.vue'
import { useCommerceStore } from '@/stores/commerce'

type MallTab = 'mall' | 'mystery' | 'limited' | 'shop'

const route = useRoute()
const router = useRouter()
const { purchasingGoodsId, mysteryPurchasing, gameShopPurchasingId, gameShopRefreshing } = storeToRefs(useCommerceStore())
const tabs: Array<{ key: MallTab, label: string, icon: string }> = [
  { key: 'mall', label: '游戏商城', icon: 'i-carbon-shopping-bag' },
  { key: 'limited', label: '限时商店', icon: 'i-carbon-timer' },
  { key: 'shop', label: '商店', icon: 'i-carbon-store' },
  { key: 'mystery', label: '神秘商人', icon: 'i-carbon-store' },
]
const activeTab = computed<MallTab>(() => {
  const tab = String(route.query.tab || '')
  if (tab === 'limited' || tab === 'mystery' || tab === 'shop' || tab === 'props')
    return tab === 'props' ? 'shop' : tab
  return 'mall'
})
const purchasing = computed(() => purchasingGoodsId.value !== null || mysteryPurchasing.value || gameShopPurchasingId.value !== null || gameShopRefreshing.value)

function selectTab(tab: MallTab) {
  if (purchasing.value || tab === activeTab.value)
    return
  router.replace({ query: { ...route.query, tab: tab === 'mall' ? undefined : tab }, hash: route.hash })
}
</script>

<template>
  <div class="mall-page page-stack">
    <PageTabs :value="activeTab" @update:value="selectTab">
      <NTab v-for="tab in tabs" :key="tab.key" :name="tab.key" :disabled="purchasing && activeTab !== tab.key">
        <span class="inline-flex items-center gap-2">
          <span :class="tab.icon" />
          {{ tab.label }}
        </span>
      </NTab>
    </PageTabs>

    <MysteryShopPanel v-if="activeTab === 'mystery'" />
    <GameShopPanel v-else-if="activeTab === 'shop'" />
    <MallCatalogPanel v-else :slot-type="activeTab === 'limited' ? 5 : 1" />
  </div>
</template>

<style scoped>
.mall-page {
  min-height: 100%;
  color: var(--ui-ink);
}
</style>
