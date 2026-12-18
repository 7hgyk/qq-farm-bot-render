<script setup lang="ts">
import { NButton } from 'naive-ui/es/button'
import { storeToRefs } from 'pinia'
import { computed, ref, watch } from 'vue'
import ActivityHeader from '@/components/activity/ActivityHeader.vue'
import ActivityShell from '@/components/activity/ActivityShell.vue'
import PetTravelTab from '@/components/activity/PetTravelTab.vue'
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
const tab = ref<'pass' | 'travel'>('pass')
const refreshToken = ref(0)
const onlyUnlocked = ref(false)

const remaining = computed(() => {
  const end = Number(activity.value?.endTime || 0)
  if (!end) return ''
  const left = Math.max(0, end * 1000 - Date.now())
  const days = Math.floor(left / 86400000)
  const hours = Math.floor((left % 86400000) / 3600000)
  return days > 0 ? `剩余 ${days} 天 ${hours} 小时` : `剩余 ${hours} 小时`
})
const progressPercent = computed(() => {
  const current = Number(activity.value?.progress?.current || 0)
  const target = Number(activity.value?.progress?.target || 0)
  return target > 0 ? Math.min(100, Math.max(0, Math.round(current / target * 100))) : 0
})
const reachedCount = computed(() => (activity.value?.tiers || []).filter((tier: any) => tier.conditions?.[0]?.reached).length)
const claimedCount = computed(() => (activity.value?.tiers || []).filter((tier: any) => tier.state === 3).length)
const claimableCount = computed(() => (activity.value?.tiers || []).filter((tier: any) => tier.state === 2).length)
const visibleTiers = computed(() => (activity.value?.tiers || []).filter((tier: any) => !onlyUnlocked.value || tier.conditions?.[0]?.reached))
function tierStateLabel(tier: any): string {
  return tier?.state === 3 ? '已领取' : tier?.state === 2 ? '已解锁·可领取' : '未解锁'
}
function tierStateClass(tier: any): string {
  return tier?.state === 3 ? 'is-claimed' : tier?.state === 2 ? 'is-claimable' : 'is-locked'
}

function errorMessage(value: any): string {
  return value?.response?.data?.error || value?.message || '请求失败'
}

async function load() {
  const account = String(currentAccountId.value || '')
  if (!account) return
  loading.value = true
  error.value = ''
  try {
    const response = await api.get('/api/activity-center/travel-pass', {
      headers: { 'x-account-id': account }, timeout: 30000, skipErrorToast: true,
    } as any)
    if (!response.data?.ok) throw new Error(response.data?.error || '活动请求失败')
    activity.value = response.data.data
  } catch (err: any) {
    error.value = errorMessage(err)
  } finally {
    loading.value = false
    refreshToken.value += 1
  }
}

async function unlock() {
  if (busy.value || !activity.value) return
  const cost = (activity.value.unlockCost || []).map((entry: any) => `${entry.name}×${entry.count}`).join('、') || '活动货币'
  if (!window.confirm(`确认消耗 ${cost} 解锁川蜀纪行进阶奖励？`)) return
  busy.value = true
  try {
    const response = await api.post('/api/activity-center/travel-pass/unlock', {}, {
      headers: { 'x-account-id': String(currentAccountId.value) }, timeout: 30000, skipErrorToast: true,
    } as any)
    if (!response.data?.ok) throw new Error(response.data?.error || '解锁失败')
    activity.value = response.data.data?.activity || activity.value
    toast.success('通行证已解锁')
  } catch (err: any) {
    toast.error(errorMessage(err))
  } finally {
    busy.value = false
  }
}

