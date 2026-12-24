import { createRouter, createWebHashHistory } from 'vue-router';
import CatalogView from './views/CatalogView.vue';
import FailureView from './views/FailureView.vue';
import FamilyView from './views/FamilyView.vue';
import JobsView from './views/JobsView.vue';
import JobView from './views/JobView.vue';
import KnowledgeView from './views/KnowledgeView.vue';
import MethodView from './views/MethodView.vue';
import ModelsView from './views/ModelsView.vue';
import PatentsView from './views/PatentsView.vue';
import PatentView from './views/PatentView.vue';
import SchedulesView from './views/SchedulesView.vue';
import SearchView from './views/SearchView.vue';
import SlotView from './views/SlotView.vue';
import SourcesView from './views/SourcesView.vue';
import StatusView from './views/StatusView.vue';
import StructureView from './views/StructureView.vue';
import TermsView from './views/TermsView.vue';
import TodoView from './views/TodoView.vue';
import UploadView from './views/UploadView.vue';

declare module 'vue-router' {
  interface RouteMeta {
    /** 顶栏标题；内容决定标题的页面另用 setTitle */
    title?: string;
    /** 侧栏里选中的一项 */
    nav: string;
    /** 下级页面：直接打开链接时返回到这里 */
    back?: string;
  }
}

export const router = createRouter({
  history: createWebHashHistory(),
  scrollBehavior: (to, from, saved) => saved ?? (to.path === from.path ? false : { top: 0 }),
  routes: [
    { path: '/', redirect: '/kb' },
    { path: '/kb', component: CatalogView, meta: { title: '目录', nav: 'kb' } },
    { path: '/slot/:domain/:slot', component: SlotView, meta: { nav: 'kb' } },
    { path: '/structure/:id/:country?', component: StructureView, meta: { nav: 'kb' } },
    { path: '/patents', component: PatentsView, meta: { title: '专利', nav: 'kb' } },
    { path: '/patents/expired', component: PatentsView, meta: { title: '专利', nav: 'kb' } },
    { path: '/patent/:id/:claim?', component: PatentView, meta: { nav: 'kb' } },
    { path: '/family/:id', component: FamilyView, meta: { nav: 'kb' } },
    { path: '/status', component: StatusView, meta: { title: '各国法律状态', nav: 'kb' } },
    { path: '/search', component: SearchView, meta: { title: '搜索', nav: 'kb' } },
    { path: '/failures', component: FailureView, meta: { title: '查故障', nav: 'kb' } },
    { path: '/knowledge/:kind?', component: KnowledgeView, meta: { title: '设计知识', nav: 'knowledge' } },
    { path: '/sources', component: SourcesView, meta: { title: '数据源', nav: 'sources' } },
    { path: '/upload/:tab?', component: UploadView, meta: { title: '上传与导入', nav: 'upload' } },
    { path: '/todo', component: TodoView, meta: { title: '待办', nav: 'todo' } },
    { path: '/jobs', component: JobsView, meta: { title: '任务', nav: 'jobs' } },
    { path: '/jobs/schedules', component: SchedulesView, meta: { title: '任务', nav: 'jobs' } },
    { path: '/jobs/:id(\\d+)', component: JobView, meta: { nav: 'jobs', back: '/jobs' } },
    { path: '/method/:kind?', component: MethodView, meta: { title: '处理方法', nav: 'method' } },
    { path: '/models', component: ModelsView, meta: { title: '大模型', nav: 'models' } },
    { path: '/terms', component: TermsView, meta: { title: '标准用语', nav: 'terms' } },
    { path: '/:rest(.*)*', redirect: '/kb' },
  ],
});
