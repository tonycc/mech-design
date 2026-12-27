<script setup lang="ts">
import { FirstAccount, SetupCode } from '@mech-design/shared/account';
import { MODEL_STEP_NAME, MODEL_STEPS, type ModelStep, REVIEW_OF } from '@mech-design/shared/model';
import { computed, reactive, ref } from 'vue';
import ModelDialog from '../components/ModelDialog.vue';
import ModelForm from '../components/ModelForm.vue';
import PageState from '../components/PageState.vue';
import SetupSheet, { type SetupPart } from '../components/SetupSheet.vue';
import StatusTag from '../components/StatusTag.vue';
import { type Api, fetchApi, saveApi } from '../lib/api.ts';
import { reviewsItself } from '../lib/models.ts';
import { user } from '../lib/session.ts';
import { createFirstAccount, setupStep } from '../lib/state.ts';

const NAMES = ['初始化码', '账号', '大模型', '各步骤的模型'];
const [CODE, ACCOUNT, MODEL, USE, END] = [0, 1, 2, 3, 4] as const;
const step = ref<number>(setupStep.value === 'account' ? CODE : MODEL);
const saved = ref<Api['models'] | null>(null);
const parts = computed(() => NAMES.map((name, i): SetupPart => ({
  name,
  state: i === step.value ? 'now' : i > step.value ? 'next' : (i === MODEL && !saved.value?.models.length) || (i === USE && !complete.value) ? 'skipped' : 'done',
})));
const complete = computed(() => MODEL_STEPS.every((s) => saved.value?.steps[s]));

const code = ref('');
const account = reactive({ username: '', displayName: '', password: '', again: '' });
const uses = reactive<Partial<Record<ModelStep, number>>>({});
const errors = ref<Record<string, string>>({});
const failure = ref('');
const busy = ref(false);
const adding = ref(false);

