<script setup lang="ts">
import type { GameShopGoodsDto, GameShopTab } from '@/stores/commerce'
import { NButton } from 'naive-ui/es/button'
import { storeToRefs } from 'pinia'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import CommerceItemImage from '@/components/commerce/CommerceItemImage.vue'
import CommerceShopBar from '@/components/commerce/CommerceShopBar.vue'
import PurchaseDialog from '@/components/commerce/PurchaseDialog.vue'
import ConfirmModal from '@/components/ConfirmModal.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import { useAccountStore } from '@/stores/account'
import { useCommerceStore } from '@/stores/commerce'
import { useToastStore } from '@/stores/toast'
import { getMallPurchaseAction } from '@/utils/mall-purchase'

const SHOP_ICONS: Record<string, string> = {
  seed: 'i-carbon-sprout',
  pet: 'i-carbon-dog-walker',
  props: 'i-carbon-cube',
  rare: 'i-carbon-star',
}

const DEFAULT_TABS: GameShopTab[] = [
  { id: 2, key: 'seed', label: '种子', kind: 'shop' },
  { id: 3, key: 'pet', label: '宠物', kind: 'shop' },
  { id: 4, key: 'props', label: '道具', kind: 'shop' },
  { id: 8, key: 'rare', label: '稀有', kind: 'rare' },
]

const accountStore = useAccountStore()
const commerceStore = useCommerceStore()
const toast = useToastStore()
const { currentAccountId } = storeToRefs(accountStore)
const { gameShop, gameShopLoading, gameShopPurchasingId, gameShopRefreshing, error, notice } = storeToRefs(commerceStore)
const activeShopId = ref(2)
const selected = ref<GameShopGoodsDto | null>(null)
const refreshConfirmOpen = ref(false)
const clock = ref(Date.now())
let timer: number | undefined

const tabs = computed(() => gameShop.value?.shops?.length ? gameShop.value.shops : DEFAULT_TABS)
const goods = computed(() => gameShop.value?.goods || [])
const currencies = computed(() => (gameShop.value?.currencies || []).map(currency => ({
  id: currency.id,
  name: currency.name,
  image: currency.image,
  amount: currency.balanceKnown ? currency.count : null,
})))
const isRare = computed(() => gameShop.value?.kind === 'rare')
const refresh = computed(() => gameShop.value?.refresh || null)
const nextRefreshText = computed(() => {
  const at = refresh.value?.nextRefreshTime || 0
  if (!at)
    return ''
  const seconds = Math.max(0, Math.floor((at - clock.value) / 1000))
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (days > 0)
    return `${days}天${hours}小时后刷新`
  if (hours > 0)
    return `${hours}小时${minutes}分后刷新`
  return `${Math.max(1, minutes)}分钟后刷新`
})
const refreshStatus = computed(() => {
  const state = refresh.value
  if (!state)
    return gameShop.value ? `${gameShop.value.label}商店` : ''
  const parts = [`钻石刷新 ${state.diamondRemaining}/${state.diamondLimit}`]
  if (state.adRemaining > 0)
    parts.push('游戏内可看广告刷新')
  if (nextRefreshText.value)
    parts.push(nextRefreshText.value)
  return parts.join(' · ')
})
const priceReady = computed(() => Boolean(refresh.value && refresh.value.diamondRemaining > 0
  && (refresh.value.diamondBalance == null || refresh.value.diamondBalance >= refresh.value.diamondCost)))

function cardName(item: GameShopGoodsDto) {
  return isRare.value ? item.name.replace(/种子$/, '') : item.name
}

function cardCount(item: GameShopGoodsDto) {
  return item.displayCount ?? item.rewards[0]?.count ?? 1
}

function cardPrice(item: GameShopGoodsDto) {
  return item.displayPrice ?? item.price.count
}

function actionFor(item: GameShopGoodsDto) {
  return getMallPurchaseAction(item)
}

