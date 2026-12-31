<script setup lang="ts">
/** 一行一个选项；可以多选时 multiple */
const props = defineProps<{ options: { value: string; name: string; note?: string; tag?: string }[]; label: string; multiple?: boolean }>();
const chosen = defineModel<string[]>({ required: true });
const pick = (value: string) => { chosen.value = !props.multiple ? [value] : chosen.value.includes(value) ? chosen.value.filter((v) => v !== value) : [...chosen.value, value]; };
const name = `pick-${Math.random().toString(36).slice(2)}`;
</script>

<template>
  <div class="picks" :role="multiple ? 'group' : 'radiogroup'" :aria-label="label">
    <label v-for="o in options" :key="o.value">
      <input :type="multiple ? 'checkbox' : 'radio'" :name="name" :checked="chosen.includes(o.value)" @change="pick(o.value)" />
      <b>{{ o.name }}</b><span v-if="o.note">{{ o.note }}</span><span v-if="o.tag" class="term-tag">{{ o.tag }}</span>
    </label>
  </div>
</template>

<style scoped>
.picks { border-top: 1px solid var(--color-border); }
label { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; padding: 11px 16px; cursor: pointer; }
label + label { border-top: 1px solid var(--color-border); }
label:hover { background: var(--color-bg-subtle); }
label:has(:checked) { background: var(--color-primary-light); }
input { margin: 0; accent-color: var(--color-primary); }
b { color: var(--color-text-heading); font-weight: 600; }
.term-tag { margin: 0; }
</style>
