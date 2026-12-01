<script setup lang="ts">
import { NButton } from 'naive-ui/es/button'
import { onMounted, ref } from 'vue'
import api, { getApiErrorMessage } from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'

const loading = ref(false)
const saving = ref(false)
const testing = ref(false)
const message = ref('')
const error = ref('')
const testTo = ref('')

const form = ref({
  host: 'smtp.qq.com',
  port: 465,
  secure: true,
  user: '',
  fromName: 'QQ农场 Bot',
  pass: '',
  hasPass: false,
})

const PRESETS = [
  { label: 'QQ 邮箱', host: 'smtp.qq.com', port: 465, secure: true },
  { label: '163 邮箱', host: 'smtp.163.com', port: 465, secure: true },
  { label: '126 邮箱', host: 'smtp.126.com', port: 465, secure: true },
  { label: '腾讯企业邮', host: 'smtp.exmail.qq.com', port: 465, secure: true },
  { label: 'Gmail', host: 'smtp.gmail.com', port: 465, secure: true },
]

function applyPreset(preset: typeof PRESETS[number]) {
  form.value.host = preset.host
  form.value.port = preset.port
  form.value.secure = preset.secure
}

function isPresetActive(preset: typeof PRESETS[number]): boolean {
  return form.value.host === preset.host
    && Number(form.value.port) === preset.port
    && form.value.secure === preset.secure
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const { data } = await api.get('/api/admin/smtp')
    if (data?.ok) {
      form.value = { ...form.value, ...data.data, pass: '' }
      testTo.value = form.value.user || ''
    }
    else {
      error.value = getApiErrorMessage(data, '读取 SMTP 配置失败')
    }
  }
  catch (e: any) {
    error.value = getApiErrorMessage(e, '读取 SMTP 配置失败')
  }
  finally {
    loading.value = false
  }
}

async function save() {
  saving.value = true
  message.value = ''
  error.value = ''
  try {
    const payload: any = {
      host: form.value.host.trim(),
      port: Number(form.value.port) || 465,
      secure: form.value.secure,
      user: form.value.user.trim(),
      fromName: form.value.fromName.trim(),
    }
    if (form.value.pass.trim())
      payload.pass = form.value.pass.trim()
    const { data } = await api.post('/api/admin/smtp', payload)
    if (data?.ok) {
      form.value = { ...form.value, ...data.data, pass: '' }
      message.value = data.message || 'SMTP 配置已保存'
    }
    else {
      error.value = getApiErrorMessage(data, '保存失败')
    }
  }
  catch (e: any) {
    error.value = getApiErrorMessage(e, '保存失败')
  }
  finally {
    saving.value = false
  }
}

async function sendTest() {
  if (!testTo.value.trim()) {
    error.value = '请填写测试收件邮箱'
    return
  }
  testing.value = true
  message.value = ''
  error.value = ''
  try {
    const { data } = await api.post('/api/admin/smtp/test', { to: testTo.value.trim() })
    if (data?.ok)
      message.value = data.message || '测试邮件已发送'
    else
      error.value = getApiErrorMessage(data, '发送失败')
  }
  catch (e: any) {
    error.value = getApiErrorMessage(e, '发送失败')
  }
  finally {
    testing.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="smtp-panel">
    <div class="smtp-presets">
      <div class="base-field__label">
        常用邮箱预设
      </div>
      <div class="smtp-presets__options">
        <NButton
          v-for="preset in PRESETS"
          :key="preset.host"
          size="small"
          :type="isPresetActive(preset) ? 'primary' : 'default'"
          :secondary="!isPresetActive(preset)"
          @click="applyPreset(preset)"
        >
          {{ preset.label }}
        </NButton>
      </div>
    </div>

    <div v-if="loading" class="py-6 text-center text-sm text-gray-500">
      <span class="i-svg-spinners-90-ring-with-bg inline-block text-2xl" />
    </div>
    <div v-else class="smtp-fields">
      <BaseInput v-model="form.host" label="SMTP 服务器" type="text" placeholder="smtp.qq.com" />
      <BaseInput v-model.number="form.port" label="端口" type="number" placeholder="465" />
      <BaseInput v-model="form.user" label="发件邮箱" type="text" placeholder="your@qq.com" />
      <BaseInput
        v-model="form.pass"
        :label="form.hasPass ? '授权码（留空则不修改）' : '授权码 / 密码'"
        type="password"
        placeholder="邮箱客户端授权码，不是登录密码"
      />
      <BaseInput v-model="form.fromName" label="发件人名称" type="text" placeholder="QQ农场 Bot" />
      <div class="smtp-ssl-wrap">
        <div class="smtp-ssl-toggle">
          <BaseSwitch v-model="form.secure" label="SSL 加密（465 端口开启）" />
        </div>
      </div>
    </div>

    <p class="smtp-help">
      QQ / 163 邮箱需要在网页端开启 SMTP 服务并生成“授权码”；587 端口请关闭 SSL。
    </p>

    <div v-if="message" class="rounded-md bg-green-50 px-3 py-2 text-xs text-green-700 dark:bg-green-900/20 dark:text-green-300">
      {{ message }}
    </div>
    <div v-if="error" class="rounded-md bg-red-50 px-3 py-2 text-xs text-red-600 dark:bg-red-900/20 dark:text-red-300">
      {{ error }}
    </div>

    <div class="smtp-actions">
      <div class="smtp-test">
        <div class="smtp-test__input">
          <BaseInput v-model="testTo" placeholder="测试收件邮箱" type="text" />
        </div>
        <BaseButton variant="secondary" size="sm" :loading="testing" @click="sendTest">
          发送测试邮件
        </BaseButton>
      </div>
      <BaseButton variant="primary" size="sm" :loading="saving" @click="save">
        保存 SMTP
      </BaseButton>
    </div>
  </div>
</template>

<style scoped>
.smtp-panel {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 14px;
}

.smtp-presets {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 16px;
  padding: 12px 14px;
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-control);
  background: var(--ui-surface-soft);
}

.smtp-presets__options {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.smtp-fields {
  display: grid;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
}

.smtp-ssl-wrap {
  display: flex;
  align-items: flex-end;
}

.smtp-ssl-toggle {
  display: flex;
  width: 100%;
  min-height: 42px;
  align-items: center;
  padding: 10px 12px;
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-control);
  background: color-mix(in srgb, var(--ui-surface-strong) 58%, transparent);
}

.smtp-help {
  margin: -2px 0 0;
  color: var(--ui-muted);
  font-size: 12px;
  line-height: 1.6;
}

.smtp-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 12px;
  border-top: 1px solid var(--ui-border);
}

.smtp-test {
  display: flex;
  min-width: 0;
  flex: 1 1 260px;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.smtp-test__input {
  min-width: 180px;
  flex: 1 1 200px;
  max-width: 280px;
}

@media (min-width: 640px) {
  .smtp-fields {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
