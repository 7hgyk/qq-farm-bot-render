<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import api from '@/api'
import { useToastStore } from '@/stores/toast'

const props = defineProps<{ accountId: string, refreshToken?: number, active?: boolean }>()
const toast = useToastStore()
const travel = ref<any>(null)
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const dogId = ref('')
const foodId = ref('')
const foodCount = ref(1)
const toyId = ref('')
let ticker: number | undefined

const headers = computed(() => ({ 'x-account-id': props.accountId }))
const trip = computed(() => travel.value?.trip || {})
const traveling = computed(() => Number(trip.value?.remainingSec || 0) > 0)
const settlePending = computed(() => !!(travel.value?.settlePending || trip.value?.settlePending))
const starterPending = computed(() => !!trip.value?.starterPending)
const pendingLetters = computed(() => (travel.value?.letters || []).filter((letter: any) => letter?.state === 1).length)
const dogs = computed(() => travel.value?.dogs || [])
const foods = computed(() => travel.value?.foods || [])
const toys = computed(() => (travel.value?.toys || []).filter((toy: any) => Number(toy.count || 0) > 0))
const canSendDogs = computed(() => dogs.value.filter((dog: any) => dog.unlocked && !dog.busy && !dog.resting && !dog.fatigued))
const usableFoods = computed(() => foods.value.filter((food: any) => food.unlocked && Number(food.owned || 0) > 0))
const buyable = computed(() => foods.value.find((food: any) => food.unlocked && food.shop?.goodsId))
const expPercent = computed(() => {
  const target = Number(travel.value?.nextLevelExp || 0)
  const exp = Number(travel.value?.exp || 0)
  return target > 0 ? Math.min(100, Math.max(0, Math.round(exp / target * 100))) : 0
})
const selectedFood = computed(() => foods.value.find((food: any) => String(food.id) === String(foodId.value)))
const countMax = computed(() => Math.max(1, Math.min(Number(selectedFood.value?.placeMax || 1), Number(selectedFood.value?.owned || 1))))

function errorMessage(err: any): string {
  return err?.response?.data?.error || err?.message || '请求失败'
}

watch(foodId, () => { foodCount.value = countMax.value })
watch(countMax, (max) => { if (foodCount.value > max || foodCount.value < 1) foodCount.value = max })

function pickDefaults() {
  if (!canSendDogs.value.some((dog: any) => String(dog.id) === String(dogId.value)))
    dogId.value = String(canSendDogs.value[0]?.id || '')
  if (!usableFoods.value.some((food: any) => String(food.id) === String(foodId.value)))
    foodId.value = String(usableFoods.value[0]?.id || '')
  if (!toys.value.some((toy: any) => String(toy.id) === String(toyId.value)))
    toyId.value = ''
  if (!foodCount.value || foodCount.value > countMax.value) foodCount.value = countMax.value
}

async function load() {
  if (!props.accountId) return
  loading.value = true
  error.value = ''
  try {
    const response = await api.get('/api/activity-center/travel', { headers: headers.value, timeout: 40000, skipErrorToast: true } as any)
    if (!response.data?.ok) throw new Error(response.data?.error || '读取宠物旅行失败')
    travel.value = response.data.data
    pickDefaults()
  } catch (err: any) {
    error.value = errorMessage(err)
  } finally {
    loading.value = false
  }
}

async function act(path: string, body: any, success: string) {
  if (busy.value) return
  busy.value = true
  try {
    const response = await api.post(path, body, { headers: headers.value, timeout: 45000, skipErrorToast: true } as any)
    if (!response.data?.ok) throw new Error(response.data?.error || '操作失败')
    toast.success(success)
    await load()
  } catch (err: any) {
    toast.error(errorMessage(err))
  } finally {
    busy.value = false
  }
}

async function sendTrip() {
  if (!dogId.value || !foodId.value) return
  const dog = dogs.value.find((row: any) => String(row.id) === String(dogId.value))
  if (dog?.guarding) {
    if (busy.value) return
    busy.value = true
    try {
      const withdraw = await api.post('/api/activity-center/travel/dog/withdraw', {}, { headers: headers.value, timeout: 45000, skipErrorToast: true } as any)
      if (!withdraw.data?.ok) throw new Error(withdraw.data?.error || '收回看护失败')
    } catch (err: any) {
      toast.error(errorMessage(err)); busy.value = false; return
    }
    busy.value = false
  }
  await act('/api/activity-center/travel/place', {
    dogId: dogId.value, foodId: foodId.value, foodCount: Math.max(1, Number(foodCount.value) || 1),
    toyId: toyId.value || '', toyCount: toyId.value ? 1 : 0,
  }, '宠物已出发')
}

