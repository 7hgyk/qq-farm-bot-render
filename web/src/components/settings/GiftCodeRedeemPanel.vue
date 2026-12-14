<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'
import api, { getApiErrorMessage } from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import { getPlatformClass, getPlatformLabel, useAccountStore } from '@/stores/account'
import { useToastStore } from '@/stores/toast'

interface RewardItemDto {
  id: number
  count: number
  name: string
  image: string
}

interface RedeemAccountResult {
  accountId: string
  accountName: string
  nick: string
  platform: string
  ok: boolean
  status: 'succeeded' | 'failed' | 'skipped' | 'unknown'
  code: string
  items: RewardItemDto[]
  message: string
  errorCode: number
  error: string
  outcomeUnknown: boolean
}

interface RedeemBatchResponse {
  code: string
  redeemedAt: number
  total: number
  succeeded: number
  failed: number
  skipped: number
  results: RedeemAccountResult[]
}

interface RecentRedeemEntry {
  code: string
  redeemedAt: number
  succeeded: number
  total: number
}

const accountStore = useAccountStore()
const toast = useToastStore()
const { accounts, currentAccount } = storeToRefs(accountStore)

const codeInput = ref('')
const submitting = ref(false)
const actionError = ref('')
const selectionTouched = ref(false)
const selectedAccountIds = ref<string[]>([])
const latestResult = ref<RedeemBatchResponse | null>(null)
const recentHistory = ref<RecentRedeemEntry[]>([])
const failedRewardImageIds = ref<Set<string>>(new Set())

const numFormatter = new Intl.NumberFormat('zh-CN')

function normalizeCodeText(raw: string): string {
  return String(raw || '').replace(/[\u200B-\u200D\uFEFF\r\n\t]/g, '').trim()
}

const normalizedCode = computed(() => normalizeCodeText(codeInput.value))
const onlineAccounts = computed(() => accounts.value.filter(acc => acc.connected === true))
const onlineAccountIds = computed(() => onlineAccounts.value.map(acc => String(acc.id)))
const selectedIdSet = computed(() => new Set(selectedAccountIds.value))
const selectedOnlineIds = computed(() => {
  const onlineSet = new Set(onlineAccountIds.value)
  return selectedAccountIds.value.filter(id => onlineSet.has(id))
})
const currentAccountOnline = computed(() => currentAccount.value?.connected === true)
/** 按每个账号的实际状态统计，结果待确认的单独列出，不计入失败。 */
const latestCounts = computed(() => {
  const rows = latestResult.value?.results || []
  return {
    succeeded: rows.filter(row => row.status === 'succeeded').length,
    failed: rows.filter(row => row.status === 'failed').length,
    unknown: rows.filter(row => row.status === 'unknown').length,
    skipped: rows.filter(row => row.status === 'skipped').length,
  }
})
const canSubmit = computed(() => (
  !submitting.value
  && normalizedCode.value.length > 0
  && normalizedCode.value.length <= 64
  && selectedOnlineIds.value.length > 0
))

watch(onlineAccountIds, (ids) => {
  if (!selectionTouched.value) {
    selectedAccountIds.value = [...ids]
    return
  }
  const onlineSet = new Set(ids)
  selectedAccountIds.value = selectedAccountIds.value.filter(id => onlineSet.has(id))
}, { immediate: true })

onMounted(() => {
  if (accounts.value.length === 0) {
    void accountStore.fetchAccounts()
  }
})

function getAccountDisplayName(acc: { id: string, name?: string, nick?: string }): string {
  return String(acc.name || acc.nick || acc.id)
}

function toggleAccount(accountId: string, disabled: boolean) {
  if (disabled || submitting.value)
    return
  selectionTouched.value = true
  if (selectedIdSet.value.has(accountId)) {
    selectedAccountIds.value = selectedAccountIds.value.filter(id => id !== accountId)
  }
  else {
    selectedAccountIds.value = [...selectedAccountIds.value, accountId]
  }
}

function selectAllOnline() {
  selectionTouched.value = false
  selectedAccountIds.value = [...onlineAccountIds.value]
}

function selectCurrentOnly() {
  if (!currentAccount.value || !currentAccountOnline.value) {
    toast.warning('当前选中账号未在线')
    return
  }
  selectionTouched.value = true
  selectedAccountIds.value = [String(currentAccount.value.id)]
}

function clearSelection() {
  selectionTouched.value = true
  selectedAccountIds.value = []
}

function applyRecentCode(code: string) {
  codeInput.value = code
  actionError.value = ''
}

function recordRecentHistory(data: RedeemBatchResponse) {
  const entry: RecentRedeemEntry = {
    code: data.code,
    redeemedAt: data.redeemedAt || Date.now(),
    succeeded: data.succeeded,
    total: data.total,
  }
  recentHistory.value = [
    entry,
    ...recentHistory.value.filter(item => item.code !== entry.code),
  ].slice(0, 5)
}

