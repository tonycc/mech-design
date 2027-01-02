# `mech-design` — 精密机械设计智能体平台整体技术方案（v3.4 审定定稿版）

- **项目目录**：`/Users/max/projects/mech-design`
- **产品形态**：面向多家客户的商业产品。一个产品仓库 `mech-design`（GitHub 公开仓，PolyForm 非商用许可）+ 每家客户独立部署一套；客户数据只存在客户自己的数据库和文档存储中
- **架构范式**：100% 品类无关的纯 TypeScript 平台内核（`packages/*`）+ 客户工厂能力（`factory/*` 空白模板，真实值存客户数据库）+ 可插拔领域包（`domains/*`）+ 「结构化记录 + 受控编译型 LLM Wiki + 标准 PostgreSQL（`JSONB` + `PGroonga`）」知识底座
- **技术栈基线**：`TypeScript 5 (pnpm Monorepo)` · `Vue 3 + Element Plus + ECharts` · `@earendil-works/pi-coding-agent` + `pi-agent-core` · `Fastify + Drizzle ORM` · `PostgreSQL 16 (PGroonga)` · `PDFium (BSD-3) + sharp` · `Qwen4-35B-A3B (vLLM/SGLang)` 内部部署或客户选定的云端模型
- **版本与日期**：v3.4（评审修订定稿） · 2026-12-22

> **专利合规与免责声明**：本平台及知识库提供的专利技术特征比对仅属于**工程级字面特征辅助阅读与高危初筛，不构成正式法律 FTO 意见**，亦无法替代等同侵权（Doctrine of Equivalents）与禁止反悔原则的法律判断；公开数据源（Google Patents / EPO OPS）的法律状态存在同步滞后，**平台内的专利状态只作设计参考，任何涉及开模投产的结论，必须由客户委托的执业专利代理人核查目标司法管辖区官方专利登记簿后签字确认**。

---

## 一、产品定位、知识库目标与核心运行纪律

### 1.1 平台整体定位
`mech-design` 是面向精密机械与机电结构研发的跨品类工程智能体平台。平台将**行业公开专利/论文机理**、**客户工厂的制造与检测能力**、**竞品拆机基准**、**领域专业模拟求解器**以及**样机实测回流数据**贯通为完整工程闭环，既为工程师提供防侵权初筛与模块化设计方案百科，又能从业务目标出发自主完成产品工程定义、多路线方案生成、独立红军审查与实物迭代改进。

产品可复制到多家客户使用：平台代码、领域包和公开知识所有客户共用，工艺红线、项目和实测等数据归各客户所有，互不可见。

首期以 `domains/fishing-reel-gear/`（精密渔轮齿轮传动系统）作为首个领域包，在一家试点客户验证全链路，平台层代码、数据表与工具接口保持 **100% 品类无关**，确保新增泄力系统、压铸壳体、微型减速箱等品类时无需修改平台内核代码。

### 1.2 第一步核心抓手：知识库建设的“三位一体”目标
知识库作为零外部软件排期依赖、不涉及客户数据的首期先行工程，单独上线试用，不等设计功能。重点是知识库后端：管理数据源，上传和抓取资料，处理成记录，检查通过后自动发布，人只处理异常。分四步建设：先让已有内容能看能查，再做采集与处理，然后补齐 Wiki、报错和 MCP 接入，再做安装、升级与备份，这四步在开发环境用测试数据完成（Phase 1）；最后部署到生产环境，录入首期检索范围内的真实内容并试用（Phase 1.5）。工程师和研发负责人用问答的方式使用知识库，首期由第三方智能体工具通过通用 MCP 接口接入知识库来回答，不自建问答，也不限定工具和大模型。围绕三大目标构建：
1. **辅助工程师快速筛查设计侵权风险**：针对**生产制造国 + 全部销售目标国/地区**（覆盖 `CN / US / JP / EP / KR / TW` 等，同时涵盖**发明专利与实用新型专利**），按各国最终授权文本分别拆解全部独立权利要求技术特征（含法律上位词→具体机械零件展开），同时全量纳入审查中（`PENDING`）的申请和疑似失效但未经查册的专利，并显式提示等同侵权复核边界。
2. **直接给工程师提供成体系的设计解决方案**：按“结构方案”与“工程物理痛点”编纂受控双链工程 Wiki（涵盖通用基础设计基线、形态学选型矩阵与 DFMEA），横向对比不同技术流派的机理、工艺门槛与专利风险状态，通过第三方智能体工具直接提问，依据可在 Vue 3 门户中打开查看。
3. **作为 Agent 的确定性知识底座**：在处理资料时由大模型提前完成权利要求原文核对、标准用语对应（附图裁剪与标号对齐在 Phase 3 补上），存成结构化记录，再据此做跨文献综合，导入 `PostgreSQL 16 (PGroonga)`，无需向量数据库即可实现所选国家专利零截断全量调取。专利比对和放行只读记录，Wiki 供人和 Agent 综合、阅读。

### 1.3 “四模合一”产品功能矩阵

| 工作模式 | 典型输入 | 核心处理链路 | 标准交付物 |
| --- | --- | --- | --- |
| **1. 正向自主设计闭环 (`design`)** | **业务目标**（目标场景、成本/售价带、对标竞品、生产地与销售区、产线策略）或已有工程需求包 | 业务目标→产品定义与动态权重生成 → Wiki 导航与 PG 检索 → Agent 定路线并先查专利 → 程序批量寻优与评分 → 红线/FTO 硬校验 → 独立红军审查（含无解降级出口）→ 版本与决策归档（后续承接样机实测回填） | 产品工程定义书、2–3 套不同取舍路线方案（稳健量产路线 / 均衡优化路线 / 性能突破路线）、逐项标注可信等级的参数包（供工程师出图）、决策记录（ADR）、验证清单 |
| **2. 现有方案红军会审 (`review`)** | 工程师现有图纸参数 / 结构方案草案 | 生产国与销售国全量发明/实用新型技术特征比对 + 领域求解器复核 + 工艺红线/公差链硬校验 + 独立红军失效挑刺 + 标杆差距对标 | 分国别疑似侵权技术特征比对单（含等同风险提示）、阻塞项清单、产线工艺分级（L1/L2/L3）判定与改参建议 |
| **3. 试产/客诉故障排故 (`diagnose`)** | 实测异常现象描述、三坐标/台架实测数据 | 故障表征与历史故障案例库/DFMEA 逆向检索 → 物理误差源与公差链分解 → 领域求解器敏感度对照 | 根因排查树（按概率排序）、厂内现有检测设备复测步骤、整改措施（验证后沉淀回 `failure_cases` 库） |
| **4. 竞品与专利情报 (`intel`)** | 竞品型号 / 功能部位 / 技术痛点 / 专利号 | 专利摘要清单 & 竞品谱系页双链导航 + 标杆拆机库 + PG `PGroonga` 全文与结构化检索 | 竞品架构演进对比表、核心专利剖面图解、分国别法律状态与规避设计（Design-around）参考路径 |

> **术语统一约定**：全文 **`L1 / L2 / L3`** 仅用于表示**客户产线工艺落地分级**——**`L1`**：现有产线与工装直出（Cpk ≥ 1.33）；**`L2`**：需改造工装、分组选配或显著增加工时成本；**`L3`**：超出客户现有设备物理极限，须外协或新购设备/新工艺储备。候选设计方案路线统一以业务取向命名，不再混用 L1/L2/L3。

### 1.4 “Agent 自主决策、极简打断”与红线治理纪律
1. **严格收紧暂停提问条件**：
   - **设计开始后唯一允许暂停提问的场景**：输入缺失最核心的业务/空间硬边界，且无法从产品定位合理推导。
   - **遇到技术路线分叉时**：Agent **不暂停问人**，依据程序按《产品工程定义书》目标权重算出的得分（指标不全时用初评结果），自主择优确定主推路线，并在工程决策记录（`decision_records`）中完整记录取舍依据与备选路线对比。
   - **遇到客户工艺红线未填实（`null`）时**：Agent **不中断设计**，按 `design_knowledge` 中的设计基线继续完成方案，并写明采用前须结合实际工况确认（没有基线的，同样标注受限），但在报告显著位置标注 **`[结论受限：厂内工艺阈值 RL-xxx 未填实，排产前须工艺复核]`**，且该方案不能放行打样或开模（见 4.3 节）。
2. **红线变更审批铁律（禁止自动直接回写）**：
   工程师在会话中补充的产线经验值或驳回理由，系统仅能写入**红线变更候选池（`redline_proposals`）**，**必须经研发负责人在系统中填写依据并确认后**，方可写入正式红线表（`factory_capabilities`），旧版本保留可查。
3. **目标由人确认，设计由 Agent 主导**：
   - 《产品工程定义书》由 Agent 起草，写明生产国与销售国（标出主要销售国）、各指标的及格值、目标值与所需可信等级、硬约束、允许外协的工序、权重、验收标准，以及每轮样机的模拟次数上限、样机轮数、每版样机台数（默认至少 3 台相同的，v1 另加对照样机，见 5.2 节）和预算上限。研发负责人在设计开始前确认一次并锁定，此后 Agent 自主推进，不逐步请示。
   - 目标书、红线、验收标准、评价得分、校准系数、专利核验状态与比对结论、审查问题状态、样机实测数据和方案成熟度，Agent 只能读取或提出修改建议，**不能直接写入**，由服务端按账号权限拦截。

### 1.5 一个产品仓库 + 每家客户独立部署
1. **产品内容与客户数据分开存放**：

   | 存放位置 | 内容 | 归属 |
   | --- | --- | --- |
   | 产品仓库 `mech-design` | 平台代码、领域包的规则与求解器、空白模板 | 所有客户共用 |
   | 客户服务器的原件目录 | 采集和上传的原件 | 客户 |
   | 客户数据库 | 知识记录及修改历史、Wiki 页面、工艺红线与设备能力、成本、拆机数据、目标书、方案版本、专利比对与审查结论、决策记录、流程进度、模拟与实测结果、故障案例、审批记录 | 客户 |
   | 客户文档存储 | 图纸、检测报告、8D 原件、模拟结果文件；数据库只记索引和校验值 | 客户 |

   - **每家客户一套独立的应用、数据库和文档存储**，不与其他客户共用；
   - **客户数据不进产品仓库和安装包**，也不用于其他客户；
   - **修改历史由数据库保留**：红线、目标书和方案都按版本保存，记录修改人、签批人和时间；数据库与文档存储每日备份；
   - **升级不覆盖客户数据**：产品按版本发布，升级只换程序，不改原件、知识记录和文档存储。客户对默认规则的调整单独存放；知识更新后，对尚未开模的项目重新筛查专利。
2. **模型与客户端**：
   - **知识库不限制大模型**：采集处理用哪家的模型，由平台负责人在页面配置，外部云端和内部部署的都可以；第三方工具用什么模型也不作限制。两者都不受支持清单和 Gate-1 约束，质量由程序检查、模型复核和人工抽查把关；
   - **设计 Agent 的模型由客户选择**：默认在客户内部部署；客户也可选用支持清单内的云端模型，此时设计数据会发送给模型服务商，须由研发负责人确认后才能启用。两种方式都只允许通过 Gate-1 的模型；
   - **客户端分两类**：产品自建的 Vue 3 门户/工作台可以访问全部内容；**第三方智能体工具通过通用 MCP 接口读取专利与设计知识**，凡支持 MCP 的工具都能接入，不为某个工具单独开发；它们不能写入，也不能读取客户的方案、红线、成本和实测数据，接入规则见 5.1 节。账号启用即可自行新建令牌，不另设审批。提问内容会发送给所用的工具和模型：初步结构方案可以写，模拟、实测等验证数据和客户信息不能写，接入页面和使用规则都这样提示；工程师在这些工具里说明自己的方案，由 `compare_structure` 做专利初筛，方案不录入系统。它们的回答和初筛结果只供参考，不作为放行的依据；`pi-coding-agent` CLI 推迟；
3. **关闭 Agent 的通用工具**：`pi-coding-agent` 默认启用读写文件和执行命令的工具。服务端须设 `noTools: "builtin"`，只保留 5.1 节的平台工具；以后开放 CLI 时须带上 `--no-builtin-tools`。

---

## 二、整体系统架构、全栈技术选型与平台-领域边界

### 2.1 开发环境与生产环境 + 全闭环系统架构图

- **生产环境**：整套系统都部署在客户服务器，采集、处理、发布和查看在同一套系统里，发布后立即可见。真实的采集和录入全部在这里完成，部署以后才开始。
- **开发环境**：只用于开发和测试，里面都是测试数据，不搬到生产环境。
- **发布**：在 main 上打 `v1.2.3` 这样的标签，由 `.github/workflows/release.yml` 构建镜像、试装一遍，再发布到 GitHub：镜像在 `ghcr.io/tonycc/mech-design`，安装脚本在同一版本的 Release 里。
- **安装**：在服务器上运行 `curl -fsSL https://github.com/tonycc/mech-design/releases/latest/download/install.sh | sudo sh`，或下载源代码后运行 `sh deploy/install.sh --build`。先检查 Docker、硬盘、端口和能否访问专利网站，缺什么写明怎么解决，这时还没有改动服务器；再问访问地址、端口、数据与备份位置、证书和外网代理，都有默认值；启动后显示网址和初始化码。安装目录里只有 `.env`（设置、数据库密码和主密钥）、`compose.yaml` 和管理命令 `mech-design`，数据库、原件和证书在 `data/`。
- **首次配置**：在浏览器里用初始化码建平台负责人账号，再接入大模型、给各步骤选模型；后两步可以以后再配，中途关掉的登录后接着填，没有配的列在“待办”。初始化码只能用一次，库里只存校验值，忘了在服务器上重新生成。
- **内网访问**：内网的电脑直接访问服务器的端口，前面不放反向代理。配置证书后只用 https，登录的 cookie 加 Secure，以前用 http 的登录全部失效；第三方工具的地址要改成 https，用 http 传过的令牌建议停用后新建；证书由客户内部机构签发的，第三方工具也要信任它，Node 程序用 `NODE_EXTRA_CA_CERTS` 指明签发机构的证书，不能关掉证书校验。登录按来源地址和账号一起限次，连续错 5 次等 1 分钟，一台电脑输错不影响别的电脑；同一个账号不分来源，1 分钟内最多试 50 次，免得换着地址一直试；来源只取连接的地址，不认请求头里写的。
- **运行**：三个容器，数据库、门户和后台任务；门户和后台任务用同一个镜像，里面只有程序，没有知识和测试数据。服务器重启后自动恢复，没做完的任务接着做。
- **升级**：`mech-design upgrade`，或再运行一次新版的安装命令，设置和数据都保留。先取好新版、核对能不能升级，等正在运行的任务做完（最多 1 小时，可以取消），停下门户后备份，再换程序；新版先只在服务器本机试运行，不做任务，门户能访问、后台任务稳定运行才对外开放，否则用刚才的备份恢复数据库和原件，换回旧版。更换过程在后台独立进行，断开连接也会做完，再运行同一条命令接着看进度；服务器断电等中断的，再运行时先退回再升级。不能换成更早的版本。
- **备份**：后台任务每天凌晨 2 点以后备份一次，错过的补上，也可以用 `mech-design backup` 立即备份。内容是数据库（含全部知识和修改历史）、采集和上传的原件、证书、设置和主密钥。放在 `<备份位置>/<安装名称>/store`，只有服务器管理员能读；内容相同的文件各次备份只存一份，清单里记着每个文件的校验值，已有的每次重新核对。超过保留天数的自动删除，最近一次始终保留。一个备份位置只归一套环境用：恢复出新的一套后，原来的停止往那里写并列入“待办”。没有成功，或备份和数据在同一块硬盘时列入“待办”，用 `mech-design backup-dir <目录>` 换位置。
- **恢复**：在新的环境运行安装命令并加 `--restore <备份位置>`，默认恢复最近一次，设置和主密钥沿用备份里的，数据库密码重新生成。先核对备份完整、版本能用，再改动服务器；恢复后核对查询用的内容与记录、原件与校验值。以前的版本做的备份也能恢复，删除品类与部位（7.1 节）之前的版本除外，恢复时在改动服务器之前就报错。备份来自更新的版本时不恢复。
- **外网代理**：只用于外网地址；内网 IP、不带点的主机名和另外指明的域名直连，免得把发给内网大模型的内容交给外网代理。

```mermaid
flowchart TD
    subgraph Dev["开发环境 (只有测试数据)"]
        CoreRepo["产品仓库 mech-design<br/>(平台代码 + 领域包 + 空白模板)"]
    end

    CoreRepo -->|"安装与升级程序"| API

    subgraph Intranet["生产环境 (客户服务器 · 每家客户独立一套 · 数据归客户所有)"]
        C1["数据源管理、资料上传与整簇抓取、结构化记录与受控 LLM Wiki 编译器 (TS)<br/>(发明+实用新型整簇抓取 / PDFium+sharp 切片 / 分国别技术特征原文核对 / 由记录编译 Wiki)"]
        C1 -->|"检查通过后发布"| DB

        subgraph Repos["1. 客户数据层"]
            DB["PostgreSQL 16 (JSONB GIN + PGroonga 中日英全文索引)<br/>23张领域中立核心表: 专利/法律状态/权利要求/检索记录/设计知识/标准用语/Wiki 页面/工厂能力/规则调整/标杆/模拟/校准系数/目标书/候选方案/方案版本/指标评价/专利比对/审查问题/决策ADR/流程任务/样机实测/故障案例/文档索引"]
            Docs["文档存储<br/>(图纸 / 检测报告 / 8D 原件 / 模拟结果文件)"]
            DB -->|"索引与校验值"| Docs
        end

        subgraph Clients["4. 客户交互层"]
            P1["Phase 1: Vue 3 工程 Wiki 与防侵权辅助门户<br/>(全量专利清单 / 分国别技术特征对照 / 形态学选型)"]
            X1["Phase 1: 任意支持 MCP 的第三方智能体工具<br/>(经 MCP 提问专利与设计知识 · 报错)"]
            W1["Phase 2/3: Vue 3 交互式设计工作台<br/>(产品定义 -> 多方案对比 -> 样机实测数据回填闭环)"]
        end

        subgraph Runtime["3. 协同推理运行时 (packages/server · 内嵌 pi-coding-agent & pi-agent-core)"]
            API["Fastify 核心服务 (REST API + MCP)"]
            PiSession["流程控制器 (步骤/轮次/预算/断点恢复 · 进度存数据库)<br/>+ Pi 会话 (每步内由 Agent 自主设计)"]
            Red["独立红军审查子实例 (pi-agent-core 物理隔离上下文: 失效挑刺 / L1-L3分级 / 逐技术特征FTO)"]
            LLM["大模型服务 (内部部署 Qwen4-35B-A3B 或客户选定的云端模型 · 经 Gate-1 准入)"]
            API <--> PiSession
            PiSession <--> LLM
            PiSession --> Red
            Red <--> LLM
        end

        subgraph Engine["2. 100% 品类无关的确定性工程引擎层 (packages/engine)"]
            Loader["领域包完整性校验与求解器分级加载器 (domain-loader.ts)"]
            TolEng["通用线性/统计(RSS)公差链与镀层偏移求解器"]
            RuleEng["工艺红线(客户工厂能力 + 领域专属)与分国别 FTO 硬校验器"]
            PluginHost["领域求解器宿主接口 (调用领域包求解器与客户插件)"]
            Eval["方案评价器与批量寻优器 (指标/成本/重量/综合得分均由程序计算)"]
            Gate["放行关口 (只读数据库记录判定成熟度)"]
        end

        P1 --> API
        X1 --> API
        W1 --> API
        API --> Loader
        API --> TolEng
        API --> RuleEng
        API --> PluginHost
        API --> Eval
        Eval --> PluginHost
        API --> Gate
        API --> DB
    end
```

### 2.2 全栈技术选型定案（含包名与开源协议核验）

| 技术分层 | 定案选型 | 选型核验与工程依据 |
| --- | --- | --- |
| **工程管理与强类型契约** | **`pnpm workspace` + `TypeScript 5` + `Zod`** | 数据库 JSONB 结构、工具入参、编排状态与 Vue 3 前端表单共享 `packages/shared` 唯一类型源 |
| **前端（门户 + 工作台）** | **`Vue 3` + `Vite` + `Element Plus` + `ECharts`** | 页面按 [管理平台页面规范](admin_ui_spec.md) 制作；Phase 1 知识与防雷门户在后续阶段同源扩展为完整设计工作台与样机实测回填界面，零重写 |
| **Agent 会话与编排内核** | **`@earendil-works/pi-coding-agent` + `@earendil-works/pi-agent-core` + `@earendil-works/pi-ai`** | `pi-coding-agent` 负责会话持久化、长上下文自动压缩（Compaction）与技能管理，流程进度不依赖会话，由流程控制器存入数据库；`pi-agent-core` 负责底层工具循环与实例化无历史包袱的独立红军会话 |
| **后端服务与数据库 ORM** | **`Node.js 22 LTS` + `Fastify` + `Drizzle ORM`** | 高并发异步 I/O，V8 JIT 高速执行通用公差链与规则断言；模拟与寻优的后台任务队列直接用 PostgreSQL 实现，不另加中间件 |
| **数据库与多语种检索** | **`PostgreSQL 16` + `PGroonga` 全文检索扩展** | **零向量/重排模型依赖**；直接锁定 `PGroonga` 原生支持中文、日文、英文及专利号/材料牌号混合毫秒级检索 |
| **抓取、PDF 渲染与切片** | **`undici` + `cheerio` + `PDFium` (BSD-3 许可 WASM 绑定，或 `pdfjs-dist` Apache-2.0) + `sharp` (Apache-2.0)** | **规避 `mupdf` 的 AGPL-3.0 传染性许可风险**，采用 BSD / Apache-2.0 组件完成 600 DPI 图纸栅格化与无损裁剪；`sharp` 预编译包附带的 `libvips` 为 LGPL-3.0-or-later，产品交付给客户即属分发，须附许可证文本并允许替换该库。每次发布前生成全部依赖的许可证清单并审核 |
| **推理模型** | **`Qwen4-35B-A3B`（`vLLM` / `SGLang` 内部部署，默认），或支持清单内的云端模型** | 35B 总参 / 3B 激活参数的 MoE 架构，吞吐极高；**须先通过 Gate-1 能力关口测试**（未达标时按 6.1 节预案切换更大激活参数模型） |

### 2.3 平台内核、客户工厂能力与可插拔领域包的严格边界
为真正兑现“新增机械品类、新增客户都不改一行平台代码”，严格执行三级资产分离：

1. **平台内核（`packages/*` · 100% 品类无关）**：
   严禁出现“齿轮、模数、泄力、慢摇”等任何特定产品名词、字段或专用公式。仅提供通用知识记录与 Wiki 编译框架、23 张领域中立数据表、通用公差链引擎、方案评价与寻优器、通用不等式/集合规则解释器、分国别专利技术特征比对框架、放行关口及程序控制的流程状态机。
2. **客户工厂能力（跨品类共用）**：
   产品在 `factory/` 中只提供条目定义和空白模板，真实值由客户在系统中填写、签批，存入客户数据库。内容包括压铸能力（最小壁厚、拔模角、去应力退火）、CNC 机加能力（一夹多面/翻面二次装夹轴承孔同轴度、位置度）、通用热表处理（如铝合金硬质阳极氧化膜厚增量区间）及厂内现有通用计量检测设备（三坐标、粗糙度仪、轮廓仪等），供该客户使用的所有领域包共同继承。