function formatTime(total: number): string {
  const sec = Math.max(0, Math.floor(total))
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  return h > 0 ? `${h}时${m}分` : m > 0 ? `${m}分${s}秒` : `${s}秒`
}
const remainLabel = computed(() => formatTime(Number(trip.value?.remainingSec || 0)))

function dogStatus(dog: any): string {
  if (dog.guarding) return '看护中'
  if (dog.busy) return '旅行中'
  if (dog.resting) return `休息中${dog.restRemainingSec ? ` ${formatTime(dog.restRemainingSec)}` : ''}`
  if (dog.fatigued) return '疲劳中'
  return '空闲'
}

watch(() => props.accountId, () => { travel.value = null; void load() }, { immediate: true })
watch(() => props.refreshToken, () => { void load() })
if (typeof window !== 'undefined') {
  ticker = window.setInterval(() => {
    if (!travel.value?.trip) return
    const left = Number(travel.value?.trip?.remainingSec || 0)
    if (left > 0) travel.value = { ...travel.value, trip: { ...travel.value.trip, remainingSec: left - 1 } }
  }, 1000)
}
import { onUnmounted } from 'vue'
onUnmounted(() => { if (ticker) window.clearInterval(ticker) })
</script>

<template>
  <section class="pt-card">
    <div class="pt-head">
      <div class="pt-level">
        <span>探险等级</span>
        <strong>{{ travel?.level ?? '-' }}</strong>
      </div>
      <div class="pt-exp">
        <div class="pt-bar"><i :style="{ width: `${expPercent}%` }" /></div>
        <span>{{ travel?.exp ?? 0 }}/{{ travel?.nextLevelExp ?? 0 }} 经验</span>
      </div>
    </div>
    <p class="pt-hint">宠物旅行会带回纪行经验和纪行之证，是川蜀纪行升级的主要途径。</p>

    <div v-if="settlePending" class="pt-alert">
      <span>游历结算待领取，领取后获得纪行进度奖励</span>
      <button type="button" :disabled="busy" @click="act('/api/activity-center/travel/settle/claim', {}, '已领取游历结算')">领取结算</button>
    </div>
    <div v-if="starterPending" class="pt-alert">
      <span>还有初始行囊（见面礼）待领取</span>
      <button type="button" :disabled="busy" @click="act('/api/activity-center/travel/initial/claim', {}, '已领取见面礼')">领取见面礼</button>
    </div>
    <div v-if="pendingLetters" class="pt-alert">
      <span>宠物寄回了 {{ pendingLetters }} 封信待领取</span>
      <button type="button" :disabled="busy" @click="act('/api/activity-center/travel/letter/claim', {}, '已领取信件')">领取信件</button>
    </div>

    <div v-if="traveling" class="pt-trip">
      <div>
        <span>旅行中 · {{ trip.dogName || '宠物' }}</span>
        <strong class="pt-time">{{ remainLabel }}</strong>
      </div>
      <button type="button" :disabled="loading" @click="load">{{ loading ? '刷新中' : '刷新' }}</button>
    </div>
    <div v-else class="pt-form">
      <label>
        <span>宠物犬</span>
        <select v-model="dogId" :disabled="busy">
          <option v-for="dog in dogs" :key="dog.id" :value="String(dog.id)" :disabled="!dog.unlocked || dog.busy || dog.resting || dog.fatigued">
            {{ dog.name }}（{{ dogStatus(dog) }}，加速 +{{ dog.speedBonus }}%）
          </option>
        </select>
      </label>
      <label>
        <span>行囊食物</span>
        <select v-model="foodId" :disabled="busy">
          <option v-for="food in foods" :key="food.id" :value="String(food.id)" :disabled="!food.unlocked || Number(food.owned || 0) <= 0">
            {{ food.name }} ×{{ food.owned }}（{{ food.unlocked ? '已解锁' : '未解锁' }}）
          </option>
        </select>
      </label>
      <label v-if="toys.length">
        <span>玩具（可选）</span>
        <select v-model="toyId" :disabled="busy">
          <option value="">不带玩具</option>
          <option v-for="toy in toys" :key="toy.id" :value="String(toy.id)">
            {{ toy.name }} ×{{ toy.count }} · {{ toy.desc || '事件增益' }}
          </option>
        </select>
      </label>
      <label>
        <span>份数（每份 4 小时，最多 {{ selectedFood?.placeMax || 9 }} 份）</span>
        <input v-model.number="foodCount" type="number" min="1" :max="countMax" :disabled="busy || !selectedFood">
      </label>
      <button type="button" class="pt-primary" :disabled="busy || !dogId || !foodId || Number(selectedFood?.owned || 0) <= 0" @click="sendTrip">
        {{ busy ? '处理中…' : '出发旅行' }}
      </button>
    </div>
    <p v-if="!traveling" class="pt-hint">自动旅行会把可金币购买的已解锁食物补到每程上限，并带上库存中的玩具。</p>
    <p v-if="!traveling && !usableFoods.length" class="pt-hint">
      行囊里没有可用食物。可先
      <button v-if="buyable" type="button" class="pt-link" :disabled="busy" @click="act('/api/activity-center/travel/food/buy', { goodsId: buyable.shop.goodsId, count: buyable.placeMax || 9 }, `已购买 ${buyable.placeMax || 9} 份食物`)">
        购买 {{ buyable.placeMax || 9 }} 份{{ buyable.name }}
      </button>
      ，或等自动旅行补充。
    </p>

    <details class="pt-dogs">
      <summary>宠物犬状态（{{ dogs.filter((d: any) => d.unlocked).length }} 只已解锁）</summary>
      <div v-for="dog in dogs.filter((row: any) => row.unlocked)" :key="dog.id" class="pt-dog">
        <span>{{ dog.name }} · {{ dogStatus(dog) }}</span>
        <span class="pt-dog-actions">
          <button v-if="dog.guarding" type="button" :disabled="busy" @click="act('/api/activity-center/travel/dog/withdraw', {}, '已收回看护')">收回看护</button>
          <button v-else-if="!dog.busy && !dog.resting && !dog.fatigued" type="button" :disabled="busy" @click="act('/api/activity-center/travel/dog/deploy', { dogId: dog.id }, '已设为看护')">设为看护</button>
        </span>
      </div>
    </details>

    <div v-if="loading && !travel" class="pt-loading">正在读取宠物旅行…</div>
    <div v-if="error" class="pt-error">{{ error }}</div>
  </section>
