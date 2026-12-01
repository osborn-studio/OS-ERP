# 伴圆 ERP 云端迁移

## 完整界面和业务运行方式

`server-cloud-full.mjs` 加载原 ERP 的 React 构建、路由、权限和业务代码。PostgreSQL 通过 REST/Broker 为每个账套保存独立的原始账库检查点。Node 进程在内存中执行原有 SQLite 查询及事务，并在写请求返回前等待 PostgreSQL 确认账套的新版本。该运行方式保留原有查询、事务和单据行为。业务 SQL 仍由内存中的 SQLite 执行，逐业务表的 PostgreSQL 原生查询迁移另见本页末尾。

1. 将演示主库快照及清单放在源码库之外，打包应包含两个可见账套和隐藏的服装测试库。用 Node.js 22 执行 `npm run build`，再执行 `node scripts/prepare-cloud-full-publish.mjs --out <新发布目录> --manifest <快照清单绝对路径> --operator-keys <新私密文件绝对路径>`。密钥文件和 SQLite 快照均由操作者私下持有。包内只含摘要、密钥校验值、源码、构建物和运行依赖。
2. 在 ERP 已有独立 Page 的租户数据库运行 `server/cloud/checkpoint-schema.sql` 和 `server/cloud/checkpoint-chunks-schema.sql`。验证应用运行身份可读取配置，在各账套表创建和更新检查点，并读取或新增分块。普通网页访问者无法直接访问这些表。千问内置动态发布入口为 `server-cloud-full.mjs`，默认端口 8081。已有 ERP URL 随版本保留。
3. 新版本首次启动时，用 `node scripts/import-cloud-full.mjs --url <ERP HTTPS 根地址> --data-dir <快照绝对目录> --keys <私密文件绝对路径>` 上传指定账套。导入工具先查站点拒绝匿名访问，再分块上传并核对 PostgreSQL 的整库摘要回执。服务端先存入独立校验的分块，然后原子更新该账套的检查点版本。带账套数据的请求只发给 ERP 自己的 HTTPS 入口。原账号及密码照常登录，站点密钥用于防止公网访客直接尝试演示口令。
4. 用原账号登录两套账，核对采购、库存、销售、POS、经销商、制造和资金路径。外部集成应使用隔离账号做验收，尚在用的钉钉或飞书环境凭据需要由平台托管。会话重新签发，原演示奇门密文保留原解密配置。发生写入回执不明或代际冲突时，运行实例拒绝继续读取未确认数据，重启后重新从 PostgreSQL 装载。

## 当前可运行范围

云端先行版由 React 和一个 Node.js 22 进程组成。Node 同源提供 `/cloud` 页面及 `/api/cloud/*`，数据库经 PostgreSQL 兼容 REST 或平台 Broker 访问。当前迁移范围是两公司账套、先行版账号校验、已保存采购对账快照的分页、状态筛选与明细。查询按登录会话绑定账套，并按当前账号状态核验会话。

先行版只读。导入内容是一次快照，快照的时间和来源由迁移记录管理。库存、销售、POS、制造、财务、MCP 和采购对账写入仍使用本地 ERP 的业务引擎。云端未迁移的接口明确返回 501。

先行版账号可在其绑定公司内查看采购对账快照。用于限定范围的验证账号应由管理员单独配发。既有岗位的仓库、门店和组织级授权仍属于业务迁移范围。

## 连接方式

| 环境 | 配置 | 读取路径 |
| --- | --- | --- |
| 千问本地 Broker | 默认使用 `http://127.0.0.1:9001`。本应用验证时可用 `QW_DB_BROKER_URL` 指定另一回环地址 | `/rest/v1/<资源>`，使用运行时 Broker 协议 |
| 千问外部 REST | 同时设置 `SUPABASE_URL`、`SUPABASE_ANON_KEY`、`SUPABASE_INSTANCE_ID` | 应用附加 `/rest/v1` 和实例请求头 |
| 自管 PostgreSQL REST | 设置 `ERP_CLOUD_REST_URL` 和 `ERP_CLOUD_REST_TOKEN`。暴露非默认 schema 时可补 `ERP_CLOUD_REST_SCHEMA` | 使用所配置的完整 REST API 基址 |

配置不完整会停止启动。读服务不可用时返回错误，进程不会切到其他账库。外部地址使用 HTTPS。真实凭据放到平台密钥配置，并由目标环境回读服务角色权限。REST 分页使用 `Prefer: count=exact` 与 `Content-Range`。

## 构建、迁移及启动

