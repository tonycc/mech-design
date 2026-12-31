<script setup lang="ts">
import type { ConfirmedKind } from '@mech-design/shared';
import { computed, reactive } from 'vue';
import { CLAIM_KIND } from '../lib/labels.ts';
import { citingWords, type PendingKinds } from '../lib/pending.ts';
import MarkedText from './MarkedText.vue';
import PendingBar from './PendingBar.vue';
import PickList from './PickList.vue';

type Claim = PendingKinds['claims'][number];
const props = defineProps<{ item: PendingKinds; hints: Record<number, ConfirmedKind> | undefined; busy: boolean; failure: string }>();
const emit = defineEmits<{ save: [kinds: { claimNo: number; kind: ConfirmedKind }[]] }>();
const chosen = reactive<Record<number, string[]>>(Object.fromEntries(props.item.claims.map(({ claimNo }) => [claimNo, props.hints?.[claimNo] ? [props.hints[claimNo]] : []])));
const optionsOf = (c: Claim) => {
  const cited = c.cited.length ? `权利要求 ${c.cited.map((x) => x.claimNo).join('、')} ` : '另一条权利要求';
  const note: Record<ConfirmedKind, string> = {
    dependent: `是${cited}的同一种产品，只是再加限定`, cross_reference: `是另一种产品，里面用到${cited.trim()}`, independent: '是单独的一条保护，没有用到别的权利要求', deleted: '原文只留编号，没有内容',
  };
  return (Object.keys(note) as ConfirmedKind[]).map((k) => ({ value: k, name: CLAIM_KIND[k], note: note[k], ...(props.hints?.[c.claimNo] === k ? { tag: '建议' } : {}) }));
};
const kinds = computed(() => props.item.claims.flatMap(({ claimNo }) => { const [kind] = chosen[claimNo]!; return kind ? [{ claimNo, kind: kind as ConfirmedKind }] : []; }));
/** 独立权利要求有增加，或以前没有拆成的，保存后重新拆解 */
const again = computed(() => kinds.value.some((k) => k.kind === 'independent') || (kinds.value.length > 0 && props.item.parseState === 'not_split'));
</script>

<template>
  <div v-for="c in item.claims" :key="c.claimNo" class="claim">
    <div class="sides">
      <div v-if="c.cited.length" class="side">
        <template v-for="x in c.cited" :key="x.claimNo"><b>权利要求 {{ x.claimNo }}</b><div class="original" :lang="item.textLanguage">{{ x.text }}</div></template>
      </div>
      <div class="side"><b>权利要求 {{ c.claimNo }}　待确认</b><div class="original" :lang="item.textLanguage"><MarkedText :text="c.text" :words="citingWords(c.text)" /></div></div>
    </div>
    <PickList v-model="chosen[c.claimNo]!" :options="optionsOf(c)" :label="`权利要求 ${c.claimNo} 的类型`" />
  </div>
  <PendingBar :failure="failure"><ElButton type="primary" :disabled="busy || !kinds.length" @click="emit('save', kinds)">保存</ElButton><span v-if="again" class="muted">保存后重新拆解</span></PendingBar>
</template>

<style scoped>
.claim + .claim { border-top: 8px solid var(--color-bg-page); }
.sides { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); }
.side { display: flex; min-width: 0; flex-direction: column; gap: 8px; padding: 14px 16px; }
.side + .side { border-left: 1px solid var(--color-border); }
b { color: var(--color-text-heading); font-weight: 600; }
.original { max-height: 320px; overflow-y: auto; }
@media (max-width: 820px) { .side + .side { border-top: 1px solid var(--color-border); border-left: 0; } }
</style>
