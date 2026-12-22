# `mech-design` — 精密机械设计智能体平台整体技术方案（v3.3 定稿版）

- **项目目录**：`/Users/max/projects/mech-design`
- **架构范式**：100% 纯 TypeScript 全栈内核（`packages/*`）+ 多构型可插拔领域包（`domains/*`）+ 「受控编译型 LLM Wiki + 标准 PostgreSQL 结构化/全文索引」知识底座 + 云地双域隔离与模型自进化飞轮
- **技术栈基线**：`TypeScript 5 (pnpm Monorepo)` · `Vue 3 + Naive UI + ECharts` · `Pi (pi-agent-core) + MCP SDK` · `Fastify/Hono + Drizzle ORM` · `PostgreSQL 16` · 内网 `Qwen4-35B (vLLM/SGLang)`
- **核心形态**：内网工程防侵权与方案 Wiki 门户（Phase 1 先行）→ 四模合一 Agent 协同（正向设计 / 方案会审 / 故障排故 / 竞品情报）→ 内网交互式 Web 设计工作台（V2 同源扩展）
- **版本与日期**：v3.3（正式定稿） · 2026-12-22

---

## 一、产品定位、知识库目标与核心准则

### 1.1 平台整体定位
`mech-design` 是面向精密机械与机电结构研发的工程智能体平台。平台将**行业公开专利/论文机理**、**本厂量产工艺红线**、**竞品拆机基准**与**外部自研设计模拟软件**深度耦合，既为工程师提供即时可用的防侵权排查与结构方案百科，又能自主输出经物理模拟验证与内部红军对抗审查的可执行设计方案。

首期以 `domains/fishing-reel-gear/`（精密渔轮齿轮传动系统，不限制单一子产品，完整覆盖偏置面齿轮系、平行轴斜/直齿系及排线传动机构）打穿全链路，随后按标准领域包规范横向复制至泄力系统、压铸壳体与密封、微型减速箱等机械品类。

### 1.2 第一步核心抓手：知识库建设的“三位一体”目标
知识库作为零外部排期依赖、零涉密出网风险的首期先行工程，直接围绕以下三大业务目标构建：
1. **帮助工程师快速判断设计是否侵权**：基于最终授权公告版专利（`B1/B2/B`）提炼全球同族分国别有效状态红绿灯（`CN / US / JP / EP`）、带“法律上位词→具体机械零件”展开的独立权利要求自检表（`[F1..Fn]`）、部位 3 步分诊排雷树及最低成本规避靶点，让机械工程师在 1 分钟内按“全面覆盖原则”完成零漏检侵权初筛。
2. **直接给工程师提供多流派设计解决方案**：按“功能部位”与“工程物理痛点”将碎片文献编纂为受控双链工程 Wiki（涵盖基础设计基线、形态学选型矩阵与 DFMEA），横向对比竞品有效专利方案（🔴 需规避）、已过期失效公有方案（🟢 零风险直用）、学术修形规律与旗舰真机爆炸图拓扑，配套 Vue 3 内网门户即开即查。
3. **作为后续内网 `Qwen4-35B` Agent 的高纯度确定性知识底座**：在离线入库阶段由云端顶级大模型提前完成图文标号对齐、权利要求上下位展开与跨文献脉络综合，同步编译进纯净版 `PostgreSQL` 结构化/全文索引，无需黑盒向量数据库即可实现 100% 确定性导航与全量要件核对。

### 1.3 “四模合一”Agent 产品功能矩阵
底层数据围绕 **「设计需求约束 ↔ 结构拓扑与专利边界 ↔ 几何/工艺参数 ↔ 物理失效与 NVH 表征」** 建立双向索引，同一底座支撑研发全周期四大场景：

| 工作模式 | 典型输入 | 核心处理链路 | 标准交付物 |
| --- | --- | --- | --- |
| **1. 新产品正向设计 (`design`)** | 设计需求包（三级载荷谱、空间包络、速比、成本档次、目标销售市场） | Wiki 目录树与综述导航 + PG 分槽位精确检索 → 历史模拟种子匹配 → 模拟软件防腐适配求解 → 红线/FTO 硬校验 → 独立红军对抗修正 | 2–3 套差异化闭合方案（L1 稳健 / L2 均衡 / L3 突破）、完整参数表、图文溯源、DOE/CAE 验证清单 |
| **2. 现有方案红军会审 (`review`)** | 工程师现有图纸参数 / 结构方案草案 | 目标市场同部位有效专利全量要件核对 + 模拟指标复核 + TS 红线/公差链硬校验 + 独立红军失效挑刺 + 竞品差距对标 | 疑似侵权要件逐条比对单、阻塞项（Blocker）清单、过定位/侧隙风险预警、工艺分级判定与改参建议 |
| **3. 试产/客诉故障排故 (`diagnose`)** | 实测异响/齿感/卡滞/早期磨损现象描述与实测数据 | 故障表征与 DFMEA 逆向检索 → 物理误差源与公差链耦合分解 → 模拟误差敏感度对照 | 根因排查树（按概率排序）、厂内现有检测设备复测步骤、垫片调隙/修形/工装整改措施 |
| **4. 竞品与专利情报 (`intel`)** | 竞品型号 / 结构部位 / 技术痛点 / 专利号 | 工程 Wiki 部位专页 & 竞品谱系页双链导航 + 标杆拆机库 + PG 结构化/全文检索 | 竞品架构演进对比表、核心专利剖面图解、各国法律状态红绿灯与规避设计（Design-around）路径 |

### 1.4 “Agent 主导、最小打断”交互纪律
在 Agent 协同模式下，系统默认自主跑完“检索 → 计算/模拟 → 红军自审 → 打回修正 → 输出方案”全链路，禁止碎步追问。**仅在以下 3 类必要场景允许暂停向工程师提问**：
1. **物理无解或核心包络缺失**：给定的空间包络、目标速比与强度要求在几何/力学上无法同时闭合，需工程师拍板放宽哪个边界；
2. **重大战略路线分叉**：如“L1 现有产线零改造方案”与“L3 需新开冷锻修形外协或做外销专利规避的高性能方案”在成本与周期上差异巨大，需确认立项倾向；
3. **触及未填实的厂内红线临界区**：仅针对当前方案卡住的那 1 个未知产线阈值向工程师核实，确认后自动回写沉淀至红线库。