function formatTime(ts?: number | null): string {
  if (!ts)
    return '--:--:--'
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(ts))
}

function getStatusMeta(status: RedeemAccountResult['status']): { label: string, badgeClass: string } {
  if (status === 'succeeded')
    return { label: '兑换成功', badgeClass: 'giftcode-badge--ok' }
  if (status === 'unknown')
    return { label: '待确认', badgeClass: 'giftcode-badge--warn' }
  if (status === 'skipped')
    return { label: '已跳过', badgeClass: 'giftcode-badge--muted' }
  return { label: '兑换失败', badgeClass: 'giftcode-badge--err' }
}

function formatErrorLine(row: RedeemAccountResult): string {
  const base = row.error || '兑换失败'
  return row.errorCode ? `${base} (${row.errorCode})` : base
}

function getRewardKey(row: RedeemAccountResult, item: RewardItemDto, index: number): string {
  return `${row.accountId}-${item.id}-${index}`
}

function markRewardImageFailed(key: string) {
  const next = new Set(failedRewardImageIds.value)
  next.add(key)
  failedRewardImageIds.value = next
}

async function handleRedeem() {
  if (submitting.value)
    return
  const code = normalizedCode.value
  if (!code) {
    actionError.value = '请输入口令码'
    return
  }
  if (code.length > 64) {
    actionError.value = '口令码长度不能超过 64 位'
    return
  }
  if (selectedOnlineIds.value.length === 0) {
    actionError.value = '请先选择至少一个在线账号'
    return
  }

  submitting.value = true
  actionError.value = ''
  try {
    const res = await api.post('/api/system/gift-code/redeem', {
      code,
      accountIds: selectedOnlineIds.value,
    })
    const data = res.data?.data as RedeemBatchResponse | undefined
    if (!res.data?.ok || !data) {
      throw new Error(res.data?.error || '口令码兑换失败')
    }
    latestResult.value = data
    recordRecentHistory(data)

    if (data.succeeded === data.total && data.total > 0) {
      toast.success(`口令码 ${data.code} 已在 ${data.succeeded} 个账号兑换成功`)
    }
    else if (data.succeeded > 0) {
      toast.warning(`口令码 ${data.code} 完成：${data.succeeded} 个成功，${data.failed + data.skipped} 个未成功`)
    }
    else {
      const firstErr = data.results[0] ? formatErrorLine(data.results[0]) : '兑换失败'
      toast.error(data.results.length === 1 ? firstErr : `口令码 ${data.code} 兑换失败（${firstErr}）`)
    }
  }
  catch (err: any) {
    const msg = getApiErrorMessage(err, '口令码兑换请求失败')
    actionError.value = msg
    toast.error(msg)
  }
  finally {
    submitting.value = false
  }
}
</script>