3. **可插拔领域包标准契约（`domains/<domain_id>/` · 9 项强制资产）**：
   新增任何品类必须提供以下 9 项资产，并由平台 `domain-loader.ts` 在**启动加载时执行完整性与契约自检**（检查文件齐备并有实质内容、`Zod` 参数类型闭合、单位制合法性、红线字段引用有效性与求解器自检用例，未通过则不开放对应功能并输出诊断单）。各项资产都**不含任何客户的真实值**；⑨ 在客户的系统里建立和更新，其余随产品发布；`raw/` 的齐备性和原文比对在处理和发布时检查，启动时不查；客户的填写值和规则调整从客户数据库读取，加载时合并检查。知识库可以单独上线，不需要任何领域包（3.2 节）；领域包只用于设计功能，9 项全部通过后才开放该品类的设计功能：
   - ① `domain_schema.yaml`：品类的中文名（`name`）、子构型枚举、领域专属物理参数定义（供校验 PG `JSONB` 列）、标准功能部位枚举（`component_slots`，每个写编号和中文名，只供设计功能用，不用来给知识归类）、结构选项与功能部位的对应关系、各部位用到的标准用语（`structure_terms`，只写编号，内容以数据库的用语表为准）、各结构必算的尺寸链及其合格上下限、工况谱结构定义；
   - ② `metrics_and_test_methods.yaml`：**核心指标的计算口径与实物样机标准实测方法**（给出每个指标的优劣方向、最低可信等级、影响它的关键尺寸与须复核的公差极限组合，以及通用仪器要求、加载规范与默认判定基准，客户可按自有设备调整仪器和判定基准，确保模拟输出与 `prototype_test_results` 实物数据可对齐比较）；
   - ③ `solver_manifest.yaml`：**领域求解器注册表与可信等级（Credibility Tier）声明**：
     - `Tier-1`：初等解析/经验公式粗筛（只用于空间包络排除，以及重量、成本等由 ② 规定可用公式计算的指标，**严禁作为详细结构开模依据**）；
     - `Tier-2`：专业领域数值模拟软件（如齿面啮合 TCA/LTCA 模拟软件）；
     - `Tier-3`：三维系统耦合有限元仿真（如 Ansys 机身-轴系变形耦合 CAE）；
     - `Tier-4`：实物样机台架/三坐标实测标定；
     - 每个求解器附一个自检用例，写明输入、各指标的期望值和一个共用的绝对容差。容差对每个指标都不得超过期望值的 0.1%（期望值写到 4 位有效数字时，舍入误差最多 0.05%）；期望值为 0 的不得超过 1e-9，只容许浮点舍入。求解器在单独的进程里自检，导入和计算各限 10 秒，超时即终止；超时、没有结果或结果含非有限数值的不通过。检查结束或中途被终止时，求解器连同它启动的下级进程一并终止；
   - ④ `solvers/*.ts`：领域专属粗筛算法、指标与成本重量算法、产品自带求解器，绝不放入平台 `packages/engine`；客户自有模拟软件的适配器做成客户插件，装在客户环境，不进产品仓库；
   - ⑤ `goal_to_brief_rules.yaml`：将该品类“业务企划目标（售价带/场景/竞品）”映射为“工程需求包与动态目标权重向量”的领域推导规则（产品给默认值，客户可调整权重）。不得有留空的项，用不到的删除；
   - ⑥ `overlay.md`：架构选型槽位定义与领域设计规范；
   - ⑦ `domain_redlines.yaml`：叠加在工厂能力之上的本品类专属工艺红线条目与空白模板（如冷锻齿轮最小齿顶厚）；
   - ⑧ `brief_templates/`：四模输入模板，可以是字段留空的表单，但不能是空文件；
   - ⑨ `raw/` 与 `records/`：原始文献仓与结构化记录。记录以数据库为唯一依据，由记录编译的双链工程 Wiki 也只在数据库里；`records/` 是记录的文件写法，用于本机的开发和测试，见 3.2 节。知识全库共用，不按领域包划分；设计功能按国家、标准用语和结构取用。

---

## 三、模块一：基于「结构化记录 + 受控 LLM Wiki + PostgreSQL (`PGroonga`)」的知识库与防侵权体系

### 3.1 核心防失真与防漏判设计准则
1. **以结构化记录为准，Wiki 负责综合和阅读**：
   - 知识分三层，逐层生成：**原始资料（`originals/`）→ 结构化记录（存在数据库，唯一依据）→ Wiki 页面（存在数据库）**。每件专利、每条权利要求、每条设计结论各存一条记录，由程序核对原文；
   - **专利比对、阻塞问题认定和放行只读取记录**，不读取 Wiki 文字；
   - Wiki 的每条结论都标注所依据的记录编号，Agent 的设计依据也引用记录编号；记录一变，引用它的页面在同一事务里更新，不会过期；
   - **每次改动都留历史**：记录、修改历史、查询用的表和 Wiki 页面在同一数据库事务里写入，要么全部生效，要么都不变；历史只增不改，记下改动后的内容、做了什么、由谁或哪个任务改、随哪一版发布。
2. **覆盖范围**：
   - **空间管辖覆盖**：同时纳入**生产制造国（如 `CN` 等工厂所在地）**与**全部目标销售国家/地区（`CN / US / JP / EP / KR / TW` 等）**。销往欧洲的按具体国家查，同时纳入 EP 专利和该国本国专利（如德国 `DE` 的发明与实用新型）；
   - **专利类型覆盖**：同时抓取和筛查**发明专利（Invention Patent）**与**实用新型专利（Utility Model，如中国 `CN...U`、日本/台湾/德国实用新型）**；
   - **外观设计专利不在自动筛查范围**：外观设计靠图形整体比对，产品含外观件时由外部专利代理人单独检索并出具结论，门户固定显示“外观设计未筛查”；
   - **按件覆盖，不按国家各取一件**：同一家族在一个国家可以有多件专利，分案、继续申请、部分继续申请和只公开未见授权的申请都单独成条。成员以同族清单与母案、分案关系合并得出，不能只看同族清单；
   - **首期只做试点客户的生产国与主要销售国**：其余国家随客户需要扩展，由平台负责人补齐。**每次查询都写明“只查了库里已有的专利”，并给出所选各国在库的件数和最近一次入库日期；查出 0 件不得当作无风险**。知识库不登记、也不判断某个范围是否查全；是否查全只在打样和开模放行时按项目核对（4.2 节“检索记录”）；
   - **生命周期状态统一口径**：入库、门户展示与 FTO 筛查，**一律取出除“人工查册确认失效”以外的全部文献**。已授权有效的显示红灯；审查中、疑似失效未查册、状态不明、解析失败、未取到原文和已抓取未拆解的显示黄灯，并注明原因。
3. **逐件独立拆解技术特征（禁止跨国、跨件混用同一份技术特征表）**：
   同一专利家族在不同国家经实质审查修改后，最终授权的独立权利要求范围往往存在显著差异（如下文 3.3 节 `US10278377B2` 有 Claim 1 和 Claim 7 两项宽泛独立权利要求，而同族中国授权版 `CN107410235B` 仅有 1 项独立权利要求，增加了“第1凸起部与手柄安装侧”限定，却没有美国版的“轴向外侧”限定）。**侵权与规避结论只能逐国得出，不得用一国的权利要求推断他国。**系统强制每件专利按自己的原文拆解技术特征，同一国家的多件专利也各拆各的。
4. **不分品类和部位，不按归类过滤（零截断）**：
   专利和设计知识都不归类，人不用选、程序也不标品类和部位。查询时返回所选国家除白灯以外的**全部**专利家族，每个家族一句摘要，由 Agent 看完全部摘要后挑出相关的，再读技术特征和原文；关键词只用来排序，绝不减少返回的家族。这样做的依据是 2027-01-01 的试验：42 个家族、19 个问题、应查到 41 处，让程序自动建部位再按部位筛选，三组分别漏 1、5、0 处，部位还随入库顺序变化并出现重复；看全部摘要后挑选，两轮都漏 0 处。2027-01-02 改为摘要覆盖同族各件、加到 29 个问题再测，GPT、DeepSeek、Claude 各两轮，应查到 104 处都漏 0 处，42 条摘要共约 4,400 字。标准答案由模型读权利要求写成，未经工程师核对，也只测了 42 个家族；新加的 10 题用只依据一件专利的旧摘要也没有漏，分不出覆盖同族的作用。因此，**在库家族每增加到上次测试的 3 倍，按同样办法重测一次，有漏查的先改进查询再继续扩充**。判别问题（分诊树）在 Phase 3 上线，只用来排序，不隐藏任何专利。
5. **严谨定义单篇状态灯号与人工查册关口（废除“零风险直用”误导表述）**：
   单件专利在某国失效或未申请，**绝不代表该技术方案整体自由可用（可能受更早基础专利、分案或其他专利权人实用新型覆盖）**。单篇状态灯严格定义为：
   - `🔴 RED`：本件在该管辖区已授权且显示有效，须逐条核对独立权利要求字面覆盖与等同替换风险；
   - `🟡 YELLOW`：审查中申请（范围可变）、状态不明、解析失败、未取到原文，或公开源检测到疑似届满/断缴年费但**尚未经人工核查该国官方专利登记簿**。黄灯与红灯一样必须取出并比对；
   - `⚪ WHITE`：**仅经平台负责人核查官方登记簿并记录查册人与日期后确认**本件在该国已失效、驳回撤回或未申请（界面固定提示：“仅排除本件专利权利，仍须核对其他有效专利”）。**严禁爬虫不经人工查册自动转为白灯**。官方查册由平台负责人在“官方查册”页逐国登记失效或有效，写明登记簿与查询编号，查册人和日期取自登录的账号；结论以登记簿为准，不改公开源的状态。查得有效的，有授权文本的显示红灯，没有的仍是黄灯。查册以后才有第一份授权文本的，原来的查册不再有效，改回未查册，查过的国家列入待查册，重新查册后移出。客户自行查册由客户的研发负责人登记，写明登记簿与查询编号，结论单独存放，重新导入知识时不覆盖；与知识库的查册结论不一致时不显示白灯，显示黄灯“查册结论不一致”，并列出两份结论。专利换编号后，以前登记的查册按旧编号在公开与授权文本编号中对应到现在这一件，国家也须相同；对应到多件或对应不上的不生效，也不得因此显示白灯，同一件有几条而结论不同的显示黄灯，直到人撤销或改正其中一条。登记“失效”时记下该件当时的全部公开号，后来又有新的公开文本的（如公开后又授权）不再显示白灯，显示黄灯并写明须重新核对，研发负责人核对后重新保存即恢复。以上都在“目录”页列给研发负责人处理。EP 专利授权后按国生效，须逐国记录状态，白灯和红灯都要写明具体国家；没有查到某国状态的按状态不明显示黄灯，不能当作未生效。

### 3.2 记录与 LLM Wiki 目录拓扑

**记录存在数据库里**：`library_records` 每条一行，保存完整内容；`library_history` 保存全部修改历史；`library_state` 记当前修订号。启动时不读记录文件，改这些文件不影响系统；只有本机开发第一次启动时导入一次样板。查询用的各表由记录整理得出，程序的规则变了，下次启动时重新整理；每小时核对一次，不一致时列入“待办”。

**文件写法只用于开发和测试**：真实专利样板放在本机的 `private/samples`，不进 Git，没有时从空的开始；自动测试用虚构品类，用到真实样板的只在有样板的电脑上运行。`pnpm records:import` 把文件导入数据库，只增改、不删除，两边都改过的列为冲突，不直接覆盖；`pnpm records:export` 把全部记录导出成文件。YAML 里的注释不进数据库。下图是文件写法和页面的组织：

```text
private/samples/
├── vocabulary.yaml                         # [标准用语和故障现象 · 全库一套]
├── originals/                              # [不可变原始铁证仓] 整簇抓取的各国授权/公开文本、PDF、OA论文、爆炸图
├── records/                                # [结构化记录 · 只用于开发和测试，导入数据库后以数据库为准]
│   ├── patents/PAT-SPIN-001/               # 一个专利家族一个目录：family.yaml + 每个申请两个文件 (.yaml 技术特征与状态，.text.json 程序提取的全文)
│   └── knowledge/                          # 设计知识：机理、设计基线、材料、公差、失效模式 (DFMEA)、规避参考、多语种术语；以及结构方案
└── wiki/                                   # [由记录编译的双链工程 Wiki · 只在数据库里，没有这个目录]。目前生成 legal_status.md、components/ 和 sources/，其余随 Phase 3 的综合页补上；目录由门户按记录列出，不另存 index.md
    ├── legal_status.md                     # 【各国法律状态】全部专利 × 国家的灯号
    ├── log.md                              # 编译入库流水账、Wiki Lint 巡检报告
    ├── baselines/                          # 【通用基础设计基线 & DFMEA · 教材/手册/标准提炼】
    │   ├── 齿轮模数_齿宽比与轴系跨距设计准则.md
    │   ├── 异种金属与工程塑料摩擦副配对规范.md
    │   └── 齿轮传动_DFMEA_故障机理与对策总表.md
    ├── components/                         # 【形态学选型表】每种结构方案一页：各国的结果、逐件依据、失效模式与全部相关专利（Phase 3 加 3-5 问置顶排序）
    │   ├── 主齿轴向定位与调隙结构.md
    │   ├── 小齿支撑轴承与机身同轴布局.md
    │   └── 主副齿齿面微观修形与波形调制.md
    ├── solutions/                          # 【按物理痛点组织的形态学选型矩阵页（Morphological Matrix）】
    │   ├── 消除轻载单调周期啮合振动.md
    │   ├── 抑制高载受载变形与边缘接触.md
    │   └── 分体机身与侧盖装配公差解耦.md
    ├── competitors/                        # 【竞品演进专页】如 Shimano / Daiwa 传动架构演进谱系
    ├── sources/                            # 【来源阅读页】由记录自动生成，便于人阅读，不手工修改
    │   ├── PAT-SPIN-001.md                 # US10278377B2 同族各件的技术特征对照、剖面图与结构机理
    │   ├── MECH-NVH-001.md                 # 学术论文/行业标准机理页
    │   └── SCHEM-STELLA-2500.md            # 旗舰量产机爆炸图轴承/垫片拓扑页
    └── assets/                             # PDFium + sharp 切出的 600 DPI 局部标号剖面图
```

**知识库的内容**：带技术特征拆解、权利要求原文、专利附图、机理摘要和来源链接；专利说明书全文一并保存，供判断权利要求用词时查阅；论文 PDF 和厂商爆炸图只给出处和链接。

**知识不分品类和部位**：专利、设计知识和标准用语都放在同一个库里，抓取、上传和录入时不选品类和部位，程序也不标注。以前的知识和采集数据全部清空后重抓，见 7.1 节“删除品类与部位”。标准用语和故障现象的中文名也全库共用一套；不同产品的同名零件，须能从双方原文看出结构和作用都一致才算同一个用语，拿不准的分开。“所含零件”写用语编号，只按编号算上下位，不再按名称匹配，不同产品的同名零件不会被当成一回事；重名的不报错、不自动合并，显示时附上出自哪件专利以便区分，确认相同后再归并；故障现象重名的同样处理。

**浏览**：目录、搜索、设计知识和标准用语等页面直接列出全部内容，按国家、灯号、权利人和关键词筛选。

**本机打开**：运行 `pnpm dev`，自动启动数据库、打开页面并打印网址，改代码后自动刷新，后台任务做完正在运行的，下一个就用新代码；`--demo` 另加测试用的虚构品类，存放在单独的库里。门户须登录，只允许本机访问。第一次启动时新建一个平台负责人账号，随机密码只在窗口里显示一次；忘记密码时在本机运行 `pnpm accounts:reset <账号>`。`--demo` 每次启动都给三种角色各一个账号换新密码并显示。

**内容纠错**：自动发布的内容默认可用，不逐条核对，也不设审定；发现不对的靠报错更正。工程师在 Agent 对话里报错，见 5.1 节的 `report_error`；门户的每条结论也都可“报告错误”。都只提交记录编号和问题描述，不含项目数据，记下报错人和所用令牌的名称。没有处理完的报错，包括已经更正、等着发布的，和转去修改记录后内容还没有改的，门户和 Agent 的回答里都写明“有人报错”。平台负责人核实后更正，发布后生效；此前研发负责人可停用该条设计知识，专利记录和结构方案不能停用：结构方案停用后，会少一份专利风险对照。页面上只能更正设计知识的结论和适用条件；数值、来源和其他内容直接改记录。

### 3.3 专利与设计知识的记录格式（基于 `US10278377B2` 真实同族与权利要求修正）

以下样板基于 `US10278377B2` 及其真实 INPADOC 同族编写，含美、日、欧、韩、台、中六地全部独立权利要求（美国为 Claim 1 与 Claim 7，其余各 1 项），从属权利要求的附加特征不计入必要技术特征。记录按**件**存放，同一国家可以有多份。每个申请两个文件：

- `{doc_id}.yaml`：基本信息、法律状态和独立权利要求的技术特征拆解；`reviewed_by`、`reviewed_on`、`reviewed_hash` 是以前标的核对人、日期和所核对内容的校验值（专利记录和设计知识都有），现在不再新增，页面和 Agent 也不再显示；三项齐全、校验值与现在的内容相符的，重新提炼时不自动换掉。如下方样板；
- `{doc_id}.text.json`：由程序从原件提取的全部权利要求（编号、类型、所引编号、原文、校验值）和说明书全文，不手工修改。说明书没有取全的另注 `description_incomplete: true`；未取到原文的没有此文件，解析失败的可以没有。

该格式另用一个结构更复杂的真实家族（SRAM 自行车链轮，`US9182027B2`）测试过：先写成记录文件，再由文件导入数据库核对。它也是采集与入库程序的固定回归样本：

| 检查项 | 结果 |
| --- | --- |
| 家族成员 | 共 54 个申请：中国 7、德国 10、欧洲 7、台湾 19、美国 11，含 7 件德国和 7 件台湾实用新型、2 件外观、3 个只公开未见授权的申请 |
| 只看同族清单 | 漏掉 2 件：1 件美国部分继续申请（`US9062758B2`）和 1 件外观 |
| 每国只存一件 | 52 件发明与实用新型只能存下 5 件 |
| 销往德国 | 须同时取出 7 件 EP 专利（含 1 件未授权申请）和 10 件德国本国专利 |
| 权利要求 | 共 1,001 条，独立 80 条（含 2 件外观各 1 条），引用其他主题 84 条，另有 17 条原文前后主题不一致，须转人工 |

数据取自 Google Patents，未与各国官方登记簿核对。

**格式定稿（2026-12-26）**：再用两个品类 6 个家族的入库样本检验，出 16 道题，覆盖多条独立权利要求、同族各国范围不同、择一写法、角度与尺寸限定、功能限定、写明“无”与没有写到、未拆解和未取到原文。方案先用文字描述，每题比两遍：先只给专利记录，再加上权利要求和说明书全文。已拆解的件共对照 522 个技术特征，没有一个是只看记录判断不了、加上全文才能判断的；其中“无法判断”的都是方案没有写清。未拆解和未取到原文的件没有技术特征可比，一律得出“看原文”，不在此列，须拆解或补到原文后才能比对。形态学选型表和法律状态矩阵所需的信息记录里都有。专利记录格式就此定稿，以后只新增可选项，不改必填项。检验同时确认：

- 记录只管专利一侧。方案没有写清的（如只写“滚动轴承”，没有写明是滚子还是球），由结构清单的待补问题解决（4.2 节）。
- 各国对同一零件的名称没有归并时，选型表会把本应“技术特征齐全”的件列为“看具体结构”，不会误列为“缺少技术特征”。名称由程序和模型自动归并（3.4 节），不需要人逐条处理；没有归并的照常使用，比对仍显示“看具体结构”。