async function load() {
  if (!currentAccountId.value)
    return
  await commerceStore.fetchGameShop(currentAccountId.value, activeShopId.value)
}

function selectShop(tab: GameShopTab) {
  if (tab.id === activeShopId.value || gameShopLoading.value || gameShopPurchasingId.value !== null || gameShopRefreshing.value)
    return
  activeShopId.value = tab.id
  selected.value = null
  void load()
}

function choose(item: GameShopGoodsDto) {
  if (!actionFor(item).enabled)
    return
  selected.value = item
}

async function purchase(count: number) {
  if (!selected.value || !currentAccountId.value)
    return
  const item = selected.value
  const ok = await commerceStore.purchaseGameShopGoods(currentAccountId.value, item, count)
  if (ok) {
    toast.success(`购买成功：${cardName(item)} x${count}`)
    selected.value = null
  }
  else {
    toast.error(error.value || `购买失败：${cardName(item)}`)
  }
}

function askRefresh() {
  if (!refresh.value || !priceReady.value || gameShopRefreshing.value)
    return
  refreshConfirmOpen.value = true
}

async function confirmRefresh() {
  if (!currentAccountId.value)
    return
  const ok = await commerceStore.refreshGameShop(currentAccountId.value)
  refreshConfirmOpen.value = false
  if (ok)
    toast.success('稀有商店已刷新')
  else
    toast.error(error.value || '刷新失败')
}

watch(currentAccountId, () => {
  selected.value = null
  refreshConfirmOpen.value = false
  void load()
})

watch(gameShop, () => {
  if (selected.value)
    selected.value = goods.value.find(item => item.id === selected.value?.id) || null
})

onMounted(() => {
  void load()
  timer = window.setInterval(() => clock.value = Date.now(), 1000)
})

onUnmounted(() => {
  if (timer)
    window.clearInterval(timer)
})
</script>

