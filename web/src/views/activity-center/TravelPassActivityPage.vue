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
    const response = await api.get('/api/activity-center/travel-pass', {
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
        <div v-if="error" class="tp-error" role="status">{{ error }}</div>
        <section v-if="activity" class="tp-card">
          <div class="tp-row">
            <div>
              <h3>纪行之证 {{ activity.points }}</h3>
              <p class="tp-sub">获得纪行之证提升纪行等级，解锁对应档位免费与进阶奖励。</p>
            </div>
            <div class="tp-actions">
              <NButton v-if="!activity.unlocked" type="primary" size="small" :loading="busy" :disabled="!activity.active" @click="unlock">
                解锁进阶奖励
              </NButton>
              <NButton v-if="activity.unlocked && activity.claimable" type="primary" size="small" :loading="busy" :disabled="!activity.active" @click="claim">
                一键领取 ({{ activity.claimable }})
              </NButton>
            </div>
          </div>
          <div v-if="!activity.unlocked" class="tp-unlock">
            进阶奖励解锁消耗：
            <span v-for="entry in activity.unlockCost" :key="entry.id" class="tp-chip">{{ entry.name }} ×{{ entry.count }}</span>
          </div>
          <div v-else class="tp-unlock">进阶奖励已解锁</div>
        </section>
        <section v-if="activity" class="tp-tiers">
          <article v-for="tier in activity.tiers" :key="tier.id" class="tp-tier" :class="{ reached: tier.conditions?.[0]?.reached, claimed: tier.state === 3, claimable: tier.state === 2 }">
            <div class="tp-tier-head"><strong>Lv.{{ tier.id }}</strong><span>{{ tier.state === 3 ? '已领取' : tier.state === 2 ? '可领取' : '未达成' }}</span></div>
            <div class="tp-conditions">
              <span v-for="(condition, index) in tier.conditions" :key="index">{{ condition.current }}/{{ condition.target }} 纪行之证</span>
            </div>
            <div class="tp-rewards">
              <span v-for="reward in tier.rewards" :key="reward.id" class="tp-chip">
                <img v-if="reward.image" :src="reward.image" alt="" loading="lazy" />{{ reward.name }} ×{{ reward.count }}
              </span>
            </div>
          </article>
        </section>
        <details v-if="activity?.rules?.length" class="tp-rules">
          <summary>活动说明</summary>
          <p v-for="(line, index) in activity.rules" :key="index">{{ line }}</p>
        </details>
      </main>
    </div>
  </ActivityShell>
</template>

<style scoped>
.tp-page { display: flex; flex-direction: column; min-height: 0; height: 100%; }
.tp-content { flex: 1; min-height: 0; overflow: auto; padding: 12px; display: grid; gap: 12px; align-content: start; }
.tp-state { flex: 1; display: grid; place-content: center; gap: 8px; text-align: center; color: var(--ui-muted); }
.tp-card, .tp-tier, .tp-rules { border: 1px solid var(--ui-border); border-radius: 12px; background: rgba(255,255,255,.8); padding: 12px; }
.tp-row { display: flex; gap: 10px; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; }
.tp-row h3 { margin: 0 0 4px; font-size: 18px; }
.tp-sub { margin: 0; font-size: 12px; color: var(--ui-muted); }
.tp-actions { display: flex; gap: 8px; }
.tp-unlock { margin-top: 8px; font-size: 12px; color: var(--ui-muted); }
.tp-chip { display: inline-flex; align-items: center; gap: 4px; margin: 2px 4px 2px 0; padding: 2px 6px; border-radius: 8px; background: rgba(0,0,0,.05); font-size: 12px; }
.tp-chip img { width: 18px; height: 18px; object-fit: contain; }
.tp-tiers { display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: 8px; }
.tp-tier { padding: 10px; opacity: .65; }
.tp-tier.reached, .tp-tier.claimable { opacity: 1; }
.tp-tier.claimable { border-color: #2a9d63; }
.tp-tier.claimed { opacity: .85; }
.tp-tier-head { display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 4px; }
.tp-conditions { font-size: 11px; color: var(--ui-muted); margin-bottom: 4px; }
.tp-rewards { display: flex; flex-wrap: wrap; }
.tp-error { color: #c0392b; font-size: 12px; }
.tp-rules { font-size: 12px; color: var(--ui-muted); }
.tp-rules p { margin: 4px 0; }
</style>