### 1.5 终端演进路线
- **Phase 1（知识库先行期）**：上线 **Vue 3 内网工程 Wiki 与分诊防雷门户**，全体机械工程师浏览器直接查部位专利雷区、走 3 步分诊问答做侵权初筛、按形态学矩阵选设计方案。
- **V1（Agent 内核验证期）**：基于开源 **`Pi` (`pi-agent-core`)** 编排运行时与**内网中心化 MCP 服务 + 极薄跨平台 `AGENTS.md` / `skills/`**，支持 `Pi` CLI、Claude Code、Antigravity、Cursor 等 Harness 直连（模型端点指向内网 `Qwen4-35B`），快速打磨四模推理链路。
- **V2（全员智能工作台推广期）**：在 Phase 1 的 **同一个 Vue 3 前端工程**上同源扩展出**交互式设计工作台**（左侧需求与红线面板 + 中间多方案参数对比与模拟曲线画布 + 右侧双链 Wiki/专利剖面图溯源抽屉），前后端零重复建设。

### 1.6 数据保密铁律
- **可上云公开范围**：公开竞品专利、公开发表学术论文、官网公开产品目录/爆炸图、不含厂内真实参数的通用机械机理与合成虚拟教学工况。
- **严禁出内网绝密范围**：本厂《制造工艺红线卡》真实量产阈值（Cpk ≥ 1.33 底牌）、在研与历史项目具体几何/公差数值、内部竞品拆机实测抄数台账、本厂自研齿轮设计模拟软件的输入输出数值与内部报告。

---

## 二、整体系统架构与全栈 TypeScript 技术选型

### 2.1 云地双域隔离 + 四横一纵架构图

```mermaid
flowchart TD
    subgraph Cloud["云端公开智算域 (严禁接触本厂真实参数)"]
        C1["公开多源整簇抓取与受控 LLM Wiki 编译器 (TS)<br/>(抓 B1/B2 授权簇与同族状态 + 顶级 VLM 切片读图 + 上下位展开 + 受控双链编译)"]
        C2["合成专家推理轨迹生成器 (Teacher)<br/>(基于公开/虚拟工况与虚拟红线生成四模思维链)"]
    end

    C1 -->|"单向导入: 受控双链 Markdown Wiki + 裁剪高清附图"| Store
    C2 -->|"单向导入: 脱敏四模工具编排示范轨迹 (.jsonl)"| Flywheel

    subgraph Intranet["内网涉密核心运行域 (具体参数数值 100% 闭环不出网)"]
        subgraph Clients["4. 多触点交互层"]
            P1["Phase 1: Vue 3 工程 Wiki 与分诊防雷门户<br/>(3步分诊排雷 / 形态学方案选型 / 双链阅读)"]
            H1["V1: Pi CLI / 第三方 Harness 客户端<br/>(加载极薄 AGENTS.md + skills/)"]
            W1["V2: Vue 3 交互式设计工作台 (同源扩展)<br/>(参数对比画布 + ECharts 模拟曲线 + 附图抽屉)"]
        end

        subgraph Runtime["3. 协同推理运行时 (TS Server · 原生内嵌 Pi Agent Core)"]
            MCP["Fastify/Hono 核心服务 (Streamable HTTP MCP + REST API)"]
            PiCore["内嵌 Pi 编排内核 (pi-agent-core: 四模状态流转 & 会话压缩)"]
            Red["独立红军审查子会话 (物理隔离上下文: 失效挑刺 / 工艺分级 / 逐要件 FTO)"]
            LLM["内网私有大模型服务 (Qwen4-35B · vLLM/SGLang)"]
            MCP <--> PiCore
            PiCore <--> LLM
            PiCore --> Red
            Red <--> LLM
        end

        subgraph Engine["2. 确定性工程计算与规则引擎层 (TS V8 高速执行 · 大模型禁心算)"]
            PreCalc["TS 几何包络毫秒级粗筛与公差链(极值/RSS)计算器"]
            SimAPI["自研模拟软件防腐适配层 (主动适配外部 API / 存量数据文件)"]
            RuleEng["TS 工艺红线与专利 FTO 硬规则校验引擎"]
            CAEBridge["[Phase 4 预留] Windows CAD/CAE 异步任务队列桥 (Pro/E + Ansys 2023 R1)"]
        end

        subgraph Store["1. 工程资产底座 (LLM Wiki + 纯净版 PostgreSQL 16) & 领域包 (domains/*)"]
            GitSSOT["内网 Git 单一真相源<br/>(raw/ 原始铁证 + wiki/ 受控双链百科 + 保密红线与拆机台账)"]
            DB["PostgreSQL 16 结构化与全文索引 (零向量/零重排模型依赖)<br/>wiki_pages (JSONB + 全文索引) | literature_evidences | benchmark_products | simulation_runs"]
            GitSSOT -->|"sync-index.ts 毫秒级编译同步"| DB
        end

        subgraph Flywheel["内网模型自进化飞轮"]
            Logger["Pi 会话轨迹与工程师反馈采集器 (采纳 / 改参对比 / 驳回理由)"]
            Trainer["离线训练镜像 (ms-swift: LoRA SFT + DPO/GRPO 物理可验证强化)"]
            Logger --> Trainer
            SimAPI -.->|"物理闭合奖励信号"| Trainer
            Trainer -->|"权重迭代升级"| LLM
        end

        P1 --> MCP
        H1 --> MCP
        W1 --> MCP
        MCP --> PreCalc
        MCP --> SimAPI
        MCP --> RuleEng
        MCP --> CAEBridge
        MCP --> GitSSOT
        MCP --> DB
        PiCore --> Logger
    end
```

### 2.2 全栈技术选型定案（100% 纯 TypeScript Monorepo）
为消除跨语言胶水成本、最大化运行效率并与 `Vue 3` 及开源 `Pi` 编排层无缝统一，核心业务仓库采用 **单一 TypeScript 语言栈**（无向量/重排小模型容器负担）：

