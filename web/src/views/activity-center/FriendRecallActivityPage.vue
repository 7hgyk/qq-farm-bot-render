<script setup lang="ts">
import { NButton } from 'naive-ui/es/button'
import { storeToRefs } from 'pinia'
import { computed, ref, watch } from 'vue'
import ActivityHeader from '@/components/activity/ActivityHeader.vue'
import ActivityShell from '@/components/activity/ActivityShell.vue'
import api from '@/api'
import { useAccountStore } from '@/stores/account'
import { useToastStore } from '@/stores/toast'

const emit = defineEmits<{ back: [] }>()
const { currentAccountId } = storeToRefs(useAccountStore())
const toast = useToastStore()
const activity = ref<any>(null)
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const tab = ref<'item' | 'physical'>('item')

const remaining = computed(() => {
  const end = Number(activity.value?.endTime || 0)
  if (!end) return ''
  const left = Math.max(0, end * 1000 - Date.now())
  const days = Math.floor(left / 86400000)
  const hours = Math.floor((left % 86400000) / 3600000)
  return days > 0 ? `剩余 ${days} 天 ${hours} 小时` : `剩余 ${hours} 小时`
})

function errorMessage(value: any): string {
  return value?.response?.data?.error || value?.message || '请求失败'
}

async function load() {
  const account = String(currentAccountId.value || '')
  if (!account) return
  loading.value = true
  error.value = ''
  try {
    const response = await api.get('/api/activity-center/friend-recall', {
      headers: { 'x-account-id': account }, timeout: 30000, skipErrorToast: true,
    } as any)
    if (!response.data?.ok) throw new Error(response.data?.error || '活动请求失败')
    activity.value = response.data.data
  } catch (err: any) {
    error.value = errorMessage(err)
  } finally {
    loading.value = false
  }
}

async function exchange(goods: any) {
  if (busy.value) return
  if (!window.confirm(`确认消耗 ${goods.cost.name}×${goods.cost.count} 兑换 ${goods.item.name}？`)) return
  busy.value = true
  try {
    const response = await api.post('/api/activity-center/friend-recall/exchange', { goodsId: goods.goodsId, count: 1 }, {
      headers: { 'x-account-id': String(currentAccountId.value) }, timeout: 30000, skipErrorToast: true,
    } as any)
    if (!response.data?.ok) throw new Error(response.data?.error || '兑换失败')
    const data = response.data.data
    activity.value = data?.activity || activity.value
    toast.success(data?.message || '兑换成功')
  } catch (err: any) {
    toast.error(errorMessage(err))
  } finally {
    busy.value = false
  }
}

async function exchangePhysical(goods: any) {
  if (busy.value) return
  const costName = goods.costItemId === activity.value?.coupon?.id ? activity.value?.coupon?.name : '活动兑换券'
  if (!window.confirm(`确认消耗 ${costName}×${goods.costCount} 兑换实物 ${goods.name}？`)) return
  busy.value = true
  try {
    const response = await api.post('/api/activity-center/friend-recall/physical-exchange', { goodsId: goods.goodsId, count: 1 }, {
      headers: { 'x-account-id': String(currentAccountId.value) }, timeout: 30000, skipErrorToast: true,
    } as any)
    if (!response.data?.ok) throw new Error(response.data?.error || '实物兑换失败')
    const data = response.data.data
    activity.value = data?.activity || activity.value
    toast.success(data?.message || '实物兑换成功')
  } catch (err: any) {
    toast.error(errorMessage(err))
  } finally {
    busy.value = false
  }
}

watch(currentAccountId, () => { activity.value = null; void load() }, { immediate: true })
</script>

