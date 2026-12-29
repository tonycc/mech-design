import type { Permission } from '@mech-design/shared/account';
import { createRouter, createWebHashHistory } from 'vue-router';
import AccountsView from './views/AccountsView.vue';
import CatalogView from './views/CatalogView.vue';
import CoverageView from './views/CoverageView.vue';
import DomainsView from './views/DomainsView.vue';
import FailureView from './views/FailureView.vue';
import FamilyView from './views/FamilyView.vue';
import FetchView from './views/FetchView.vue';
import HistoryView from './views/HistoryView.vue';
import JobView from './views/JobView.vue';
import KnowledgeView from './views/KnowledgeView.vue';
import McpView from './views/McpView.vue';
import MethodView from './views/MethodView.vue';
import ModelsView from './views/ModelsView.vue';
import PatentsView from './views/PatentsView.vue';
import PatentView from './views/PatentView.vue';
import PublishView from './views/PublishView.vue';
import RecordHistoryView from './views/RecordHistoryView.vue';
import RegisterView from './views/RegisterView.vue';
import ReviewView from './views/ReviewView.vue';
import ReportsView from './views/ReportsView.vue';
import SearchView from './views/SearchView.vue';
import SlotView from './views/SlotView.vue';
import StatusView from './views/StatusView.vue';
import StructureView from './views/StructureView.vue';
import TermsView from './views/TermsView.vue';
import TodoView from './views/TodoView.vue';
import TransferView from './views/TransferView.vue';
import UploadView from './views/UploadView.vue';

declare module 'vue-router' {
  interface RouteMeta {
    /** 顶栏标题；内容决定标题的页面另用 setTitle */
    title?: string;
    /** 侧栏里选中的一项 */
    nav: string;
    /** 下级页面：直接打开链接时返回到这里 */
    back?: string;
    /** 需要的权限；不写的都能打开 */
    allow?: Permission;
  }
}

export const router = createRouter({
  history: createWebHashHistory(),
  // 写明第几条权利要求的，由专利页滚到那一条
  scrollBehavior: (to, from, saved) => saved ?? (to.path === from.path || Number(to.params.claim) ? false : { top: 0 }),
  routes: [
    // 首页因角色而不同，登录后由 App.vue 转过去
    { path: '/', component: { render: () => null }, meta: { nav: '' } },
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
    { path: '/fetch/:tab(schedules|sources)?', component: FetchView, meta: { title: '专利抓取', nav: 'fetch', allow: 'manage' } },
    { path: '/upload', component: UploadView, meta: { title: '文件上传', nav: 'upload', allow: 'manage' } },
    { path: '/todo', component: TodoView, meta: { title: '待办', nav: 'todo', allow: 'manage' } },
    // 归哪一页，读到任务才知道，由页面写进 pageHome
    { path: '/jobs/:id(\\d+)', component: JobView, meta: { nav: '', back: '/fetch', allow: 'manage' } },
    { path: '/method/:kind?', component: MethodView, meta: { title: '处理方法', nav: 'method', allow: 'manage' } },
    { path: '/models', component: ModelsView, meta: { title: '大模型', nav: 'models', allow: 'manage' } },
    { path: '/mcp/:tab(tools)?', component: McpView, meta: { title: 'MCP 接入', nav: 'mcp' } },
    { path: '/mcp/:tab(calls)', component: McpView, meta: { title: 'MCP 接入', nav: 'mcp', allow: 'manage' } },
    { path: '/review/:tab(handled|jobs)?', component: ReviewView, meta: { title: '待处理', nav: 'review', allow: 'manage' } },
    { path: '/terms', component: TermsView, meta: { title: '标准用语', nav: 'terms', allow: 'manage' } },
    { path: '/domains', component: DomainsView, meta: { title: '品类与部位', nav: 'domains', allow: 'manage' } },
    { path: '/coverage', component: CoverageView, meta: { title: '采集记录', nav: 'coverage', allow: 'manage' } },
    { path: '/register/:tab(unknown|pending|active)?', component: RegisterView, meta: { title: '官方查册', nav: 'register', allow: 'manage' } },
    { path: '/reports', component: ReportsView, meta: { title: '处理报错', nav: 'reports', allow: 'manage' } },
    { path: '/publish', component: PublishView, meta: { title: '发布更新', nav: 'publish', allow: 'manage' } },
    { path: '/history', component: HistoryView, meta: { title: '修改历史', nav: 'history', allow: 'manage' } },
    { path: '/history/:kind/:id', component: RecordHistoryView, meta: { nav: 'history', back: '/history', allow: 'manage' } },
    { path: '/transfer', component: TransferView, meta: { title: '记录文件', nav: 'transfer', allow: 'manage' } },
    { path: '/accounts', component: AccountsView, meta: { title: '账号', nav: 'accounts', allow: 'manage' } },
    // 以前的地址
    { path: '/jobs', redirect: '/fetch' },
    { path: '/jobs/schedules', redirect: '/fetch/schedules' },
    { path: '/sources', redirect: '/fetch/sources' },
    { path: '/upload/file', redirect: '/upload' },
    { path: '/upload/list', redirect: '/fetch' },
    { path: '/upload/manual', redirect: '/knowledge' },
    { path: '/:rest(.*)*', redirect: '/' },
  ],
});