| 技术分层 | 定案选型 | 核心工程优势 |
| --- | --- | --- |
| **工程管理与共享契约** | **`pnpm workspace` + `TypeScript 5` + `Zod`** | 数据库 Schema、MCP 工具入参、`Pi` 编排状态与 `Vue 3` 前端表单 **100% 共享同一套强类型定义**（`packages/shared`） |
| **前端（门户 + V2 工作台）** | **`Vue 3` + `Vite` + `Tailwind CSS` + `Naive UI` + `ECharts`** | 细粒度响应式极适合多参数联动表格与分诊状态树；Phase 1 知识防雷门户在 V2 原地扩展为设计工作台，零推倒重写 |
| **Agent 编排与 MCP 协议** | **内嵌 `@earendil-works/pi` (`pi-agent-core`) + `@modelcontextprotocol/sdk`** | 直接在后端进程原生 `import` 复用 `Pi` 的会话循环、上下文压缩与 JSONL 轨迹持久化，同时对外暴露标准 HTTP MCP |
| **后端服务与工程计算** | **`Node.js 22 LTS` (或 `Bun`) + `Fastify` (或 `Hono`)** | 高并发异步 I/O；V8 JIT 执行公差链极值/RSS 与几万次初等齿轮三角函数包络穷举仅需数毫秒 |
| **数据库与检索底座** | **`PostgreSQL 16` (`JSONB` + `PGroonga`/`pg_trgm` 中日英全文索引) + `Drizzle ORM`** | **无需 `pgvector` 与额外向量/重排模型容器**；单库搞定多国法律状态过滤、已展开下位零件词全文检索与数值范围查询 |
| **抓取、拆图与受控 Wiki 编译** | **`undici` + `cheerio` + `mupdf` (WASM) + `sharp` (`libvips`) + 模板编译器** | 纯 TS 高并发抓取授权专利簇，`mupdf` + `sharp` 配合云端 VLM 坐标框完成 600 DPI 剖面图局部切片，代码模板确定性渲染对比矩阵 |
| **内网大模型推理与微调** | **`vLLM` / `SGLang` 部署 `Qwen4-35B` + `ms-swift` 官方训练镜像** | 在线推理通过标准 OpenAI 兼容协议与 `Pi` 对接；离线微调直接用 `ms-swift` CLI 读取落盘的 `.jsonl` 轨迹，零业务代码耦合 |

### 2.3 可插拔领域包（Domain Cartridge）标准契约
所有品类专属资产封装在 `domains/<domain_id>/` 内，新增品类无需改动 `packages/*` 平台核心代码，只需挂载 6 项标准资产：
1. `domain_schema.yaml`：子构型分类、物理参数强类型定义、单位制与合法枚举标签；
2. `raw/` 与 `wiki/`：原始文献铁证仓与受控双链工程 LLM Wiki（基线/DFMEA、部位防雷页、痛点形态学页、竞品谱系页、原子真值页）；
3. `brief_templates/`：四模标准输入 YAML 模板；
4. `redlines/`：本厂制造工艺红线卡（支持预研关闭 / 量产开启双模式）；
5. `solvers/`：品类专属轻量几何粗筛模块与外部模拟软件防腐适配器（TS 插件）；
6. `overlay.md`：架构选型槽位划分与多方案物理冲突仲裁优先级。

---

## 三、模块一：基于「受控 LLM Wiki + 标准 PostgreSQL」的知识库体系

### 3.1 为什么彻底摒弃“切片 RAG”与“向量/重排模型”？
常规“PDF 切片向量 RAG”会切断专利独立权利要求、割裂附图与零件标号，且存在黑盒余弦相似度 **Top-K 截断漏判侵权** 的致命隐患。本系统采用 **纯确定性的「受控编译型 LLM Wiki + 标准 PostgreSQL」**，完全不需要向量与重排小模型，依据如下：
1. **双链目录树替代向量大海捞针**：提纯后的垂直机械工程 Wiki 是结构严密的几百至上千页百科。人类工程师与 `Pi` Agent 直接通过 `wiki/index.md` → `部位防雷页 / 痛点形态学页` → `[[PAT-xxx]]` 树状精准导航。
2. **术语与上下位词差异在离线入库时前置消解**：在离线编译阶段，云端强模型已将专利抽象法律上位词显式展开为具体下位机械零件枚举（`covered_mechanical_species`）并标准化故障表征标签，直接通过 PostgreSQL `JSONB + 全文索引` 即可精确命中。
3. **单部位有效要件 100% 全量取出（零截断漏检）**：单个机械功能部位在目标销售国有效的核心专利通常仅 5–25 篇（全部独立权利要求要件仅 3,000–5,000 Token）。通过 SQL 按 `部位 + 目标国有效` **一次性 100% 全量取出**，交由门户 3 步分诊树过滤或由内网 `Qwen4-35B` 逐条做逻辑比对，准确率与可解释性远高于 0.5B 向量模型。
4. **“代码确定性渲染数据表 + LLM 受控编译点评块”（防传话筒失真）**：综述页中的《专利红绿灯对比表》、《形态学方案选型矩阵》100% 由 TS 编译器从原子真值页 YAML 动态渲染生成（专利一失效全站自动变 🟢），杜绝大模型多轮自由改写造成的数据丢失与状态不同步。

### 3.2 LLM Wiki 目录拓扑（含基础基线 + 分诊排雷树 + 形态学矩阵 + DFMEA）

```text
domains/fishing-reel-gear/
├── raw/                                    # [不可变原始铁证仓] 整簇抓取的 B1/B2 授权 PDF、高清原图、OA 论文、爆炸图
└── wiki/                                   # [受控编译的双链工程 Wiki · Git 单一真相源]
    ├── index.md                            # 全库总目录地图（按功能部位、工程痛点、故障表征、品牌索引全站）
    ├── log.md                              # 编译入库流水账、同族法律状态刷新记录、Wiki Lint 巡检报告
    ├── baselines/                          # 【通用基础设计基线 & DFMEA · 🟢 100% 公有自由使用】
    │   ├── 齿轮模数_齿宽比与轴系跨距设计准则.md
    │   ├── 异种金属与工程塑料摩擦副配对规范.md
    │   └── 齿轮传动_DFMEA_故障机理与对策总表.md
    ├── components/                         # 【服务目标1：按功能部位组织的防侵权全景页（内置 3-5 步分诊排雷决策树）】
    │   ├── 主齿轴向定位与调隙结构.md         # 含部位分诊问答树 + 代码确定性渲染的全球专利簇红绿灯矩阵 + 安全公有基准
    │   ├── 小齿支撑轴承与机身同轴布局.md
    │   └── 主副齿齿面微观修形与波形调制.md
    ├── solutions/                          # 【服务目标2：按物理痛点组织的形态学选型矩阵页（Morphological Matrix）】
    │   ├── 消除轻载慢摇单调周期齿感.md       # 横向菜单式对比：基础基线 🟢 / 过期专利与论文方案 🟢 / 竞品有效专利及规避变体 🔴🟡
    │   ├── 抑制高泄力受载变形与边缘接触.md
    │   └── 分体机身与侧盖装配公差解耦.md
    ├── competitors/                        # 【竞品演进专页】如 Shimano / Daiwa 传动架构演进谱系（串联爆炸图与专利簇）
    ├── sources/                            # 【唯一原子真值页】单篇文献强类型 YAML + 裁剪高清标号剖面图
    │   ├── PAT-SPIN-001.md                 # 授权专利双效铁证页（含上下位概念展开的权利要求要件表 + 结构机理）
    │   ├── MECH-NVH-001.md                 # 零侵权风险机理页（源自已过期经典专利 / 学术论文 / 齿轮标准）
    │   └── SCHEM-STELLA-2500.md            # 旗舰量产机爆炸图轴承/垫片拓扑页
    └── assets/                             # 600 DPI 局部裁剪标号剖面图
```