```yaml
---
# records/patents/PAT-SPIN-001/family.yaml：家族共用信息和成员清单，每个家族一份
family_id: "PAT-SPIN-001"
title: "纺车轮主齿轴相对主机身第一轴承的端部轴向定位机构"
summary: "纺车轮的主齿轴传动机构：轴端装定位件，把主齿轴相对机身侧轴承轴向定位"   # 程序自动写，供查询时挑选，不作为比对依据
assignee_or_author: "Shimano Inc. (Kei Saito)"
priority_ref: "JP2016-099944A (2016-05-18)"
members: ["US15450987", "JP2016099944", "EP17163454.6", "KR1020170026074", "TW106107984", "CN201710261438.9"]   # 同族清单与母案、分案关系合并得出；没取到原文的也要有记录，连记录都没有的才报错
members_checked_on: "2026-12-22"
applicable_architectures: ["offset_face_gear"]
design_layer: "tolerance_shim_assembly"
symptom_tags: ["batch_hand_feel_dispersion", "binding_after_lid_retightening"]

---
# records/patents/PAT-SPIN-001/US15450987.yaml：每个申请一份，公开文本与授权文本归在同一份
doc_id: "US15450987"                       # 国别 + 申请号
family_id: "PAT-SPIN-001"
country: "US"
patent_right_type: "invention"            # invention | utility_model | design（外观只列出，不参与自动比对）
publications: ["US20170332614A1", "US10278377B2"]
effective_publication: "US10278377B2"    # 拆解所用的文本
text_language: "en"                       # 必须是该国原文，不得用机器翻译
parse_state: "elements_done"               # elements_done | not_split（已抓取未拆解）| not_fetched（未取到原文）| failed；自动拆解没有通过的另写原因 split_problem，拆解与复核用同一模型的另写 same_model_review: true；退回重拆或独立项有变、保留着上一次技术特征的另写 elements_outdated: true
grant_state: "granted"                     # granted | published_only（只公开、未见授权）| unknown
relations: "UNKNOWN"                       # 母案、分案、继续申请；公开源没有给出时写 UNKNOWN，不能写“无”；母案未公开、为美国临时申请或国际申请的，另注 outside_family
source_url: "https://patents.google.com/patent/US10278377B2/en"
raw_file: "originals/patents/US10278377B2.pdf"
evidence_anchors:
  key_figures: ["Fig.2", "Fig.3", "Fig.4"]
  cropped_views: ["domains/fishing-reel-gear/wiki/assets/PAT-SPIN-001_fig3_datum_crop.png"]
  key_paragraphs: ["US10278377B2 col.4 l.4 - col.6 l.55"]
# 法律状态按国家逐条记录（公开源采集 + 官方登记簿人工复核双字段；2026-12-22 取自 Google Patents）
# public_source_status: GRANTED_ACTIVE | PENDING | INACTIVE_REPORTED | UNKNOWN | PARSE_FAILED
# status_light: RED | YELLOW | WHITE，定义见 3.1 节；WHITE 只能由人工查册后写入。查过册的另写 checked_by、checked_on、register_name、query_ref
rights:
  - countries: ["US"]
    public_source_status: "GRANTED_ACTIVE"
    official_register_verified: false
    status_light: "RED"
    est_expiry: "2037-07-12"
    note: "含专利期限调整，不能按申请日加 20 年推算"
# 只拆该件自己的独立权利要求，严禁把从属权利要求特征混入必要技术特征
# 各技术特征引文按顺序拼接即该条全文，由代码与 .text.json 中的原文逐字比对（忽略空白），不手抄全文
total_claims_count: 12
independent_claim_numbers: [1, 7]
cross_reference_claim_numbers: []            # 引用前面权利要求、但主题不同的，如“包含权利要求 1 所述零件的整机”
to_confirm_claim_numbers: []                 # 程序判不准类型、等待人工确认的；确认后记入 confirmed_claim_kinds（编号、类型、当时原文的校验值、确认人和日期），可以改选或撤销，全文文件不改，原文变了就失效
independent_claims:
  - claim_no: 1
    elements:
      - id: "US-C1-F1"
        source_clause_quote: "A rotation transmission mechanism for a spinning reel, the rotation transmission mechanism mounted to a reel unit including a chassis and a lid member, the rotation transmission mechanism comprising: a drive shaft rotatable with respect to the chassis; a drive gear unitarily rotatable with the drive shaft; a pinion gear rotatably mounted to the chassis and disposed in a skew direction to the drive shaft, the pinion gear meshed with the drive gear;"
        feature: "纺车轮主体含箱体(21)与盖体(22)；驱动轴(10)、与其一体旋转的驱动齿轮(11)、与驱动轴交错配置并啮合的小齿轮(12)"
        structure_terms: [body_with_lid, drive_gear_on_shaft, pinion_skew_mesh]
        is_prior_art_baseline: true   # 可选，只作提示，不影响逐技术特征比对
      - id: "US-C1-F2"
        source_clause_quote: "a first bearing mounted to the chassis and disposed between the chassis and the drive shaft, the first bearing rotatably supporting the drive shaft; and"
        feature: "第1轴承(26)装于箱体，在箱体与驱动轴之间支承驱动轴"
        structure_terms: [first_bearing_in_chassis]
        is_prior_art_baseline: true
      - id: "US-C1-F3"
        source_clause_quote: "a positioning structure mounted to an end of the drive shaft, the positioning structure to position the drive shaft with respect to the first bearing, the positioning structure having a positioning member partially disposed at an axial outer side of the first bearing."
        genus_term: "positioning structure / positioning member partially disposed at an axial outer side of the first bearing"
        feature: "定位结构(40)装于驱动轴端部，将驱动轴相对第1轴承定位，且有定位件(41)部分位于第1轴承轴向外侧"
        structure_terms: [shaft_end_positioner, positioner_outboard_of_bearing]
        covered_mechanical_species:
          - "旋入驱动轴端孔的法兰螺丝/螺纹件（说明书实施例）"
          - "安装在轴端外螺纹的螺母/端盖、轴端外卡槽卡簧/挡圈、轴端压套或径向销（US Claim 1 未限定螺纹、垫片或侧盖间隙）"
        is_prior_art_baseline: false
  - claim_no: 7
    elements:
      - id: "US-C7-F1"
        source_clause_quote: "A rotation transmission mechanism for a spinning reel, the rotation transmission mechanism mounted to a reel unit including a chassis and a lid member, the rotation transmission mechanism comprising: a drive shaft rotatable with respect to the chassis; a drive gear unitarily rotatable with the drive shaft; a pinion gear rotatably mounted to the chassis and disposed in a skew direction to the drive shaft, the pinion gear meshed with the drive gear;"
        feature: "纺车轮主体含箱体(21)与盖体(22)；驱动轴(10)、与其一体旋转的驱动齿轮(11)、与驱动轴交错配置并啮合的小齿轮(12)"
        structure_terms: [body_with_lid, drive_gear_on_shaft, pinion_skew_mesh]
        is_prior_art_baseline: true
      - id: "US-C7-F2"
        source_clause_quote: "a first bearing mounted to the chassis and disposed between the chassis and the drive shaft, the first bearing rotatably supporting the drive shaft; and"
        feature: "第1轴承(26)装于箱体，在箱体与驱动轴之间支承驱动轴"
        structure_terms: [first_bearing_in_chassis]
        is_prior_art_baseline: true
      - id: "US-C7-F3"
        source_clause_quote: "a positioning structure mounted to an end of the drive shaft, the positioning structure to position the drive shaft along an axial direction of the drive shaft, the positioning structure having a positioning member partially disposed at an axial outer side of the first bearing."
        feature: "定位结构(40)装于驱动轴端部，沿驱动轴轴向定位驱动轴，且有定位件(41)部分位于第1轴承轴向外侧"
        structure_terms: [shaft_end_positioner, positioner_outboard_of_bearing]
        is_prior_art_baseline: false
    scope_difference_note: "Claim 1 要求『相对于第1轴承定位』，Claim 7 改为『沿驱动轴轴向定位驱动轴』；规避时须同时避开两条"
dependent_claims_warning:
  - "卡合部在从属 2/8，垫片在从属 3/9，侧盖第2轴承在从属 5/11，间隙 D 在从属 6/12，均不是 US Claim 1/7 的必要技术特征"

---
# records/patents/PAT-SPIN-001/JP2016099944.yaml
doc_id: "JP2016099944"
family_id: "PAT-SPIN-001"
country: "JP"
patent_right_type: "invention"
publications: ["JP2017205065A", "JP6688678B2"]
effective_publication: "JP6688678B2"
text_language: "ja"
parse_state: "elements_done"
grant_state: "granted"
relations: "UNKNOWN"
source_url: "https://patents.google.com/patent/JP6688678B2/ja"
raw_file: "originals/patents/JP6688678B2.pdf"
rights:
  - countries: ["JP"]
    public_source_status: "GRANTED_ACTIVE"
    official_register_verified: false
    status_light: "RED"
    est_expiry: "2036-05-18"
total_claims_count: 6
independent_claim_numbers: [1]
cross_reference_claim_numbers: []
to_confirm_claim_numbers: []
scope_vs_us: "没有美国版的『定位件部分位于第1轴承轴向外侧』限定"
independent_claims:
  - claim_no: 1
    elements:
      - id: "JP-C1-F1"
        source_clause_quote: "筐体及び蓋体を有するリール本体に設けられるスピニングリールの回転伝達機構であって、前記筐体に対して回転可能に構成される駆動軸と、前記駆動軸と一体回転可能に設けられる駆動ギアと、前記駆動軸と食い違う方向において前記筐体に回転可能に支持され、前記駆動ギアに噛み合うピニオンギアと、"
        feature: "纺车轮主体含箱体(21)与盖体(22)；驱动轴(10)、与其一体旋转的驱动齿轮(11)、与驱动轴交错配置并啮合的小齿轮(12)"
        structure_terms: [body_with_lid, drive_gear_on_shaft, pinion_skew_mesh]
      - id: "JP-C1-F2"
        source_clause_quote: "前記筐体に設けられ、前記筐体及び前記駆動軸の間において、前記駆動軸を回転可能に支持する第１軸受と、"
        feature: "第1轴承(26)装于箱体，在箱体与驱动轴之间支承驱动轴"
        structure_terms: [first_bearing_in_chassis]
      - id: "JP-C1-F3"
        source_clause_quote: "前記駆動軸の端部に装着され、前記第１軸受に対して前記駆動軸を位置決めする位置決め構造と、を備えるスピニングリールの回転伝達機構。"
        feature: "定位结构(40)装于驱动轴端部，将驱动轴相对第1轴承定位（未限定“轴向外侧”）"
        structure_terms: [shaft_end_positioner]

---
# records/patents/PAT-SPIN-001/EP17163454.6.yaml
doc_id: "EP17163454.6"
family_id: "PAT-SPIN-001"
country: "EP"
patent_right_type: "invention"
publications: ["EP3245868A1", "EP3245868B1"]
effective_publication: "EP3245868B1"
text_language: "en"
parse_state: "elements_done"
grant_state: "granted"
relations: "UNKNOWN"
source_url: "https://patents.google.com/patent/EP3245868B1/en"
raw_file: "originals/patents/EP3245868B1.pdf"
rights:                                      # EP 授权后按国生效，入库时每个国家一条
  - countries: ["DE"]
    public_source_status: "INACTIVE_REPORTED"
    official_register_verified: false
    status_light: "YELLOW"
    est_expiry: "2037-03-29"
    note: "R119，2026-10-01"
  - countries: ["AL", "AT", "BE", "BG", "CH", "CY", "CZ", "DK", "EE", "ES", "FI", "FR", "GB", "GR", "HR", "HU", "IE", "IT", "LI", "LT", "LU", "LV", "MC", "MK", "MT", "NL", "NO", "PL", "PT", "RO", "RS", "SE", "SI", "SK", "SM", "TR"]
    public_source_status: "INACTIVE_REPORTED"
    official_register_verified: false
    status_light: "YELLOW"
    est_expiry: "2037-03-29"
    note: "Google Patents 总状态仍显示 Active，与逐国事件不一致，须查各国登记簿"
  - countries: ["OTHERS"]                    # 入库时展开为其余生效国，每国一条
    public_source_status: "UNKNOWN"
    official_register_verified: false
    status_light: "YELLOW"
    est_expiry: "2037-03-29"
    note: "其余生效国没有查到状态，按状态不明处理"
total_claims_count: 5
independent_claim_numbers: [1]
cross_reference_claim_numbers: []
to_confirm_claim_numbers: []
scope_vs_us: "没有『轴向外侧』限定；另要求卡合部，以及旋入驱动轴的外螺纹管状安装部"
independent_claims:
  - claim_no: 1
    elements:
      - id: "EP-C1-F1"
        source_clause_quote: "A spinning reel comprising a reel unit (2) including a chassis (21) and a lid member (22); and a rotation transmission mechanism (6) for a spinning reel, the rotation transmission mechanism mounted to said reel unit (2), the rotation transmission mechanism comprising: a drive shaft (10) rotatable with respect to the chassis; a drive gear (11) unitarily rotatable with the drive shaft; a pinion gear (12) rotatably mounted to the chassis and disposed in a skew direction to the drive shaft, the pinion gear meshed with the drive gear;"
        feature: "纺车轮主体含箱体(21)与盖体(22)；驱动轴(10)、与其一体旋转的驱动齿轮(11)、与驱动轴交错配置并啮合的小齿轮(12)"
        structure_terms: [body_with_lid, drive_gear_on_shaft, pinion_skew_mesh]
      - id: "EP-C1-F2"
        source_clause_quote: "a first bearing (26) mounted to the chassis and disposed between the chassis and the drive shaft, the first bearing rotatably supporting the drive shaft; and"
        feature: "第1轴承(26)装于箱体，在箱体与驱动轴之间支承驱动轴"
        structure_terms: [first_bearing_in_chassis]
      - id: "EP-C1-F3"
        source_clause_quote: "a positioning structure (40) mounted to an end of the drive shaft, the positioning structure being arranged to position the drive shaft (10) with respect to the first bearing (26),"
        feature: "定位结构(40)装于驱动轴端部，将驱动轴相对第1轴承定位"
        structure_terms: [shaft_end_positioner]
      - id: "EP-C1-F4"
        source_clause_quote: "wherein the positioning structure (40) includes a mount part (41a) and an engaging part (41b), the mount part mounted to the end of the drive shaft, the engaging part being on the mount part, the engaging part being arranged to be engaged with the first bearing (26) from a same side as the end of the drive shaft,"
        feature: "定位结构含装于轴端的安装部(41a)和从轴端一侧与第1轴承卡合的卡合部(41b)"
        structure_terms: [shaft_end_positioner, positioner_abuts_bearing_from_end]
      - id: "EP-C1-F5"
        source_clause_quote: "characterized in that the mount part (41a) is tubular and includes a male threaded part (41c) provided on the outer peripheral surface of the mount part (41a), the male threaded part (41c) being screwed into a female part (10c) of the drive shaft."
        feature: "安装部为管状，外周有外螺纹部(41c)，旋入驱动轴的内螺纹部(10c)"
        structure_terms: [positioner_threaded_into_shaft]

---
# records/patents/PAT-SPIN-001/KR1020170026074.yaml
doc_id: "KR1020170026074"
family_id: "PAT-SPIN-001"
country: "KR"
patent_right_type: "invention"
publications: ["KR20170130276A", "KR102723803B1"]
effective_publication: "KR102723803B1"
text_language: "ko"
parse_state: "elements_done"
grant_state: "granted"
relations: "UNKNOWN"
source_url: "https://patents.google.com/patent/KR102723803B1/ko"
raw_file: "originals/patents/KR102723803B1.pdf"
rights:
  - countries: ["KR"]
    public_source_status: "GRANTED_ACTIVE"
    official_register_verified: false
    status_light: "RED"
    est_expiry: "2037-02-28"
total_claims_count: 5                        # 原文第 6 项已删除，不计入
independent_claim_numbers: [1]
cross_reference_claim_numbers: []
to_confirm_claim_numbers: []
scope_vs_us: "没有『轴向外侧』限定；另要求安装部和从轴端一侧卡合的卡合部"
independent_claims:
  - claim_no: 1
    elements:
      - id: "KR-C1-F1"
        source_clause_quote: "케이스 및 덮개를 가지는 릴 본체에 설치되는 스피닝 릴의 회전 전달 기구에 있어서, 상기 케이스에 대하여 회전 가능하게 구성되는 구동축과, 상기 구동축과 일체 회전 가능하게 설치되는 구동 기어와, 상기 구동축과 어긋나는 방향에 있어서 상기 케이스에 회전 가능하게 지지되고, 상기 구동 기어에 맞물리는 피니언 기어와,"
        feature: "纺车轮主体含箱体(21)与盖体(22)；驱动轴(10)、与其一体旋转的驱动齿轮(11)、与驱动轴交错配置并啮合的小齿轮(12)"
        structure_terms: [body_with_lid, drive_gear_on_shaft, pinion_skew_mesh]
      - id: "KR-C1-F2"
        source_clause_quote: "상기 케이스에 설치되고, 상기 케이스 및 상기 구동축의 사이에 있어서, 상기 구동축을 회전 가능하게 지지하는 제1 베어링과,"
        feature: "第1轴承(26)装于箱体，在箱体与驱动轴之间支承驱动轴"
        structure_terms: [first_bearing_in_chassis]
      - id: "KR-C1-F3"
        source_clause_quote: "상기 구동축의 단부(端部)에 장착되고, 상기 제1 베어링에 대하여 상기 구동축을 위치 결정하는 위치 결정 구조를 구비하고,"
        feature: "定位结构(40)装于驱动轴端部，将驱动轴相对第1轴承定位"
        structure_terms: [shaft_end_positioner]
      - id: "KR-C1-F4"
        source_clause_quote: "상기 위치 결정 구조는, 상기 구동축의 단부에 장착되는 장착부와, 상기 장착부에 설치되고, 또한 상기 구동축의 단부 측으로부터 상기 제1 베어링에 계합(係合) 가능하게 구성되는 계합부를 가지는, 스피닝 릴의 회전 전달 기구."
        feature: "定位结构含装于轴端的安装部(41a)和从轴端一侧与第1轴承卡合的卡合部(41b)"
        structure_terms: [shaft_end_positioner, positioner_abuts_bearing_from_end]

---
# records/patents/PAT-SPIN-001/TW106107984.yaml
doc_id: "TW106107984"
family_id: "PAT-SPIN-001"
country: "TW"
patent_right_type: "invention"
publications: ["TW201740801A", "TWI698175B"]
effective_publication: "TWI698175B"
text_language: "zh-TW"
parse_state: "elements_done"
grant_state: "granted"
relations: "UNKNOWN"
source_url: "https://patents.google.com/patent/TWI698175B/zh"
raw_file: "originals/patents/TWI698175B.pdf"
rights:
  - countries: ["TW"]
    public_source_status: "UNKNOWN"
    official_register_verified: false
    status_light: "YELLOW"
    est_expiry: null
    note: "Google Patents 未给出法律状态，须查 TIPO 登记簿"
total_claims_count: 4
independent_claim_numbers: [1]
cross_reference_claim_numbers: []
to_confirm_claim_numbers: []
scope_vs_us: "没有『轴向外侧』限定；另要求卡合部，且卡合部与第1轴承之间必须有垫片"
independent_claims:
  - claim_no: 1
    elements:
      - id: "TW-C1-F1"
        source_clause_quote: "一種紡車式捲線器的旋轉傳達機構，是設於具有框體及蓋體的捲線器本體，具備：對於前述框體可旋轉地構成的驅動軸、及可與前述驅動軸一體旋轉地設置的驅動齒輪、及在與前述驅動軸不一致的方向可旋轉地被裝設於前述框體並與前述驅動齒輪嚙合的小齒輪、"
        feature: "纺车轮主体含箱体(21)与盖体(22)；驱动轴(10)、与其一体旋转的驱动齿轮(11)、与驱动轴交错配置并啮合的小齿轮(12)"
        structure_terms: [body_with_lid, drive_gear_on_shaft, pinion_skew_mesh]
      - id: "TW-C1-F2"
        source_clause_quote: "及設於前述框體且在前述框體及前述驅動軸之間將前述驅動軸可旋轉地支撐的第1軸承、"
        feature: "第1轴承(26)装于箱体，在箱体与驱动轴之间支承驱动轴"
        structure_terms: [first_bearing_in_chassis]
      - id: "TW-C1-F3"
        source_clause_quote: "及被裝設於前述驅動軸的端部且對於前述第1軸承將前述驅動軸定位的定位構造，"
        feature: "定位结构(40)装于驱动轴端部，将驱动轴相对第1轴承定位"
        structure_terms: [shaft_end_positioner]
      - id: "TW-C1-F4"
        source_clause_quote: "前述定位構造，是具有：被裝設於前述驅動軸的端部的裝設部、及設於前述裝設部且從前述驅動軸的端部側可與前述第1軸承卡合的卡合部，"
        feature: "定位结构含装于轴端的安装部(41a)和从轴端一侧与第1轴承卡合的卡合部(41b)"
        structure_terms: [shaft_end_positioner, positioner_abuts_bearing_from_end]
      - id: "TW-C1-F5"
        source_clause_quote: "前述定位構造，是進一步具有：被配置於前述卡合部及前述第1軸承之間的隔件，前述卡合部，是透過前述隔件，卡合於前述第1軸承。"
        feature: "卡合部与第1轴承之间有垫片(42)，卡合部经垫片卡合于第1轴承"
        structure_terms: [shim_between_positioner_and_bearing]

---
# records/patents/PAT-SPIN-001/CN201710261438.9.yaml
doc_id: "CN201710261438.9"
family_id: "PAT-SPIN-001"
country: "CN"
patent_right_type: "invention"
publications: ["CN107410235A", "CN107410235B"]
effective_publication: "CN107410235B"
text_language: "zh-CN"
parse_state: "elements_done"
grant_state: "granted"
relations: "UNKNOWN"
source_url: "https://patents.google.com/patent/CN107410235B/zh"
raw_file: "originals/patents/CN107410235B.pdf"
rights:
  - countries: ["CN"]
    public_source_status: "INACTIVE_REPORTED"
    official_register_verified: false
    status_light: "YELLOW"
    est_expiry: null
    note: "2021-09-17 授权，公开源显示 2025-04-15 因未缴年费终止；在中国生产或销售前须查 CNIPA 登记簿，确认无恢复权利、无分案"
total_claims_count: 6
independent_claim_numbers: [1]
cross_reference_claim_numbers: []
to_confirm_claim_numbers: []
scope_vs_us: "没有『轴向外侧』限定；另要求第1轴承设于箱体一侧的第1凸起部，且手柄组装体可装于该侧"
independent_claims:
  - claim_no: 1
    elements:
      - id: "CN-C1-F1"
        source_clause_quote: "一种纺车式渔线轮的旋转传递机构，其设置于具有箱体和盖体的渔线轮主体，其特征在于，具有：驱动轴，其以能够相对于所述箱体旋转的方式构成；驱动齿轮，其以能够与所述驱动轴一体旋转的方式设置；小齿轮，其在与所述驱动轴错开的方向上以能够旋转的方式安装于所述箱体，且与所述驱动齿轮啮合；"
        feature: "纺车轮主体含箱体(21)与盖体(22)；驱动轴(10)、与其一体旋转的驱动齿轮(11)、与驱动轴交错配置并啮合的小齿轮(12)"
        structure_terms: [body_with_lid, drive_gear_on_shaft, pinion_skew_mesh]
      - id: "CN-C1-F2"
        source_clause_quote: "第1轴承，其设置于所述箱体，且在所述箱体与所述驱动轴之间以所述驱动轴能够旋转的方式支承所述驱动轴；和"
        feature: "第1轴承(26)装于箱体，在箱体与驱动轴之间支承驱动轴"
        structure_terms: [first_bearing_in_chassis]
      - id: "CN-C1-F3"
        source_clause_quote: "定位机构，其安装于所述驱动轴的端部，且将所述驱动轴定位在所述第1轴承，"
        feature: "定位结构(40)装于驱动轴端部，将驱动轴定位于第1轴承（未限定“轴向外侧”）"
        structure_terms: [shaft_end_positioner]
      - id: "CN-C1-F4"
        source_clause_quote: "所述第1轴承被设置于所述箱体的一侧上所设置的第1凸起部，"
        feature: "第1轴承设于箱体一侧的第1凸起部"
        structure_terms: [bearing_in_chassis_boss]
      - id: "CN-C1-F5"
        source_clause_quote: "所述纺车式渔线轮的手柄组装体可安装于作为所述驱动轴的轴端的所述第1凸起部侧。"
        feature: "手柄组装体可装于驱动轴轴端所在的第1凸起部侧"
        structure_terms: [handle_on_boss_side]

---
# records/knowledge/PAT-SPIN-001.yaml：设计知识，每条结论一条记录
# kind: mechanism | baseline | material | tolerance | failure_mode | design_around | term | structure（结构方案，格式见下）
# 定量结论另填 metric、value、unit，有数值就必须有单位
# sources 引用专利写“编号#权利要求号”或“编号#description”；论文、标准、手册先在 references 中登记出处，再写“编号#章节或页码”
# 从专利提炼的另有 source_quotes（出处和逐字原文）和 source_basis（所依据原文、各国比对结果的校验值），由程序写入、records:check 核对；论文、标准和手册的原文不写进记录。source_basis 不计入核对用的校验值
knowledge:
  - record_id: "DK-SPIN-001"
    kind: "design_around"
    statement: "去掉垫片 42：只有台湾版 Claim 1 在字面上缺少技术特征；美、日、欧、韩、中的独立权利要求都不要求垫片"
    sources: ["US15450987#1", "US15450987#7", "JP2016099944#1", "EP17163454.6#1", "KR1020170026074#1", "TW106107984#1", "CN201710261438.9#1"]
    conditions: "只看字面，逐国判断，不得用一国结论套用他国"
    credibility: "人工分析，未经专利代理人审核"
    reviewed_by: null
  - record_id: "DK-SPIN-002"
    kind: "design_around"
    statement: "侧盖第2轴承处不留间隙 D：六地独立权利要求都不要求该间隙，不能据此规避"
    sources: ["US15450987#1", "US15450987#7", "JP2016099944#1", "EP17163454.6#1", "KR1020170026074#1", "TW106107984#1", "CN201710261438.9#1"]
    conditions: "只看字面，逐国判断，不得用一国结论套用他国"
    credibility: "人工分析，未经专利代理人审核"
    reviewed_by: null
  - record_id: "DK-SPIN-003"
    kind: "design_around"
    statement: "取消装在驱动轴端部的定位结构，回到主齿背面抵靠侧盖轴承的传统架构"
    literal_check: "六地独立权利要求都要求该定位结构，字面上均缺少此技术特征；传统架构是否落入其他专利须另查"
    sources: ["US15450987#1", "US15450987#7", "JP2016099944#1", "EP17163454.6#1", "KR1020170026074#1", "TW106107984#1", "CN201710261438.9#1"]
    conditions: "只看字面，逐国判断，不得用一国结论套用他国"
    credibility: "人工分析，未经专利代理人审核"
    reviewed_by: null
  - record_id: "DK-SPIN-004"
    kind: "design_around"
    statement: "在箱体腔体内部、第1轴承轴向内侧通过轴肩定位"
    literal_check: "US 缺少『轴向外侧』技术特征；EP/KR/TW 缺少从轴端一侧卡合的卡合部；JP/CN 没有这两项限定，轴肩是否算『装于驱动轴端部的定位结构』须由代理人判断"
    sources: ["US15450987#1", "US15450987#7", "JP2016099944#1", "EP17163454.6#1", "KR1020170026074#1", "TW106107984#1", "CN201710261438.9#1"]
    conditions: "只看字面，逐国判断，不得用一国结论套用他国"
    credibility: "人工分析，未经专利代理人审核"
    reviewed_by: null
  - record_id: "DK-SPIN-005"
    kind: "design_around"
    statement: "若仅将定位件从『驱动轴最末端』微移至紧邻轴承外端面，或将零件一体成型但实现相同方式-功能-效果，仍存在等同侵权风险，须交专利代理人评估。"
    sources: ["US15450987#1", "US15450987#7", "JP2016099944#1", "EP17163454.6#1", "KR1020170026074#1", "TW106107984#1", "CN201710261438.9#1"]
    conditions: "只看字面，逐国判断，不得用一国结论套用他国"
    credibility: "人工分析，未经专利代理人审核"
    reviewed_by: null
  - record_id: "DK-SPIN-006"
    kind: "failure_mode"
    statement: "调整啮合时须拆装侧盖，侧盖重装的安装精度会影响主齿与小齿的啮合精度"
    applies_to: {architectures: ["offset_face_gear"]}
    symptom_tags: ["batch_hand_feel_dispersion", "binding_after_lid_retightening"]
    severity: null                             # 由研发负责人核对时填写，填写前不参与阻塞判定
    required_measure: "说明轴向定位基准设在哪个零件上，以及调整啮合时是否需要拆装侧盖"
    sources: ["US15450987#description"]
    conditions: "主齿与侧盖侧轴承之间用垫片调整间隙的传统结构"
    credibility: "专利披露，无实测数据；故障现象为人工归纳，待研发负责人确认"
    reviewed_by: null
```

**结构方案**是“各种结构在各国的风险”表格的依据，与设计知识同放 `records/knowledge/`，类型为 `structure`；只写结构本身，不写各国结论：

```yaml
  - record_id: "ST-SPIN-001"
    kind: "structure"
    statement: "轴端定位件，去掉垫片"
    # 逐个标准用语写明 yes（有）| no（没有）| unclear（是否算有须由代理人判断）；没列出的视为未写明
    structure_terms: {body_with_lid: "yes", drive_gear_on_shaft: "yes", pinion_skew_mesh: "yes", first_bearing_in_chassis: "yes", shaft_end_positioner: "yes", shim_between_positioner_and_bearing: "no"}
    # equivalence_risk: "……"                   # 可选：字面差异很小、可能构成等同侵权的写明原因
    related_records: ["DK-SPIN-001"]             # 相关的规避参考、失效模式等
    sources: ["US15450987#1"]
    conditions: "只看字面，逐国判断"
    credibility: "人工整理，未经专利代理人审核"
    reviewed_by: null
```

