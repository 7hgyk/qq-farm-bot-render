<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, ref } from 'vue'
import { formatCount, useRanchActions, useRanchLoader } from '@/components/ranch/ranch-shared'
import RanchGate from '@/components/ranch/RanchGate.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import { useRanchStore } from '@/stores/ranch'

const { state, loading } = storeToRefs(useRanchStore())
const { refresh } = useRanchLoader('illustrated')
const { disabled, request } = useRanchActions()

const shiny = computed<any | null>(() => state.value?.book?.shiny || null)
const animals = computed<any[]>(() => shiny.value?.animals || [])
const selectedId = ref<number | null>(null)
const selected = computed<any | null>(() => animals.value.find(entry => entry.id === selectedId.value) || null)
const shinyUnlocked = computed(() => animals.value.filter(entry => entry.hasShine).length)
const colorClass = (colorId: number) => {
  switch (colorId) {
    case 1: return 'bg-amber-400'
    case 2: return 'bg-purple-500'
    case 3: return 'bg-sky-500'
    case 4: return 'bg-gray-200'
    case 5: return 'bg-gray-800'
    default: return 'bg-gray-400'
  }
}
const rewardText = computed(() => {
  const rows = shiny.value?.rewards || []
  if (!rows.length)
    return '暂无'
  return rows.map((item: any) => `${item.name} ×${formatCount(item.count)}`).join('、')
})

function titleOf(entry: any) {
  return [entry.layer ? `${entry.layer}品` : '', entry.name].filter(Boolean).join(' ')
}

function collectedColors(entry: any) {
  return (entry.colors || []).filter((color: any) => color.collected)
}

function claim() {
  void request('claimIllustrated', { kind: 'shiny' })
}
</script>

<template>
  <div class="book-page">
    <RanchGate @retry="refresh">
      <template v-if="state?.book">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex min-w-0 items-center gap-3">
            <span class="inline-grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-amber-50 text-xl text-amber-600 dark:bg-amber-900/30 dark:text-amber-300">
              <span class="i-carbon-star" />
            </span>
            <div class="min-w-0">
              <div class="text-base text-gray-900 font-semibold dark:text-gray-100">
                闪耀图鉴
              </div>
              <div class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                已点亮 {{ shinyUnlocked }} / {{ animals.length }} 种 · 进度 {{ formatCount(shiny?.totalProgress ?? 0) }} / {{ shiny?.nextProgress ? formatCount(shiny.nextProgress) : '已满' }}
              </div>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <BaseButton v-if="shiny?.canClaim" variant="primary" size="sm" :disabled="disabled" @click="claim">
              领取奖励
            </BaseButton>
            <BaseButton variant="secondary" size="sm" :loading="loading" @click="refresh">
              刷新
            </BaseButton>
          </div>
        </div>

        <div v-if="!shiny" class="border border-gray-200 rounded-lg border-dashed px-6 py-10 text-center text-sm text-gray-500 dark:border-gray-700">
          服务端未下发闪耀图鉴数据，请刷新后重试。
        </div>

        <template v-else>
          <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div class="rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
              <div class="text-xs text-gray-500 dark:text-gray-400">闪耀进度</div>
              <div class="mt-1 text-2xl text-gray-900 font-bold dark:text-gray-100">{{ formatCount(shiny.totalProgress) }}</div>
              <div class="mt-1 text-xs text-gray-500 dark:text-gray-400">下一档 {{ shiny.nextProgress ? formatCount(shiny.nextProgress) : '已满' }}</div>
            </div>
            <div class="rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
              <div class="text-xs text-gray-500 dark:text-gray-400">已点亮动物</div>
              <div class="mt-1 text-2xl text-gray-900 font-bold dark:text-gray-100">{{ shinyUnlocked }}</div>
            </div>
            <div class="rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800 sm:col-span-2">
              <div class="text-xs text-gray-500 dark:text-gray-400">图鉴加成</div>
              <div class="mt-1 flex flex-wrap gap-1.5">
                <span v-for="buff in shiny.buffs" :key="buff.attrId" class="rounded bg-amber-50 px-1.5 py-0.5 text-xs text-amber-700 dark:bg-amber-950/30 dark:text-amber-300">
                  {{ buff.name }} +{{ buff.percent }}%
                </span>
                <span v-if="!shiny.buffs?.length" class="text-sm text-gray-500">暂无加成</span>
              </div>
              <div class="mt-2 text-xs text-gray-500 dark:text-gray-400">奖励：{{ rewardText }}</div>
            </div>
          </div>

          <section class="space-y-3">
            <div class="text-sm text-gray-900 font-semibold dark:text-gray-100">
              闪耀动物
            </div>
            <EmptyState
              v-if="!animals.length"
              bare
              title="暂无闪耀图鉴条目"
              description="培育闪光幼崽并放养成熟后会记录到闪耀图鉴"
              icon="i-carbon-star"
            />
            <div v-else class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <article
                v-for="entry in animals"
                :key="entry.id"
                class="rounded-lg border bg-white p-3 shadow-sm dark:bg-gray-800"
                :class="selected?.id === entry.id ? 'border-amber-300 dark:border-amber-700' : 'border-gray-200 dark:border-gray-700'"
              >
                <button type="button" class="flex w-full items-center gap-3 text-left" @click="selectedId = selectedId === entry.id ? null : entry.id">
                  <img v-if="entry.image" :src="entry.image" :alt="entry.name" class="h-12 w-12 shrink-0 object-contain">
                  <div v-else class="grid h-12 w-12 shrink-0 place-items-center rounded bg-gray-100 text-gray-400 dark:bg-gray-700">
                    <span class="i-carbon-star" />
                  </div>
                  <div class="min-w-0 flex-1">
                    <div class="truncate text-sm text-gray-900 font-semibold dark:text-gray-100">
                      {{ titleOf(entry) }}
                    </div>
                    <div class="mt-0.5 flex flex-wrap gap-1 text-xs text-gray-500 dark:text-gray-400">
                      <span v-for="color in collectedColors(entry)" :key="color.colorId" class="inline-flex items-center gap-1">
                        <span class="h-2 w-2 rounded-full" :class="colorClass(color.colorId)" />
                        {{ color.colorName }}·{{ color.tierName || '未定' }} ×{{ color.count }}
                      </span>
                      <span v-if="!entry.hasShine">未收集</span>
                    </div>
                  </div>
                </button>
                <p v-if="selected?.id === entry.id" class="mt-2 border-t border-gray-100 pt-2 text-xs text-gray-500 leading-5 dark:border-gray-700 dark:text-gray-400">
                  {{ entry.description || '闪耀变异动物' }}
                </p>
              </article>
            </div>
          </section>
        </template>
      </template>
    </RanchGate>
  </div>
</template>

<style scoped>
.book-page {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 16px;
  padding-bottom: 24px;
}
</style>