### 3.3 专利双效铁证页（`wiki/sources/PAT-*.md`）标准规范（含法律上位词具象展开）
专利铁证页强制锁定**最终授权公告版（`B1/B2/B`，严禁用申请公开版 `A1` 充当保护边界）**，执行以下强类型 YAML Frontmatter 规范（由 `packages/shared` 中的 `Zod` Schema 严格校验）：

```yaml
---
page_id: "PAT-SPIN-001"
page_type: "patent_evidence"              # patent_evidence | public_mechanism | product_schematic | internal_8d
title: "纺车轮主齿轴向定位基准统一至主机身（免拆侧盖调隙结构）"
assignee_or_author: "Shimano Inc. (Kei Saito)"
granted_ref: "US10278377B2"               # 必须锚定授权公告号；若仅在审查中则显式标注 A1_PENDING
priority_ref: "JP2016-099944A"
component_slot: "main_shaft_axial_datum"  # 严格归属标准功能部位枚举，支撑按部位 100% 全量零漏检调取
patent_cluster:                           # 引证与分案簇关联指针（防漏检母案/分案/延续案）
  family_continuations: []
  cited_core_patents: ["US9125390B2"]
  citing_followup_patents: ["US11044893B2"]

# 1. 原文与高清局部附图回溯硬指针
source_url: "https://patents.google.com/patent/US10278377B2/en"
raw_pdf_path: "raw/patents/US10278377B2.pdf"
evidence_anchors:
  key_figures: ["Fig.2", "Fig.3", "Fig.4"]
  cropped_views: ["wiki/assets/PAT-SPIN-001_fig3_datum_crop.png"]
  key_paragraphs: ["col.4 l.15 - col.6 l.42"]

# 2. 双链导航与四模索引标签
wiki_links:
  component_pages: ["[[主齿轴向定位与调隙结构]]"]
  solution_pages: ["[[分体机身与侧盖装配公差解耦]]"]
  competitor_pages: ["[[Shimano_传动架构演进谱系]]"]
applicable_architectures: ["offset_face_gear"]
design_layer: "tolerance_shim_assembly"   # axis_support_topology | macro_gear_geometry | micro_modification_nvh | material_surface_heat | tolerance_shim_assembly
selection_triggers: ["分体式主机身+多螺丝侧盖", "中高端批量手感一致性敏感"]
review_risk_triggers: ["调隙垫片夹在主齿背面与侧盖第二轴承之间"]
symptom_tags: ["batch_hand_feel_dispersion", "binding_after_lid_retightening"]
process_required: ["cnc_internal_thread", "die_casting_housing"]

# 3. 全球同族分国别法律状态红绿灯与“上下位展开”独立权利要求自检表
fto_profile:
  legal_status_verified_at: "2026-12-22"
  overall_risk_level: "RED_IN_US_JP_GREEN_IN_CN"
  jurisdiction_status:
    CN: {doc_number: "CN107432350A", status: "EXPIRED_OR_REJECTED", risk_light: "GREEN", note: "中国同族未获授权/已失效，纯内销自由使用"}
    US: {doc_number: "US10278377B2", status: "GRANTED_ACTIVE", risk_light: "RED", expiry_date: "2037-05-18"}
    JP: {doc_number: "JP6654321B2", status: "GRANTED_ACTIVE", risk_light: "RED", expiry_date: "2036-05-19"}
    EP: {doc_number: "NONE", status: "NOT_FILED", risk_light: "GREEN"}
  independent_claims:
    - claim_no: 1
      verbatim_text: "<保留授权版 Claim 1 精确原文/标准译文，禁止删改>"
      all_elements_checklist:
        - id: "F1"
          part_refs: ["10", "11a", "26", "28"]
          feature: "主齿轴由主机身第一轴承与侧盖第二轴承可旋转支撑"
          is_common_prior_art: true
        - id: "F2"
          part_refs: ["40", "41", "41b", "26b"]
          genus_term: "具有抵接第一轴承内圈径向凸缘的定位构件 (positioning member)"
          feature: "定位件从主机身第一轴承轴向外侧安装至主齿轴，并具有抵接第一轴承内圈侧的径向凸缘"
          covered_mechanical_species:     # [防漏检关键] 离线展开落入该上位词的具体机械结构，同步编入 PG 全文与 JSONB 索引
            - "内螺纹旋入式带法兰端盖螺丝（原图实施例）"
            - "主齿轴外螺纹配锁紧螺母+压圈"
            - "主齿轴端外卡槽配 C 型弹性挡圈/卡簧+止推圈（若 Claim 1 未限定螺纹则同样落入！）"
            - "径向穿销/过盈压套带凸缘限位圈"
          excluded_safe_harbors:          # 明确不落入该要件的相反物理路线
            - "仅限制第一轴承外圈（不接触内圈且无外侧轴端轴向拉紧件）"
          is_common_prior_art: false
        - id: "F3"
          part_refs: ["42"]
          genus_term: "调隙垫片 (washer member)"
          feature: "轴向调隙垫片夹设于定位件径向凸缘与第一轴承内圈外端面之间"
          covered_mechanical_species: ["环形平垫片", "C型开口快拆垫片", "阶梯式调隙隔圈"]
          excluded_safe_harbors: ["无垫片结构，直接靠螺纹微调或弹性波形圈浮动预紧"]
          is_common_prior_art: false
        - id: "F4"
          part_refs: ["D"]
          genus_term: "轴向间隙 (axial gap D)"
          feature: "主齿本体背面与侧盖第二轴承之间预留轴向间隙 D（侧盖轴承不参与主齿轴向硬限位）"
          covered_mechanical_species: ["侧盖轴承内圈与主齿背面悬空留隙"]
          excluded_safe_harbors: ["主齿背面通过垫片直接抵靠侧盖轴承内圈（传统双侧跨盖限位）"]
          is_common_prior_art: false
  design_around_targets:
    - target_feature: "F2 + F3"
      strategy: "放弃从主机身轴承外侧穿轴拉紧内圈，改用主机身轴承座内侧轴承压板锁外圈 + 主齿轴内侧轴肩抵接内圈，调隙垫片改置小齿侧或采用外侧无垫片预紧机构（需联动扫描同簇后续专利 US11044893B2）"

# 4. 原文披露的定量几何参数块（未披露项严禁猜测，填 null）
disclosed_quantitative_specs:
  module_mm: null
  pinion_teeth: null
  wheel_teeth: null
  offset_mm: null
  axial_clearance_d_mm: null
---
```