1. 用 Node.js 22 安装项目依赖后运行 `npm run build:cloud`。运行 `npm run cloud:package` 生成 `.qw-pages/publish/`，也可通过 `-- --out <新目录>` 指定路径。发布目录包含 Node 入口、独立的 React 构建物和云端专用依赖清单，数据库迁移脚本放在 `database/`。
2. 在独立验证 schema 内执行 `server/cloud/schema.sql`（发布包路径为 `database/schema.sql`）。部署方确认 Broker 或 PostgREST 实际使用的 schema，并为应用专用角色授予 schema 的 `USAGE` 和这三张表的 `SELECT`。验证匿名和浏览器用户角色均无法读取表，且服务凭据仅由 Node 进程持有。快照表用复合键约束账套内的单号和 ID，应用查询始终绑定登录账套。使用千问外部 REST 参数时，需要确认平台颁发的是应用专用凭据，并在目标环境回读角色权限。
3. 可用 `node scripts/export-cloud-reconciliation.mjs --data-dir <本机演示库绝对目录> --out <新 SQL 绝对路径>` 导出两套演示采购对账快照。导出需要已标记为演示模式的 SQLite 源库。由验证库管理员审核、导入并核对各账套单号和行数。导出文件可能带演示经营明细，应留在受控目录。
4. 在已启用的账套中创建验证用户。用户名支持字母、数字、点、下划线、@ 和连字符，以字母或数字开头。岗位可设为 `admin`、`scm`、`purchase` 或 `finance`。管理员录入独立密码的 bcrypt 散列，启用账号，初始 `auth_version` 为 1。停用账号或提高版本可撤销既有会话。
5. 配置连接参数和独立的随机 `ERP_CLOUD_SESSION_SECRET`，再启动服务。源码目录运行 `npm run start:cloud`，发布目录运行 `npm ci --omit=dev` 后执行 `npm start`。绑定地址默认 `127.0.0.1`，端口默认 3000。平台按需配置 `HOST`、`PORT` 和 TLS 卸载。
6. 检查 `GET /api/cloud/health`，再打开 `/cloud`。分别使用两个账套的验证账号核对列表、分页、状态筛选及同 ID 单据的归属。写请求、跨账套复用会话和停用账号应继续被拒绝。

## 全系统迁移顺序

完整移植的基线取自执行切换时的现有 ERP 账库。业务数据使用原主键、单号、权限关联和审计记录，既有账号使用原密码散列和角色。应用在云端重新签发会话。千问网页发布成功、暂存导入成功和完整业务回归是各自独立的验收步骤。

### 全量数据核验

1. 用 `node scripts/snapshot-erp-cloud-source.mjs --data-dir <演示主库绝对目录> --out <新快照绝对目录>` 生成独立源快照及核验清单。SQLite Online Backup 将各账套已经提交的 WAL 内容纳入快照，各账套分别取一致点。可用 `--include-apparel` 将隐藏服装测试库一并留存在受控目录里。正式切换应在暂停源写入后生成最终快照，记录共同切换时刻。
2. 用 `node scripts/export-erp-pg-staging.mjs --data-dir <独立快照绝对目录> --out <新 SQL 绝对路径>` 导出受控的 PostgreSQL 暂存事务。在空的迁移验证库中用 `psql -X -v ON_ERROR_STOP=1 -f <SQL 路径>` 导入。快照及 SQL 路径设在源码仓库之外。快照、SQL 和迁移库包含密码散列及原始业务数据，只供迁移人员使用，排除在 Git、网页发布目录和公共 API 的访问范围之外。
3. 用 `node scripts/verify-erp-pg-staging.mjs --data-dir <快照绝对目录> --batch-id <导出批次> --schema <暂存 schema>` 重新比较 SQLite 和 PostgreSQL。连接参数由 libpq 提供，建议使用只读角色。三步均使用相同的账套范围。核验包含 SQLite 模式定义、单号序列、逐行值和数据量。业务程序使用的 PostgreSQL 表、约束和函数需另外实现并逐模块验收。
4. 在保留原口令的情况下，先在目标站点验证独立访问门禁覆盖网页和 API。以原权限分别登录两套账并跑完整流程。覆盖并发库存写入、部分失败回滚、POS 关班和日结、财务过账和核销、角色组织范围与服务重启后的持久性。验证通过后才切换 ERP 站点正式入口。

### 模块验收

| 批次 | 范围 | 验收重点 |
| --- | --- | --- |
| 基础 | 云端账套、身份、采购对账查询 | 重名账号、同单号、同数字 ID、会话撤销和快照完整性 |
| 采购与库存 | 请购、订单、到货、退货、库存批次、成本及对账写入 | 部分收货、重复请求、并发收货、库存余额及来源一致 |
| 生产与履约 | 制造、委外、销售、订货、OMS、POS | 领料与完工、部分发货、日结到销售与库存、失败恢复 |
| 资金与运维 | 结算、应收应付、核销、凭证、报表、权限和审计 | 制单复核分离、借贷平衡、旧审计链归档、双轨核对和回退 |

本地业务引擎使用 SQLite 同步语句及写事务。PostgREST 在单个请求内执行事务，多个 HTTP 请求不能共享提交边界。优先在目标环境验证指定数据库函数能否经受控 RPC 调用；具备该能力时，将同一业务动作的锁、幂等、单据、库存和审计纳入一次原子执行。若目标 Broker 只有普通表 REST，则继续开放已验证查询，并为跨表写入确认能在目标环境内提供事务的服务接口。生产切换以全模块迁移、账套范围、写入原子性、历史对账及回退演练通过为准。

参考 [PostgREST 事务](https://docs.postgrest.org/en/v12/references/transactions.html)、[PostgREST RPC](https://docs.postgrest.org/en/stable/references/api/functions.html) 和 [PostgreSQL 锁](https://www.postgresql.org/docs/current/explicit-locking.html)。