<template>
  <div class="giftcode-workspace">
    <form class="giftcode-form" @submit.prevent="handleRedeem">
      <div class="giftcode-form__input">
        <BaseInput
          v-model="codeInput"
          clearable
          maxlength="64"
          :disabled="submitting"
          placeholder="输入游戏口令码 / 礼包码"
          :input-props="{ 'aria-label': '口令码' }"
        />
      </div>
      <BaseButton
        type="submit"
        variant="primary"
        :loading="submitting"
        :disabled="!canSubmit"
      >
        {{ selectedOnlineIds.length > 0 ? `立即兑换（${selectedOnlineIds.length} 个账号）` : '立即兑换' }}
      </BaseButton>
    </form>

    <div v-if="recentHistory.length > 0" class="giftcode-history">
      <span class="giftcode-history__label">最近尝试</span>
      <button
        v-for="item in recentHistory"
        :key="item.code"
        type="button"
        class="giftcode-history__chip"
        :disabled="submitting"
        :title="`回填 ${item.code}（${item.succeeded}/${item.total} 成功 · ${formatTime(item.redeemedAt)}）`"
        @click="applyRecentCode(item.code)"
      >
        <code>{{ item.code }}</code>
        <span class="giftcode-history__ratio">{{ item.succeeded }}/{{ item.total }}</span>
      </button>
    </div>

    <div class="giftcode-targets">
      <div class="giftcode-targets__bar">
        <span class="giftcode-targets__summary">
          在线 <strong>{{ onlineAccounts.length }}</strong> / 共 {{ accounts.length }} 个账号
          <template v-if="selectedOnlineIds.length > 0">
            · 已选 <strong>{{ selectedOnlineIds.length }}</strong> 个
          </template>
        </span>
        <div class="giftcode-targets__actions">
          <button
            type="button"
            class="giftcode-link"
            :disabled="submitting || onlineAccounts.length === 0"
            @click="selectAllOnline"
          >
            全选在线
          </button>
          <button
            type="button"
            class="giftcode-link"
            :disabled="submitting || !currentAccountOnline"
            @click="selectCurrentOnly"
          >
            仅当前账号
          </button>
          <button
            type="button"
            class="giftcode-link"
            :disabled="submitting || selectedAccountIds.length === 0"
            @click="clearSelection"
          >
            清空
          </button>
        </div>
      </div>

      <div v-if="accounts.length === 0" class="giftcode-notice">
        暂无已保存账号，请先前往账号管理页添加并登录账号。
      </div>
      <template v-else>
        <div class="giftcode-chips" role="group" aria-label="目标账号列表">
          <label
            v-for="acc in accounts"
            :key="acc.id"
            class="giftcode-chip"
            :class="{
              'is-selected': acc.connected && selectedIdSet.has(String(acc.id)),
              'is-offline': !acc.connected,
            }"
            :title="acc.nick && acc.nick !== acc.name ? `${getAccountDisplayName(acc)}（${acc.nick}）` : getAccountDisplayName(acc)"
          >
            <input
              type="checkbox"
              class="giftcode-chip__checkbox"
              :checked="Boolean(acc.connected && selectedIdSet.has(String(acc.id)))"
              :disabled="!acc.connected || submitting"
              @change="toggleAccount(String(acc.id), !acc.connected)"
            >
            <span
              v-if="getPlatformLabel(acc.platform)"
              class="rounded px-1.5 py-0.5 text-[10px] leading-none font-semibold"
              :class="getPlatformClass(acc.platform)"
            >
              {{ getPlatformLabel(acc.platform) }}
            </span>
            <span class="giftcode-chip__name">{{ getAccountDisplayName(acc) }}</span>
            <span v-if="!acc.connected" class="giftcode-chip__state">离线</span>
          </label>
        </div>

        <div v-if="onlineAccounts.length === 0" class="giftcode-notice">
          当前没有在线账号，请先启动并登录至少一个账号后再兑换。
        </div>
      </template>
    </div>

    <div v-if="actionError" role="alert" class="text-xs text-red-600 dark:text-red-400">
      {{ actionError }}
    </div>

    <div v-if="latestResult" class="giftcode-results">
      <div class="giftcode-results__head">
        <div class="giftcode-results__title">
          <code class="giftcode-code">{{ latestResult.code }}</code>
          <span class="giftcode-results__counts">
            成功 {{ latestCounts.succeeded }}
            <template v-if="latestCounts.failed > 0">· 失败 {{ latestCounts.failed }}</template>
            <template v-if="latestCounts.unknown > 0">· 待确认 {{ latestCounts.unknown }}</template>
            <template v-if="latestCounts.skipped > 0">· 跳过 {{ latestCounts.skipped }}</template>
          </span>
        </div>
        <span class="giftcode-results__time">{{ formatTime(latestResult.redeemedAt) }}</span>
      </div>

      <ul class="giftcode-results__list">
        <li
          v-for="row in latestResult.results"
          :key="row.accountId"
          class="giftcode-row"
        >
          <div class="giftcode-row__top">
            <div class="giftcode-row__account">
              <span
                v-if="getPlatformLabel(row.platform)"
                class="rounded px-1.5 py-0.5 text-[10px] leading-none font-semibold"
                :class="getPlatformClass(row.platform)"
              >
                {{ getPlatformLabel(row.platform) }}
              </span>
              <strong>{{ row.accountName || row.accountId }}</strong>
              <span v-if="row.nick && row.nick !== row.accountName" class="giftcode-row__nick">
                ({{ row.nick }})
              </span>
            </div>
            <span class="giftcode-badge" :class="getStatusMeta(row.status).badgeClass">
              {{ getStatusMeta(row.status).label }}
            </span>
          </div>

          <div v-if="row.ok" class="giftcode-row__detail">
            <div v-if="row.items.length > 0" class="giftcode-rewards">
              <span
                v-for="(item, idx) in row.items"
                :key="getRewardKey(row, item, idx)"
                class="giftcode-reward"
              >
                <img
                  v-if="item.image && !failedRewardImageIds.has(getRewardKey(row, item, idx))"
                  :src="item.image"
                  :alt="item.name"
                  class="giftcode-reward__img"
                  @error="markRewardImageFailed(getRewardKey(row, item, idx))"
                >
                <span>{{ item.name }} ×{{ numFormatter.format(item.count) }}</span>
              </span>
            </div>
            <p v-if="!row.items.length || row.message" class="giftcode-row__msg is-ok">
              {{ row.message || '兑换成功！奖励已通过邮件发放，请查收。' }}
            </p>
          </div>
          <p v-else class="giftcode-row__msg is-err">
            {{ formatErrorLine(row) }}
          </p>
        </li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.giftcode-workspace {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.giftcode-form {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.giftcode-form__input {
  min-width: 220px;
  flex: 1 1 260px;
}

.giftcode-history {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.giftcode-history__label {
  color: var(--ui-muted);
  font-size: 12px;
}

.giftcode-history__chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border: 1px solid var(--ui-border);
  border-radius: 999px;
  background: var(--ui-surface-soft);
  color: var(--ui-ink);
  font-size: 12px;
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    background 0.15s ease;
}

.giftcode-history__chip:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--ui-primary) 45%, var(--ui-border));
  background: color-mix(in srgb, var(--ui-primary-soft) 50%, var(--ui-surface));
}