### 3.4 引证整簇抓取与受控 LLM Wiki 编纂流水线（`packages/wiki-compiler`）
不依赖商业付费专利库，在**云端公开智算域**通过纯 TypeScript 5 步流水线持续构建：
1. **“核心种子 + 引证/分案链滚雪球”整簇抓取（`crawler.ts`）**：
   - 锁定分类号（`A01K 89/01`, `A01K 89/015`, `F16H`）与头部品牌高价值种子专利，顺着**前/后向引证链（Citations）与同族分案/延续案链条**自动滚雪球抓取，把同一机械部位的专利包围网和规避案整簇收齐；
   - 组合调用 **EPO OPS 官方免费 API（INPADOC 同族与法律事件）** + **USPTO Open Data / Google Patents 结构化页**，强制优选 `B1/B2/B` 授权公告文本与高清原图；同时通过 OpenAlex / Unpaywall 抓取 OA 论文，从品牌海外官网拉取旗舰量产机爆炸图。
2. **剖面图 600 DPI 局部切片与标号对齐（`figure-cropper.ts`）**：
   正则抽取全文“附图标记词典”，用 `mupdf` (WASM) 渲染高清图页，由云端顶级 VLM 识别零件标号密集区坐标框（Bounding Box），通过 `sharp` 毫秒级切出高清局部放大图并完成零件标号与拓扑空间关系对齐。
3. **原子铁证页生成、上下位具象展开与双盲 Auditor 质检（`extractor-auditor.ts`）**：
   生成 `wiki/sources/*.md` 并完成 `covered_mechanical_species` 展开；随后由独立 Auditor 强制核对定量参数零幻觉、权利要求字面范围零篡改并通过 `Zod` 强类型校验。
4. **受控 Wiki 编译与部位分诊排雷树生成（`weaver.ts`）**：
   - **代码确定性渲染表格**：从全部 `sources/*.md` YAML 动态渲染 `components/部位页` 的《全球专利簇红绿灯矩阵》与 `solutions/痛点页` 的《形态学方案选型表》；
   - **生成部位 3–5 步分诊排雷决策树**：对每个部位专利簇提炼 3–5 个是/否结构判别问题（存为结构化 YAML/JSON 供 Vue 3 门户渲染交互分诊器）；
   - **受控更新流派点评**：LLM 仅在固定分析区块更新流派权衡结论与双向 `[[Wiki-Links]]`。
5. **Wiki Lint 健康巡检与年费失效刷新（`linter.ts`）**：
   定期核验全球同族年费失效状态（到期自动由 🔴 重编译为 🟢“公有免费方案”），巡检断链、跨页参数矛盾与缺少免费替代方案的部位盲区。

### 3.5 纯净版 PostgreSQL 16 四表结构化与全文索引底座
所有 `wiki/` Markdown 与内网保密 YAML 均为 **Git 单一真相源（SSOT）**，由 `sync-index.ts` 毫秒级编译同步至 **PostgreSQL 16（零向量扩展依赖）**：

| 表名 | 安全级别 | 核心列与索引设计 | 核心确定性查询用途 |
| --- | --- | --- | --- |
| `wiki_pages` | 公开级 | `page_id`, `page_type`, `component_slot`, `design_layer`, `jurisdiction_status (JSONB GIN)`, `claims_checklist (JSONB GIN)`, 中日英全文检索索引（含已展开的下位机械零件词与症状词） | 1. 按 `component_slot + 目标国有效` **100% 全量取出**该部位有效专利要件供分诊树或 `Qwen4-35B` 逐条核对；<br>2. 专利号、型号、下位具体零件名与故障关键词毫秒级全文检索 |
| `literature_evidences` | 公开级 | `evidence_id`, `page_id`, 模数 `module_mm`、齿数、螺旋角、变位、偏置距、修形量 `crowning_um` 等强类型数值列 | 支撑 `module_mm BETWEEN 0.4 AND 0.55` 等精确物理边界过滤 |
| `benchmark_products` | **内网保密** | `model_id`, 构型, 商业泄力 `drag_kg`, 速比, 拆机实测中心距/偏置距, 实测模数/齿数, 机身材质, 轴承跨距与垫片拓扑 | 聚合竞品拆机抄数与本厂标杆机型完整画像 |
| `simulation_runs` | **内网保密** | `sim_run_id`, `project_or_model_id`, 输入参数 `JSONB`, 重合度, 最小齿顶厚, 传递误差 `ppte_um`, 接触/弯曲应力, 实测手感评价标签 | 沉淀本厂自研齿轮模拟软件历史与新跑记录，提炼本厂物理仿真基线 |

---

## 四、模块二：外部自研模拟软件防腐适配层与确定性规则引擎（`packages/engine`）

### 4.1 自研模拟软件“主动防腐适配（Anti-Corruption Adapter）”架构
自研齿轮设计模拟软件的 API 接口形态与导出文件格式由原软件团队自主决定，`mech-design` **不反向强加接口定义，也不将主线进度绑定在外部 API 排期上**，通过 TypeScript 防腐适配层主动兼容：

```text
[外部自研齿轮模拟软件]
  ├─ 路径 A: 外部团队提供的实际 HTTP/RPC API ──► ExternalApiSimAdapter ─┐
  ├─ 路径 B: 历史存量 / 手工导出的模拟结果文件 ──► LegacyFileSimAdapter  ─┼─► 内部统一 NormalizedSimSummary ─► Pi Agent / 红线引擎
  └─ 路径 C: 外部接口未就绪时的内置初等几何核算 ─► BuiltinFallbackCalc  ─┘
```

- **三路平滑接入**：优先用 `LegacyFileSimAdapter` 解析存量模拟结果文件灌入 `simulation_runs` 表；待外部团队开放 API 后仅在 `ExternalApiSimAdapter` 内做字段映射；未联调期由 `BuiltinFallbackCalc`（V8 JIT 高速执行）提供基础传动比、名义空间包络穷举与公差保底计算。
- **轻标量进上下文、重附件留指针**：仅提取收敛状态、根切/变尖标记、最小齿顶厚、重合度、三级载荷传递误差（PPTE）、边缘接触告警与安全系数进 `Qwen4-35B` 上下文；三维点云、完整曲线与接触印痕云图仅保留内网文件路径指针供 Vue 3 界面可视化展示。