</template>

<style scoped>
.pt-card { border: 1px solid var(--ui-border); border-radius: 14px; background: rgba(255,255,255,.85); padding: 12px; display: grid; gap: 10px; }
.pt-head { display: flex; gap: 12px; align-items: center; }
.pt-level { min-width: 68px; display: grid; gap: 2px; text-align: center; font-size: 11px; color: var(--ui-muted); }
.pt-level strong { font-size: 24px; color: #8a6a2a; }
.pt-exp { flex: 1; display: grid; gap: 4px; font-size: 11px; color: #7a5b1c; }
.pt-bar { height: 8px; border-radius: 8px; background: rgba(0,0,0,.08); overflow: hidden; }
.pt-bar i { display: block; height: 100%; background: linear-gradient(90deg, #f5c14b, #e39b26); }
.pt-hint { margin: 0; font-size: 11px; color: var(--ui-muted); }
.pt-alert { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 10px; border-radius: 10px; background: #fff6e2; color: #7a5b1c; font-size: 12px; }
.pt-alert button, .pt-trip button, .pt-dog button, .pt-link { border: 1px solid #d9b15b; border-radius: 8px; padding: 4px 8px; background: #fff; color: #6b4a10; font-size: 11px; }
.pt-trip { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px; border-radius: 10px; background: #eef8f2; }
.pt-trip > div { display: grid; gap: 2px; }
.pt-trip span { font-size: 11px; color: #3d7a58; }
.pt-time { font-size: 20px; color: #1f7a4b; }
.pt-form { display: grid; gap: 8px; }
.pt-form label { display: grid; gap: 3px; font-size: 11px; color: var(--ui-muted); }
.pt-form select, .pt-form input { min-height: 34px; border: 1px solid var(--ui-border); border-radius: 8px; padding: 4px 6px; background: #fff; font-size: 12px; color: inherit; }
.pt-primary { min-height: 38px; border: none; border-radius: 10px; background: #2a9d63; color: #fff; font-size: 14px; font-weight: 600; }
.pt-primary:disabled { opacity: .55; }
.pt-dogs { font-size: 12px; color: var(--ui-muted); }
.pt-dog { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 6px 0; border-top: 1px dashed var(--ui-border); }
.pt-dog-actions { display: flex; gap: 6px; }
.pt-loading { text-align: center; font-size: 12px; color: var(--ui-muted); }
.pt-error { font-size: 12px; color: #c0392b; }
</style>