各国结果由程序拿 `structure_terms` 对照各件独立权利要求的技术特征得出，不手填，也不存进记录。每条权利要求依次判断：有任一技术特征为 `no` 的是“缺少技术特征”，并指明是哪个；但原文写“甲或乙”一类择一写法的技术特征，没有其中一种仍可能符合，不据此判缺少，归入“看具体结构”并注明“原文是择一写法”，几种可能被拆成相邻几个技术特征的也算，“以下至少一种：”与前几项写在一起的同样算到清单结束，别的技术特征另外明确要求它或它的一种具体零件的仍判缺少。程序只看原文写法，分不清“或”连着哪几条用语、每种可能是否都有对应用语，所以同一技术特征里有无关的“或”，或几种可能都没有的，也归入“看具体结构”；“至少一个轴承”“一个或多个螺钉”只说数量，不算择一；否则有 `unclear` 的是“代理人判断”；否则有未写明的是“看具体结构”；全部为 `yes` 的是“技术特征齐全”。一件专利有多条独立权利要求时，按“技术特征齐全、代理人判断、看具体结构、缺少技术特征”的顺序取最靠前的一个；未取到原文、解析失败或未拆解的显示“看原文”。写了有某个具体零件的，包含它的上位用语也算有；上位写“没有”、具体零件却写“有”或“须判断”的，校验时报错。只对照独立权利要求，引用其他主题和待人工确认的不参与，另行列出编号。除“看原文”外，填了 `equivalence_risk` 的，各国一律显示“代理人判断”并注明原因。“缺少技术特征”只表示字面缺少，仍须看等同侵权。对照的是所选国家除白灯以外的全部专利；与该结构没有一个共同用语的家族仍参与计算，结果归到单独一组，只写件数，点开可看，不当作没有风险。录入的结构方案是可选的公共参考，只收行业里常见的做法，由平台负责人整理、研发负责人确认，没有录入不影响查询和比对；工程师自己的方案不录入，在第三方工具里用同一套规则比对，见 5.1 节的 `compare_structure`。

**故障现象**写在专利家族和失效模式的 `symptom_tags` 中，两处使用同一套标签，标签的中文名在用语表中登记（文件写法在 `domain_schema.yaml`），没登记的报错；家族用到的现象没有对应失效模式时给出提示。从现象可以查到失效模式、涉及的结构和相关专利：

```yaml
# domain_schema.yaml（节选）
symptom_tags:
  - {id: batch_hand_feel_dispersion, name: "同批产品手感不一致"}
  - {id: binding_after_lid_retightening, name: "侧盖重新锁紧后卡滞"}
```

样板中每个技术特征的 `structure_terms` 引用以下标准用语，候选方案的结构清单使用同一套用语。`synonyms` 只放含义和范围都相同的其他名称，页面上 `name` 叫“标准名称”，`synonyms` 叫“其他名称”；只有零件才归并，没有其他名称、也没有归并过同名零件的不列在“标准用语”页；拆开时各名称附上出自哪件专利。`includes` 列出所包含的具体零件，`short_name` 是表格里用的简称，可不填。`kind` 是零件、连接、位置、尺寸关系、形状、材料或功能；材料用语写明是哪个零件，如“销轴为金属制”，不只写“金属”，否则会对到别的零件上，零件和材料分成两条写，现有零件用语的名称已写明材料的不用另写。拆解时由模型自动取的名称写 `candidate: true`，只供程序区分，页面上不显示、也不需要人处理：专利技术特征可以引用，不能写 `includes`。结构方案和结构清单可以直接选用，选用就算确认：比对、查找和显示时由程序按已确认处理，不改写记录；选的是其他名称的，确认的是标准名称，复核的疑问保留：

```yaml
# domain_schema.yaml（节选）：结构清单与专利技术特征共用的标准用语
structure_terms:
  - {id: body_with_lid, kind: "零件", name: "箱体与盖体组成的本体", synonyms: ["壳体与侧盖"], key: true}
  - {id: drive_gear_on_shaft, kind: "连接", name: "驱动齿轮与驱动轴一体旋转", synonyms: [], key: true}
  - {id: pinion_skew_mesh, kind: "位置", name: "小齿轮与驱动轴交错并啮合", synonyms: [], key: true}
  - {id: first_bearing_in_chassis, kind: "连接", name: "第1轴承装于箱体并支承驱动轴", synonyms: [], key: true}
  - {id: shaft_end_positioner, kind: "连接", name: "驱动轴端部的轴向定位件", short_name: "轴端定位件", synonyms: [], includes: ["定位螺钉", "端盖", "卡簧"], key: true}
  - {id: positioner_outboard_of_bearing, kind: "位置", name: "定位件位于第1轴承轴向外侧", short_name: "位于轴承外侧", synonyms: [], key: true}
  - {id: positioner_abuts_bearing_from_end, kind: "连接", name: "定位件从轴端一侧与第1轴承卡合", short_name: "从轴端卡合", synonyms: [], key: true}
  - {id: positioner_threaded_into_shaft, kind: "连接", name: "定位件外螺纹旋入驱动轴内螺纹", short_name: "外螺纹旋入", synonyms: [], key: true}
  - {id: shim_between_positioner_and_bearing, kind: "零件", name: "定位件与第1轴承之间的垫片", short_name: "垫片", synonyms: ["调整垫片"], includes: ["平垫圈", "弹性垫圈"], key: true}
  - {id: bearing_in_chassis_boss, kind: "位置", name: "第1轴承设于箱体一侧凸起部", short_name: "轴承设于凸起部", synonyms: [], key: true}
  - {id: handle_on_boss_side, kind: "位置", name: "手柄装于该凸起部一侧", short_name: "手柄在凸起部侧", synonyms: [], key: true}
```

### 3.4 从原文到记录、再到 Wiki 的程序化核验与编译流水线（`packages/wiki-compiler`）
**资料从哪里来、怎么进来**：采集与处理和门户在同一套系统里，平台负责人在后台页面操作，不需要改文件或运行命令。

| 环节 | 内容 |
| --- | --- |
| **数据源** | 程序自动抓取用的网站，目前只有 Google Patents，由程序内置；页面可改抓取间隔、重试次数和启停状态，停用的不能抓取。其他网站的地址和页面格式各不相同，开发出对应的抓取程序后再加入；各国官方库由人工检索、核对和查册，不列为数据源 |
| **获取方式** | ① **按编号抓取**：逐件取专利页，限速并重试；② **人工检索后导入清单**：在官方库检索并导出专利号，导入后逐件抓取；③ **上传文件**：论文、标准、手册和专利原件，支持 PDF、HTML、TXT。论文、标准和手册须填写类型、标题、作者或出版方、版次或年份；专利原件须填专利号，走专利流程，可以补上没取到的原文；④ **只登记链接**：不宜保存原件的厂商资料与爆炸图；⑤ **手工录入**：单条结论，来源须写成“编号#权利要求号或页码”，编号须已入库；有数值的写明指标和单位；失效模式还须写明对应措施，严重度未核对的留空。五种获取方式均已开放；第五种检查通过即发布 |
| **原件保存** | 存入 `originals/` 并登记校验值，同一文件不重复处理；原件不进 Git。抓取时按网页上的链接另存一份专利 PDF，含附图；专利页优先显示 PDF，数据源没有或没有取到的显示保存的网页并说明。PDF 只供阅读，解析和拆解仍用网页，取不到不影响后面的步骤，也不算任务失败。每件专利按现用的公开文本找 PDF，换成授权文本后重新取；只从专利站自己的地址取，单个文件最多 100 MB。能看知识库的账号都能在专利页看保存的原件；论文、标准和手册有版权，只有平台负责人能看。网页来自外面，显示时不运行其中的脚本，也不请求别的地址 |
| **任务** | 每次抓取或上传生成一个任务，从抓取一直到发布拆解结果，显示当前步骤、每步结果和失败原因，以及取到的专利或拆出的结论。不单设任务页：抓取专利的列在“专利抓取”，上传的列在“文件上传”，重新拆解的列在“待处理”；失败后从出错的步骤重试，已完成的不重做：取过的原件七天内直接用，拆好的不再拆；服务重启后自动继续，接连中断 3 次没有进展的停下，由人点“重试”，免得反复花钱（拆解时被跳过的件不算进展）；不再处理的可以关闭，已写入却没有发布的内容由后台补上。已入库的专利还没有 PDF 的，由后台自动补抓，每个家族一个任务，同时最多排 5 个，排在别的任务后面，与抓取专利页共用间隔和暂停；没有取到的隔一段时间再试，接连 6 次后不再自动试，连不上网站和对方要求放慢的不计次数，再抓取这个家族时仍会试。同一时间只运行一个任务，手动的排在自动的前面；处理文档的任务只在写入时占用记录，调用模型期间别的操作照常。拆了 3 次仍不通过的属于待处理的异常，不算任务失败 |
| **定期任务** | 复查公开源法律状态（初始每 30 天）、查找家族新成员（初始每 90 天），间隔可设，也可以立即运行；每个家族一个任务，停机期间错过的只补一次，数据源停用或暂停时等恢复后再开始。新成员自动抓取、拆解并发布。法律状态与记录写明的公开源状态比，有变化的只列入待查册，不自动改记录和灯号，公开文本由 Pending 变为 Active 多半是已经授权，也列入；没有取到页面或页面没有写明状态的不算变化；变化之后逐国查过册的移出。按项目登记的检索记录（Phase 2）要人工检索，不设定期任务，每次打开待办时现算，到期前 14 天和已过期的都列出，提醒平台负责人重新检索 |
| **发布** | 程序检查和模型复核都通过的，自动写入知识库并立即生效，相关页面同时更新；在“待处理”中处理完的、手工录入通过检查的，同样立即生效 |
| **发布更新** | 官方查册和更正知识，先列入待发布的改动，由平台负责人在“发布更新”页确认后一起生效；任一记录检查不通过则全部不发布，知识库内容不变。发布前每一项都能撤回；提出以后记录又变了的，指明是哪一项，撤回重做。中途断电或停止服务的，没有生效的部分不会留下。以前提出、还没有发布的审定，仍可以发布或撤回。同一件专利同一国的查册，再次登记时替换还没有发布的那次。每次发布生成一个版本，包含其间自动发布的全部更新。拆开归并错的名称不用发布，确定后立即生效，记入修改历史，不提供恢复归并；客户自行查册和停用知识保存后立即生效，不写进知识记录 |
| **人工查看** | 任何内容都能随时与原文并排查看，可以报告错误，专利可以退回重拆；不看也不影响发布。看到的不是现在的内容时不能退回。退回重拆的由任务只拆这一件，其间标黄灯“未拆解”，不参与比对，原来的技术特征继续显示并注明；拆成后，只有旧技术特征用过的自动名称一并删去；重拆没有通过的仍保留，要用回原来的，在修改历史里恢复 |
| **待办** | 平台负责人登录后的首页，汇总待配置的项目、后台出错（含每日备份没有成功）、失败的任务、待处理、待查册、报错和待发布的改动（Phase 2 起另列已到期的项目检索记录），点开直接处理 |
| **待处理** | 只列要人处理的异常：没有取全或解析失败的专利、权利要求类型判断不了（由人选定类型，以后可在专利页改选或撤销，独立项有增减的重新拆解）、自动重拆或重新提炼后仍不通过、两次模型结果不一致、数值没有单位或没有来源。专利类异常先标黄灯发布，不影响同族其他专利；单条结论类异常处理后才发布。前几类由记录现查现列，处理好或自动补上后不再列出。未取到原文的不用人处理，不列，在专利页写明不能当作没有风险，可以重试或上传原件。页面按要做的事分组，由程序按没有通过的原因判断，有几种原因或认不出的归入“核对结论”；能由程序算出的先给出建议，如按引用句式建议权利要求类型、把分数写成小数，由人确认后才生效。各国原文不一致的，由大模型照另几国的原文各写一条，程序核对其中的数出自该国原文，没有写好的留空由人填；可以选一国为准，也可以各写一条。可能重复的，保留已发布的、换成新的或都保留；换成新的编号不变，人工录入、核对过或改过的不换。单条结论存在 `review_items`，可以修改或不收录，结论里的数须与数值一致，失效模式的严重度不由模型填，留空；专利不能不收录。处理人、日期和处理方式都留有记录 |

**专利与文档分两条处理流程**：专利依次为查找家族、抓取原文、解析权利要求、拆解技术特征、核对引文、复核译述、发布、归并零件名称、写摘要、提炼设计知识；论文、标准与手册依次为保存原件、提取文字、识别扫描件、拆成单条结论、检查来源与单位、复核设计知识、对应标准用语、发布、归并零件名称，规则见下文；设计基线和失效模式直接影响设计，返回给 Agent 时带上“采用前请结合实际工况确认”。各步骤用哪个大模型在页面分别设置，支持 OpenAI 兼容、Anthropic、Gemini 等接口，填写地址和密钥后，从对方给出的列表里选模型，测试通过才能保存，只改名称的除外，保存后也可以随时测试；密钥加密保存、不再显示，换了接口或地址须重新填写；没有设置模型的步骤停下并说明，写摘要和复核摘要除外，照常继续，见下文；都由服务端调用，只处理公开资料。拆解和提炼的结果都要复核，建议复核用另一个模型；用同一个时换会话复核，并标注“同模型复核”：专利记在记录里；设计知识的记录格式没有这一栏，存在采集库，在任务里显示。各步的检查规则由程序固定，不能在页面上关闭。

**论文、标准与手册的处理规则**：
- **读 PDF**：在单独的子进程里逐页读，读一页存一页，重启后接着读。每份最多 3000 页，单张图片最多 1 亿像素，一页最多 60 秒，子进程内存最多 3 GB。页数超过的整份不处理，提示拆开上传；其余只跳过那一页并写明原因。本机缺画图组件时停下说明；整份都读不出来的不保存，排除原因后重试从头再来。
- **扫描页**：逐页判断。没有文字层、文字是乱码、图片占一半以上页面，或有图片而文字不足 200 字的，算扫描页，转成图片由模型识别；各页重复的授权声明和水印不算正文，去掉后不足 200 字又有图片的也算。因此自带识别文字的扫描页会重新识别。没有扫描页的不用设置识别模型。文字页上有图片的，在任务里列出“图片里的文字没有识别”。模型标明看不清或没有识别出文字的页列在任务里，不从中提炼。
- **出处**：PDF 写文件的第几页，不是印在纸上的页码；HTML 写章节标题，同名的注明第几处，没有标题的写第几段；TXT 写第几行。位置由程序按引文在原文里的位置算出，不用模型给的。
- **核对**：引文逐字出自所标的页，只忽略空白差异，不得从数字、正负号或单位中间截断；数量在整页原文上读，再看引文包括了哪几个。数值和单位在引文里，结论、适用条件和对应措施里的数也要有出处；单位只换写法，不换算，英文全称和中文写法换成通用写法（如 newtons 写成 N），复合单位不能整个认出的照原文留着，不取前一半；除 mph 外，单独用英制的进入待处理；范围、公差和并列的几个数只在最后写一次单位的，都算有单位。硬度的标度（HRC、HRA、HRB、HV、HBW、HB）就是单位，写在数前面的（如 HRC58～62）也算；各标度不换算，HB 不当作 HBW，指标名称由程序带上标度，如“表面硬度（HRC）”；写明试验力的（如 600 HV30）进入待处理，不擅自去掉。上标读成乘方；小数用点还是逗号，按语种和资料里的实际写法判断。不通过的带着原因重拆。原文没有写单位、单位不在允许表内、数的写法分不清（如 1,234 是千分位还是小数、10 后面的上标没有识别出来）的，直接进入待处理。没有量纲的，原文须写明是比值、系数、数量等。公制后面括注对应英制单位的（如 121 °C（250 °F）），与原文成对的通过，指标只存公制，带公差的只与标称值配对；单独写英制的仍进入待处理。公式编号（如式(53)）不当作数值，但所引的页里须标有这个编号；公式里的符号（如 1.1 A sin ψ、2.25 m_n）不当作单位，系数和它所乘的整项须与原文相同。失效模式的对应措施须另带引文，原文没有写措施的直接进入待处理，不让模型补。
- **复核**：通过核对的，再由模型对照引文和所在页，判断原文是否支持结论、适用条件、数值和对应措施；方向或否定相反、条件张冠李戴、把可能说成必然、加入原文没有的内容，都算不支持。不支持的带着理由重拆，再核对、再复核。拆和改合计最多 3 次，仍不通过或没有给出复核结果的进入待处理。
- **处理不了的页**：对方不接受内容、拒绝回答或回答太长的，几页一起的先分开再试，单页仍不行的标为“没有处理”并写明原因，其余页照常发布，以后可以单独重试，已发布的不重复。网络、密钥、额度的问题停下整个任务；超时和对方出错也先停下，同一页第三次才跳过。一开始就接连 3 页都不行的，多半是模型不合适，停下说明，再重试才跳过。
- **判重**：前后几页都给出的，类型、说法、条件、指标和数值都相同才算重复；出自同一处原文、数值相同而说法不同的，进入待处理。
- **重新处理**：换了模型后，在任务里可以只重新识别不清的页，也可以整份重新处理：识别不清和没有处理的页再试，已有文字的页不重新识别，全部重新拆解、复核。原件和出处不变；写入以前原来的结论照常可用，中途停下的从停下的那一步接着做，没有做完时再点不会从头再来。复核时一并对照同几页以前的结论，指出是否说的是同一件事。只有很确定的才自动处理，其余交给人，按顺序取第一条符合的：
  - 与以前的某一条完全相同（类型、说法、条件、措施、指标、数值和单位；人改过的，改前改后都比；没有写明结论的不算）：不重复收录；
  - 通过了检查，复核指出是某一条已发布、没有人动过的（在待处理里选过“保持原样”“换掉”或“另存一条”的也算人动过，一条与几条已发布的有关的，几条都算），并且引自同一处原文、一段引文包含另一段，类型、指标和写到的全部数量都相同：自动换掉，编号不变。那一条这次又原样得出，或有几条都能换掉它的，一条也不换；
  - 复核指出与以前的某一条是同一件事，或引自同一处原文（同一页的两段引文有部分重叠也算：一段的结尾是另一段的开头，不短于 8 个汉字或 16 个字母；或有共同的片段，不短于 20 个汉字或 40 个字母。引文没有对上原文的，看批次相邻且引文或结论用字接近）：进入待处理，写明是哪一条、现在的状态（包括已停用）和内容；
  - 其余的，通过的发布，没有通过的进入待处理。

  以前的结论除了自动换掉的，一律不改、不关、不删，包括以前核对过、不收录、已删掉和还在待处理里的；从记录里删掉的编号不给别的记录用。换说法的都要人看一遍，所以待处理会偏多。与已发布的一条有关的，修改时须选定换掉它还是另存一条；不改则保持原样。换掉时只留住后来由人补充的来源、引文和故障现象，原来由模型写的以新的为准。那一条在这之后改过、核对过或审定过的，不能再换；已停用的先恢复再换。换掉以后没有内容再用到的自动名称一并从用语表删去，新的一条没有做成用语对应的沿用原来的用语，正式用语和已有处理决定的不删。
- **发布**：每份文件的结论写入知识库，每条都指向所在的页。原文引文和识别的全文只存采集库；结论、适用条件、对应措施与所在页或前后页的原文连续 30 字相同的算照抄，不计空白和标点，不发布。失效模式不填严重度，不要求写明部位。不从文档生成结构方案。
- **标准用语**：设计知识的记录格式没有用语一栏，对应关系只存采集库；没有现成名称的由模型取名，写入用语表后直接使用，与专利里的零件名称一起归并。归并或拆开以后，对应关系一起换；还有文档结论用到的名称，专利重拆时不删。

**写摘要**：每个家族由模型写一句话，写明用在什么产品上、保护哪一处的什么结构、起什么作用，存入家族记录的 `summary`。依据是同族各件的独立权利要求：共同的部分写一句，不超过 80 字；各件或各条保护的结构不同的，每种再用不超过 30 字点出，只差措辞、尺寸、数量或连接细节的不算不同。另一个模型对照权利要求复核，只拦两种：漏掉整种结构、工程师会因此漏选的，和写了权利要求没有的结构的；带原因重写一次，仍不通过的用最后一版，并附上复核指出的问题，一起返回给 Agent，不进待处理。不用原文代替，是因为复核过严时 42 个家族里有 3 个改用原文，清单从约 4,400 字涨到 10.8 万字，每次查询都要读。成员、权利要求类型或原文有变时自动重写。还没有原文的家族用标题代替，并注明“未取到原文”，照样返回。摘要只用来挑选，专利比对和放行不读它。发布不等摘要：还没有写好、没有设置模型或写摘要出错的，先用各件独立权利要求的原文代替，并注明“没有摘要”，照样返回，写好后自动换上；升级前已入库的家族由后台补写。

**新家族直接入库**：抓取只填专利号，取到后直接写入并发布，再逐件拆解，不等任何人选择。号码填错而抓到无关专利的也照常入库，查询时由 Agent 按摘要排除。