<template>
  <div class="game-shop-panel">
    <CommerceShopBar
      :status="refreshStatus"
      :status-icon="isRare ? 'i-carbon-star' : 'i-carbon-store'"
      :currencies="currencies"
      :loading="gameShopLoading"
      :disabled="!currentAccountId"
      refresh-label="重新读取商店"
      @refresh="load"
    />

    <div class="game-shop-tabs" role="tablist" aria-label="商店页签">
      <button
        v-for="tab in tabs"
        :key="tab.id"
        type="button"
        role="tab"
        class="game-shop-tab"
        :class="{ 'is-active': tab.id === activeShopId }"
        :aria-selected="tab.id === activeShopId"
        :disabled="gameShopLoading || gameShopPurchasingId !== null || gameShopRefreshing"
        @click="selectShop(tab)"
      >
        <span :class="SHOP_ICONS[tab.key] || 'i-carbon-store'" aria-hidden="true" />
        {{ tab.label }}
      </button>
    </div>

    <div v-if="(error && gameShop) || notice" class="shop-message" :class="{ 'is-success': !!notice && !error }" role="status">
      <span>{{ error || notice }}</span>
      <button type="button" title="关闭消息" aria-label="关闭消息" @click="commerceStore.clearMessages">
        <span class="i-carbon-close" />
      </button>
    </div>

    <EmptyState v-if="!currentAccountId" title="请先选择账号" description="商店商品与余额按当前账号读取" icon="i-carbon-user-avatar" />
    <div v-else-if="gameShopLoading && !gameShop" class="shop-loading">
      <span class="i-svg-spinners-90-ring-with-bg" />
    </div>
    <EmptyState v-else-if="!gameShop && error" tone="error" title="商店读取失败" :description="error" icon="i-carbon-warning-alt">
      <NButton secondary @click="load">
        重新读取
      </NButton>
    </EmptyState>
    <EmptyState v-else-if="!goods.length" title="当前商店没有商品" description="稍后刷新或在游戏内查看" icon="i-carbon-store" />

    <section v-else class="game-shop-grid" aria-live="polite">
      <article
        v-for="item in goods"
        :key="item.id"
        class="game-card"
        :class="{ 'is-unavailable': !actionFor(item).enabled }"
      >
        <div class="game-card__top">
          <div class="game-card__visual">
            <CommerceItemImage :src="item.rewards[0]?.image" :alt="cardName(item)" size="md" />
          </div>
          <div class="game-card__head">
            <div class="game-card__title-row">
              <h3 class="game-card__name" :title="cardName(item)">{{ cardName(item) }}</h3>
              <span v-if="item.discountText" class="game-card__discount">{{ item.discountText }}</span>
              <span v-if="item.isNew" class="game-card__new">荐</span>
            </div>
            <span class="game-card__count">×{{ cardCount(item) }}</span>
          </div>
        </div>

        <div class="game-card__price-row">
          <template v-if="actionFor(item).label === '已拥有'">
            <span class="game-card__soldout">已拥有</span>
          </template>
          <template v-else-if="!item.purchasable && item.purchaseStatus === 'sold_out'">
            <span class="game-card__soldout">已售罄</span>
          </template>
          <template v-else>
            <span class="game-card__price">
              <template v-if="item.isFree">免费</template>
              <template v-else>
                <CommerceItemImage :src="item.price.image" :alt="item.price.name" size="sm" />
                <b>{{ cardPrice(item).toLocaleString() }}</b>
              </template>
            </span>
            <span v-if="isRare && item.limit" class="game-card__remaining">剩 {{ item.remaining ?? 0 }}</span>
          </template>
          <NButton
            size="small"
            :type="actionFor(item).enabled ? 'primary' : 'default'"
            :secondary="!actionFor(item).enabled"
            :title="actionFor(item).reason"
            :disabled="!actionFor(item).enabled || gameShopPurchasingId !== null"
            @click="choose(item)"
          >
            {{ actionFor(item).enabled ? '购买' : actionFor(item).label }}
          </NButton>
        </div>
      </article>
    </section>

    <section v-if="isRare && refresh" class="rare-refresh" aria-label="稀有商店刷新">
      <div class="rare-refresh__info">
        <strong>稀有商店</strong>
        <span>每周刷新后可手动刷新 {{ refresh.adLimit + refresh.diamondLimit }} 次，其中看广告 {{ refresh.adLimit }} 次、钻石 {{ refresh.diamondLimit }} 次。</span>
        <span v-if="nextRefreshText" class="rare-refresh__time">{{ nextRefreshText }}</span>
      </div>
      <div class="rare-refresh__actions">
        <NButton secondary disabled title="机器人无法观看广告，请在游戏内刷新">
          <template #icon><span class="i-carbon-tv" /></template>
          刷新 · 看广告（游戏内）
        </NButton>
        <NButton
          :type="priceReady ? 'primary' : 'default'"
          :secondary="!priceReady"
          :loading="gameShopRefreshing"
          :disabled="!priceReady || gameShopRefreshing || gameShopPurchasingId !== null"
          :title="refresh.diamondRemaining <= 0 ? '今日钻石刷新次数已用完' : '消耗钻石刷新稀有商店'"
          @click="askRefresh"
        >
          <template #icon><CommerceItemImage :src="refresh.diamondCosts[0]?.image" alt="" size="sm" /></template>
          刷新({{ refresh.diamondRemaining }}/{{ refresh.diamondLimit }}) · ×{{ refresh.diamondCost }}
        </NButton>
      </div>
    </section>

    <PurchaseDialog
      :open="!!selected"
      :goods="selected"
      :limit-label="isRare ? '库存' : '限购'"
      :pending="gameShopPurchasingId === selected?.id"
      @close="selected = null"
      @confirm="purchase"
    />

    <ConfirmModal
      :show="refreshConfirmOpen"
      title="刷新稀有商店"
      :message="`确定消耗 ${refresh?.diamondCost || 0} 钻石刷新稀有商店吗？刷新后当前未购买的种子会被替换。`"
      confirm-text="刷新"
      :loading="gameShopRefreshing"
      @confirm="confirmRefresh"
      @cancel="!gameShopRefreshing && (refreshConfirmOpen = false)"
    />
  </div>
