<script setup lang="ts">
import type { ComparedRecord, ImportChoice } from '@mech-design/shared/record-history';
import { RECORD_NAME } from '../lib/labels.ts';
import { usePages } from '../lib/pages.ts';
import DifferenceTable from './DifferenceTable.vue';
import ListPages from './ListPages.vue';

/** 新增的只列名称。choices 有值时是冲突，每条都要选 */
const props = defineProps<{ title: string; records: ComparedRecord[]; plain?: boolean; choices?: Record<string, ImportChoice>; disabled?: boolean }>();
defineEmits<{ choose: [key: string, choice: ImportChoice] }>();
/** 一次导入可能有几千条 */
const paged = usePages(() => props.records, { local: true });
const OPTIONS: [ImportChoice, string][] = [['library', '保留知识库的'], ['file', '换成文件的']];
</script>

<template>
  <section class="content-panel content-panel--flush">
    <div class="panel-header"><h2 class="panel-title">{{ title }}</h2><span class="muted tabular">{{ records.length }} 条</span><slot /></div>
    <div v-for="r in paged.rows" :key="r.key" class="record">
      <div class="head">
        <span>{{ r.title }}</span><span class="muted">{{ RECORD_NAME[r.kind] }} <span class="mono">{{ r.recordId }}</span></span>
        <span v-if="choices" class="chips choice" role="group" :aria-label="`${r.recordId} 以哪个为准`"><button v-for="[value, name] in OPTIONS" :key="value" type="button" class="chip" :disabled="disabled" :aria-pressed="choices[r.key] === value" @click="$emit('choose', r.key, value)">{{ name }}</button></span>
      </div>
      <DifferenceTable v-if="!plain" :rows="r.differences" :heads="['知识库现在', '文件里']" />
    </div>
    <ListPages :pages="paged" />
  </section>
</template>

<style scoped>
.record + .record { border-top: 1px solid var(--color-border); }
.head { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; padding: 13px 16px; }
.choice { margin-left: auto; }
</style>
