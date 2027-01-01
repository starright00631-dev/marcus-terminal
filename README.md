# Marcus 投研终端

打开 Marcus 就能看到自选公司和持仓的变化。它会在本机核对利润、现金流、银行指标和券商预期，列出容易漏看的差异。每一条发现都能展开看数字和依据。

**[下载 Windows 便携版与 Excel 模板](https://github.com/starright00631-dev/marcus-terminal/releases/latest/download/Marcus-windows-x64.zip)**　[仅下载程序](https://github.com/starright00631-dev/marcus-terminal/releases/latest/download/Marcus.exe)　[所有版本](https://github.com/starright00631-dev/marcus-terminal/releases)

![今日工作台，包含全市场涨跌分布、公司研究发现、自选与日程](docs/images/today.png)

上图来自干净工作区和公开数据源。首次启动有八家示例公司，无需注册或配置 API 密钥，分组可以改成自己的名单。个人资料保存在本机。

## 先看一个实例

美的集团 2026 年第三季度归母净利润同比增加约 30.78 亿元，同期扣非归母减少 17.12 亿元。两者方向相反，因为非经常损益同比增加约 47.90 亿元。可核对[公司三季报第 2 至 4 页](https://static.cninfo.com.cn/finalpage/2026-10-30/1225645132.PDF#page=2)。

这是「公司研究发现」能自动列出的变化。选择「核对依据」看计算，进入「财务分析 → 单季 → 利润拆解」检查其他季度。上面的数值来自特定财期，工作台会随新数据更新。收入同比上升且利润下降、存货和收入增速相差较大、银行净息差变化等各有独立的[判定规则](docs/signals.md)。

![个股研究，含价格、成交量、关键财务和同业](docs/images/company.png)

## 日常用法

- 打开[今日工作台](docs/daily.md)查看新发现、历史参照、选股变化和即将到来的[分红与披露日程](docs/calendar.md)。点证券进入「研究简报」，复制或下载有来源的 Markdown、PDF 和 Excel。个人笔记和估值假设默认不进入简报。
- 想核实研究预期，搜索 `600519`，进入「公告与研报」。对比年报披露前的机构盈利预期与实际值，再打开年报查原文。搜索关键词，将带页码的摘录和下次复核日一起记下。
- 想找下一批研究对象，在「市场选股」选「增收不增利」，再限制行业、规模或财报期。勾选证券看共同交易日走势、波动、回撤和相关性。条件和自选组会留在本机。
- 同时持有 A 股、港股和美股，在「我的组合 → 从 Excel 粘贴」输入代码、股数、每股成本、币种四列。查看各币种市值、合计敞口和价格或汇率变化影响。
- 在「研究跟踪」保存[自选快照](docs/changes.md)，下次打开看新财报、数据修订和价格变化。导入自己的 [PDF 和文本](docs/library.md)，离线搜索和摘录。用[笔记复盘](docs/review.md)比较记录之后的股价和基准表现。

[财报与三档估值](docs/finance.md) · [公告与研报](docs/research.md) · [港美股](docs/global.md) · [宏观与利率](docs/macro.md) · [连接 Excel 和 Python](docs/excel.md)

## 运行

Windows x64 用户下载便携版并解压，双击 `Marcus.exe`。本地服务启动后会打开 [127.0.0.1:8765](http://127.0.0.1:8765/)。使用期间保留控制台窗口。退出前等右上角显示「本机」，在设置里点「关闭服务」。程序没有代码签名，可用发布页的 SHA256SUMS.txt 核对下载文件。

参数 `--offline` 可让程序从启动起只读已存行情。也可在设置中随时切换。第一次取数需要联网。配套工作簿 `Marcus.xlsx` 不含预存行情，启动终端后在桌面 Excel 中点「数据 → 全部刷新」。

从源码运行需要 Git、Node.js 24、npm 和 uv。首次安装需要联网。

```sh
git clone https://github.com/starright00631-dev/marcus-terminal.git
cd marcus-terminal
uv sync --python 3.12 --frozen
npm ci
npm run build
uv run --frozen python start.py
```

可选的 `--port 8877` 更换端口，`--data 路径` 指定单独的数据目录，`--no-browser` 仅启动服务。要实时修改界面，先按上面步骤构建和启动服务，在另一个终端执行 `npm run dev`。

## 覆盖范围与口径

| 任务 | 可用内容 | 使用时请留意 |
| --- | --- | --- |
| 行情和选股 | 自选、分时、日 K、复权切换、全市场成交快照、行业筛选 | 公开报价可能延时或中断。快照仅含最近主要交易日有成交的证券，目录数量不等于覆盖量。 |
| 财报和估值 | 累计、单季、年度、滚动 12 月、财务三表、银行指标和估值敏感性 | 供应商会订正历史数据。选历史财期仍配当前价格，不能据此做当时可交易的回测。估值为用户假设下的情景。 |
| 公告和研报 | 原文链接、可检索 PDF、机构去重、盈利预期修订和事后核对 | 公开样本不完整。扫描件或加密 PDF 可能没有可读文字。港美股功能与 A 股有别。 |
| 海外和宏观 | 财报原币、披露入口、中美国债收益率、国内月度经济指标、汇率参考 | 目录包括部分基金及其他证券，能搜到不代表有完整报表。跨市场收盘不同步，日均汇率不能用于成交。 |
| 持仓和跟踪 | 持仓成本、当日价格影响、估值、条件提醒、定期复核 | 持仓按当前数量估算，未还原历史交易。提醒需要终端打开。没有下单、账户托管或外发通知。 |

数据来自公开可访问的第三方服务，包括腾讯、东方财富、巨潮资讯、港交所、Nasdaq、加拿大央行和 FRED 等。不同页面标出数据来源、时间、口径及缺项。源站可能限流、变更字段或停止服务。原始披露优先。仓库未附带批量行情、付费研报或商业数据库。使用、存储和再分发数据请遵守各提供方条款。

## 个人数据

默认仅监听本机回环地址。Windows 数据目录是 `%LOCALAPPDATA%\MarcusTerminal`，其他平台默认为 `~/.local/share/MarcusTerminal`。持仓数量、成本、笔记和个人资料库保存在本机。行情和搜索会向相应提供方请求证券代码或关键词。任何能访问此系统账号或本机端口的程序都可能读取数据，请勿把端口暴露到公网。

在「数据与设置」可备份工作区 JSON，或导出迁移 ZIP。JSON 包含持仓、笔记、分组、选股条件和估值。迁移 ZIP 还包含自选和筛选历史、每日参照与个人资料库提取文字，内附恢复说明。**两者都没有加密**，请妥善保管。请另存 PDF 原件。要保留已下载的市场缓存，可在完全关闭服务后将整个数据目录复制到新位置，再用 `--data` 指向副本。

## 开发与测试

```sh
uv run --frozen ruff check marcus scripts tests start.py
uv run --frozen python -m unittest discover -s tests
npm run build
npx playwright install chromium --only-shell
npm test
```

浏览器测试使用独立临时工作区和合成行情，不访问真实持仓。在 Windows x64 上执行 `uv run --frozen python scripts/package.py` 可生成无 Excel 模板的便携版。要加入模板，先按[Excel 说明](docs/excel.md)构建干净的工作簿，再传 `--with-excel`。前端为 React、TypeScript、ECharts，服务端为 Python、SQLite。详见[设计取舍](docs/design.md)。代码使用 [MIT 许可](LICENSE)，第三方数据和文档的权利归各自权利人。
