<script setup lang="ts">
import { watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import PageState from '../components/PageState.vue';
import { type Api, useApi } from '../lib/api.ts';

const route = useRoute();
const router = useRouter();
const { data, error, loading, reload } = useApi<Api['family']>(() => (route.params.id ? { path: `families/${encodeURIComponent(String(route.params.id))}` } : null));
watch(data, (d) => { if (d) void router.replace(`/patent/${encodeURIComponent(d.docId)}`); });
</script>

<template><PageState :loading="loading || !error" :error="error" @retry="reload" /></template>
