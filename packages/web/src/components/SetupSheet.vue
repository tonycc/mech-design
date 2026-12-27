<script setup lang="ts">
/** 首次配置的步骤导航。上方的传动轴每完成一步装上一个零件，没有配的仍是虚线 */
export interface SetupPart { name: string; state: 'done' | 'skipped' | 'now' | 'next' }
defineProps<{ parts: SetupPart[] }>();
defineEmits<{ open: [index: number] }>();

interface Shape { d: string; hatch?: 'a' | 'b' }
/** 轴线上下对称，m 为 1 是上半，-1 是下半 */
const both = (half: (y: (v: number) => number) => Shape[]) => [1, -1].flatMap((m) => half((v) => 110 - m * v));
const DRAWN: Shape[][] = [
  both((y) => [
    { d: `M70 ${y(18)}V${y(40)}H146V${y(84)}H168V${y(18)}Z`, hatch: 'a' },
    { d: `M172 ${y(18)}V${y(84)}H194V${y(40)}H226V${y(18)}Z`, hatch: 'b' },
    { d: `M136 ${y(56)}V${y(70)}H204V${y(56)}Z` },
  ]),
  both((y) => [372, 468].flatMap((x) => [
    { d: `M${x} ${y(24)}V${y(82)}H${x + 56}V${y(24)}Z` },
    { d: `M${x + 13} ${y(53)}a15 15 0 1 0 30 0a15 15 0 1 0 -30 0` },
    { d: `M${x} ${y(42)}H${x + 18}M${x + 38} ${y(42)}H${x + 56}M${x} ${y(64)}H${x + 18}M${x + 38} ${y(64)}H${x + 56}` },
  ])),
  both((y) => [
    { d: `M670 ${y(30)}V${y(50)}H710V${y(70)}H680V${y(88)}H780V${y(70)}H750V${y(50)}H790V${y(30)}Z`, hatch: 'a' },
    { d: `M680 ${y(88)}V${y(102)}H780V${y(88)}` },
  ]),
  both((y) => [
    { d: `M950 ${y(18)}V${y(44)}H962V${y(92)}H976L982 ${y(66)}H996L1002 ${y(92)}H1014L1020 ${y(66)}H1034L1040 ${y(92)}H1054V${y(44)}H1066V${y(18)}Z`, hatch: 'b' },
  ]),
];
const SHAFT = 'M42 98l6-6H350V86H640V80H820V86H930V92H1072l6 6V122l-6 6H930V134H820V140H640V134H350V128H48l-6-6Z';
const STATE = { done: '完成', skipped: '以后再配', now: '', next: '' } as const;
</script>

<template>
  <header class="sheet">
    <div class="inner">
      <div class="brand">机械设计管理平台</div>
      <svg viewBox="0 0 1120 220" aria-hidden="true">
        <defs>
          <pattern v-for="(turn, id) in { a: 45, b: -45 }" :id="`hatch-${id}`" :key="id" width="9" height="9" patternUnits="userSpaceOnUse" :patternTransform="`rotate(${turn})`"><path d="M0 0V9" stroke-width="1.1" opacity=".75" /></pattern>
        </defs>
        <g v-for="(p, i) in parts" :key="p.name" class="part" :class="p.state">
          <template v-for="s in DRAWN[i]" :key="s.d"><path v-if="s.hatch" class="hatch" :d="s.d" :fill="`url(#hatch-${s.hatch})`" stroke="none" /><path :d="s.d" /></template>
        </g>
        <path class="shaft" :d="SHAFT" />
        <path d="M48 92V128M350 86V134M640 80V140M820 80V140M930 86V134M1072 92V128" />
        <path d="M10 110H1110" stroke-width="1.2" stroke-dasharray="26 6 4 6" />
      </svg>
      <ol>
        <li v-for="(p, i) in parts" :key="p.name" :class="{ on: p.state === 'now' }" :aria-current="p.state === 'now' ? 'step' : undefined">
          <component :is="i > 1 && (p.state === 'done' || p.state === 'skipped') ? 'button' : 'div'" class="step" @click="i > 1 && (p.state === 'done' || p.state === 'skipped') && $emit('open', i)">
            <b class="tabular">{{ i + 1 }}</b><span>{{ p.name }}</span><i v-if="STATE[p.state]">{{ STATE[p.state] }}</i>
          </component>
        </li>
      </ol>
    </div>
  </header>
</template>

<style scoped>
.sheet { color: var(--color-bg-base); background: var(--color-primary-dark); }
.inner { max-width: 1160px; margin: auto; padding: 0 20px; }
.brand { padding: 20px 0 0; font-size: 16px; font-weight: 700; }
svg { display: block; width: 100%; fill: none; stroke: var(--color-bg-base); stroke-linecap: round; stroke-linejoin: round; stroke-width: 2; }
.shaft { fill: var(--color-primary-dark); }
.part { opacity: .5; stroke-dasharray: 6 5; stroke-width: 1.3; }
.part .hatch { display: none; }
.part.now, .part.done { opacity: 1; }
.part.done { animation: fit .7s cubic-bezier(.2, .8, .2, 1); stroke-dasharray: none; stroke-width: 2; }
.part.done .hatch { display: inline; }
@keyframes fit { from { opacity: 0; transform: translateX(70px); } }
@media (prefers-reduced-motion: reduce) { .part.done { animation: none; } }
ol { display: grid; margin: 0; padding: 0; border: 1.5px solid var(--color-bg-base); border-bottom: 0; grid-template-columns: repeat(4, 1fr); list-style: none; }
li + li { border-left: 1px solid color-mix(in srgb, var(--color-bg-base) 45%, transparent); }
.step { display: flex; width: 100%; min-height: 52px; align-items: center; gap: 12px; padding: 8px 16px; border: 0; color: inherit; background: none; font: inherit; text-align: left; }
button.step { cursor: pointer; }
button.step:hover { background: color-mix(in srgb, var(--color-bg-base) 12%, transparent); }
button.step:focus-visible { outline: 2px solid var(--color-bg-base); outline-offset: -4px; }
i { margin-left: auto; font-size: var(--font-size-caption); font-style: normal; }
.on { color: var(--color-primary-dark); background: var(--color-bg-base); font-weight: 600; }
@media (max-width: 700px) {
  svg { display: none; }
  .brand { padding: 14px 0; }
  .step { flex-direction: column; align-items: flex-start; gap: 2px; padding: 8px; font-size: var(--font-size-caption); }
  i { margin: 0; }
}
</style>
