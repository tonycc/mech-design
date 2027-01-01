# mech-design

精密机械设计智能体平台。方案以 `docs/platform/architecture_and_roadmap_v3.md`（v3.4）为准，首个领域包的方案见 `docs/projects/reel_transmission_project_v0.1.md`。

整套系统（含采集和处理）装在客户服务器，安装和运行见 `deploy/`，在 main 上打 `v1.2.3` 标签发布到 GitHub；本机只用于开发，里面都是测试数据。

任务和进度见 `docs/tasks.md`，不用 GitHub Issues。开始或完成一项任务、发现新工作时，在同一次改动里更新它。开发做完只标“待验收”，由用户按“怎么验收”操作确认后才标“完成”。

## 常用命令

```bash
pnpm install
pnpm dev              # 本机打开门户，自动备好数据库，第一次启动时导入一次本机 private/samples 里的记录文件，没有就从空的开始，以后不再读取，改代码后自动刷新，并在后台运行任务和定期任务，正在运行的做完后换用新代码；改了表结构或 scripts/ 要重启；--demo 另加虚构品类和三种角色的账号，不运行任务
pnpm accounts:reset   # <账号> 忘记密码时换成随机密码；首个平台负责人账号由 pnpm dev 第一次启动时新建并显示
pnpm typecheck
pnpm test             # 不需要数据库
pnpm test:db          # 需要 DATABASE_URL，会新建临时库，用完删除
pnpm ui:check         # 检查页面规范
pnpm records:check    # 检查记录文件是否合格，不需要数据库；默认检查本机的 private/samples，也可写明目录
pnpm domains:check    # 检查领域包的 9 项资产，默认检查 domains/；仓库里还没有领域包，可写明目录
pnpm patents:parse    # 解析已保存的专利页，与 .text.json 核对；--write 写入
pnpm patents:fetch    # <公开号> 抓取整个家族，写入知识库，立即生效；新家族另加 --domain，部位由大模型标注，也可用 --slots 指明；--retry 立即重试没取全的
pnpm patents:split    # 拆解还没拆的专利，补标没有标完的部位；加公开号或家族编号只拆这些，以前没有通过的也重拆
pnpm patents:regression  # 改了解析规则后运行，需要本机 private/ 里的真实专利页
pnpm db:migrate       # 只建知识库的表；采集和处理用的表由 pnpm dev 建。需要 PGroonga，数据库见 deploy/compose.yaml
pnpm records:import   # [目录] 检查通过后把记录文件导入数据库，只增改、不删除；两边都改过的列为冲突，加 --overwrite 才以文件为准
pnpm records:export   # <空目录> 把数据库里的全部记录导出成文件，不含原件
sh deploy/install.sh --build  # 从源代码构建镜像并安装一整套，和客户服务器上一样；用 --port、--dir、--project 与已有的分开；同一目录再运行就是升级，--restore 从备份恢复
```

改了 `packages/server/src/db/` 的 `schema.ts`、`library-schema.ts`（知识库）或 `collection-schema.ts`（采集和处理用）后，运行 `pnpm db:generate --name <说明>` 生成迁移；手写的加 `--custom`，并用 `--only tables` 或 `--only collection` 指明写给哪一套。已合并的迁移不改，只新增。

## 规则

- `packages/` 不得出现具体品类，注释和测试数据也不行；品类内容放 `domains/`，测试用虚构品类。
- 知识以数据库的 `library_records` 为唯一依据，改动只经 `commit-records.ts` 写入，记录、修改历史、查询用的表和 Wiki 页面在同一事务里更新；不直接改这些表。
- `records/` 只是记录的文件写法，用于开发和测试；改了文件要运行 `pnpm records:import` 才会进数据库。`.text.json` 由程序从原件提取，不手工修改。
- 引文逐字取自该国原文，不用机器翻译。查不到的写 `UNKNOWN`，不写“无”，也不猜。
- 白灯只能由人查过官方登记簿后填写，程序不得自动改成白灯。
- Wiki 页面由记录生成，只存在数据库里，不能单独修改；专利比对和放行不读它。
- 知识库不分品类和部位：人不用选，程序也不标。现有代码里还有的按 P1-102 去掉，不再新增用法。
- 查专利须返回所选国家除白灯以外的全部家族，不按归类或关键词删减；每次都写明“只查了库里已有的专利”，查出 0 件不得当作没有风险。
- 尽量不让人维护和确认数据：程序能定的自动定，定不了的照样入库，并在返回给 Agent 的内容里写明不确定；人只纠错。白灯除外。
- 不编造指标、红线或求解器来让检查通过；缺什么就如实报缺。
- 仓库是公开的。客户数据和名称、红线真实值、真实专利样板、专利原件（`raw/`）和评测题不进仓库；本地要用时放 `private/`，样板放 `private/samples`。用到样板的测试在没有样板时跳过，所以同时要有虚构品类的用例。
- 不会被读取的文件要报错，不能静默跳过：导入以文件为准，读不到就等于从库里删除。
- 页面和原型按 `docs/platform/admin_ui_spec.md` 制作。
- 新增校验规则时，同时加一个故意出错的用例。
- 类型直接由 Node 去除，不编译：相对导入写 `.ts` 后缀，不用 `enum`、参数属性等需要转换的语法。