</template>

<style scoped>
.game-shop-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding-bottom: 24px;
}

.game-shop-tabs {
  display: flex;
  gap: 8px;
  overflow-x: auto;
}

.game-shop-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  border: 1px solid var(--ui-border);
  border-radius: 999px;
  color: var(--ui-muted);
  background: var(--ui-surface);
  font-size: 13px;
  white-space: nowrap;
}

.game-shop-tab.is-active {
  border-color: var(--ui-warning);
  color: var(--ui-warning);
  background: var(--ui-warning-soft);
  font-weight: var(--fw-700);
}

.game-shop-tab:disabled {
  opacity: .6;
}

.shop-loading {
  display: flex;
  justify-content: center;
  padding: 48px 0;
  color: var(--ui-muted);
  font-size: 28px;
}

.shop-message {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 12px;
  border: 1px solid var(--ui-danger-border);
  border-radius: var(--ui-radius-control);
  color: var(--ui-danger);
  background: var(--ui-danger-soft);
  font-size: 13px;
}

.shop-message.is-success {
  border-color: var(--ui-success-border);
  color: var(--ui-success);
  background: var(--ui-success-soft);
}

.game-shop-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
  gap: 10px;
}

.game-card {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-card);
  background: var(--ui-surface);
  box-shadow: var(--ui-shadow-sm);
}

.game-card.is-unavailable {
  opacity: .72;
}

.game-card__top {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 10px;
}

.game-card__visual {
  width: 46px;
  height: 46px;
  flex: none;
  display: grid;
  place-items: center;
  border-radius: 12px;
  background: var(--ui-surface-soft);
}

.game-card__head {
  min-width: 0;
  flex: 1;
}

.game-card__title-row {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 5px;
}

.game-card__name {
  margin: 0;
  overflow: hidden;
  color: var(--ui-ink);
  font-size: 13px;
  font-weight: var(--fw-700);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.game-card__count {
  display: inline-block;
  margin-top: 4px;
  color: var(--ui-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.game-card__discount,
.game-card__new {
  flex: none;
  padding: 0 5px;
  border-radius: 4px;
  color: var(--ui-danger);
  background: var(--ui-danger-soft);
  font-size: 10px;
  font-weight: var(--fw-700);
  line-height: 16px;
}

.game-card__new {
  color: var(--ui-warning);
  background: var(--ui-warning-soft);
}

.game-card__price-row {
  display: flex;
  min-width: 0;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.game-card__price {
  display: inline-flex;
  min-width: 0;
  align-items: center;
  gap: 4px;
  color: var(--ui-ink);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.game-card__price :deep(.item-image--sm) {
  width: 16px;
  height: 16px;
  border: 0;
  background: transparent;
}

.game-card__soldout {
  color: var(--ui-danger);
  font-size: 12px;
  font-weight: var(--fw-600);
}

.game-card__remaining {
  color: var(--ui-muted);
  font-size: 11px;
  white-space: nowrap;
}

.rare-refresh {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-card);
  background: var(--ui-surface);
}

.rare-refresh__info {
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: var(--ui-muted);
  font-size: 12px;
  line-height: 1.6;
}

.rare-refresh__info strong {
  color: var(--ui-ink);
  font-size: 13px;
}

.rare-refresh__time {
  color: var(--ui-warning);
}

.rare-refresh__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.rare-refresh__actions .n-button {
  flex: 1 1 190px;
}

.rare-refresh__actions :deep(.item-image--sm) {
  width: 16px;
  height: 16px;
  border: 0;
  background: transparent;
}
</style>