### 4.2 公差链计算、工艺红线与专利 FTO 确定性校验引擎（TypeScript）
1. **公差链极值与均方根（RSS）计算器（`tolerance-stackup.ts`）**：
   计算轴向定位链或中心距公差链的极值偏差 $\Delta_{\text{worst}} = \sum |s_i \cdot t_i|$ 与统计偏差 $\Delta_{\text{rss}} = \sqrt{\sum (s_i \cdot t_i)^2}$，自动扣除硬质阳极氧化膜单边增厚与热膨胀对法向侧隙的挤占，校验最小极限侧隙 > 0、最大极限侧隙不超回程冲击上限。
2. **本厂工艺红线硬规则引擎（`redline-validator.ts`）**：
   - 预研模式（`exploration`）：不拦截方案，仅标注与当前产线的工艺差距；
   - 量产模式（`mass_production`）：逐项执行代码断言比对 [factory_process_redlines_v1.md](file:///Users/max/projects/mech-design/knowledge/redlines/factory_process_redlines_v1.md) 阈值，输出 `HARD_STOP`（一票否决或强制降级为 **L3 外协/新工艺**）、`COST_GATE`（归为 **L2 需改工装/增成本**）、以及 `UNFILLED_REDLINE_ALERT`（触及 `null` 未填项显式告警）。
3. **专利 FTO 目标市场全量要件筛查器（`fto-screener.ts`）**：
   按方案涉及的 `component_slot` 与 `target_markets`（如 `["US", "JP"]`），从 PostgreSQL 确定性拉取该部位在目标国处于 `GRANTED_ACTIVE` 或 `PENDING` 的**全部专利及其上下位展开要件表**（结合全文关键词跨部位兜底搜索），供门户分诊器或独立红军会话按“全面覆盖原则”逐条核验。

---

## 五、模块三：四模协同编排运行时（内嵌 `Pi`）、MCP 接口与独立红军

### 5.1 核心服务（`packages/server`）标准工具集（同时供内嵌 `Pi`、外部 Harness 与 Vue 3 工作台调用）

| 分类 | Tool 名称 | 核心输入 | 核心输出与职责 |
| --- | --- | --- | --- |
| **Wiki 导航与确定性检索** | `navigate_wiki_map` | `domain`, `entry_type` (`index` \| `baseline` \| `component` \| `solution` \| `competitor`), `slug` | 读取 LLM Wiki 总目录或指定基线/部位/痛点综述页，掌握流派全景与 `[[Wiki-Links]]` |
| | `query_wiki_and_evidences` | `domain`, `architecture`, `layers`, `numeric_filters`, `keyword_query` | PostgreSQL 结构化与全文检索（分架构槽位 SQL 数值过滤 + 已展开下位词/症状词全文匹配） |
| | `fetch_component_fto_checklist` | `domain`, `target_markets`, `component_slots`, `keywords` | **零漏检防侵权调取**：100% 取出目标部位在目标国的全部有效专利 `[F1..Fn]` 上下位要件表与分诊树 |
| | `get_source_evidence_detail` | `page_ids` | 下钻读取 `wiki/sources/` 原子真值页全文、授权权利要求原文与裁剪剖面附图路径 |
| | `query_benchmarks_and_sims` | `domain`, `architecture`, `ratio_range`, `drag_range` | 从内网保密库检索相近拆机标杆机型与历史自研模拟成功/失败记录 |
| **工程计算与模拟** | `pre_screen_gear_candidates` | `envelope_constraints`, `ratio_target`, `process_limits` | TS V8 毫秒级穷举满足空间包络、速比与最小模数的候选齿数/模数/变位种子集 |
| | `run_gear_simulation` | `mode` (`api` \| `import_file` \| `fallback`), `payload` | 通过防腐适配器调用外部模拟软件 API、解析模拟结果文件或执行内置保底核算 |
| | `calc_tolerance_stackup` | `chain_components`, `anodizing_um`, `shim_steps` | 计算极值/RSS 公差带、最小/最大侧隙余量与垫片档位覆盖度 |
| **红线、红军与闭环** | `validate_redlines_and_fto` | `candidate_scheme_json`, `redline_mode`, `target_markets` | TS 硬校验产线红线（评定 L1/L2/L3 分级）并核查所选结构在目标市场的 FTO 合规状态 |
| | `run_isolated_redteam_audit` | `brief_summary`, `candidate_schemes`, `rule_and_fto_report` | **利用 `pi-agent-core` 实例化全新无历史上下文的独立红军会话**，调用 `Qwen4-35B` 专职失效挑刺与逐要件侵权复核 |

*(注：另内置 `finalize_and_log_feedback` 接口渲染完整图文方案并导出 `Pi` 会话轨迹与工程师采纳/改参/驳回记录。)*

### 5.2 正向方案设计（`design` 模式）五步闭环与冲突权衡协议

1. **需求与三级载荷谱规范化**：解析空间包络、速比、目标销售市场与红线开关；自动建立 **[轻载慢摇 NVH / 常用搏鱼收线 / 极限锁死抗崩齿]** 三级评定载荷谱。
2. **Wiki 导航 + PG 分槽位确定性检索**：先读 `wiki/index.md` 及对应 `baselines/`、`solutions/`、`components/` 页掌握公有免费路线（🟢）与竞品专利雷区（🔴），再按 **[①支撑拓扑 ②宏观齿形 ③微观修形与NVH ④材料与热表处理 ⑤调隙与公差解耦]** 5 个槽位下钻铁证页，并拉取内网相近拆机与模拟基准。
3. **多路线拓扑综合 + 模拟适配求解**：调用 `pre_screen_gear_candidates`、`run_gear_simulation` 与 `calc_tolerance_stackup` 校验几何闭合与侧隙极值，构建 2–3 套取舍鲜明的候选方案。
4. **TS 硬规则拦截 + 独立上下文 `Pi` 红军子会话对抗（最多自动打回迭代 2 轮）**：先过 `validate_redlines_and_fto` 与 `fetch_component_fto_checklist`，再送入物理隔离上下文的独立红军 `Pi` 实例严查过定位、边缘接触与上位权利要求覆盖隐患。
5. **交付可执行方案书与验证矩阵**：每项核心结构决策强制绑定 `[[page_id]]` + 附图号或模拟记录号，结合本厂现有检测设备输出台架/三坐标/红丹接触斑点验证表。

**多方案物理冲突强制仲裁优先级**：`抗崩齿与防咬死安全底线 > 目标市场专利合规(零裸奔侵权) > 公差链防过定位与批量一致性 > 目标成本与产线分级 > 轻载慢摇极限 NVH 顺滑度`。

---

## 六、模块四：云端 Teacher 蒸馏与内网 `Qwen4-35B` 自进化方案

### 6.1 训练边界准则
- **严禁训进模型权重**：专利号与权利要求原文、拆机数值、本厂红线阈值、齿轮几何算术（知识查 LLM Wiki + PG，计算走模拟软件与 TS 确定性引擎）。
- **重点蒸馏与强化的核心技艺**：① 顺着 Wiki 目录树下钻铁证页并多步编排工具的导航能力；② 跨多流派方案的物理权衡思维链（CoT）；③ 按“全面覆盖原则”与上位概念边界逐要件核对侵权的严密逻辑；④ 不和稀泥的红军挑刺视角。

### 6.2 零涉密出网的数据合成与三阶段强化路线
1. **云端合成虚拟工况专家轨迹**：基于公开 Wiki 知识与随机生成的虚拟非涉密设计/会审/排故题目，由允许商用合成/蒸馏的云端顶级推理模型在 `Pi` 运行时中生成 2,000–3,000 条高质量工具调用轨迹（`.jsonl`），单向导入内网。
2. **内网真实模拟重锚定与 `Pi` 会话反馈采集**：`Pi` 原生持久化的结构化会话 JSONL 结合工程师在工作台上的 `ADOPTED`（采纳）、`MODIFIED`（改参前后自动构成偏好对）、`REJECTED`（驳回理由回写红线候选池）标记，自动导出为标准训练集。
3. **三阶段模型迭代（双卡 48GB–80GB 级企业 GPU，`vLLM`/`SGLang` 在线推理 + `ms-swift` 容器离线训练）**：
   - **Stage 0（首月零微调基线）**：原生 `Qwen4-35B` + 受控 LLM Wiki + `Pi` 编排工具链跑通业务并攒评测集与日志；
   - **Stage 1（1,500+ 条轨迹 · LoRA SFT）**：对齐四模工具调用链、侵权逐要件核对格式与总工级推理深度；
   - **Stage 2（500+ 组偏好对 · DPO / GRPO 物理可验证强化）**：以模拟收敛结果、红线/FTO 零漏检与工程师偏好构成客观奖励函数：
     $$R(\tau) = w_1 R_{\text{sim\_converged}} + w_2 R_{\text{redline\_fto\_valid}} + w_3 R_{\text{wiki\_grounded}} + w_4 R_{\text{engineer\_preference}}$$

---

## 七、模块五：全栈 TypeScript 仓库结构、路线图与验收标准

### 7.1 `mech-design` 标准工程目录树（`pnpm` Monorepo）

```text
/Users/max/projects/mech-design/
├── pnpm-workspace.yaml                       # TypeScript 全栈 Monorepo 工作区配置
├── package.json                              # 统一脚本管理 (dev / wiki:crawl / wiki:compile / db:sync / test)
├── tsconfig.base.json                        # 全栈严格 TypeScript 编译基线
├── docker-compose.yml                        # 极简容器编排：纯净版 PostgreSQL 16 (+ 全文检索扩展) 与业务服务
├── docs/
│   ├── architecture_and_roadmap_v1.md        # 历史方案存档
│   └── architecture_and_roadmap_v3.md        # 本正式定稿技术方案文档 (v3.3)
├── AGENTS.md                                 # 跨 Harness 统一入口路由与最小打断交互纪律
├── skills/                                   # 供 Pi 及第三方 Harness 加载的标准技能包
│   ├── mech-design/SKILL.md                  # 四模统一入口 SOP (设计 / 会审 / 排故 / 情报)
│   └── wiki-curator/SKILL.md                 # 云端多模态制卡、权利要求上下位拆解与受控 Wiki 编织 SOP
├── packages/                                 # 【100% 纯 TypeScript 核心工程包】
│   ├── shared/                               # 全栈唯一类型源 (Zod Schemas: 专利要件、形态学矩阵、红线、模拟摘要、API 契约)
│   ├── wiki-compiler/                        # 公开知识获取与受控 LLM Wiki 编纂工具链
│   │   ├── src/crawler.ts                    # 引证/分案链整簇授权专利抓取(B1/B2+同族状态) / OA论文 / 官网爆炸图
│   │   ├── src/figure-cropper.ts             # mupdf(WASM) + sharp + VLM 坐标框 600 DPI 剖面图局部放大裁剪
│   │   ├── src/extractor-auditor.ts          # 多模态铁证页提纯(含法律上位词具象展开) + 双盲 Auditor 核对
│   │   ├── src/weaver-linter.ts              # 受控 Wiki 编译器(代码确定性渲染对比矩阵 + 分诊树生成 + 双链 Lint)
│   │   └── src/sync-index.ts                 # 毫秒级将 Git Wiki 与保密 YAML 编译同步至 PostgreSQL 16
│   ├── engine/                               # 确定性工程计算与硬规则引擎 (V8 JIT 高速执行)
│   │   ├── src/envelope-prescreener.ts       # 初等齿轮包络与齿数/模数/变位可行域毫秒级粗筛
│   │   ├── src/tolerance-stackup.ts          # 极值法 / RSS 公差链与阳极氧化膜侧隙扣减计算器
│   │   ├── src/redline-fto-validator.ts      # 工艺红线不等式校验与目标市场同部位全量专利要件筛查器
│   │   └── src/sim-adapter.ts                # 主动适配外部自研模拟软件 API 与存量结果文件的防腐接口基类
│   ├── server/                               # 核心后端运行时 (Fastify/Hono + Drizzle ORM + 内嵌 pi-agent-core + MCP SDK)
│   │   ├── src/db/schema.ts                  # Drizzle PostgreSQL 四表强类型定义 (JSONB GIN + 全文索引)
│   │   ├── src/mcp/tools.ts                  # 10 大标准 MCP 工具注册 (同时服务 REST API 与外部 Harness)
│   │   ├── src/agent/pi-orchestrator.ts      # 基于 pi-agent-core 的四模主编排与独立上下文红军子会话调度
│   │   └── src/agent/flywheel-exporter.ts    # 会话轨迹与工程师采纳/改参/驳回数据导出 (.jsonl)
│   └── web/                                  # Vue 3 前端 (Vite + TS + Tailwind + Naive UI + ECharts)
│       ├── src/views/wiki-portal/            # [Phase 1 先行] 双链 Wiki 阅读、部位 3 步分诊排雷器、形态学方案选型表
│       └── src/views/design-workbench/       # [V2 同源扩展] 多方案参数微调对比画布、模拟曲线图表与附图溯源抽屉
├── domains/                                  # 多品类可插拔领域包 (Domain Cartridges)
│   └── fishing-reel-gear/                    # 首期全构型齿轮传动领域包
│       ├── domain_schema.yaml                # 偏置面齿轮 / 平行轴斜直齿 / 排线齿轮参数与标准部位枚举
│       ├── overlay.md                        # 5 大架构选型槽位定义与多方案物理冲突仲裁优先级
│       ├── raw/                              # [不可变原始铁证仓] 整簇授权 PDF / 原图
│       ├── wiki/                             # [受控双链工程百科 · Git SSOT]
│       │   ├── index.md                      # 全库总导航地图
│       │   ├── log.md                        # 入库编译与专利状态更新日志
│       │   ├── baselines/                    # 基础设计准则与 DFMEA 故障机理对策总表 (🟢 公有自由使用)
│       │   ├── components/                   # 按部位组织的防侵权全景页 (含 3-5 步分诊排雷树 + 动态红绿灯表)
│       │   ├── solutions/                    # 按痛点组织的形态学方案选型矩阵页 (Morphological Matrix)
│       │   ├── competitors/                  # 头部竞品传动架构演进谱系页
│       │   ├── sources/                      # 唯一原子真值页 (PAT-* / MECH-* / SCHEM-*)
│       │   └── assets/                       # 高清局部裁剪标号附图
│       ├── brief_templates/                  # design / review / diagnose 标准输入 YAML 模板
│       ├── solvers/                          # 该领域专属模拟软件 Adapter 实现与包络计算插件 (.ts)
│       ├── redlines/                         # 本厂工艺红线卡 (迁入并双模升级 factory_process_redlines_v1.md)
│       ├── benchmarks/                       # [内网保密 · .gitignore 隔离公网] 拆机台账与历史模拟基准
│       └── evals/                            # [严格 Hold-out 隔离] 历史项目盲测回测集
└── flywheel/                                 # 离线蒸馏与 Qwen4-35B 微调配置 (对接 ms-swift 训练容器，与主业务解耦)
```

### 7.2 知识库先行、渐进合流的四阶段实施路线图

| 阶段 | 周期 | 核心工程交付 | 阶段业务价值与验收里程碑 |
| --- | --- | --- | --- |
| **Phase 1<br>受控 LLM Wiki 知识库与 Vue 3 分诊防雷门户先行** | **第 1–2 周** | 1. **小步定标（前 3 天）**：初始化 `pnpm` TypeScript Monorepo 与纯净版 `PostgreSQL 16` 容器；打通引证整簇专利抓取（`B1/B2` 授权版 + 同族状态）、权利要求上下位具象展开与**受控 Wiki 编译器**；先产出 **10 篇原子铁证页 + 基础设计基线/DFMEA 页 + 2 篇带分诊排雷树的部位页 + 2 篇形态学方案矩阵页**<br>2. **规模化入库与 Vue 3 门户上线（后 7 天）**：样板经资深工程师确认后，批量抓取编纂 **60–80 篇核心专利簇 + 20 篇修形/NVH 论文 + 代表旗舰爆炸图**，毫秒级同步至 PostgreSQL，并上线 **`packages/web`（Phase 1 视图：部位 3 步分诊排雷、上下位关键词全量防侵权检索、形态学方案多维筛选与双链阅读）** | **零外部排期依赖、零涉密风险、零向量运维负担立即可动**；<br>第 2 周末机械工程师即可在浏览器直接完成 30 秒分诊防侵权自检与模块化方案选型 |
| **Phase 2<br>四模 `Pi` 内核、模拟适配与内网合流** | **第 3–5 周** | 1. 完成 `packages/engine` 与 `packages/server`（内嵌 `pi-agent-core` 四模编排、10 大 MCP 工具、公差链计算、TS 红线与 FTO 硬校验、独立上下文红军子会话、轨迹导出器）<br>2. 根据外部团队实际提供的**存量模拟结果文件格式与 API**，完成 `sim-adapter.ts` 防腐适配，导入历史模拟记录与拆机台账<br>3. 切换至内网 `Qwen4-35B` 模型端点并导入真实涉密《工艺红线卡》，执行 5 个 Hold-out 历史项目盲测 | 内网全涉密 Agent 闭环正式投产；盲测全面达到 7.3 节四项量化硬指标；正式接入新项目正向立项、周常红军会审与试产排故 |
| **Phase 3<br>Vue 3 设计工作台扩展、模型微调与扩品类** | **第 2–3 个月** | 1. 在 `packages/web` 中同源上线 **V2 交互式设计工作台视图**（多方案参数对比画布 + `ECharts` 模拟曲线可视化 + Wiki 剖面图溯源抽屉）<br>2. 基于云端虚拟工况合成轨迹 + 首月 `Pi` 落盘的工程师采纳/改参/驳回数据，通过 `ms-swift` 完成首轮 **`Qwen4-35B` LoRA SFT 与 DPO 强化迭代**<br>3. 按 `domains/` 契约复制上线第 2 个领域包（如 `fishing-reel-drag` 泄力系统或 `precision-housing` 压铸壳体） | 全体机械工程师零门槛交互式协同设计；微调后 `Qwen4-35B` 方案一次采纳率与侵权/失效审查深度显著跃升 |
| **Phase 4<br>CAD 与 Ansys 错峰仿真闭环** | **第 4–6 个月** | 1. 通过异步任务队列对接 Windows 仿真节点（Pro/E 参数化模板与 Ansys 2023 R1 独立执行器）<br>2. 建立**“自研模拟软件快速筛出 Top 2 → Ansys 三维机身耦合接触静力学终审”**两级仿真漏斗与动态错峰浮动 License 调度 | 实现从需求输入、参数寻优、三维机身变形耦合 CAE 复核到多轮自动迭代的 7×24 小时设计-仿真闭环 |

### 7.3 验收纪律与量化硬指标
1. **Phase 1 知识库专项验收标准（第 2 周末）**：
   - **授权权利要求与法律状态准确率 = 100%**（抽检 30 篇专利页，确保全部锚定最终授权有效文本而非过期申请稿，`[F1..Fn]` 要件无篡改遗漏，`CN/US/JP/EP` 同族有效状态准确）；
   - **同部位有效专利召回率 = 100%**（无向量 Top-K 截断，按功能部位与目标国有效状态确定性全量召回）；
   - **图文标号对齐准确率 ≥ 95%**（局部剖面图与正文零件标号无串号）；
   - **工程师实操体验达标**：工程师可在 1 分钟内通过 Vue 3 门户完成相关部位 3 步分诊排雷与要件打勾初筛。
2. **Phase 2 四模 Agent 盲测验收硬指标（第 5 周末，5 个 Hold-out 历史项目防穿越隔离）**：
   - **几何与模拟闭合合格率 = 100%**（推荐参数组在模拟软件或几何校核中零非法干涉、零未声明根切/变尖）；
   - **硬红线与目标市场 FTO 漏检率 = 0%**；
   - **历史踩坑点与关键结构命中率 ≥ 75%**；
   - **资深工程师方案有效采纳率 ≥ 70%**。