为彻底堵死“格式合法但拆错权利要求、漏拆独立权利要求、混入从属特征”的质检漏洞，增加**代码级原文结构断言**：
1. **整簇抓取（含实用新型与多管辖区）**：平台负责人先按检索式在各国官方库检索发明与实用新型，导出专利号清单，`crawler.ts` 再按编号逐件抓取，能力覆盖 `CN / US / JP / EP / KR / TW`，首期按试点客户的生产国与主要销售国抓取各国各自的授权文本及审查中（`PENDING`）公开文本；欧洲销售国同时抓取该国本国专利。Google Patents 只允许抓取单篇专利页，不允许自动搜索；抓取须限速、失败重试并留下记录，对方要求放慢时暂停整个数据源。优先取该国原文版页面，没取全的再换其他语言的页面和数据源；说明书仍不全的，权利要求照常发布，说明书只保留原文部分并标明不全。从同族清单出发，沿母案、分案、继续申请和部分继续申请关系继续查找，直到没有新成员；以“国别 + 申请号”去重，公开文本与授权文本归入同一条记录。EP 专利的各国译本和德国的授权公告（D1）归入该 EP 专利，不单独成条；国际申请不单独成条，只作提示；澳大利亚临时申请（A0）和英国只登记了申请的 D0 不单独成条，匈牙利的 D0 单独成条（依据见下文“只登记了申请的号码”）；只共用优先权而不同族的，列出但不收入。成员清单与已入库记录逐件对账：没取到原文的，其余成员照常处理和发布，该件也建一条记录，标黄灯“未取到原文”，查询时列出并在后台自动重试，取到后从它的页面继续查找；查不到申请号的暂用公开号编号，取到后更换；授权文本取不到的不用公开文本顶替；已入库的件出现更新的授权文本而暂时取不到时，保留原来的授权文本和已拆技术特征，取到后再替换并重新拆解（保留的若是公开文本，状态改为“状态不明”）；新文本里没有设计知识所引用的那一条时，也先保留旧文本并提示改引用，改好后自动更换；更正页（B8）、美国再审证书（C1，2001 年以前为 B1）和日本登记号（C）没有完整的权利要求，不用来拆解；页面把公开号误列在别的专利名下时不合并，只作提示；取到的某一件通不过记录检查时，只有它标为解析失败；清单里有、却连记录都没有的才报错，防止悄悄漏掉。
   **只登记了申请的号码（D0、A0）**：这类号码只表示登记过申请，本身没有公开文本。只作优先权的不单独成条，正式申请即使没有公开文本也列出，同一代码两种都有或查不清的保持原有做法。2026-12-24 核对结果如下，专利页取自 Google Patents，只作佐证；没有查过的国家不排除。

   | 号码 | 核对结果 | 做法 | 依据 |
   | --- | --- | --- | --- |
   | 澳大利亚 A0 | 临时申请，不授予权利，到期失效，只供后续申请要求优先权。官方编号规则写明年份后第一位为 9 的是临时申请，1 是创新专利，2 至 7 是标准申请。2002 年以前以 P 加一个字母开头的，未找到官方编号说明，依据是抽查的专利页。见到的 140 个 A0 号码全是这两种格式，另试 8 个标准申请和创新专利的号码，都没有 A0 页面。WIPO 手册只说 A0 表示公报公布的已提交申请，没有限定为临时申请，因此只排除这两种格式的号码 | 由收入改为不收入，其他格式的 A0 仍收入 | [IP Australia 编号规则](https://www.wipo.int/documents/d/standards/docs-en-surveys-ipo-practices-current-num-sys-au-001-comments_examples-ip_australia_-_patents.doc)、[临时申请说明](https://www.ipaustralia.gov.au/patents/how-to-apply-for-a-standard-patent/provisional-patent-applications)、[审查手册 5.6.9.8](https://manuals.ipaustralia.gov.au/patent/5.6.9.8-lapsing-of-an-application)、[WIPO 手册 7.3.2](https://www.wipo.int/documents/d/standards/docs-en-07-03-02.pdf)；专利页 [AU2003900123A0](https://patents.google.com/patent/AU2003900123A0/en)、[AU2021900050A0](https://patents.google.com/patent/AU2021900050A0/en)、[AUPP959399A0](https://patents.google.com/patent/AUPP959399A0/en) |
   | 英国 D0 | 两种都有：GB9912345D0、GB0012345D0 后来授权，另有 A、B 号；GB201020001D0、GB202100123D0 没有英国公开文本，只见用作优先权。WIPO 手册的英国代码表没有列出 D0。申请在公开准备完成前撤回的不公开 | 保持不收入；公开后的 A、B 号单独列出，不会漏掉 | [英国专利局审查手册第 16 条](https://www.gov.uk/guidance/manual-of-patent-practice-mopp/section-16-publication-of-application)、[WIPO 手册 7.3.2](https://www.wipo.int/documents/d/standards/docs-en-07-03-02.pdf)；专利页 [GB0012345D0](https://patents.google.com/patent/GB0012345D0/en)、[GB201020001D0](https://patents.google.com/patent/GB201020001D0/en) |
   | 匈牙利 D0 | 有正式申请：HU9700100D0、HU0500123D0、HU1000123D0 后来授权；也有 HU0300400D0、HU0600100D0、HU0900500D0 这样没有公开文本的。匈牙利专利局和 WIPO 手册的代码表都没有列出 D0 | 保持收入；与同一申请的公开、授权文本并为一条 | [匈牙利专利局代码表](https://sztnh.gov.hu/sw/static/file/A_99_Kodok_0910.pdf)、[WIPO 手册 7.3.2](https://www.wipo.int/documents/d/standards/docs-en-07-03-02.pdf)；专利页 [HU0500123D0](https://patents.google.com/patent/HU0500123D0/en)、[HU0900500D0](https://patents.google.com/patent/HU0900500D0/en) |

   欧洲专利局的种类代码对照表未能取得（Espacenet 帮助页拒绝程序访问），以上结论没有以它为依据。

   收入的申请只有 D0、A0 号码时，`parse_state` 记 `not_fetched`，门户显示黄灯“未取到原文”。读到过它自己的页面的，备注写“只登记了申请，没有公开文本”，`raw_file` 写明读到的页面，不算没取全，不进入重试，也不妨碍更新家族核对日期。它自己的页面没取到的（即使从其他页面得知了申请号），或已知有公开文本而没取到的，仍照常重试。以后公开的文本由“查找家族新成员”带出。
2. **代码级权利要求依赖树解析（`claim-tree-parser.ts`）**：
   在调用大模型拆解前，先用确定性代码解析各国权利要求全文的引用句式，**由代码算出总权利要求数与全部独立权利要求编号列表**（如 `US10278377B2 -> [1, 7]`、`EP3245868B1 -> [1]`）。句式按语种维护，至少包括：英文 `according to claim X`、`of claim X`、`any one of claims X to Y`；中文 `根据权利要求X`、`如权利要求X`、`如申請專利範圍第X項`、`如請求項X`、`如請求項第X至Y項`；德文 `nach Anspruch X`、`nach einem der Ansprüche X bis Y`；日文 `請求項X`；韩文 `제X항`；以及不写编号的 `one of the preceding claims`、`nach einem der voranstehenden Ansprüche`、`前述权利要求中任一项`。每条权利要求标为**独立、从属、引用其他主题或待人工确认**：引用了前面的权利要求、但保护对象不同的（如“包含权利要求 1 所述零件的整机”）属于第三种，须记录所引编号；提到其他权利要求但不符合已知句式的，以及原文前后主题不一致的，标为待人工确认，不得直接判为独立项；原文标明已删除的（如韩文 `삭제`、日文 `削除`）记为已删除，保留编号，不计入条数，也不参与比对；编号须从 1 起连续，缺号的标为解析失败，进入待处理；句式表上线前须用各国真实授权文本回归测试。大模型输出 YAML 后，代码硬断言独立权利要求数量与编号必须 100% 吻合，漏拆任意一条即不通过，自动重拆，仍不通过的标为未拆解！
3. **源子句逐词锚定与从属特征污染拦截（`verbatim-claim-auditor.ts`）**：
   要求每个拆解技术特征必须附带该条独立权利要求原文中的精确子句切片 `source_clause_quote`（代码做子串精确匹配校验：若 `source_clause_quote` 不在该条独立权利要求原文内，而在从属权利要求或说明书内，直接报 `DEPENDENT_CLAIM_POLLUTION` 错误并打回重拆！）。引文按顺序拼接须覆盖该条全文，防止漏技术特征。每段引文都要能单独读通：按原文顺序切开后有一段读不通的，如“具有与甲配合的至少一个乙”，算一个技术特征，写到的几项都写进译述，并分别对应标准用语；同样的句子在各条权利要求里拆法一致。拆解和复核用同一条规则，复核标出引文只有半句的，由程序与要接的那个技术特征合并后退回重写，其他权利要求里同样的半句一起合并；这样并成的一个，以后不再要求切开，又被切开的由程序并回。一个技术特征混了几项、可以再切开的，单独标出并退回，不与译述有误混在一起；最后一次只差切得粗细、译述和用语都没有问题的，半句由程序合并后照样通过，因为比对看的是整条权利要求的全部用语：没有择一写法的，粗细不改变结论；必备的零件与“甲或乙”写在同一个技术特征里的，至多由“缺少技术特征”变成“看具体结构”，不会漏报风险。改过的再复核时，附上以前的译述和意见，不能反过来又要求改回去。引文只是再次提到、同一条前面已经写过的零件，不要求再写它的用语，因为比对时看的是整条权利要求的全部技术特征。引文必须取自该国原文，公开网站上的机器翻译文本（如 Google Patents 的中国专利英文页）不能用于核对。核对通过后，写入的引文由程序从原文截取，技术特征编号由程序给出。`feature` 译述和所对应的标准用语由另一模型对照引文逐个技术特征复核，译述出现引文没有的结构、只在从属项出现的特征，漏掉或译错限定，主要结构没有对应的用语，或对应的正式用语含义、范围不符，即自动重拆；用语类型不参与比对，正式用语的类型不复核。复核须逐条写明是哪个用语、哪里不符，意见与结论对不上的，只就这几个技术特征再问一次，仍说不清的退回重拆，不当作通过；有意见对不上技术特征编号的，所问的全部再问一次，仍对不上的，所问的都不算通过。没有一条结论能用、也没有具体意见的，问题在复核本身，停下并标为未拆解。自动取的名称不够准确的照常通过，因为它只会得出“看具体结构”；疑问连同用语编号写入技术特征的 `term_doubts`，归并时一并交给模型参考。引文对不上的，由程序从头、从尾逐个比对，找出对不上的那一段，换成该条原文里对应的文字后退回，只重写这一段的技术特征、译述和用语；分界不在标点后面的，相邻的技术特征可能少抄了字，一并退回；抄自另一条相近的权利要求、只少一两个字的，引文往往仍是该条的一部分，所以按位置比对，不只看在不在该条里。其余技术特征当次就复核，没有通过复核的与引文对不上的一起改，已通过的保留。用语不在清单里又没有定义、译述不是中文的，同样只退回那几个。漏拆、多拆或重复权利要求的，整件重拆。重拆时附上没有通过的原因，每件最多拆 3 次，仍不通过的标为未拆解、写明原因并进入待处理，不再自动重拆，换了文本或由人点名时才重新拆；密钥、网络和回答中断等调用问题不算拆解失败，跳过这一件并列出，连续两件出错就停下；对方不接受内容的只跳过，不计入；已拆好的保留。程序和模型都不能保证标准用语对得准，对错会把“有风险”显示成“缺少技术特征”，因此保留人工查看、报错和按批抽检。每个技术特征同时对应到标准用语 `structure_terms`；没有现成用语的由模型取名，直接发布使用，用到它的技术特征只会得出“看具体结构”，不会因它判为“缺少技术特征”。同一家族逐件拆，拆后面几件时，已拆各件用到的自动名称附上原文例（每条最多两国，复核有疑问的不附），说的是同一个零件或关系、范围也相同的沿用已有叫法；正式用语不附原文例，仍只按它自己的含义和范围判断。模型取名的零件只沿用同一家族的；别的家族里模型取的零件名称不给拆解的模型看，程序也不因名称相同就沿用，一律另建，由归并对照双方原文判断。这是因为 2027-01-02 试拆 13 件专利，用语表里只放另一种产品的用语，有 1 个零件错用了那边同名但结构不同的；归并判断两组共 38 对跨产品的名称，没有一对并错。拆完以后再归并零件名称，规则见下文。只增加同义词的，不影响已有结论；用语的名称或所含零件有变、拆分或合并的，凡依据该用语的“无”得出的“不落入”全部重新核对。
   **归并零件名称**：标准用语是一个标准名称对应一个以上的其他名称，指的是同一个零件；只有一个名称的不算。全部自动完成，人只在发现归并错了时拆开，不看也不影响使用。
   - **只归并零件**：连接、位置、形状、尺寸关系、材料和功能的描述不归并；其中写到的零件名换成标准名称，换完以后类型相同、逐字相同的合成一条；
   - **两个模型**：每个家族拆解发布后，由拆解的模型在全库（删除品类模块以前在同一品类）里找出疑似相同的名称，再由另一个模型对照各自的原文逐对判断两次，两次都判为相同才算相同。上位与下位、整体与部分、多一项或少一项限定、“第一”与“第二”都不算相同，如“定位件”包含“定位螺钉”，两者须分开；
   - **一组里任意两个都要相同**：有一对判为不同、拿不准或没有判断过的，不能放进同一组。一个名称与几个互不相同的名称都判为相同时，先归同一家族各国的不同叫法；同一件专利里同时出现的两个名称多半是两个零件，排在后面；
   - **跨家族从严**：不同家族的两个名称，须能从双方原文看出结构和作用都一致，原文不足以确认的不归并；
   - **标准名称**：组里有人确认过的名称就用它，否则用专利件数最多的；定下后不随件数变化。归并只在那条用语上用 `same_as` 记下标准名称的编号，技术特征的记录不改，比对、查找和显示时由程序换成标准名称，原来的名称列为其他名称；归并不算确认，组里没有人确认过的，比对仍显示“看具体结构”，复核的疑问照样保留；
   - **拆开**：在“标准用语”页勾选不是同一个零件的名称，确定后立即恢复为单独的名称，原来用它的技术特征随之恢复；两边用 `apart` 记下，以后不再自动并回。归并期间才拆解或重拆的专利和文档，记下的就是标准名称，拆开后仍用标准名称，写错的须重拆。

   依据是 2027-01-01 用 5 个家族的 293 个名称所做的试验（没有写入知识库）：不加上述限制时归出 24 组，对照原文，20 组正确，1 组并错（跨家族的“蜗杆轴”），3 组存疑，存疑的都是描述；已知不同的 10 对全部判对。按上述规则留下 6 组零件，并错的一处会被“任意两个都要相同”挡住。样本小，有没有漏掉的还没有测出，以后抓取新家族时再验；归并只减少约一成名称，不能代替比对时核对原文。
4. **PDFium + sharp 高清剖面切片与标号对齐（`figure-cropper.ts`）**：使用 BSD/Apache-2.0 许可的 `PDFium` + `sharp` 完成 600 DPI 局部裁剪与零件标号词典核对。此项在 Phase 3 上线，此前直接显示专利原图。
5. **从专利提炼设计知识（`knowledge-extractor.ts`）**：以家族为单位，在技术特征拆解发布后另成一个任务，专利不等它；做不成或没有设置模型时，专利照常使用，任务单独重试。有一件始终拆不成的，拆好的发布后照常提炼。只自动提炼新建的家族；以前入库的，补到缺件、出现新成员或重新拆解都不提炼，用 `pnpm patents:knowledge` 点名开始，之后才随来源更新。
   - **提炼什么**：机理、失效模式、材料和公差取自说明书，同族只取一件，按英、中、日、韩的先后选，选定后只要还在就不换；规避参考取自各国独立权利要求的差异。只写原文说到的，没有就不写，不凑数；不生成设计基线和结构方案；
   - **谁来做**：模型起草；规避参考中“哪国缺少哪个技术特征”由程序对照技术特征记录得出，模型只负责写明去掉哪个结构，写到国家、专利号、是否侵权或能否规避的不通过。对每条正式用语逐国逐条判断：写了的，去掉后字面上缺少技术特征；没有写的，不因此缺少；用到自动取的名称、写的是上位用语、原文是“甲或乙”一类的择一写法、对应有疑问、类型没有确认、未取到原文、未拆解或解析失败的，写“不能判断”。外观设计不参与；
   - **自动检查**：每条附原文引文 `source_quotes` 和出处，程序核对引文逐字出自该件原文，数值与单位也须在引文里；结论里认得出是附图标号的退回重写，去掉标号，分不清是标号还是数量的直接进入待处理；规避参考须逐国写明，未取到原文或未拆解的国家写“不能判断”；复核模型再判断引文能否支持结论，规避参考只复核去掉的结构，不复核程序算出的各国结果。不通过的自动重新提炼，合计最多 3 次，仍不通过的进入待处理；原文没有写明对应措施的失效模式直接进入待处理，不让模型补；始终处理不了的段落跳过，列在任务里；
   - **对照同族各国原文（`compare-versions.ts`）**：引文逐字相符，也可能是那一国的文本自己写错了。取自说明书的结论通过复核后，再与同族其他国家的说明书对照，每国取一件，同一国的续案、分案不比。对应的段落由程序按附图标号、数值和前后位置找出；模型在其中摘抄同一处的原文，判断数值、单位、大小方向、所指的零件和位置是否一致；程序核对摘抄逐字出自该国原文，并另行比较结论里写到的数值，模型说一致而数值不同的也拦下。不一致的不自动发布，也不让模型改，进入待处理并列出各国原文，由人选定以哪一国为准，引文随之换成那一国的；没有给出结果的同样进入待处理。别国没有写到、或没有说明书原文的，照常发布并记进任务日志；以后才取到的说明书不回头对照。用复核设计知识的模型，不另设步骤
   - **发布**：通过的自动发布，可信程度写“专利披露，无实测数据”；规避参考另注明“未经专利代理人审核”。失效模式和设计基线写明“采用前请结合实际工况确认”；与已有结论完全相同的只补充出处，不重复建条；规避参考只有家族和用语都相同才算同一条；已有的那条以前核对过、审定过或有待发布的改动时不动它，只在任务里注明；复核认为意思相同而说法不同的，进入待处理，由人决定；
   - **随来源更新**：家族补到新成员、技术特征重拆或标准用语变更时，相关结论标为“来源已变”并自动重新提炼。只看所引的原文和比对结果有没有变，别处改动不重做；说明书只提炼新增的句子。以前的核对和审定，内容没有变的保留，变了的去掉。人更正过的不覆盖，新的内容进入待处理，修改时就地换掉，不改则保持原样；进入待处理以后，那一条又有人改过、核对过或审定过的，不能再换，程序撤回出处的不算，草稿里一并去掉；来源不再支持的不删，标为“来源已变”并进入待处理；人从记录里删掉的不再写回。还没有发布的，来源没有了先收起；来源恢复原样的，收起的接着用，因此进入待处理的自动关闭，都不再调用模型，同一版来源只处理一次。程序补充、撤回出处不算人改过，撤回只删自己补的；自动更新时保留别的家族补的和人写的出处，说法有变而别的出处仍支持原来说法的，进入待处理。处理待处理项时，草稿已经换过的拒绝，提示刷新。Wiki 页面在同一次写入里更新，附逐字引文，来源变了的加上“来源已变”。
6. **设计知识入库检查**：论文、手册、标准和专利中的结论逐条记录，写明来源、适用条件、数值与单位、可信程度；没有来源、或有数值没有单位的不入库。用于程序判定的设计基线与失效模式，须经研发负责人核对后才生效。
7. **受控 Wiki 编译器（`weaver-linter.ts`）**：只从记录编译。《分国别专利状态矩阵》《形态学选型表》和来源阅读页由程序直接渲染；机理对比、竞品演进等综合页由大模型撰写（Phase 3 上线），每条结论须标注记录编号，如 `[US15450987#1]`，没有编号或编号不存在的不予发布。页面保存所引记录的校验值，与记录在同一事务里更新，不能单独修改，因此没有过期的页面。页面不含客户查册和本地停用，由门户叠加；生成 **3–5 个判别问题**供门户排序使用（Phase 3 上线）；检测到公开源法律状态变化时仅写入待查册提醒日志，**绝不自动转为白灯**。

### 3.5 100% 品类无关的 PostgreSQL 16 数据表（支撑全生命周期回流）
平台数据库彻底剥离任何特定产品的专属物理列名，采用 **23 张跨品类通用核心表**（领域专属定量参数存为经领域 `domain_schema.yaml` 校验的 `JSONB`，配合 `PGroonga` 全文与 GIN 索引）。每家客户一套数据库，所有客户表结构相同：

| 层次 | 表名 | 数据归属 | 核心职责（100% 品类无关） |
| --- | --- | --- | --- |
| **公开与通用知识层** | `patent_documents` | 由记录整理 | **专利表**：每个申请一条（编号 `doc_id` 为国别加申请号），记录所属家族、标题、权利人、`patent_right_type`、全部公开与授权文本编号、拆解所用文本及语种、母案与分案关系、所属家族的摘要、说明书全文、拆解状态、拆解没有通过的原因和是否同模型复核 |
| | `patent_rights` | 由记录整理 | **法律状态表**：每个“专利 × 国家”一条，记录公开源状态、灯号、预计到期日、查册人与查册日期；EP 专利每个生效国一条；没有查册人的不能存为白灯 |
| | `patent_claims` | 由记录整理 | **权利要求表**：每条权利要求一条，保存原文、类型（独立 / 从属 / 引用其他主题 / 待人工确认 / 已删除）、所引权利要求、技术特征拆解 `elements (JSONB)`（含对应的标准用语）和内容校验值（不含标准用语，用语变更按 3.4 节处理），配 `PGroonga` 多语种全文索引（按术语记录扩展上下位词） |
| | `design_knowledge` | 由记录整理 | **设计知识表**：每条结论一条（编号 `record_id`），类型含机理、设计基线、材料、公差、失效模式（DFMEA）、规避参考、术语和结构方案；记录来源、适用条件、定量结论的 `metric`、`value`、`unit`、可信程度、核对人和核对日期；从专利提炼的另记逐字引文和来源是否已变；失效模式另记严重度、适用的结构、要求的对应措施和故障现象；结构方案另记所含的标准用语和相关记录，各国结果由程序得出，不入库；支撑跨品类定量参数区间查询 |
| | `domain_vocabularies` | 由记录整理 | **标准用语表**：全库共用一套，记录标准用语（标准名称、其他名称、所含零件）和故障现象的中文名，与专利和设计知识同时更新；用于按上位词扩展检索 |
| | `wiki_pages` | 由记录整理 | **Wiki 页面表**：由以上记录编译的页面，保存所引记录的编号与校验值，供导航、阅读与全文检索；不作为专利比对和放行的依据 |
| **客户工厂与规则层** | `factory_capabilities` | **客户** | 客户工厂的工艺红线（跨品类与品类专属）、设备与检测能力、可用外协的能力与成本、良率与工序成本，按版本保存数值、约束级别、签批人和生效时间 |
| | `domain_overrides` | **客户** | 客户对领域包默认规则的调整，如目标权重、实测仪器与判定基准，以及本地停用的设计知识（记停用人和日期）；升级时保留。目前只实现停用知识一种。客户自行查册和报告的错误另建表，见表后说明 |
| **基准与模拟层** | `benchmark_products` | **客户** | `domain_id`, `model_id`, `commercial_specs (JSONB)`, `teardown_measured_specs (JSONB)`（拆机实测基准） |
| | `simulation_runs` | **客户** | `candidate_id` 或 `test_id`, `run_type`（设计尺寸 / 公差极限 / 实测尺寸 / 历史导入，后两种不能用于放行；历史导入可以不关联方案。人员按程序计算清单算出的结果属于前两种）, `params_hash`（参数校验值）, `domain_id`, `solver_id`, `solver_version`, `credibility_tier` (`Tier-1..4`), `input_params (JSONB)`, `output_metrics (JSONB)`, `artifact_paths (JSONB)` |
| | `calibration_factors` | **客户** | **校准系数表**：由程序根据同一版各台样机及对照样机的模型误差计算，按求解器版本和指标保存系数；有对照样机时，系数随所改的参数变化，没有时只能修正整体偏差；同时保存各台之间的离散程度、适用的结构与工况范围、来源样机；研发负责人确认后启用，旧版本保留 |
| **正向设计全生命周期闭环层** *(新增)* | `design_briefs` | **客户** | **目标书表**：按项目（`project_id`，立项时由工作台生成）和版本保存原始业务目标与《产品工程定义书》的全部内容；研发负责人确认后锁定，改动即生成新版本 |
| | `design_candidates` | **客户** | **候选方案表**：每套候选方案一条，保存所用目标书版本、来源方案、结构清单 `structure_list`、全部参数、材料与镀层、尺寸链、失效模式的对应措施，以及由程序计算的参数校验值 `params_hash`；保存后不可修改，结构清单只允许按 4.2 节追加写明“无”的条目 |
| | `design_revisions` | **客户** | **方案版本谱系表**：记录项目、`revision_no` (`v1, v2...`)、锁定的一套主推方案（`candidate_id`）与备选方案、对照样机方案的编号、图纸索引与核对结果、当前生命周期状态，以及由程序写入的成熟度等级与批准记录 |
| | `scheme_evaluations` | **客户** | **指标评价表**：每个候选方案的每个指标一条，记录计算值、是否及格、是否达标、得分、可信等级，以及对应的模拟记录、公式版本与校准系数版本 |
| | `fto_comparisons` | **客户** | **专利比对表**：每个“候选方案 × 专利 × 国家 × 权利要求”一条（从属权利要求除外，范围见 4.2 节），记录逐技术特征结论（落入 / 不落入 / 无法判断，其中复核不一致的单独标明）、依据原文与处理结果；“不落入”须指明缺少哪个技术特征，否则记为“无法判断”。每条绑定权利要求的内容校验值，原文或技术特征一改，结论即失效；同时记录所依据的特征编号与参数、复核结果，以及沿用自哪个方案 |
| | `patent_search_records` | **客户** | **检索记录表**：每次检索一条，记录所属项目、国家、覆盖的部位（从目标书的部位中勾选）、检索式、数据源、检索日期、官方库核对结果、核对人与有效期，只用于打样和开模的放行；不进知识记录、不随知识导出，查询知识时不读 |
| | `review_findings` | **客户** | **审查问题表**：记录红军与规则校验发现的问题、严重程度、处理方式和关闭依据 |
| | `decision_records` | **客户** | **工程决策记录表（ADR）**：记录路线分叉自主拍板依据、红军打回修改前后对比、未填红线受限声明、以及研发负责人人工改参/覆写理由 |
| | `workflow_runs` | **客户** | **流程与任务表**：记录当前步骤、已用轮次与预算、后台任务状态和断点，服务重启后据此继续 |
| | `prototype_test_results` | **客户** | **实测记录表**：每条有 `test_id`，绑定样机的 `revision_id` 与台号 `unit_no`（对照样机另记其 `candidate_id`），或故障件的 `case_id`，每台样机单独一条，按领域 `metrics_and_test_methods.yaml` 记录由人员录入的实测尺寸与台架数据；样机按设计尺寸和按实测尺寸各模拟一次，分别计算**模型误差与加工误差**，驱动下一版 `v2` 方案修正 |
| | `failure_cases` | **客户** | **结构化故障案例表**：每条有 `case_id`（由工作台登记时生成）和状态（处理中 / 待验证 / 已验证），记录产品结构与参数、失效现象、工况、根因与整改方案；只有“已验证”的案例用于检索与 DFMEA 补充 |
| **文档层** | `documents` | **客户** | 图纸、检测报告、8D 原件、模拟结果文件的索引：存放路径、校验值、关联项目与访问权限 |

*(知识记录另有三张表，是以上知识表的依据：`library_records` 全部记录的现有内容、`library_history` 修改历史、`library_state` 当前修订号与整理时所用规则的校验值，表定义在 `library-schema.ts`。)*

*(另设七张辅助表，都归客户：`redline_proposals` 专存待研发负责人确认的红线新增/修改提议；`users` 保存账号、角色和密码的校验值；`user_sessions` 保存登录会话（只存令牌的校验值）、所属账号和过期时间，停用账号或重设密码时删除；`access_tokens` 保存第三方工具的接入令牌（只存校验值）、所属账号、停用时间和调用记录；`error_reports` 保存报告的错误（内容类型与编号、报告时的内容校验值、描述、报告人与日期、处理状态和说明）；`setup_state` 保存首次配置有没有完成和初始化码的校验值；`customer_register_checks` 保存客户自行查册的结论，每个“专利 × 国家”一条，记录结论、登记簿、查询编号、查册人、日期、备注和登记时该件的全部公开号。除 `redline_proposals` 外的六张和 `domain_overrides` 在 Phase 1 先建。`users`、`setup_state`、`error_reports`、`customer_register_checks` 和 `domain_overrides` 各自独立，`user_sessions` 只指向 `users`，表定义在 `customer-schema.ts`，不加指向知识表的外键，重新导入知识时不读也不写，专利换了编号的在查询时对应，知识库里已移除的专利，其查册结论仍保留。)*

*(采集、处理和发布另有二十二张表：`data_sources` 数据源、`raw_files` 抓取原件索引与校验值、`patent_pdfs` 另存的专利 PDF 与没有取到的原因、`uploaded_files` 上传原件与外部出处索引、`ingest_jobs` 采集与处理任务、`job_logs` 任务每一步的结果、`fetch_attempts` 每次请求的结果、`pending_fetches` 没取全的专利何时重试、`review_items` 待处理的单条结论、照各国原文写好的说法和处理记录、`model_settings` 大模型、`model_steps` 各步骤选用的模型、`schedules` 定期任务、`legal_status_checks` 公开源最近一次的法律状态、`background_problems` 后台没有做成的排队和发布、`document_pages` 论文、标准与手册逐页的文字、`document_conclusions` 从中拆出的单条结论和原文引文、`record_changes` 待发布和已发布的改动、`releases` 每个版本的发布人和时间、`knowledge_extractions` 从哪些家族提炼设计知识和做到了哪里、`extracted_conclusions` 从专利提炼的单条结论和所依据的原文、`term_verdicts` 两个零件名称是不是同一个零件的判断、`scanned_terms` 已经找过有没有相同名称的零件。大模型密钥加密后存入 `model_settings`，加密用的主密钥 `MODEL_KEY_SECRET` 只放服务端环境变量，丢失后须重新填写各密钥。表定义在 `collection-schema.ts`，迁移单独放在 `migrations/collection`。它们只管理过程，知识以 `library_records` 为唯一依据。)*

---

## 四、模块二：通用确定性工程引擎与领域求解器插件宿主（`packages/engine`）

### 4.1 领域求解器宿主与模拟硬门槛纪律
平台 `packages/engine` 仅定义统一的 `DomainSolverPlugin` 接口契约与可信等级校验，具体实现来自领域包 `domains/<domain_id>/solvers/`，或安装在客户环境的客户插件：
- **三路适配机制**：求解器可通过 `LegacyFileAdapter`（导入历史存量模拟文件）、`ExternalApiAdapter`（主动防腐适配外部模拟软件团队提供的实际 API）或 `Tier1Prescreener`（初等公式包络粗筛）接入。
- **模拟接通硬门槛（取消“模拟或初等几何二选一”放水）**：平台根据 `solver_manifest.yaml` 强校验求解器可信等级——若当前子构型仅跑通 `Tier-1` 初等几何粗筛、尚未接通 `Tier-2` 专业领域模拟软件（或未导入对应模拟复核文件），系统**仅允许输出架构拓扑选型与公差概念方案，禁止输出标记为“可用于详细图纸/开模”的微观几何定值参数**。接通 `Tier-2` 只是必要条件，能否打样或开模按 4.3 节判定。**可信等级按指标认定**：一次模拟只能证明它算出的指标，不能带动其他指标升级。
- **模拟能力的来源**：① 客户已有的模拟软件，通过客户插件接入；② 产品自带求解器。两者使用同一套 `DomainSolverPlugin` 接口，可以互换。首期接入现有的自研齿轮模拟软件，先按客户插件实现；以后要随产品提供时，移入领域包即可，平台代码不变。**两种来源都没有的客户只能得到概念级方案，界面须明确提示。**
- **客户插件的登记与定级**：插件自带清单，在客户环境登记，不改领域包。领域包提供一组标准算例；插件算例通过并经研发负责人确认后，才能认定为 `Tier-2`，否则按 `Tier-1` 处理。
- **先确认能否自动调用**：Phase 2 准备期间确认首期接入的模拟软件能否由程序批量启动、传参并取回结果（API、命令行或批处理均可），以及许可证是否允许，并测出单次耗时，据此确定模拟次数上限；品类选定后，再把软件输出与领域包的指标表逐项对照，缺少的指标须另有算法或求解器，否则达不到参数级。同时确认首期部位至少有一项关键指标能算出不同结构的差别，否则各路线只能靠成本和重量分高低，须换部位或补求解器。若只能人工导入文件，5.2 节的自动寻优改为“Agent 定搜索范围 → 程序生成计算清单 → 人员批量计算 → 导入结果”，Phase 2 的范围与验收随之重定。

### 4.2 跨品类通用确定性计算与校验引擎
1. **通用公差链求解器（`tolerance-stackup.ts`）**：支持任意机械装配尺寸链的极值法 $\Delta_{\text{worst}} = \sum |s_i \cdot t_i|$ 与均方根法 $\Delta_{\text{rss}} = \sqrt{\sum (s_i \cdot t_i)^2}$ 计算，并计入客户工厂能力中的表面镀层/氧化膜厚度与热膨胀。固定偏移按方向直接加减，不进入均方根。
2. **双层工艺红线校验器（`redline-validator.ts`）**：按 `factory/` 与 `domains/<id>/domain_redlines.yaml` 的条目定义，读取客户在 `factory_capabilities` 中已签批的数值，执行不等式与集合断言（目标书允许外协的工序，按外协能力判断并归为 L3，外协能力未填的按未填红线处理），输出 **L1 / L2 / L3 产线落地分级**；遇到 `null` 未填项时输出 `CONCLUSION_LIMITED_BY_UNFILLED_REDLINE` 标签（不阻断流程，强制写入报告受限说明）。
3. **方案结构清单（`structure_list`）**：专利看的是零件、连接和相对位置，只有参数无法比对，所以每套方案都要逐条写明零件、连接关系、相对位置和尺寸关系（如“第一组齿宽于第二组齿”），每条有特征编号，使用标准用语。用语编号全平台唯一，以数据库的用语表为准，领域包只引用编号，加载时发现编号不存在的报错；标准用语里没有的新结构直接用文字写明，不影响登记：
   - 沿用机型中与设计部位相连的零件也要写入，标为“沿用”，否则涉及整机的权利要求无法判断；
   - 确定没有的结构写明“无”，表示该用语包含的具体零件一个都没有；清单没有写到的一律按不清楚处理，不能当作没有；
   - 必填项只取关键结构：专利拆解时每个技术特征已对应到标准用语（3.4 节），由程序按涉及的权利要求条数从多到少排出，只统计没有判为“与方案无关”的家族，部位与标准用语的对应取自领域包，研发负责人核定，每个部位不超过 30 项（初始值）；登记方案时逐项写明有、“无”或实际采用的不同结构；
   - 其余结构在比对时再问：仍为“无法判断”的权利要求所缺的结构，由程序按标准用语合并去重，附上权利要求原文，一次列成待补问题，回答“无”须针对原文的整个范围；由方案登记人（设计 Agent，会审时为工程师）补录一次，不占修正轮次。只补“无”的，追加到原方案的清单，原有条目不可修改，只重查“无法判断”的格；补了具体结构的，按结构修改登记为新候选方案；
   - 尺寸关系由程序按当前参数计算，结果变了即视为结构有修改。
4. **分国别全量专利与实用新型筛查器（`fto-screener.ts`）**：输入 `manufacturing_countries + sales_jurisdictions`，从 PostgreSQL **全量取出**对应管辖区**除白灯以外的全部**发明与实用新型及其技术特征记录，尚未拆解或解析失败的也列出，不按品类和部位筛选，外观设计只列出件数；灯号以知识库为底，叠加客户自行查册的结论，零截断送入红军核验与门户展示。
   对进入审查的每套候选方案，由程序列出“专利 × 国家 × 权利要求”比对清单，权利要求取独立、引用其他主题和待人工确认三类：国家取自目标书，库里这些国家的专利全部列入。为控制比对数量，与方案既不是同一种产品、又没有共同结构的家族，可以整个记为“与方案无关”，不再逐格比对，条件是：① 比对模型和复核模型只依据各件独立权利要求的原文分别判断，都判为无关，并写明依据的权利要求编号和方案里没有的结构；摘要只用来排序，不作依据；只有一款模型时换会话复核并注明；② 家族里有未取到原文、未拆解、解析失败或类型待确认的件，不得判为无关；③ 方案清单、家族成员或权利要求原文有变的，重新判断。有一个拿不准的照常比对。记为无关的逐个列出，研发负责人可以改为比对；EP 专利按生效国逐国列出，尚未拆解的专利也占一格并记为“无法判断”。待人工确认的权利要求在确认前记为“无法判断”。引用其他主题的权利要求，经人工确认包含所引权利要求全部特征后，由程序沿引用关系追到最终的独立权利要求，这些独立权利要求全部“不落入”时直接判为“不落入”。
   - **比对依据**：逐技术特征对照结构清单，记录所依据的特征编号；技术特征涉及具体数值的，另记所依据的参数。判为“不落入”必须指出缺少的技术特征，以及清单中与之不同或写明“无”的条目，做不到的记为“无法判断”。比对以权利要求原文和技术特征为准，标准用语只用来汇总必填项和提问；引用“无”来判“不落入”时，须核对该用语的范围不小于权利要求原文的范围，否则记为“无法判断”。
   - **复核**：判为“落入”的，由另一款模型在独立会话中重新比对，两次一致才记为“落入”；不一致的记为“无法判断（复核不一致）”，单独列出，不能只凭研发负责人的依据接受，须由外部专利代理人确认；只有一款模型可用时换会话复核并注明。
   - **结论沿用**：结构清单不变、只改尺寸的新方案，由程序沿用原结论和人工处理结果，依据的参数有变的格除外。清单有任何增加、删除或修改的，“不落入”和“无法判断”的格全部重新核对，“落入”的格在所依据的特征有变时重新比对。重新核对后，结论、所依据的条目和判断不了的技术特征都没有变的，原来的人工处理结果继续有效，不用重做。
5. **方案评价器（`scheme-evaluator.ts`）**：按目标书逐项计算指标、成本、重量和综合得分。每个指标换算成 0–1 分：及格值为 0，目标值加余量为 1，中间按比例，再高不加分。余量只用于模拟指标，向更好的方向加，取校准后剩余的误差加单台差异，还没有数据的取目标值的 10%（初始值），避免方案贴着目标线、样机稍有偏差就不达标；重量、成本等用公式计算的指标，余量由领域包规定；实测值计分时不加余量；任一指标低于及格值，按不满足硬约束处理；本方案所说的指标“达标”，均指达到目标值，及格值只用来淘汰。综合得分为各项乘以权重后相加，同分时先比权重最高的指标的实际数值。不按候选方案之间的相对高低换算，否则多加一个方案就可能改变其他方案的名次。指标算法由领域包提供，工序成本取自 `factory_capabilities`，模拟指标只读取 `simulation_runs`，并套用适用范围内已启用的校准系数，原始值与校准值都保留。违反可计算硬约束（含已签批的 `HARD_STOP` 红线与公差链）的方案直接淘汰，不参与排序；超出自有产线能力、但目标书允许外协的方案予以保留，标为 L3，按外协能力与成本计算；专利约束在模拟之前先查（5.2 节 Step 3）。指标不全时，只用各方案都有的指标比较，标为“初评”并列出缺项；初评可用来选概念路线，不能作为参数级及以上的依据。相同输入必须得到相同结果。
6. **批量寻优器（`batch-optimizer.ts`）**：Agent 选定结构路线、设计变量和搜索范围，由程序批量搜索：先用 `Tier-1` 粗筛，再对少量候选做 `Tier-2` 模拟，全程排除违反可计算硬约束的方案，按评价器结果排序。最后 2–3 套方案再对关键尺寸的公差极限组合补充模拟，以较差的结果评分。模拟次数按样机轮次计算（v1 一轮、v2 一轮），每轮不超过目标书上限，同一轮内出图改参即使形成新版本，也不重新给次数；开始搜索前先预留公差极限复核、2 轮打回修改、出图改参、对照样机和按实测尺寸重新模拟所需的次数，其余才用于搜索。上限连预留都不够的，在研发负责人确认目标书之前提示。搜索过程存档，可重复运行。

### 4.3 方案成熟度与放行关口（`maturity-gate.ts`）
成熟度由程序按下表判定，缺任一条件即停在上一级，Agent 不能自填或改写。关口只读取数据库中的记录，且评价、模拟、图纸和样机实测都必须对应同一候选方案的同一组参数，参数一改，这些结果不再有效；专利比对结论按 4.2 节的规则沿用或重新比对。

| 成熟度 | 程序判定条件（逐级累加） | 可用于 | 批准人（均为客户方） |
| --- | --- | --- | --- |
| 概念级 | 通过 `Tier-1` 粗筛 | 内部比选 | 无需批准 |
| 参数级 | 目标书的每个指标都有计算结果，且可信等级不低于该指标的要求；需要 `Tier-2` 的指标实算收敛，并完成公差极限复核；必算尺寸链齐全且通过，已填实的 `HARD_STOP` 红线无违规（允许外协的工序按外协能力判断） | 方案评审、结构细化、出图 | 无需批准 |
| 可打样 | 目标书硬约束全部满足，涉及的红线全部填实并签批，无未关闭的阻塞问题；生产国与主要销售国都有本项目的检索记录，覆盖全部重新设计的部位、核对一致且未过有效期，比对清单逐格有结论；“无法判断”的格、记为“与方案无关”的家族、没有检索记录的国家和部位（含沿用部位）已逐项列出，并由研发负责人填写依据后接受，其中复核不一致的须有外部专利代理人的确认；首次打样已填写外部专利代理人对打样风险的确认结果；图纸和结构清单与方案核对一致 | 样机打样（对照样机按表下规则判定） | 研发负责人 |
| 可开模 | 样机实测达到目标书的验收标准；生产国与全部销售国都有本项目的检索记录，覆盖目标书的全部部位（含沿用部位）、核对一致且未过有效期，红灯与黄灯专利逐格有结论，没有未处理的“落入”或“无法判断”；记为“与方案无关”的家族已全部列出，由研发负责人填写依据后接受，并交外部专利代理人查看；外部专利代理人已查官方登记簿并出具书面意见，外观件已单独检索 | 开模投产 | 研发负责人 |

- **检索记录**：只有准备打样或开模的项目才登记，写明项目、国家、检索式、数据源和检索日期，从目标书的部位中勾选这次覆盖了哪些，并与官方库核对；同一国家可以分几次登记，由程序合并计算，没有覆盖的部位逐个列出；核对不一致或超过有效期（初始值 90 天）的不算完成。它只用于放行，平时查知识不需要登记。
- **打样的专利要求低于开模**：样机只用于内部测试，不销售、不展示、不送样。其余国家和检索范围在打样期间同步补查，补查发现“落入”的按阻塞问题处理，改了设计的须重新打样。
- **对照样机单独判定**：对照样机故意改动参数，只用于测试和校准，不能作为开模依据。须满足安全底线、已签批的红线、必算尺寸链、专利结论和图纸核对的要求，并有设计尺寸的模拟结果；不要求指标达到及格值，也不要求公差极限复核。
- **指标的可信等级要求**：最低要求由领域包的 `metrics_and_test_methods.yaml` 规定，目标书只能提高，不能降低。
- **阻塞问题**：由程序直接认定，包括违反硬约束或 `HARD_STOP` 红线（允许外协的工序按外协能力判断）、必算尺寸链不通过、专利比对经复核仍为“落入”，以及适用于该方案结构、严重度达到领域包规定等级的失效模式没有填写对应措施（措施是否有效由红军审查）。是否适用由程序按失效模式写明的标准用语和结构对照方案清单；没有写明的不能当作不适用，由红军逐条判断，判断前不能放行。红军可以增加阻塞问题或调高级别，不能调低。专利比对为“无法判断”的不触发自动改版，留给研发负责人处理。
- **图纸核对**：首期由工程师按参数包和结构清单出图，上传图纸和 CAD 导出的关键尺寸表并绑定方案版本，由程序按公差逐项核对尺寸；工程师再逐条确认结构清单（含写明“无”的条目）与图纸一致，出图时新增、取消或改动的零件和连接都要登记。出图时改了参数或结构，须登记为新候选方案、形成新版本并重新评价，专利结论按 4.2 节的规则沿用或重新比对；图纸改版后须重新核对。
- **问题关闭**：Agent 改了设计即为新候选方案，须重新审查。不改设计的，由研发负责人在工作台处理并填写依据；其中专利比对为“落入”的，研发负责人认为是误判时，须指出结构清单哪一条或哪个技术特征记录有误，改正后才重新比对；指不出错误的，不能靠重新比对关闭，必须有外部专利代理人的书面意见。违反硬约束、`HARD_STOP` 红线或必算尺寸链不通过的，不能人工关闭，只能修改设计、红线或目标书后重新校验。Agent 不能关闭问题或改写比对结论。
- **知识更新后**：尚未开模的项目，比对清单自动补上新增、状态变化或技术特征有修正的专利，补上的格没有结论前不能放行开模；属于生产国或主要销售国的，也不能放行打样。

---

## 五、模块三：自主设计全周期闭环编排与品类无关 MCP 接口

### 5.1 100% 品类无关的核心服务工具集（`packages/server`）

**除登记草稿、方案、补录和搜索范围外，涉及项目的工具只接收编号**：目标书、候选方案、国家清单和校验结果都由服务端按编号从数据库读取，Agent 不能在参数里改写。每次调用都由服务端检查当前步骤、轮次和预算，不符合的拒绝执行。耗时的模拟与寻优在后台运行，完成后由程序继续流程。

| 分类 | 领域中立 Tool 名称 | 核心输入 | 核心输出与职责 |
| --- | --- | --- | --- |
| **知识导航与检索** | `navigate_domain_wiki` | `entry_type`, `slug` | 读取 Wiki 目录、结构方案页、痛点形态学矩阵页或综合页，返回正文与所引记录编号 |
| | `query_domain_evidences` | `metric_ranges`, `pgroonga_query` | 查全部设计知识，不按品类和部位筛选；基于 `PGroonga` 与 `JSONB` 检索 `design_knowledge` 中的机理、设计基线与失效模式，以及已验证的 `failure_cases` |
| | `fetch_jurisdiction_fto_set` | `brief_id`（情报查询时改用 `countries`）, `keywords` | **零截断全量取出**生产国与销售国除白灯以外的全部发明与实用新型：先返回全部家族的摘要清单与总件数，写明“请看完全部摘要再挑选”，清单分页时写明还有几页没读，技术特征按编号分批读取，避免一个大家族占满模型上下文；同时返回范围说明（见下文）。结果供设计参考，放行以比对清单为准 |
| | `get_source_evidence_detail` | `doc_ids` 或 `record_ids` | 按编号读取专利或设计知识记录：权利要求原文与技术特征、说明书、法律状态、来源与附图 |
| | `query_benchmarks_and_history` | `domain`, `sub_architecture`, `filter_json` | 检索本客户的拆机数据、历史模拟记录与过往项目 `prototype_test_results` 实测残差 |
| **目标与方案登记** | `draft_engineering_brief` | `project_id`, `brief_content` | 提交《产品工程定义书》草稿并返回 `brief_id`，由研发负责人在工作台确认并锁定后才能进入设计 |
| | `answer_structure_questions` | `candidate_id`, `answers` | 补录比对时提出的待补问题，只接受写明“无”的条目并追加到原方案；要补具体结构的，用 `save_candidate_scheme` 登记新候选方案 |
| | `save_candidate_scheme` | `brief_id`, `structure_list`, `parameters`, `dimension_chains`, `countermeasures` | 登记候选方案并返回 `candidate_id`；结构清单缺必填项的拒绝登记，对适用的失效模式按记录编号逐条填写对应措施；改动参数即生成新候选，不覆盖原记录 |
| **计算、模拟与校验** | `prescreen_feasible_candidates` | `brief_id`, `search_space` | 动态调用领域包中的粗筛器排除明显违反物理包络的参数区间 |
| | `optimize_scheme_parameters` | `candidate_id`, `search_space` | 调用批量寻优器搜索参数，返回按得分排序的候选方案与已用模拟次数 |
| | `execute_domain_solver` | `candidate_id` 或 `test_id`, `solver_id`, `mode` | 调用产品自带求解器或客户插件；填 `test_id` 时按实测尺寸模拟，结果只用于校准和排故；返回归一化指标摘要与**求解器可信等级标签（`Tier-1..4`）** |
| | `calc_tolerance_stackup` | `candidate_id` 或 `test_id` | 按登记的尺寸链与镀层（缺少必算尺寸链时报错），调用平台通用极值/RSS 公差链引擎核算装配间隙余量 |
| | `evaluate_candidates` | `candidate_ids` | 调用方案评价器，返回各指标、成本、重量的计算值、达标情况、可信等级与综合得分 |
| | `validate_redlines_and_fto` | `candidate_id` | 校验客户已签批的工艺红线（输出 L1/L2/L3 产线分级与未填项受限警告），并生成该方案的专利比对清单，已有结论可沿用的格不再列为待查 |
| **独立红军与实物闭环** | `run_isolated_redteam_audit` | `candidate_ids`, `scope`（专利比对 / 失效审查） | 利用 `pi-agent-core` 拉起无历史包袱的独立上下文会话，按比对清单逐件比对专利（模拟之前），或执行物理失效挑刺（寻优之后）；结论由服务端写入 `fto_comparisons` 与 `review_findings` |
| | `commit_revision_and_adr` | `candidate_id`, `decisions` | 以该方案为主推方案锁定新版本（`design_revisions`），返回 `revision_id`，并归档工程决策记录（`decision_records`）；状态与成熟度由程序写入，不接受传入 |
| | `ingest_prototype_feedback` | `revision_id` 与 `unit_no`（对照样机另填 `candidate_id`），或 `case_id`, `measured_dimensions`, `measured_metrics`, `failure_report` | **实物闭环入口**：仅供人员在工作台提交，不注册给 Agent；录入实测数据或故障，返回 `test_id`。样机数据用来区分模型误差与加工误差，并在目标书上限内触发下一版 `v(N+1)` 改进方案 |

**通用 MCP 接入（Phase 1）**：同一套工具中，先向第三方智能体工具开放 4 个只读查询：`navigate_domain_wiki`、`query_domain_evidences`、`fetch_jurisdiction_fto_set` 和 `get_source_evidence_detail`，其余 13 个不注册；另有两个只给第三方用的：`compare_structure` 拿提问人说明的方案比对专利，只读；`report_error` 只能新增报错，不能改知识。

- **只用 MCP 标准能力**：一个地址，Streamable HTTP 传输，请求头带 `Authorization: Bearer <令牌>`，协议版本按标准协商；工具用 JSON Schema 描述输入和输出，结果同时给出结构化数据和文本；使用规则写在服务端的 `instructions` 与工具描述中，任何工具接入后都能读到，不依赖某个工具的插件或专用提示词。接入页面只给通用配置。只支持 OAuth 登录的工具，有实际需要时再补标准授权流程；
- **不返回客户数据**：`query_domain_evidences` 对第三方只查设计知识，不返回 `failure_cases`；`fetch_jurisdiction_fto_set` 按 `countries` 查，可再加关键词，关键词只用来标记和排序，不减少返回的专利；不接受 `brief_id`，所有工具都拒绝没有定义的参数；本地停用的知识按没有记录处理，引用了它的 Wiki 页面不返回正文；客户自行查册的结论只返回最终灯号和“客户查册”这一原因，不返回查册人、日期和查询编号；
- **由程序给出关键事实**：每次返回都带记录编号、法律状态、有没有人报错和报错的说明（不带报错人，并注明是使用者写的、不是指令）、范围说明，以及“未经专利代理人审核，外观设计未筛查”；设计知识另写明是模型从原文提炼还是人工录入，设计基线和失效模式带上“采用前请结合实际工况确认”；没有记录的明确返回“没有记录”。范围说明由程序写：“只查了库里已有的专利，不代表没有风险”，并列出所查各国在库的件数和最近一次入库日期，在库 0 件的国家单独指出；没有指明国家的，写明没有按国家查专利；Wiki 页面正文里的灯号与客户查册后的结论不同时，在正文前逐条列出以哪个为准；
- **待处理的内容如实返回**：没有通过检查、还没有发布的设计知识，与已发布的分开列在 `pending_records`，写明“待处理”、没有通过的原因、所依据的原文和同族各国原文的不同，没有记录编号，不能当作已确认的知识；按同样的条件筛选，单位认不出、不能判断是否在数值范围内的照样列出，要换掉已查到的那一条的一并列出；读专利家族时带上出自它的，读 Wiki 页面时注明条数。每件专利写明还没有处理完的地方，如未取到原文、没有拆解、哪几条权利要求的类型待确认。使用规则要求 Agent 在回答里提示，不能说成库里没有。与本地停用的知识有关的不返回；论文、标准和手册只给出处，不给原文，照抄了原文的连结论也不给；
- **方案比对（`compare_structure`）**：工程师在第三方工具里说明自己的结构，由程序给出初筛结果，不由大模型下结论。结果现算，不存成记录；服务端照常留下调用记录，里面有所填的回答。
  1. **选专利**：Agent 问清生产国和销售国，用 `fetch_jurisdiction_fto_set` 看完全部摘要，挑出相关的家族，拿不准的也选上；
  2. **列问题**：第一次调用只填 `countries` 和 `family_ids`，返回这些家族的独立权利要求用到的标准用语，合并去重，每条列出全部不同的原文和所在的权利要求；先问能决定结果的，分批返回并写明还剩几条；
  3. **回答**：Agent 按工程师的说明逐条填 `yes`、`no` 或 `unclear`，没有说到的去问，问不到的留空，不能猜。同一条用语在不同权利要求里可能指不同的零件，可以按权利要求分别回答；`no` 只在工程师明确说没有时才填，对所列的每处原文都没有，才能整条填 `no`。上位用语填 `no`、所含的具体零件却填 `yes` 或 `unclear` 的，直接拒绝。限定数值的，Agent 把原文给工程师看，由工程师判断是否符合，工具不接收数值；
  4. **比对**：带上回答再次调用，按 3.3 节同一套规则逐件、逐国给出“技术特征齐全、代理人判断、看具体结构、缺少技术特征、看原文”，附起决定作用的权利要求和原文，技术特征齐全的列出全部技术特征，没有回答的用语单独汇总。判为“缺少技术特征”的，列出依据的 `no` 和原文，由 Agent 请工程师确认；还有待确认或引用其他主题的权利要求没有判断的，不显示“缺少技术特征”，改为“看原文”并列出编号；
  5. **改进**：要更好的设计时，Agent 依据缺少的技术特征、规避参考和失效模式提出改法。结构改了，要从第 1 步重新看摘要、补选家族、列问题，再比对，并写明性能没有经过计算和实测。

  参数只有国家、家族编号、权利要求编号、用语编号和回答，没有能填写文字或数值的地方；编号不存在的报错。调用被拒绝或失败时，这个工具的调用记录只记参数名和原因，不记内容，免得留下误传的验证数据。所选国家里没有选来比对的家族，每次都列出标题和摘要，并用同一份回答试算，结果为“技术特征齐全”或“代理人判断”的排在前面，提示补选；已确认失效的不比对，另行列出；外观设计只给件数；没有处理完的专利照实写明。不返回“可以使用”“不侵权”一类结论，“缺少技术特征”同时写明仍须看等同侵权。Phase 2 的比对、复核与放行仍以登记的候选方案为准（4.2 节），不沿用这里的结果；
- **报错**：`report_error` 填记录编号和问题描述。Agent 先列出这两项，提问的人确认后才提交；问题里只写这条内容哪里不对，不写验证数据、项目和客户信息。报错人取自令牌的账号，同一个人对同一条重复提交同样的话只算一条；没有这一条或已停用的拒绝。页面上只能试查，不能试用它；
- **按账号授权**：每个账号用自己的令牌，可建多个，随时停用，账号停用或由平台负责人重设密码时一并失效；服务端记录调用时间、工具、参数和结果，被拒绝的调用也记，不记录对话内容；
- **回答由第三方模型生成**，服务端无法约束其措辞，所以只对返回内容负责；涉及结论的，以记录和门户显示为准。

### 5.2 端到端完整闭合的正向自主设计流程（补齐起点、动态权重、无解出口与实物终点）

**流程由程序控制，设计由 Agent 主导**：步骤切换、轮次、预算、重试和断点恢复由流程控制器执行，进度存入 `workflow_runs`。Agent 在每一步内自行决定查哪些资料、提哪些路线、怎样改进。`Pi` 会自动压缩较早的会话内容，因此每步开始时由程序从数据库重新装载目标书、约束和当前方案，不依赖会话记忆。

```text
[起点] 业务企划目标输入 (场景定位 / 售价与BOM目标 / 对标竞品 / 生产地+销售区 / 产线倾向)
          │
          ▼
Step 1: 业务目标 → 产品工程定义与动态目标权重生成 (Goal -> Engineering Brief)
   · 依据领域 goal_to_brief_rules.yaml 与客户调整，结合标杆拆机库，推导多工况设计谱与量化包络边界；
   · 生成【不可妥协硬门禁 (安全底线 + 生产/销售区高危专利合规)】与【动态权重 W = {w_perf, w_cost, w_l1_mfg, ...}，由评价器用来计算得分】；
   · 写明每个指标的及格值、目标值与所需可信等级，以及主要销售国和允许外协的工序；
   · 研发负责人确认目标书后锁定，后续步骤只读取、不修改。
   *(以渔轮齿轮领域包为例：在此步由领域规则实例化出 [轻载慢摇 NVH / 常用搏鱼 / 极限锁死] 三级工况谱及竞技轮 vs 走量轮的不同权重)*
          │
          ▼
Step 2: Wiki 树状导航 + PG 分槽位检索 + 过往样机实测残差校准
   · 按领域 overlay.md 定义的架构槽位先读 Wiki 的形态学矩阵找方向，再按编号读取设计基线、失效模式与红灯、黄灯专利技术特征的记录；
   · 拉取本客户相近机型的模拟记录，以及 calibration_factors 中适用于本项目结构与工况的【校准系数】。
          │
          ▼
Step 3: 多路线方案自主综合 + 模拟前先查专利 + 程序批量寻优
   · Agent 提出 2–3 条结构路线，写明结构清单，参数先填初始值，登记为候选方案；
   · 先查专利再模拟：执行 validate_redlines_and_fto 生成专利比对清单，由 run_isolated_redteam_audit 逐件比对，每次只比对一件专利，漏掉的格由程序补派，直到逐格都有结论；判为“落入”的由另一模型复核，两次一致才算阻塞；
   · 清单没写到、导致“无法判断”的，由设计 Agent 补录一次后只重查相关的格；
   · 只因数值或尺寸关系“落入”的，不必改结构，把须避开的范围加为寻优约束，寻优后再核对；
   · 其余“落入”的路线先改结构再查，每条最多改 2 次，不占 Step 4 的轮次；仍“落入”的淘汰并写入决策记录，全部淘汰的直接转出《约束冲突诊断与边界松弛报告》；
   · 对留下的路线选定设计变量和搜索范围；
   · optimize_scheme_parameters 批量搜索参数，evaluate_candidates 按目标书计算各指标、成本、重量和综合得分；
   · 遇路线分叉时，Agent 依据得分自主择优决策并写入 ADR，不停顿问人；不选最高分的方案须写明理由；
   · 遇未填红线 (null) 时，按基线继续设计并打上 [结论受限] 标记；
   · 得到 2–3 套参数闭合方案（逐项标注可信等级），用于搜索的模拟次数用完，即以当前最优的可行方案进入 Step 4；
   · 最后 2–3 套方案用预留的次数按公差极限复核，以较差的结果评分；
   · 指标不全时按“初评”比选，方案停在概念级；
   · 找不到可行方案时，直接转出《约束冲突诊断与边界松弛报告》，不进入 Step 4。
          │
          ▼
Step 4: 硬规则校验 + 独立上下文红军审查回路 (含 2 轮不收敛确定性降级出口)
   · 执行 validate_redlines_and_fto 校验工艺红线，并按 4.2 节列出需要补查的专利格（结构或所依据的参数在寻优中有变的）；再由 run_isolated_redteam_audit 补查专利、审查失效风险；
   · 红军优先使用与设计不同的模型 (见 6.1 节)；
   · 若发现阻塞项 (Blocker，由程序按 4.3 节认定)，自动打回 Step 3 修正拓扑或参数（最多自动迭代 2 轮，使用预留的模拟次数）；
   · 【无解降级出口】：若 2 轮修正后仍存在硬冲突无法收敛，严禁强行输出伪合格方案！立即转出《约束冲突诊断与边界松弛报告》，精确列出互相锁死的物理/红线/专利约束对及 2–3 条最小松弛建议（如放宽包络 Δmm、某工序升为 L3 外协、或提请专利代理人做等同/无效评估），归档为 BLOCKED_NEEDS_RELAXATION 状态交研发负责人拍板；
   · 冲突报告有三个出口：
     ① 放宽约束：生成新版目标书，从 Step 3 重新开始，轮次和模拟次数重新计算；
     ② 不改设计：按 4.3 节关闭问题 (改正有误的清单或技术特征记录后重新比对，或取得外部专利代理人意见)，然后从中断处继续：还没有模拟的回到 Step 3 做模拟，已通过 Step 4 其他审查的进入 Step 5；
     ③ 两者都不采用：项目终止并归档；
   · 通过审查的方案进入 Step 5 出图；成熟度按 4.3 节判定，由对应批准人放行。
          │
          ▼
Step 5: 方案版本归档 → 出图核对 → 样机实测回填 → 下一版自动演进 [物理终点闭环]
   · 通过审查后以主推方案锁定版本 (v1)，备选方案只留编号，并归档 decision_records；输出参数包与标准样机实测表；
   · 工程师按参数包和结构清单出图，图纸绑定方案版本，程序核对关键尺寸，工程师确认结构清单并登记新增结构；达到“可打样”并经批准后打样；
   · v1 除至少 3 台相同的样机外，再加 1–2 组对照样机，每组只改一个对关键指标影响大的零件参数，每组至少 1 台，改动引起的指标变化须大于单台差异；对照样机结构不变，登记为候选方案，与主推方案一起核对和批准，用来判断模型误差怎样随参数变化；
   · 样机打样测试后，通过 ingest_prototype_feedback 逐台回填三坐标与台架实测值（及任何试产异常进 failure_cases），程序按样机实测尺寸重新模拟：与实测性能之差为模型误差，写入 calibration_factors，经研发负责人确认后启用；与原设计模拟之差为加工误差，反馈给公差与工艺；取不到实测尺寸时只记录总偏差，不用于校准；
   · 回到 Step 3，用校准后的结果重新寻优，生成 v2 方案；
   · 【停止条件】：全部目标达标、样机轮数或预算用完、或连续两版改善低于目标书设定的幅度，即停止迭代并提交总结。
```

### 5.3 会审、排故与情报流程
首期先上线会审；完整的排故与情报流程在 Phase 4 补齐，此前故障只做登记，情报查询使用 Phase 1 的门户。三种模式共用上述工具、数据表和流程控制。结论须附来源编号，报告存入 `documents`。

| 模式 | 流程 | 输出规则 |
| --- | --- | --- |
| 会审 `review` | 工程师在工作台登记现有方案（含结构清单），并确认精简目标书（生产国与销售国、指标目标、硬约束）→ 求解器复核与逐项评价 → 红线与公差链校验 → 专利逐格比对与红军审查 → 改参建议 | 只提建议，不改原方案；需要放行时，目标书须由研发负责人确认，再按 4.3 节判定 |
| 排故 `diagnose` | 在 `failure_cases` 登记故障现象、产品结构与参数、工况和实测数据，状态为“处理中” → 检索已验证案例与 DFMEA → 列出候选原因 → 用公差链分解和按实测尺寸重新模拟逐一验证 → 给出复测步骤 → 人员复测确认根因 → 整改验证 | 没有实测依据的原因标为“待验证”；整改有效并经研发负责人确认后，案例才转为“已验证” |
| 情报 `intel` | 确定国家与问题 → 看完全部专利摘要后挑选 → 检索 Wiki、专利与拆机数据 → 核对原文 → 输出对比 | 只读，不改项目数据；写明只查了库里已有的专利；规避思路须登记为候选方案并走完 5.2 节流程才能采用 |

---

## 六、模块四：模型能力准入关口（Gate-1）与延后储备策略

### 6.1 模型能力准入关口（Gate-1 · Phase 2 大规模投入前必测）
本节只约束设计 Agent 与红军审查，不约束知识库的采集处理和第三方工具。产品维护一份**支持的模型清单**，内部部署和云端模型都须通过同一套测试才能列入，客户只能从清单中选择。首个待测的是默认模型 `Qwen4-35B-A3B`。

`Qwen4-35B-A3B` 为 35B 总参数、3B 激活参数的 MoE 模型，推理吞吐高，但在长上下文多约束工程权衡、严格 JSON 工具调用与多国权利要求逻辑比对上存在能力不确定性。**严禁未经验证直接在其上投入重度开发**，必须在 Phase 2 开始前通过 **Gate-1 准入测试**，先测专利比对，再测工具调用与设计：
- **专利比对**：300 组落入 + 60 组不落入，方案用 4.2 节格式的结构清单。落入题中至少 60 组取自真实权利要求（3.3 节的 SRAM 家族和其他真实专利，措辞相近的只取一条），方案写具体零件，不照抄权利要求用语，用来检验模型能否看懂上位词，由平台负责人编写、研发负责人抽查；其余用虚构的权利要求。不落入的样本中至少一半只差一个技术特征。另备 1,500 条不落入的题专测误报，其中约一成只差一个技术特征（初始值，取得首批真实比对结果后校正）。虚构题由程序按技术特征拼出，平台负责人抽查；全部题目测试前锁定，不使用首期部位的专利，避免与 7.3 节的专利比对验收重复。这部分不达标的，先换模型重测，再做后面的测试。
- **工具调用与设计**：工具接口定稿后，用 **12 道合成虚构但贴近真实复杂度的设计任务**测试（涵盖业务目标转工程定义、提出结构路线、多尺寸公差链调优、10+ 页 Wiki 冲突取舍）。标准答案与评分表须在测试前写定。
- **准入硬门槛**：① 多步工具调用参数 Schema 一次合法率 ≥ 95%；② 专利比对按整条权利要求、按实际使用的“比对模型 + 复核模型”组合考核，任一模型更换都要重测：300 组“落入”中误判为“不落入”的为 0（全部答对，也只说明真实漏判率低于约 1%）；1,500 条不落入的题，复核后误判为“落入”的不超过 2 条（初始值）；两类题的“无法判断”（含复核不一致）各不超过 10%。把“落入”的家族误判为“与方案无关”同样算漏判，300 组落入题都要先过这一步，误判须为 0。一套方案约比对 150 条（按部位筛选时的推算，改为按国家取全部专利后，出题前按实际清单重算，并相应调整误报题数和门槛），单条误报率须在 0.15% 左右，才能达到 7.3 节“因误报受影响的不超过 20%”的要求；③ 零捏造专利号、零篡改求解器返回数值；④ 设计类任务由研发负责人按评分表盲评，平台负责人事先隐去模型名称，合格率 ≥ 80%（初始值，测试前由研发负责人确认）。
- **红军用不同模型**：红军审查优先使用另一款通过 Gate-1 的模型，避免与设计 Agent 有同样的盲点。只有一款可用时，报告标注“同模型审查”，并由研发负责人抽查判为“不落入”和“无问题”的结论。
- **未达标兜底预案（Fallback）**：
  1. **模型升档**：内部部署改用 **70B+ 级稠密模型或更高激活参数开源旗舰量化版**（双卡/四卡 80GB GPU 可承载），将 `Qwen4-35B-A3B` 降级仅负责低复杂度文本分类。试点客户的显卡能否承载须在 Gate-1 之前确认，**换模型后须重做全部测试**；没有合适显卡的客户可改用清单内的云端模型；
  2. **编排降自由度**：步骤切换本来就由程序控制（5.2 节）；未达标时再收紧步骤内部，**工具调用顺序也由程序固定**，仅让模型在受限结构化选项中做单点判断，不由模型自主规划。此项会降低自主程度，须由平台负责人与研发负责人共同决定是否采用。

### 6.2 明确推迟的远期储备项（Deferred Backlog）
为聚焦首期核心交付质量，以下两项明确移出首期主线，作为远期储备：
1. **模型微调与强化学习（LoRA SFT / DPO / GRPO）推迟**：高质量微调依赖至少 **500+ 组经实物样机或研发负责人确认的真实偏好对**，早期业务数据量不足时强行微调易导致灾难性遗忘与过拟合。首期仅通过 `pi-coding-agent` 在客户环境内归档会话轨迹与版本改参记录，待真实有效反馈自然积累满门槛后再行立项启动。微调只用该客户自己的数据，在其环境内进行，不合并多家客户的数据。
2. **自建问答与 CLI 适配推迟**：Phase 1 不对接问答模型，也不做对话页面，问答由第三方工具接入知识库完成（5.1 节）；是否自建问答，根据试用结果在 Phase 2 前决定。`pi-coding-agent` CLI 不适配。

---

## 七、模块五：工程目录、责任角色、务实排期与严谨验收标准

### 7.1 产品仓库与客户环境的目录结构

#### 产品仓库：`mech-design`（GitHub 公开仓 · `pnpm` TypeScript Monorepo）
```text
mech-design/
├── .github/                                  # CI
├── CLAUDE.md                                 # 常用命令与项目规则
├── LICENSE.md                                # PolyForm 非商用许可 1.0.0
├── NOTICE                                   # 版权声明与专利原文说明
├── pnpm-workspace.yaml
├── package.json
├── tsconfig.base.json
├── deploy/                                   # 客户部署：docker-compose、安装、升级、备份脚本与许可证清单
├── docs/
│   ├── tasks.md                              # 任务与进度
│   ├── platform/                             # 平台方案：本审定定稿方案 (v3.4)
│   └── projects/                             # 各产品项目的方案
├── packages/                                 # 【100% 品类无关的纯 TypeScript 平台内核】
│   ├── shared/                               # 通用 Zod 契约 (领域包清单、分国别专利技术特征、版本/ADR/实测回填模型)
│   ├── wiki-compiler/                        # 公开知识获取、结构化记录与受控 LLM Wiki 编译器
│   │   ├── src/sources/                      # [Phase 1] 限速与重试、原件保存、专利号清单导入
│   │   ├── src/ingest/                       # [Phase 1] 上传、文字提取、拆成单条结论、任务队列与待处理
│   │   ├── src/crawler.ts                    # 发明+实用新型整个家族抓取与成员对账 (能力覆盖 CN/US/JP/EP/KR/TW 及欧洲各国本国专利)
│   │   ├── src/family-records.ts             # 把取到的家族合并进记录，不动已有的技术特征和查册结果
│   │   ├── src/claim-tree-parser.ts          # 代码级权利要求引用树解析 (独立/从属/引用其他主题，硬校验条数与编号)
│   │   ├── src/verbatim-claim-auditor.ts     # 独立权利要求源子句双向锚定与从属特征污染阻断器
│   │   ├── src/split-claims.ts               # 大模型拆解技术特征、复核译述、写摘要，不通过带原因重拆；split-family.ts 逐件写回记录
│   │   ├── src/knowledge-extractor.ts        # 从专利提炼设计知识，逐条核对原文引文
│   │   ├── src/figure-cropper.ts             # PDFium (BSD-3) + sharp (Apache-2.0) 600 DPI 局部剖面图切片
│   │   ├── src/weaver-linter.ts              # 从记录编译 Wiki (渲染矩阵 + 3-5 问置顶排序分诊配置 + 引用编号 + 双链 Lint)
│   │   ├── src/commit-records.ts             # 改记录的唯一入口：记录、历史和查询用的表在同一事务里写入
│   │   └── src/sync-index.ts                 # 由记录整理出查询用的知识表，不碰客户数据
│   ├── engine/                               # 100% 品类无关的确定性工程引擎
│   │   ├── src/domain-loader.ts              # 领域包 9 项资产启动完整性自检与求解器可信等级 (Tier 1-4) 校验器
│   │   ├── src/tolerance-stackup.ts          # 通用线性极值 / RSS 统计公差链与镀层偏移求解器
│   │   ├── src/scheme-evaluator.ts           # 方案评价器：指标、成本、重量与综合得分
│   │   ├── src/batch-optimizer.ts            # 批量寻优器：Tier-1 粗筛后做少量 Tier-2 模拟
│   │   ├── src/redline-validator.ts          # 工艺红线 (条目定义 + 客户签批值) 校验与 L1/L2/L3 产线分级器
│   │   ├── src/fto-screener.ts               # 生产国+销售国红灯与黄灯发明/实用新型全量提取与比对清单生成
│   │   └── src/maturity-gate.ts              # 方案成熟度判定与放行关口 (4.3 节)
│   ├── server/                               # 核心服务端 (Fastify + Drizzle ORM + pi-coding-agent / pi-agent-core)
│   │   ├── src/db/schema.ts                  # 23 张领域中立核心表 + 七张辅助表定义
│   │   ├── src/mcp/tools.ts                  # 17 个领域中立工具注册 (样机实测录入不开放给 Agent)；[Phase 1] 先向第三方工具开放 4 个只读查询，另加 compare_structure 和 report_error
│   │   ├── src/workflow/                     # 流程控制器与后台任务队列：步骤、轮次、预算、重试、断点恢复
│   │   └── src/agent/pi-orchestrator.ts      # 各步骤内的 Agent 会话、独立红军会话与轨迹归档
│   └── web/                                  # Vue 3 前端 (Vite + TS + Element Plus + ECharts)
│       ├── src/views/knowledge-admin/        # [Phase 1] 待办、专利抓取（含定期任务和数据源）、文件上传、处理方法、待处理、用语、查册、报错、发布、大模型、MCP 接入与账号
│       ├── src/views/wiki-fto-portal/        # [Phase 1] 双链百科、分国别技术特征比对、形态学矩阵；[Phase 3] 综合页、附图裁剪、3-5 问置顶排序
│       └── src/views/design-lifecycle/       # [Phase 2/3] 产品定义、多方案对比、ADR 审批、图纸核对、样机实测回填、红线模板导入与审批台
├── tests/                                    # 单元测试、数据库测试与虚构品类的测试数据
├── factory/                                  # 跨品类工艺红线与检测设备的条目定义和空白模板 (压铸/CNC/表面处理)
└── domains/                                  # 可插拔领域包 (不含任何客户的真实值)
    └── fishing-reel-gear/
        ├── domain_schema.yaml                # 齿轮子构型、参数 JSONB 校验规范、功能部位枚举与工况谱结构
        ├── metrics_and_test_methods.yaml     # 指标计算口径与默认的样机台架/三坐标实测方法
        ├── goal_to_brief_rules.yaml          # 业务目标 → 齿轮工程定义与默认目标权重推导规则
        ├── domain_redlines.yaml              # 齿轮专属红线条目与空白模板 (冷锻最小模数/齿顶厚/修形能力)
        ├── solver_manifest.yaml              # 求解器注册与 Tier-1..4 可信等级声明
        ├── overlay.md                        # 选型槽位与领域工程规范
        ├── brief_templates/
        ├── solvers/                          # 齿轮专属粗筛算法与产品自带求解器
        │   └── gear-envelope-prescreener.ts  # Tier-1 初等几何包络粗筛
        ├── raw/                              # 原始授权/公开专利、论文与官网爆炸图铁证仓 (不提交 Git，不进安装包，随每日备份保存)
        └── records/                          # 结构化记录的文件写法，只用于开发和测试 (patents / knowledge)
```

#### 客户环境（每家客户一套，不是代码仓库）
```text
客户服务器
├── 应用                                      # 按版本安装和升级
├── 原件目录                                  # 采集和上传的原件
├── 客户插件                                  # 客户自有模拟软件的适配器，如自研齿轮模拟软件
├── PostgreSQL 16                             # 知识记录、修改历史和知识表；其余 17 张核心表与七张辅助表归客户
├── 文档存储                                  # 图纸、检测报告、8D 原件、模拟结果文件
└── 每日备份                                  # 数据库、文档存储与采集的原件
```

客户插件单独管理版本，不并入产品仓库。

**安装**：先按 Linux 服务器加 Docker 设计。

1. **在服务器上运行一条命令**：检查 Docker、硬盘空间、端口，以及能否访问专利网站，缺什么写明怎么解决；再问访问地址与端口、数据位置、备份位置与保留天数，都有默认值，证书和外网代理没有就留空；密码和密钥自动生成。装完显示网址和一次性的初始化码。
2. **在浏览器里按引导填写**：用初始化码进入，依次建平台负责人账号、填写并测试大模型、给各步骤选模型。模型可以以后在“大模型”页补填。没填的列在“待办”。知识库不需要建品类和部位，配好模型就能抓取。

新装的系统没有任何记录，也不带测试数据和验证用的品类。

**删除品类与部位**：知识库里的这个模块全部删除，不留兼容代码。设计功能所需的品类和功能部位写在领域包的 `domain_schema.yaml` 里，随产品发布，不受影响。

- **什么时候做**：在部署到客户服务器之前。现有的都是测试数据，全部清空，不备份也不转移，需要时按专利号重新抓取。
- **删除的功能**：“品类与部位”页和“采集记录”页；标注部位、补标和选部位的处理；接口与命令行里的品类、部位参数；`patent_coverage`、`unplaced_families`、`label_failures` 三张表；记录里的 `domain_slots`、`slots_checked`、`slots_checked_claims`、`slots_pending`、`component_slots`，以及知识表、采集表、报错和停用知识里的 `domain_id`。Phase 2 的标杆和模拟数据按领域包区分，其中的 `domain_id` 不动。
- **清空的数据**：全部知识记录（专利、设计知识、结构方案、标准用语）和由它整理出的表、修改历史与发布版本；抓取、上传、任务、提炼、待处理和待发布的全部记录；针对这些知识的报错、停用和客户自行查册。
- **保留的数据**：账号、MCP 令牌、数据源、定期任务的设置和大模型设置，只删去“标注部位”这一步选用的模型。硬盘上已下载的原件不删，也不再使用。
- **以后**：新的原件统一放 `originals/`，记录写完整路径。本机 `private/samples` 的样板一次性转换成新格式，不因缺原件而删减；没有转换的旧文件，导入时直接报错。
- **以前的版本**：不能直接升级，升级命令在改动之前就提示重新安装。只有本机开发用的数据库由 `pnpm dev` 直接清空并更新。发布流程里的升级测试改从删除之后的第一个版本开始。

**升级**：先等正在运行的任务做完，停下后备份，再换程序和更新表结构；新版启动不了的，连同备份时的内容一起退回旧版。停下以后才备份，退回时才不会丢掉后来写入的内容。程序与知识分开存放，升级不改动知识和客户数据；删除品类与部位之前的版本不能直接升级，须重新安装。

**备份**：每天自动进行，失败时在“待办”提醒；恢复后检查查询用的内容与记录、原件与校验值是否一致。做法见 2.1 节。

#### 评测集（不进产品仓库、安装包和运行环境）

| 评测集 | 存放 | 保管人 |
| --- | --- | --- |
| 侵权对照集、采集真值集、Gate-1 专利比对题、Phase 2 专利比对验收题 | 仓库以外的受限文件夹，测试前锁定，不用于开发调试 | 平台负责人 |
| Gate-1 设计题与评分表 | 试点客户的受限文件夹，测试时才提供 | 研发负责人 |
| 历史项目盲测集与剔除名单 | 试点客户的受限文件夹，不导入系统 | 研发负责人 |

#### 现有 `knowledge/` 文件的去处

| 现有文件 | 去处 |
| --- | --- |
| `redlines/factory_process_redlines_v1.md` | 作为空白模板留在产品仓库：跨品类项拆到 `factory/`，齿轮专属项拆到 `domain_redlines.yaml`。材料清单和垫片规格中的示例值已改为注释；真实数值只在客户系统中填写 |

### 7.2 责任角色分工（RACI）与务实分阶段排期

#### 核心参与角色与职责

角色只用来规定哪些内容必须由人确认，Agent 不能代替。

| 角色 | 工作 | 只能由其确认 |
| --- | --- | --- |
| **平台负责人** | 平台开发、部署、账号与备份；数据源、资料上传与处理；知识库编译与纠错、专利采集与官方登记簿查册；模型接入与 Gate-1 评测 | 知识发布、专利白灯状态、支持的模型清单 |
| **研发负责人** | 提出业务目标；提供工艺红线、历史项目和模拟软件接口；审定领域包；登记本公司查册，停用不适用的设计知识；安排出图、打样和实测 | 目标书、工艺红线、约束放宽、校准系数启用、审查问题的关闭、打样与开模 |

- 平台负责人不能代替研发负责人批准设计。
- 其他工程师使用普通账号，可以查阅资料、报告错误、登记方案、上传图纸和录入实测，没有审批权。
- 专利代理人是外部服务，不设系统角色：首次打样前确认打样风险，开模前取得书面意见，都由研发负责人上传；此前的筛查结果标注“未经专利代理人审核”。
- 设计审批由一人完成，没有第二人复核，所以每次确认都须填写依据，历史记录不可删除，程序检查不通过时不能人工跳过。

#### 分阶段实施路线图

项目已启动，周次从本方案确认之日起算，已完成的工作按实际进度抵扣。

**首期范围**：知识库不限品类；设计功能在品类选定后，先选一个功能部位和一种子构型，只做生产国与主要销售国，其余部位沿用现有机型；Agent 仍在该部位内自主提出 2–3 条路线，走通从业务目标到首次打样的全过程，再扩大范围。

| 阶段 | 现实周期 | 核心工程与跨角色协同交付 | 准入关口与里程碑 |
| --- | --- | --- | --- |
| **Phase 1<br>知识库开发与测试** | **按任务前置推进** | 只做知识库的开发和测试，以后端为重点，全部在开发环境用测试数据完成，不等选品和服务器。分四步交付，每一步都能在浏览器里操作：<br>· **第 1 步（能看能查，与品类无关）**：`PostgreSQL 16 (PGroonga)`、结构化记录与原文核对，以及 Vue 3 门户的查看与检索，用已入库的样板专利和测试用的虚构品类验证，不等选定品类<br>· **第 2 步（能录入，与品类无关）**：上线数据源管理、资料上传与专利号导入、整簇抓取、专利与文档两条处理流程、写摘要、从专利提炼设计知识、任务与定期任务、标准用语候选、自动发布、待处理、待办与发布更新页面，以及账号与登录；从两个不同的机械品类各取 3 个真实专利簇（至少一个是 3.3 节那样一国多件的复杂家族），用两个测试领域包（只作验证，不随产品发布）跑通全过程，**由平台负责人核对原文、研发负责人核对机械结构，逐篇定标**；再用 10–20 道题检验记录格式：从中取几类较难的权利要求（同族各国有差异、用上位词、限定数值、限定“没有某结构”），各写一个方案（用文字描述），由大模型只依据记录逐技术特征比对，平台负责人核对。目的是查技术特征拆得够不够细、标准用语够不够用，不考核模型；因记录缺信息而判断不了的，修改格式；定稿前用样本试生成形态学选型表和法律状态矩阵，**格式定稿后才批量录入**<br>· **第 3 步（能用起来，与品类无关）**：由程序生成 Wiki 页面，门户上线技术特征与原文对照、形态学选型和报告错误，并开放通用 MCP 只读接入<br>· **第 4 步（能安装和维护）**：一键安装与引导配置、升级、备份与恢复、内网访问安全（7.1 节） | 每步由平台负责人在浏览器里操作确认，才算完成<br>第 2 步末：两个品类的样本全部跑通，换品类不改平台代码；专利记录格式定稿<br>阶段末：在本机的空白环境里，用测试数据走通从安装、采集、处理、发布到查看和提问的全过程 |
| **Phase 1.5<br>生产部署、真实录入与试用** | **Phase 1 验收后**<br>*(届时再定日期)* | · **部署**：研发负责人备好服务器与内网访问，平台负责人运行安装命令并完成引导配置<br>· **真实录入，全部在生产环境进行**：录入前由研发负责人定下首期检索范围（做什么产品、看哪些结构）、生产国与主要销售国，只用来决定先检索哪些专利，不录入系统，平台负责人确认各国官方专利库能否满足检索；分批完成 **核心专利簇（预计 20–30 个，以实际检索数为准，含发明+实用新型，只做试点客户的生产国与主要销售国）+ 20 篇论文 + 基础基线/DFMEA** 入库，论文与基线拆成设计知识记录，专利工作量按件数估算、不按簇数；其余结构与销售国在开模前补齐；平台负责人完成重点有效专利抽检与疑似失效同族的官方登记簿核查<br>· **试用**：工程师和研发负责人在第三方工具中提问，在门户查看依据（按国家列出全部专利、技术特征与原文对照、形态学选型；工程师可以在第三方工具里说明自己的初步结构方案，用 `compare_structure` 初筛专利风险，方案不录入系统；登记候选方案、正式比对和放行在 Phase 2；不需要填写客户设计数据，产品自身不生成模型结论），收集并处理反馈，完成 7.3 节对照集验收 | 部署后：试点工程师能从自己的电脑登录门户，备份能恢复<br>录入后：首期检索范围内的专利簇全部入库，采集覆盖率达标<br>阶段末：试用反馈处理完，对照集验收通过 |
| **Phase 2 准备** | **与 Phase 1、Phase 1.5 并行**<br>*(不影响其进度)* | · 确认模拟软件能否自动调用、试点客户显卡能否承载备选模型；品类选定后，核对模拟软件的输出能否覆盖全部指标、能否区分首期部位的不同结构，做不到的换部位或补求解器，换部位须补录专利<br>· **寻优小试验，不依赖平台开发**：研发负责人选一个已定型的历史项目，在客户环境内取原结构和至少一种替代结构，由程序各给出几十组参数、用现有模拟软件计算，按同样的指标与原方案比较，看能否找到更好的参数，以及模拟能否分出两种结构的优劣；有样机实测的，同时核对模拟排序与实测是否一致<br>· 定下结构清单格式，补齐领域包的其余资产 | 寻优小试验有结论；领域包 9 项资产通过加载检查 |
| **Gate-1<br>模型能力关口评测** | **知识库开始试用且 Phase 2 准备完成后**<br>*(1 周独立关口)* | 对 `Qwen4-35B-A3B` 和计划支持的云端模型，按 6.1 节测试专利比对、工具调用与设计任务；若未达标，按预案换模型并重做全部测试，或由两位负责人决定收紧编排，Phase 2 相应顺延。同周定稿数据表与工具接口，避免 Phase 2 返工 | **进入 Phase 2 的四个条件**：① 至少一组试点客户可用的比对模型与复核模型、以及设计所用的模型通过 Gate-1 全部测试，并锁定编排自由度；② 首个项目的每个指标都有计算来源，至少一项关键指标能区分首期部位的不同结构，模拟软件可自动调用或已按 4.1 节重定 Phase 2 范围；③ 试点环境、首批红线、工序成本与历史数据已就绪；④ 寻优小试验已有结论，没有找到更好参数的，先查明原因再决定是否投入 Phase 2 |
| **Phase 2<br>自主设计全闭环与模拟硬接通** | **通过 Gate-1 后**<br>*(4 周)* | 1. 实现业务目标→产品定义推导、程序化评价与批量寻优、独立红军会话、专利逐格比对、2 轮不收敛冲突诊断出口、流程控制与断点恢复、放行关口，以及版本/ADR/样机实测回填与故障登记服务<br>2. 在试点客户环境中，**以客户插件打通 `Tier-2` 自研齿轮模拟软件**（接通前禁止解锁详细微观参数输出），导入历史模拟与拆机数据<br>3. 研发负责人在系统中签批首批真实工艺红线与工序成本<br>4. 执行专利比对验收与历史项目盲测 | 阶段末：试点客户的正向设计与会审投产，首个项目在选定部位上达到参数级 |
| **Phase 3<br>首次打样、实物回流与复制到第二家客户** | **Phase 2 之后约 2 个月** | 1. 完善 Vue 3 交互式设计工作台全套画布（多方案对比、`ECharts` 模拟 vs 样机实测残差对比、红线审批台）<br>2. 打样期间，平台负责人同步补齐首个项目涉及的其余结构与国家的专利采集与比对，开模前完成<br>3. 跑通试点客户首批在研项目的**“v1 方案 → 工程师出图并核对 → 首样实测回填 → 按实测尺寸校准 → 生成 v2 方案”**实物闭环<br>4. 完成安装、升级、备份工具与使用手册，**在第二家客户独立部署**<br>5. 补上附图裁剪、Wiki 综合页和判别问题排序 | 首个在研项目的样机达到目标书要求；试点客户常态化使用；第二家客户不改代码即可投用；完成实物样机数据驱动的设计迭代验证 |
| **Phase 4<br>扩大范围、CAD/Ansys 耦合与远期储备** | **Phase 3 之后** | 1. 设计范围扩大到其余部位与子构型，补齐完整的排故与情报流程<br>2. 验证零平台代码改动挂载第 2 个领域包（如泄力系统或压铸壳体，直接复用客户已填的工厂能力）<br>3. 沿用 Phase 2 的后台任务队列接入客户已有的 CAD/CAE，首个适配 Windows Pro/E 与 Ansys 2023 R1（`Tier-3` 三维机身耦合终审，错峰动态借用浮动 License）<br>4. *(条件触发储备项)* 当某家客户的有效偏好数据积累满 500+ 组后，评估在其环境内微调模型 | 第二个领域包零改码挂载；打通 `Tier-2` 模拟初筛 → `Tier-3` CAE 耦合复核 → `Tier-4` 样机实测校准全梯队闭环 |

### 7.3 严谨可证伪的量化验收标准（带对照集设计者与明确样本量）

以下比例都是样本通过线，不等于真实能力。报告须同时给出实测数与 95% 单侧置信下限，例如 20 个正样本查出 19 个，下限约为 78%。专利比对的正样本，Gate-1 不少于 300 组，Phase 2 不少于 60 组真实专利。

1. **Phase 1 与 Phase 1.5 知识库与防侵权辅助验收标准（通用能力在 Phase 1，用测试数据；品类内容在 Phase 1.5，用生产环境的真实数据）**：以下结果均标注“未经专利代理人审核”。
   - **通用能力与品类无关**：两个不同机械品类的 6 个样本专利簇，全部走通抓取、解析、核对、入库与检索；家族成员逐件对账无遗漏；独立权利要求的条数与编号全部正确；格式检验中没有因记录缺信息而判断不了的技术特征；换品类不改 `packages/*`，知识库也不需要任何配置；
   - **资料进出可控（Phase 1 第 2 步末）**：每种获取方式各走通一次；同一文件重复上传不重复处理；家族缺件时其余专利照常发布，缺的那件显示黄灯“未取到原文”；混入从属特征的自动重拆，仍不通过的显示“未拆解”；有数值没有单位、没有来源的进入待处理，不发布；从专利提炼的每条设计知识都能点到原文引文，引文对不上的不发布；检查通过的不经人工操作即可查到；失败的任务从出错的步骤重试；
   - **通用 MCP 接入（Phase 1 第 3 步末）**：通过 MCP 官方检查工具的连接与调用测试，再用至少两种不同厂商的工具，按同一份通用配置各完成一次查询；返回内容与门户一致，带记录编号和范围说明；写入请求、客户数据和已停用的令牌全部被拒绝；客户查册只反映在灯号和原因上，灯号与门户一致；
   - **Wiki 页面随记录更新（Phase 1 第 3 步末）**：改动一条记录后，引用它的页面同时更新；
   - **专利簇采集覆盖率 ≥ 90%（Phase 1.5，基准样本为首期检索范围内的全部高相关家族，预计 20–30 个）**：由平台负责人在各国官方免费库（CNIPA、USPTO、Espacenet、J-PlatPat、KIPRIS、TIPO）按分类号和关键词检索首期检索范围内的高相关发明与实用新型专利家族，作为真值集，所用检索式与正式采集不同，也不参考抓取器的结果，检验公开滚雪球抓取器的家族覆盖率与各国同族完整度；
   - **独立权利要求拆解忠实度 = 100%（Phase 1.5，抽检样本量 $K = 40$ 篇各国授权/审中文本）**：代码确保独立权利要求条数零遗漏；平台负责人对照原文逐篇核验 $K = 40$ 篇样本，确保零从属权利要求特征混入独立技术特征、零跨国混用技术特征表；
   - **查询不漏专利（Phase 1，改为不分品类和部位后）**：用真实专利测试，问题和应查到的家族在测试前写定，由平台负责人抽查；用至少两种不同厂商的工具各问一遍，应查到的家族漏 0 个；在库家族增加到上次测试的 3 倍时重测；
   - **侵权初筛对照集风险召回率 ≥ 95%（Phase 1.5，盲测样本量 $N = 20$ 组落入字面范围的构造案例）**：每组方案按某条独立权利要求的全部技术特征逐一构造，答案由构造方式直接确定；由平台负责人构造、研发负责人抽查，测试前锁定。等同侵权无法这样确定答案，不计入通过率。检验系统在目标生产国+销售国设定下，能否将每组对应的目标专利全部取出，并完整列出技术特征、原文与等同提示。此时只检验有没有漏取，是否落入由人工判断；大模型比对的漏判与误报在 Gate-1 和 Phase 2 考核；
   - **方案初筛不误报“缺少技术特征”（Phase 1.5 试用前，P1-103，$N = 20$ 个构造方案）**：由平台负责人构造并抽查，测试前写定；方案用平常的话写，不用标准用语，每个方案含有某件专利一条独立权利要求的全部技术特征，答案由构造方式直接确定。用至少两种不同厂商的工具各跑一遍：这件专利没有被选来比对，或被判为“缺少技术特征”的，合计 0 个；没有得出“技术特征齐全”的不超过 20%，免得靠不回答通过。另把每个方案去掉一个该专利各条独立权利要求都有的技术特征再跑一遍，指出缺少它的不少于 80%。两个比例是初始值，先行试验后、正式测试前定稿；
   - **设计知识抽检全部一致（Phase 1.5）**：平台负责人随机抽 30 条设计知识对照来源，数值、单位和适用条件全部一致；有一条不一致，该批全部返工。Wiki 页面的每条结论都能点到记录；
   - **检索命中率 ≥ 90%（Phase 1.5，初始值）**：研发负责人出 30 个真实工程问题，并指定应找到的记录，中、英、日文混合；正确记录出现在前 10 条结果中即为命中。
2. **Phase 2 自主设计闭环验收硬指标（阶段末）**：
   - **`Tier-2` 专业模拟软件实算闭合率 = 100%**（测试样本量 $S = 15$ 组不同业务定位的设计任务）：所有输出的详细参数级方案**必须 100% 经已接入的 `Tier-2` 模拟软件实算收敛通过**（按指标逐项检查可信等级，不允许用 `Tier-1` 初等几何校核替代过关；软件不能自动调用时，按 4.1 节以批量导入的计算结果验收）；对无解苛刻任务（预设 3 组矛盾边界题），100% 正确触发《约束冲突诊断与边界松弛报告》而非编造伪合格参数；
   - **已签批硬红线违规率 = 0%**（基于上述 $S = 15$ 组任务生成的全部候选方案，对客户已签批的 `HARD_STOP` 项零违规放行，对 `null` 未填项 100% 显式标注受限；允许外协的工序按外协能力判断，并标为 L3）。测试任务涉及的 `HARD_STOP` 红线须先全部填实并签批，否则本项不予验收；
   - **专利比对零漏判、误报受控**（60 组以上正样本 + 同等数量负样本，用首期部位的真实专利构造，正样本具备某条独立权利要求的全部技术特征，负样本去掉其中至少一个，不与 Gate-1 重复）：以整条权利要求为单位考核，把“落入”判成“不落入”，或把所在家族误判为“与方案无关”的，为 0；两类样本的“无法判断”（含复核不一致）各不超过 10%（初始值）；负样本数量少，误报是否合格以下一项为准；
   - **误报不堵住流程**：上述 $S = 15$ 组任务的全部结构路线和方案中，因误报“落入”而被要求改结构、被淘汰或被打回的，合计不超过 20%（初始值），由平台负责人与研发负责人逐条核对原因；
   - **比对结论沿用正确**：只改尺寸的方案沿用原结论；增加、取消或改动任一结构后，应重新核对的格全部重新核对；权利要求原文、技术特征或标准用语的范围一改，对应结论全部失效；
   - **放行关口拦截率 = 100%**（至少 14 个故意出错的用例：打样时生产国缺一格专利比对、未拆解的家族被记为“与方案无关”、开模时有无关家族没有接受、检索记录漏一个沿用部位、没有写明结构的严重失效模式没有判断、首次打样未填代理人确认结果、复核不一致的格只有研发负责人的依据、开模时漏一个销售国、图纸的结构清单未确认、模拟后改参数、指标可信等级不足、阻塞问题未关闭、图纸尺寸不一致等）：全部被拦下，并准确指出缺哪一项；
   - **评价与流程可重复**：同一方案重复评价得分一致；寻优中途重启服务，流程能从断点继续，不丢结果，也不超出模拟次数上限；用完搜索次数后被打回的方案，能用预留次数完成修改和复核；
   - **Hold-out 历史项目盲测有效方案产出率 ≥ 70%**（样本量 $H = 8$ 个试点客户的未入库历史项目，其中含至少 4 个曾发生试产/客诉翻车的项目，且失效原因与首期选定部位有关）：导入任何历史数据前先登记这 8 个项目，寻优小试验用过的项目不得列入，其图纸、模拟、实测与 8D 记录一律不入库；不足 8 个时只报告实际数量和结果，不判定通过；由研发负责人在测试前写定评分表和已知的失效原因，平台负责人隐去来源并与历史方案混排后交其评分，在 ≥ 75% 的翻车项目中提前预警对应失效机理，且 ≥ 70% 项目的输出方案达到可进入打样验证水平（只评选定部位的技术方案，不看专利采集是否齐全）。同时用评价器按同一权重给输出方案和历史定型方案打分，只报告结果，不设通过线。
3. **Phase 3 实物效果与产品化验收（阶段末）**：
   - **样机达到目标书**：首个在研项目的最终样机（对照样机不计入），每台的硬约束全部满足、关键指标实测值全部达到目标值，目标值以该版本所用的目标书为准，中途放宽过目标的，须同时报告原目标；
   - **v2 优于 v1**：v1 未达到目标值的关键指标全部改善，已达到的仍然达到，且改善幅度大于测量重复误差和各台之间的差异（每版默认至少 3 台相同的样机，对照样机不计入）。v1 已全部达到目标值时，此项只记录结果；
   - **不低于现有水平**：最终样机与标杆机（有历史定型产品的一并比较）按同一方法实测，再用同一权重打分（成本都按同一算法估算），综合得分不低于对方（初始值，由研发负责人在打样前确认）；
   - 以上三项按实际完成的打样轮次报告，来不及完成的不判定通过；
   - **复制到新客户**：第二家客户只用安装包、空白模板、配置和客户插件完成部署，产品代码零改动。暂无第二家客户时，在一套全新的空白环境中演练；
   - **补上的 Wiki 功能**：综合页的每条结论都能点到记录，裁剪附图的标号与原图一致，判别问题只改变排序、不减少专利件数；
   - **升级不丢数据**：在试点客户数据的副本上完成一次产品升级和一次知识更新，升级前后客户数据逐表核对一致，再正式升级；
   - **不夹带客户数据**：安装包发布前逐一扫描，不含任何客户的数值、文件和名称。
4. **Phase 4 扩展验收**：
   - **扩展到新品类**：第二个领域包挂载并通过加载自检，`packages/*` 零改动；
   - 排故与情报流程的验收标准在 Phase 3 结束时确定。