async function claim() {
  if (busy.value) return
  busy.value = true
  try {
    const response = await api.post('/api/activity-center/travel-pass/claim', {}, {
      headers: { 'x-account-id': String(currentAccountId.value) }, timeout: 30000, skipErrorToast: true,
    } as any)
    if (!response.data?.ok) throw new Error(response.data?.error || '领取失败')
    const data = response.data.data
    activity.value = data?.activity || activity.value
    toast.success(data?.message || '已领取通行证奖励')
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
    <div class="tp-page">
      <ActivityHeader
        :title="activity?.title || '川蜀纪行'"
        :remaining="remaining"
        :loading="loading"
        show-refresh
        @back="emit('back')"
        @refresh="load"
      />
      <div v-if="!currentAccountId" class="tp-state"><strong>请先选择账号</strong><span>活动数据按当前账号加载</span></div>
      <div v-else-if="loading && !activity" class="tp-state"><strong>正在加载川蜀纪行</strong></div>
      <div v-else-if="error && !activity" class="tp-state"><strong>加载失败</strong><span>{{ error }}</span></div>
      <main v-else class="tp-content">
        <div class="tp-tabs" role="tablist">
          <button type="button" role="tab" :aria-selected="tab === 'pass'" :class="{ active: tab === 'pass' }" @click="tab = 'pass'">纪行奖励</button>
          <button type="button" role="tab" :aria-selected="tab === 'travel'" :class="{ active: tab === 'travel' }" @click="tab = 'travel'">前往旅行</button>
        </div>
        <div v-if="error" class="tp-error" role="status">{{ error }}</div>
        <PetTravelTab v-if="tab === 'travel'" :account-id="String(currentAccountId || '')" :refresh-token="refreshToken" :active="!!activity?.active" />
        <template v-else>
        <section v-if="activity" class="tp-card tp-summary">
          <div class="tp-level">
            <div class="tp-level-badge">
              <small>等级</small>
              <strong>{{ activity.level }}</strong>
            </div>
            <div class="tp-level-body">
              <div class="tp-progress-label">
                <span>纪行之证</span>
                <strong>{{ activity.progress?.current }}/{{ activity.progress?.target }}</strong>
              </div>
              <div class="tp-bar"><i :style="{ width: `${progressPercent}%` }" /></div>
              <span class="tp-sub">当前积分 {{ activity.points }} · 最高 {{ activity.maxLevel }} 级</span>
              <span class="tp-sub tp-state-summary">已解锁 {{ reachedCount }} 级 · 已领取 {{ claimedCount }} 档 · 可领取 {{ claimableCount }} 档</span>
            </div>
          </div>
          <div class="tp-actions">
            <NButton v-if="!activity.unlocked" type="primary" size="small" :loading="busy" :disabled="!activity.active" @click="unlock">
              解锁进阶奖励
            </NButton>
            <NButton type="primary" size="small" :loading="busy" :disabled="!activity.active || !activity.claimable" @click="claim">
              {{ activity.unlocked ? '一键领取' : '领取免费奖励' }}<template v-if="activity.claimable"> ({{ activity.claimable }})</template>
            </NButton>
          </div>
          <div v-if="!activity.unlocked" class="tp-unlock">
            解锁需要
            <span v-for="entry in activity.unlockCost" :key="entry.id" class="tp-chip">{{ entry.name }} ×{{ entry.count }}</span>
          </div>
        </section>
        <section v-if="activity" class="tp-tier-list">
          <div class="tp-tier-bar">
            <span>全部 {{ activity.tiers?.length || 0 }} 档</span>
            <button type="button" class="tp-filter" :class="{ active: onlyUnlocked }" @click="onlyUnlocked = !onlyUnlocked">
              {{ onlyUnlocked ? '显示全部档位' : '只看已解锁' }}
            </button>
          </div>
          <div class="tp-tier-head">
            <span>免费奖励</span><span>等级</span><span>进阶奖励</span>
          </div>
          <article
            v-for="tier in visibleTiers"
            :key="tier.id"
            class="tp-tier-row"
            :class="{ reached: tier.conditions?.[0]?.reached, claimed: tier.state === 3, claimable: tier.state === 2, locked: tier.state === 1 }"
          >
            <div class="tp-rewards">
              <span v-for="reward in tier.freeRewards" :key="reward.id" class="tp-chip" :title="reward.name">
                <img v-if="reward.image" :src="reward.image" alt="" loading="lazy" />{{ reward.name }} ×{{ reward.count }}
              </span>
              <span v-if="!tier.freeRewards?.length" class="tp-none">—</span>
            </div>
            <div class="tp-lv">
              <span class="tp-lv-badge">{{ tier.id }}</span>
              <span class="tp-tier-state" :class="tierStateClass(tier)">{{ tierStateLabel(tier) }}</span>
            </div>
            <div class="tp-rewards tp-advanced" :class="{ 'tp-advanced--locked': !activity.unlocked }">
              <span v-if="!activity.unlocked" class="tp-lock-inline">进阶未解锁</span>
              <span v-for="reward in tier.rewards" :key="reward.id" class="tp-chip" :title="reward.name">
                <img v-if="reward.image" :src="reward.image" alt="" loading="lazy" />{{ reward.name }} ×{{ reward.count }}
              </span>
              <span v-if="!tier.rewards?.length" class="tp-none">—</span>
            </div>
          </article>
        </section>
        <details v-if="activity?.rules?.length" class="tp-rules">
          <summary>活动说明</summary>
          <p v-for="(line, index) in activity.rules" :key="index">{{ line }}</p>
        </details>
        </template>
      </main>
    </div>
  </ActivityShell>
</template>

<style scoped>
.tp-page { position: relative; min-height: 0; height: 100%; }
.tp-tabs { display: flex; gap: 8px; }
.tp-tabs button { flex: 1; padding: 8px 10px; border: 1px solid var(--ui-border); border-radius: 10px; background: rgba(255,255,255,.7); color: var(--ui-muted); font-size: 13px; }
.tp-tabs button.active { border-color: #2a9d63; color: #1f7a4b; background: #eef8f2; font-weight: 600; }
.tp-content { position: absolute; inset: calc(86px + env(safe-area-inset-top)) 12px 12px; overflow: auto; display: grid; gap: 12px; align-content: start; }
.tp-state { position: absolute; inset: calc(86px + env(safe-area-inset-top)) 0 0; display: grid; place-content: center; gap: 8px; text-align: center; color: var(--ui-muted); }
@media (max-width: 900px) {
  .tp-content { inset: calc(72px + env(safe-area-inset-top)) 12px 12px; }
  .tp-state { inset: calc(72px + env(safe-area-inset-top)) 0 0; }
}
.tp-card, .tp-tier-list, .tp-rules { border: 1px solid var(--ui-border); border-radius: 14px; background: rgba(255,255,255,.85); padding: 12px; }
.tp-summary { display: grid; gap: 10px; background: linear-gradient(180deg, #fffaf0, #fff); }
.tp-level { display: flex; gap: 12px; align-items: center; }
.tp-level-badge { width: 56px; height: 56px; border-radius: 50%; display: grid; place-content: center; text-align: center; background: radial-gradient(circle at 30% 25%, #ffe28a, #d9a14a); color: #5b3a05; box-shadow: inset 0 -2px 0 rgba(0,0,0,.15); }
.tp-level-badge small { font-size: 10px; display: block; }
.tp-level-badge strong { font-size: 22px; line-height: 1; }
.tp-level-body { flex: 1; min-width: 0; display: grid; gap: 4px; }
.tp-progress-label { display: flex; justify-content: space-between; font-size: 12px; color: #7a5b1c; }
.tp-bar { height: 8px; border-radius: 8px; background: rgba(0,0,0,.08); overflow: hidden; }
.tp-bar i { display: block; height: 100%; border-radius: 8px; background: linear-gradient(90deg, #f5c14b, #e39b26); }
.tp-sub { font-size: 11px; color: var(--ui-muted); }
.tp-actions { display: flex; gap: 8px; align-items: center; }
.tp-tag { font-size: 12px; color: #2a9d63; }
.tp-unlock { font-size: 12px; color: var(--ui-muted); }
.tp-chip { display: inline-flex; align-items: center; gap: 3px; margin: 1px 3px 1px 0; padding: 2px 5px; border-radius: 8px; background: rgba(0,0,0,.05); font-size: 11px; max-width: 100%; }
.tp-chip img { width: 20px; height: 20px; object-fit: contain; flex: none; }
.tp-tier-head { display: grid; grid-template-columns: 1fr 64px 1fr; text-align: center; font-size: 12px; color: #8a6a2a; padding-bottom: 6px; }
.tp-tier-list { display: grid; gap: 6px; }
.tp-tier-row { display: grid; grid-template-columns: 1fr 64px 1fr; gap: 6px; align-items: center; padding: 6px; border-radius: 10px; background: #fbf6ec; }
.tp-tier-state { display: block; margin-top: 2px; font-size: 10px; text-align: center; }
.tp-tier-state.is-claimed { color: #7a8b7f; }
.tp-tier-state.is-claimable { color: #1f8a55; font-weight: 600; }
.tp-tier-state.is-locked { color: #a99b82; }
.tp-advanced--locked .tp-chip { opacity: .45; }
.tp-lock-inline { display: block; width: 100%; text-align: right; font-size: 10px; color: #a99b82; }
.tp-state-summary { color: #3d7a58; }
.tp-tier-bar { display: flex; align-items: center; justify-content: space-between; font-size: 12px; color: var(--ui-muted); }
.tp-filter { border: 1px solid var(--ui-border); border-radius: 8px; padding: 3px 8px; background: #fff; color: var(--ui-muted); font-size: 11px; }
.tp-filter.active { border-color: #2a9d63; color: #1f7a4b; background: #eef8f2; }
.tp-level-body { gap: 3px; }
.tp-tier-row.locked { opacity: .6; }
.tp-tier-row.claimable { outline: 1px solid #2a9d63; }
.tp-tier-row.claimed { opacity: .8; }
.tp-rewards { display: flex; flex-wrap: wrap; justify-content: flex-start; }
.tp-rewards.tp-advanced { justify-content: flex-end; }
.tp-lv { text-align: center; }
.tp-lv-badge { display: inline-grid; place-content: center; width: 34px; height: 34px; border-radius: 50%; background: radial-gradient(circle at 30% 25%, #ffe9a8, #d8b25d); color: #5b3a05; font-weight: 700; font-size: 14px; }
.tp-none { color: var(--ui-muted); font-size: 12px; }
.tp-error { color: #c0392b; font-size: 12px; }
.tp-rules { font-size: 12px; color: var(--ui-muted); }
.tp-rules p { margin: 4px 0; }
</style>
