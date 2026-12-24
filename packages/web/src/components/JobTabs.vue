<template>
  <div class="status-tabs">
    <RouterLink class="status-tab" :class="{ active: $route.path === '/jobs' }" replace to="/jobs">抓取与处理</RouterLink>
    <RouterLink class="status-tab" :class="{ active: $route.path === '/jobs/schedules' }" replace to="/jobs/schedules">定期任务</RouterLink>
  </div>
</template>