<template>
  <ActivityShell theme="day">
    <div class="fr-page">
      <ActivityHeader
        :title="activity?.title || '邀友兑好礼'"
        :remaining="remaining"
        :balance="activity?.coupon?.count"
        :currency-image="activity?.coupon?.image"
        :currency-name="activity?.coupon?.name || '活动兑换券'"
        :loading="loading"
        show-refresh
        @back="emit('back')"
        @refresh="load"
      />
      <div v-if="!currentAccountId" class="fr-state"><strong>请先选择账号</strong><span>活动数据按当前账号加载</span></div>
      <div v-else-if="loading && !activity" class="fr-state"><strong>正在加载邀友兑好礼</strong></div>
      <div v-else-if="error && !activity" class="fr-state"><strong>加载失败</strong><span>{{ error }}</span></div>
      <main v-else class="fr-content">
        <div v-if="error" class="fr-error" role="status">{{ error }}</div>
        <section v-if="activity" class="fr-card">
          <h3>已邀请好友 {{ activity.invited }} 位</h3>
          <div class="fr-tiers">
            <div v-for="tier in activity.tiers" :key="tier.id" class="fr-tier" :class="{ reached: activity.invited >= tier.threshold }">
              <span>累计 {{ tier.threshold }} 位<em v-if="activity.invited >= tier.threshold" class="fr-reached">已达成</em></span>
              <span class="fr-chip"><img v-if="tier.reward.image" :src="tier.reward.image" alt="" loading="lazy" />{{ tier.reward.name }} ×{{ tier.reward.count }}</span>
            </div>
          </div>
        </section>
        <section v-if="activity" class="fr-card">
          <div class="fr-tabs">
            <button type="button" :class="{ active: tab === 'item' }" @click="tab = 'item'">道具兑换</button>
            <button type="button" :class="{ active: tab === 'physical' }" @click="tab = 'physical'">实物兑换</button>
          </div>
          <div v-if="tab === 'item'" class="fr-goods">
            <article v-for="goods in activity.itemShop" :key="goods.goodsId" class="fr-good">
              <img v-if="goods.item.image" :src="goods.item.image" alt="" loading="lazy" />
              <div class="fr-good-body">
                <strong>{{ goods.name }}</strong>
                <span class="fr-cost">{{ goods.item.name }} ×{{ goods.item.count }} · 需 {{ goods.cost.name }}×{{ goods.cost.count }}</span>
                <em v-if="!goods.available">{{ goods.reason || '不可兑换' }}</em>
              </div>
              <NButton size="small" type="primary" :disabled="!goods.available || busy" :loading="busy" @click="exchange(goods)">兑换</NButton>
            </article>
            <p v-if="!activity.itemShop.length" class="fr-empty">暂无道具可兑换</p>
          </div>
          <div v-else class="fr-goods">
            <article v-for="goods in activity.physicalShop" :key="goods.goodsId" class="fr-good">
              <img v-if="goods.item.image" :src="goods.item.image" alt="" loading="lazy" />
              <div class="fr-good-body">
                <strong>{{ goods.name }}</strong>
                <span class="fr-cost">当前库存 {{ goods.stockNow ?? '--' }} · 需 {{ goods.costCount }} {{ goods.costItemId === activity.coupon?.id ? activity.coupon.name : '兑换券' }}</span>
                <em v-if="!goods.available">{{ goods.reason || '当前不可兑换' }}</em>
              </div>
              <NButton size="small" type="primary" :disabled="!goods.available || busy" :loading="busy" @click="exchangePhysical(goods)">兑换</NButton>
            </article>
            <p v-if="!activity.physicalShop.length" class="fr-empty">暂无实物商品</p>
          </div>
        </section>
        <details v-if="activity?.rules?.length" class="fr-rules">
          <summary>活动说明</summary>
          <p v-for="(line, index) in activity.rules" :key="index">{{ line }}</p>
        </details>
      </main>
    </div>
  </ActivityShell>
</template>

<style scoped>
.fr-page { position: relative; min-height: 0; height: 100%; }
.fr-content { position: absolute; inset: calc(86px + env(safe-area-inset-top)) 12px 12px; overflow: auto; display: grid; gap: 12px; align-content: start; }
.fr-state { position: absolute; inset: calc(86px + env(safe-area-inset-top)) 0 0; display: grid; place-content: center; gap: 8px; text-align: center; color: var(--ui-muted); }
@media (max-width: 900px) {
  .fr-content { inset: calc(72px + env(safe-area-inset-top)) 12px 12px; }
  .fr-state { inset: calc(72px + env(safe-area-inset-top)) 0 0; }
}
.fr-card, .fr-rules { border: 1px solid var(--ui-border); border-radius: 12px; background: rgba(255,255,255,.8); padding: 12px; }
.fr-card h3 { margin: 0 0 8px; font-size: 16px; }
.fr-tiers { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 6px; }
.fr-tier { display: flex; flex-direction: column; gap: 4px; font-size: 12px; padding: 6px; border-radius: 8px; background: rgba(0,0,0,.03); }
.fr-tier.reached { background: #eef8f2; }
.fr-reached { margin-left: 4px; padding: 0 4px; border-radius: 5px; background: #d7f0e1; color: #1f7a4b; font-size: 10px; font-style: normal; }
.fr-chip { display: inline-flex; align-items: center; gap: 4px; }
.fr-chip img { width: 18px; height: 18px; object-fit: contain; }
.fr-extra { font-size: 11px; color: var(--ui-muted); margin: 8px 0 0; }
.fr-tabs { display: flex; gap: 8px; margin-bottom: 8px; }
.fr-tabs button { border: 1px solid var(--ui-border); background: transparent; border-radius: 8px; padding: 4px 10px; font-size: 13px; cursor: pointer; }
.fr-tabs button.active { background: #2a9d63; color: #fff; border-color: #2a9d63; }
.fr-goods { display: grid; gap: 8px; }
.fr-good { display: flex; align-items: center; gap: 8px; padding: 8px; border-radius: 10px; background: rgba(0,0,0,.03); }
.fr-good > img { width: 34px; height: 34px; object-fit: contain; }
.fr-good-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; font-size: 12px; }
.fr-good-body strong { font-size: 13px; }
.fr-cost { color: var(--ui-muted); }
.fr-good-body em { color: #c0392b; font-style: normal; }
.fr-only { font-size: 11px; color: var(--ui-muted); }
.fr-empty { font-size: 12px; color: var(--ui-muted); margin: 0; }
.fr-error { color: #c0392b; font-size: 12px; }
.fr-rules { font-size: 12px; color: var(--ui-muted); }
.fr-rules p { margin: 4px 0; }
</style>