.giftcode-history__chip:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.giftcode-history__chip code {
  font-family: var(--ui-font-mono);
  font-size: 12px;
}

.giftcode-history__ratio {
  color: var(--ui-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.giftcode-targets {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-control);
  background: var(--ui-surface-soft);
}

.giftcode-targets__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
}

.giftcode-targets__summary {
  color: var(--ui-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.giftcode-targets__summary strong {
  color: var(--ui-ink);
  font-weight: var(--fw-600);
}

.giftcode-targets__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.giftcode-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--ui-primary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.giftcode-link:hover:not(:disabled) {
  text-decoration: underline;
}

.giftcode-link:disabled {
  color: var(--ui-subtle);
  cursor: not-allowed;
}

.giftcode-chips {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(175px, 1fr));
  gap: 8px;
}

.giftcode-chip {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 6px;
  padding: 7px 10px;
  border: 1px solid var(--ui-border);
  border-radius: 8px;
  background: var(--ui-surface);
  color: var(--ui-ink);
  font-size: 13px;
  cursor: pointer;
  user-select: none;
  transition:
    border-color 0.15s ease,
    background 0.15s ease;
}

.giftcode-chip.is-selected {
  border-color: color-mix(in srgb, var(--ui-primary) 50%, var(--ui-border));
  background: color-mix(in srgb, var(--ui-primary-soft) 55%, var(--ui-surface));
}

.giftcode-chip.is-offline {
  cursor: not-allowed;
  opacity: 0.6;
}

.giftcode-chip__checkbox {
  flex-shrink: 0;
  accent-color: var(--ui-primary);
  cursor: inherit;
}

.giftcode-chip__name {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.giftcode-chip__state {
  flex-shrink: 0;
  color: var(--ui-muted);
  font-size: 11px;
}

.giftcode-notice {
  color: var(--ui-muted);
  font-size: 12px;
  line-height: 20px;
}

.giftcode-results {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-control);
  background: var(--ui-surface-soft);
}

.giftcode-results__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
}

.giftcode-results__title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.giftcode-code {
  padding: 1px 7px;
  border: 1px solid var(--ui-border);
  border-radius: 6px;
  background: var(--ui-surface);
  color: var(--ui-ink);
  font-family: var(--ui-font-mono);
  font-size: 12px;
  font-weight: var(--fw-600);
}

.giftcode-results__counts,
.giftcode-results__time {
  color: var(--ui-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

/* 结果逐行用分隔线排列，不再在外框里再套一层卡片。 */
.giftcode-results__list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.giftcode-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 0;
}

.giftcode-row + .giftcode-row {
  border-top: 1px solid var(--ui-border);
}

.giftcode-row:last-child {
  padding-bottom: 0;
}

.giftcode-row__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.giftcode-row__account {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 6px;
  color: var(--ui-ink);
  font-size: 13px;
}

.giftcode-row__account strong {
  overflow: hidden;
  font-weight: var(--fw-600);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.giftcode-row__nick {
  color: var(--ui-muted);
  font-size: 12px;
}

.giftcode-badge {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: var(--fw-600);
  line-height: 18px;
  white-space: nowrap;
}

.giftcode-badge--ok {
  background: color-mix(in srgb, var(--ui-primary) 13%, transparent);
  color: var(--ui-primary);
}

.giftcode-badge--err {
  background: var(--ui-danger-soft);
  color: var(--ui-danger);
}

.giftcode-badge--warn {
  background: var(--ui-warning-soft);
  color: var(--ui-warning);
}

.giftcode-badge--muted {
  border: 1px solid var(--ui-border);
  background: var(--ui-surface-soft);
  color: var(--ui-muted);
}

.giftcode-row__detail {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.giftcode-rewards {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.giftcode-reward {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border: 1px solid var(--ui-border);
  border-radius: 6px;
  background: var(--ui-surface-soft);
  color: var(--ui-ink);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.giftcode-reward__img {
  width: 16px;
  height: 16px;
  object-fit: contain;
}

.giftcode-row__msg {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
}

.giftcode-row__msg.is-ok {
  color: var(--ui-primary);
}

.giftcode-row__msg.is-err {
  color: var(--ui-muted);
}
</style>
