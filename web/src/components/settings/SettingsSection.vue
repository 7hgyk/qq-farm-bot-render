<script setup lang="ts">
withDefaults(defineProps<{
  title: string
  subtitle?: string
  icon: string
  tone?: 'green' | 'amber' | 'blue' | 'violet'
}>(), { tone: 'green' })

const toneClass: Record<string, string> = {
  green: 'bg-green-50 text-green-600 dark:bg-green-900/25 dark:text-green-400',
  amber: 'bg-amber-50 text-amber-600 dark:bg-amber-900/25 dark:text-amber-400',
  blue: 'bg-blue-50 text-blue-600 dark:bg-blue-900/25 dark:text-blue-400',
  violet: 'bg-violet-50 text-violet-600 dark:bg-violet-900/25 dark:text-violet-400',
}
</script>

<template>
  <section class="farm-card rounded-2xl p-4">
    <div class="mb-4 flex gap-3" :class="subtitle ? 'items-start' : 'items-center'">
      <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg" :class="toneClass[tone]">
        <span class="text-xl" :class="icon" />
      </div>
      <div class="min-w-0 flex-1">
        <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
          {{ title }}
        </h4>
        <p v-if="subtitle" class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
          {{ subtitle }}
        </p>
      </div>
      <slot name="extra" />
    </div>
    <slot />
  </section>
</template>