/** 一次只做一件，失败时写明原因 */
async function run(work: () => Promise<unknown>) {
  if (busy.value) return;
  busy.value = true;
  failure.value = '';
  try {
    await work();
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}

function open(at: number) {
  failure.value = '';
  errors.value = {};
  step.value = at;
  scrollTo(0, 0);
}
/** 没有选过的给出默认：复核的步骤用后加的那个，免得自己复核自己 */
function suggest({ models, steps }: Api['models']) {
  for (const s of MODEL_STEPS) {
    const id = uses[s] ?? steps[s] ?? (REVIEW_OF[s] ? models.at(-1) : models[0])?.id;
    if (id) uses[s] = id;
  }
}
async function loadModels() {
  saved.value = await fetchApi<Api['models']>('models');
  suggest(saved.value);
}
// 上次配到一半的接着配
if (step.value === MODEL) void run(async () => {
  await loadModels();
  if (saved.value!.models.length) open(complete.value ? END : USE);
});

const checkCode = () => run(async () => {
  const typed = SetupCode.safeParse(code.value);
  errors.value = typed.success ? {} : { code: typed.error.issues[0]!.message };
  if (!typed.success) return;
  await saveApi('POST', 'setup/code', { code: typed.data });
  open(ACCOUNT);
});
const createAccount = () => run(async () => {
  const { again, ...typed } = account;
  const checked = FirstAccount.safeParse({ code: code.value, ...typed });
  const found: Record<string, string> = {};
  for (const i of checked.error?.issues ?? []) found[String(i.path[0])] ??= i.message;
  if (!found.password && again !== account.password) found.again = '两次输入的密码不同';
  errors.value = found;
  if (!checked.success || found.again) return;
  await createFirstAccount(checked.data);
  await loadModels();
  open(MODEL);
});
const modelSaved = () => run(async () => {
  await loadModels();
  open(USE);
});
const added = () => run(async () => {
  adding.value = false;
  const before = saved.value?.models.length;
  await loadModels();
  const { models, steps } = saved.value!;
  // 新加的先用来复核原来自己复核自己的步骤，其余已选的不动
  if (models.length !== before) for (const s of MODEL_STEPS) if (!steps[s] && reviewsItself(models, uses, s)) uses[s] = models.at(-1)!.id;
});
const saveUses = () => run(async () => {
  for (const s of MODEL_STEPS) if (uses[s]) await saveApi('PUT', `model-steps/${s}`, { modelId: uses[s] });
  await loadModels();
  open(END);
});
const skip = () => open(step.value === MODEL && saved.value?.models.length ? USE : END);
const finish = () => run(async () => {
  await saveApi('PUT', 'setup/finish', {});
  setupStep.value = 'done';
});
</script>

<template>
  <div class="setup">
    <SetupSheet :parts="parts" @open="open" />
    <main>
      <div class="fill">
        <h2>{{ ['确认是你在安装', '建立平台负责人账号', '接入大模型', '给各步骤选模型', '可以开始使用了'][step] }}</h2>
        <ElAlert v-if="failure" type="error" :closable="false" :title="failure" role="alert" class="failure" />
        <ElForm v-if="step === CODE" label-position="top" @submit.prevent="checkCode">
          <ElFormItem label="安装完成时显示的初始化码" :error="errors.code"><ElInput v-model="code" class="code" size="large" autocomplete="off" autocapitalize="characters" spellcheck="false" autofocus /></ElFormItem>
          <div class="act"><ElButton type="primary" size="large" native-type="submit" :loading="busy">继续</ElButton></div>
        </ElForm>
        <ElForm v-else-if="step === ACCOUNT" label-position="top" @submit.prevent="createAccount">
          <div class="pair">
            <ElFormItem label="账号" :error="errors.username"><ElInput v-model="account.username" size="large" maxlength="32" name="username" autocomplete="username" autocapitalize="off" /></ElFormItem>
            <ElFormItem label="姓名（选填）" :error="errors.displayName"><ElInput v-model="account.displayName" size="large" maxlength="50" autocomplete="name" /></ElFormItem>
            <ElFormItem label="密码（至少 8 位）" :error="errors.password"><ElInput v-model="account.password" size="large" type="password" name="password" autocomplete="new-password" show-password /></ElFormItem>
            <ElFormItem label="再输一次" :error="errors.again"><ElInput v-model="account.again" size="large" type="password" autocomplete="new-password" show-password /></ElFormItem>
          </div>
          <div class="act"><ElButton type="primary" size="large" native-type="submit" :loading="busy">继续</ElButton></div>
        </ElForm>
        <template v-else-if="step === MODEL">
          <PageState v-if="!saved" :loading="busy" :error="failure" @retry="run(loadModels)" />
          <ModelForm v-else :key="saved.models[0]?.revision ?? 0" :model="saved.models[0] ?? null" one-step @saved="modelSaved"><template #cancel="{ saving }"><ElButton :disabled="saving" @click="skip">以后再配</ElButton></template></ModelForm>
        </template>
        <ElForm v-else-if="step === USE && saved" label-position="top" @submit.prevent="saveUses">
          <div class="pair">
            <ElFormItem v-for="s in MODEL_STEPS" :key="s">
              <template #label><span class="use">{{ MODEL_STEP_NAME[s] }}<StatusTag v-if="reviewsItself(saved.models, uses, s)" tone="warning">同模型复核</StatusTag></span></template>
              <ElSelect v-model="uses[s]" :aria-label="MODEL_STEP_NAME[s]"><ElOption v-for="m in saved.models" :key="m.id" :value="m.id" :label="m.name" /></ElSelect>
            </ElFormItem>
          </div>
          <button type="button" class="text-link" @click="adding = true">再加一个大模型</button>
          <div class="act"><ElButton type="primary" size="large" native-type="submit" :loading="busy">完成</ElButton><ElButton size="large" :disabled="busy" @click="skip">以后再配</ElButton></div>
        </ElForm>
        <template v-else-if="step === END">
          <dl>
            <dt>平台负责人</dt><dd>{{ user?.displayName }}</dd>
            <dt>大模型</dt><dd>{{ saved?.models.map((m) => m.name).join('、') || '以后配置' }}</dd>
            <dt>各步骤的模型</dt><dd>{{ complete ? '已设置' : '以后配置' }}</dd>
          </dl>
          <div class="act"><ElButton type="primary" size="large" :loading="busy" @click="finish">进入平台</ElButton></div>
        </template>
      </div>
    </main>
    <ModelDialog v-if="adding" :model="null" @close="added" />
  </div>
</template>

<style scoped>
.setup { min-height: 100vh; background: var(--color-bg-base); }
main { padding: 44px 20px 96px; }
.fill { max-width: 600px; margin: auto; }
h2 { margin: 0 0 28px; color: var(--color-text-heading); font-size: 30px; line-height: 1.25; }
.failure { margin-bottom: var(--spacing-section); white-space: pre-line; }
.code :deep(input) { height: 54px; font: 600 22px/1 var(--font-mono); letter-spacing: .04em; }
.pair { display: grid; gap: 0 16px; grid-template-columns: 1fr 1fr; }
.use { display: inline-flex; min-height: 22px; align-items: center; gap: 8px; }
.act { display: flex; margin-top: 28px; }
dl { display: grid; margin: 0; gap: 14px 28px; grid-template-columns: auto 1fr; font-size: var(--font-size-title); }
dt { color: var(--color-text-secondary); }
dd { margin: 0; color: var(--color-text-heading); font-weight: 600; }
@media (max-width: 700px) {
  main { padding-top: 28px; }
  h2 { margin-bottom: 20px; font-size: 24px; }
  .pair { grid-template-columns: 1fr; }
}
</style>
