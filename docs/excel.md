# 用 Excel 刷新 Marcus 数据

在终端点「导出 Excel」可保留这次分析的数值。要反复更新同一个工作簿，用配套的 `Marcus.xlsx`。需要其他数据时，可以把下文的 Power Query 函数加到自己的文件里。

Windows 用户从[发布页](https://github.com/starright00631-dev/marcus-terminal/releases)下载并解压 `Marcus-windows-x64.zip`，运行 `Marcus.exe`。配套工作簿位于解压目录，查询函数和 Python 示例位于 `scripts` 文件夹。仅下载程序时，请另取同一版本的工作簿。从源码运行的用户可单独下载工作簿。请保留终端运行窗口。

## 用配套工作簿

1. 保持 Marcus 运行在默认本机端口 `8765`。用支持 Power Query 的 Excel 桌面版打开 `Marcus.xlsx`。分发文件只有示例代码、公式和表头，首次需要刷新。
2. 在「数据」中点「全部刷新」。首次连接若要求选择身份验证方式，核对网址为 `http://127.0.0.1:8765` 后选「匿名」。查询只访问此地址，不读取其他工作簿或工作表中的数据。
3. 在「数据 → 查询和连接」中双击参数「自选代码」或「财报代码」，修改「当前值」，关闭并上载后再次「全部刷新」。也可在 Power Query 编辑器中打开「管理参数」。不要在结果表中改代码，刷新会替换结果。

| 参数 | 示例值 | 用途 |
| --- | --- | --- |
| 自选代码 | `000001,600519,hk00700,usAAPL` | 最多 50 个不同代码，重复项合并。港股请加 `hk`，美股请加 `us`。纯数字按六位 A 股处理 |
| 财报代码 | `600519` | 单个 A 股，显示最近 12 个可取季度。最近四季合计要求过去一年有四个完整季度的对应金额 |

自选行情保留每只股票的交易日、当地时间和币种。总市值和成交额按各自币种的亿计，财报按人民币亿元计。财报的收入列对一般企业取营业总收入，银行、证券和保险取营业收入。工作簿把涨跌幅、同比和净利率转换成 Excel 的百分比，直接引用即可。括号表示负数，横线表示零或汇总数据不足，明细空白表示缺失或不适用。

看到「缓存回退」「无报价」或「见提示」时，向右查看取数时间和来源提示。「常规」可能命中有效缓存。Excel 刷新失败可能仍显示上次保存的结果，请检查「查询和连接」中的刷新结果及实际数据日期。

在 Windows Excel 16.0 中已重新打开并刷新两张表，测试过调整证券数量、改查银行财报和保留前导零。其他版本和平台的刷新行为未验证。工作簿不含宏，打开时不自动刷新。外部连接被组织策略禁止时，请保留现有设置，改用终端导出或 CSV。

## 不使用 Power Query 时

- 在「数据与设置 → Excel 数据连接」点数据名称，浏览器会下载当前 CSV。用表格软件的导入功能选择 UTF-8 和逗号分隔，**导入前**把代码、编号指定为文本。自动识别为数字后再改为文本，会丢失前导零。
- 复制同一行的网址，可以在本机用支持 HTTP 的工具读取。链接使用当前端口和打开设置时的证券代码。自选组变化后要重新复制链接。工作簿里的「自选代码」参数也不会跟随网页自动修改。
- macOS 或 Linux 可从源码启动 Marcus，使用本机浏览器下载 Excel 或 CSV，也可以使用下方 Python 示例。Windows 便携版的程序和启动脚本仅适用于 Windows。

## 把查询加到自己的工作簿

1. 在本机浏览器地址栏粘贴 `http://127.0.0.1:8765/api/csv/quotes?codes=000001,600519`，确认服务有响应。若使用自定义端口，把该网址和函数中的 `8765` 改成实际端口。
2. 在 Excel 桌面版依次选择「数据 → 获取数据 → 从其他源 → 空白查询」。进入「高级编辑器」，用 [Marcus.pq](../scripts/Marcus.pq) 的全部内容替换原文。将查询名称改为 `Marcus`，保留为函数。
3. 再建一个空白查询，在高级编辑器粘贴这行。第一次连接本机地址时选「匿名」。看到包含 `000001` 的表格后，选择「关闭并上载」。

```m
Marcus("quotes", [codes = "000001,600519,hk00700,usAAPL"])
```

同一工作簿只需建一次函数。每个数据集单独建立查询，以后用「数据 → 全部刷新」重新请求本地服务。Excel 可能在同一查询组合多个来源时要求设置隐私级别，无需关闭隐私检查。工作簿发给别人后，对方也需要在自己的机器上运行 Marcus 才能刷新。分享前请确认没有保留自己的行情清单、持仓或其他私人数据。

## 可直接粘贴的查询

**把美的集团每季度的归母与扣非并排，单位换成亿元。** 最后一个参数 `true` 表示若上游请求失败、只有过期缓存，就停止加载。

```m
let
    Source = Marcus("financials", [code = "000333", mode = "quarter"], true),
    Keep = Table.SelectColumns(Source, {"code", "period", "filed", "profit", "adjusted", "source", "retrieved", "stale", "warning"}, MissingField.UseNull),
    Result = Table.TransformColumns(Keep, {
        {"profit", each _ / 100000000, type number},
        {"adjusted", each _ / 100000000, type number}
    })
in
    Result
```

**比较同一个财期的公司。** 用指定季度末避免混入不同财期。覆盖范围以实际返回记录为准。

```m
let
    Source = Marcus("factors", [period = "2026-09-30"]),
    Peers = Table.SelectRows(Source, each List.Contains({"000333", "000651", "600690"}, [code])),
    Result = Table.Sort(Peers, {{"profitYoY", Order.Descending}})
in
    Result
```

**拉一只股票的日线。** `raw` 是未复权行情。请求 `qfq` 时也要看返回的 `adjustment` 列，部分来源只提供未复权数据。长期前复权可能出现非正历史价格，计算收益率时应检查分母和复权口径。

```m
Marcus("bars", [code = "600519", adjustment = "raw"])
```

**检查港美股的单季数据来源。** `period` 中的 `Q6`、`Q9`、`FY` 分别表示半年累计、前三季累计、全年。`Q1` 到 `Q4` 表示单季。以下查询只保留单季，避免把累计数和单季数重复相加。

```m
let
    Source = Marcus("global", [code = "usAAPL"]),
    Quarters = Table.SelectRows(Source, each List.Contains({"Q1", "Q2", "Q3", "Q4"}, Text.AfterDelimiter([period], "/"))),
    Result = Table.SelectColumns(Quarters, {"code", "period", "start", "end", "currency", "standard", "revenue", "profit", "derived", "source", "retrieved", "stale", "warning"}, MissingField.UseNull)
in
    Result
```

`derived` 是文本列。空白表示该期间来自数据源，有值时列出用于推算单季的两份累计报表。例如，`2026/Q6 − 2026/Q1` 表示用半年累计减一季度，得到二季度的营收和利润。资产负债表沿用季末余额，每股收益不做差。若 `derived` 列缺失，请同步更新终端和查询函数。

**核对已公布的分红方案。** 取平安银行和贵州茅台的数据，筛选实施方案。此例不判断持有人是否有权获得分红。

```m
let
    Source = Marcus("calendar", [codes = "000001,600519"]),
    Plans = Table.SelectRows(Source, each [kind] = "distribution" and [implemented] = true),
    Result = Table.SelectColumns(Plans, {"code", "name", "period", "summary", "cash10", "record", "ex", "pay", "url", "reference", "source", "stale", "warning"}, MissingField.UseNull)
in
    Result
```

其他常用输入可单独作为查询。

| 查询 | 覆盖范围 |
| --- | --- |
| `Marcus("snapshot")` | 有效 A 股成交快照，受源站实际返回和成交状态限制 |
| `Marcus("factors", [period = "latest"])` | 各公司最新累计指标，先检查每行的 `period` |
| `Marcus("financials", [code = "000001", mode = "ttm"])` | A 股近 12 个月数据。另可选 `quarter` 单季和 `ytd` 年初累计 |
| `Marcus("global", [code = "usAAPL"])` | 港美股财报。`period` 保留为财年文本，`start` 和 `end` 为实际起止日期，按 `currency` 与 `standard` 区分报表币种和准则 |
| `Marcus("minutes", [code = "000333"])` | 来源最近一个交易日的分时数据，查看 `day` 和 `time` |
| `Marcus("filings", [code = "600519", page = "1", q = "回购"])` | A 股公告标题与原文链接，页码从 1 起。无匹配时 CSV 返回错误 |
| `Marcus("reports", [code = "600519"])` | A 股公开研报索引，`EPS_YYYY` 按来源返回的年份动态增减 |
| `Marcus("quotes", [codes = "sh000001,000001", refresh = "1"])` | 上证指数与平安银行。请求刷新仍受服务器的最短缓存时间限制 |
| `Marcus("calendar", [codes = "000001,600519"])` | 分红送转和财报预约，限 1 至 120 个 A 股代码。用 `kind` 区分 `distribution` 与 `earnings` |
| `Marcus("rates")` | 中美国债收益率。期限收益率为百分数，`gap10` 等利差以基点计 |
| `Marcus("indicators")` | 国内月度数据。`date` 为 `YYYY-MM` 统计月份文本，不能当作发布日期 |
| `Marcus("indicator", [key = "fx"])` | 加拿大央行日均参考汇率及交叉计算的美元、人民币、港元汇率 |
| `Marcus("indicator", [key = "dexchus"])` | 美联储纽约午间美元兑人民币参考汇率，与日均数据分开使用 |

## 读数前检查

- `code`、`org`、`id` 为文本。A 股六位代码，港股形如 `hk00700`，美股形如 `usAAPL`。行情接口最多 200 个不同代码，用英文逗号连接，不加空格。模板自选表限 50 个。利率、宏观和汇率表按 `date` 查找，无证券代码。
- A 股的 `period`、`filed`、`updated`、`date`、`day` 为日期。行情的 `time` 保留原市场时间文本，`retrieved` 为带时区的取数时间文本。取数时间与交易日不同很正常，尤其节假日和跨市场数据。
- [日历](calendar.md)中 `record`、`ex`、`pay` 为登记、除权除息和派现日期，`scheduled` 和 `actual` 为预约和实际披露日。`board` 在日历中为董事会预案公告日期，在 A 股财务筛选中为板块文本。`implemented`、`noPayment`、`eligibleEstimate` 和 `published` 在查询中为逻辑值。派现、送股和转增按每十股计。空值保留为空。
- `stale` 为整数。1 表示回退到旧缓存，0 也可能命中有效缓存。查看 `warning` 和 `source`，并检查实际交易日期、报告期间和币种。省略第三个参数时保留旧缓存并带标识。上游只返回部分代码时，请与请求清单核对缺项。
- 数值列以数字返回，空白表示缺失或不适用。A 股财报金额为人民币元、股数为股。多市场价格和市值按各自 `currency` 列，不宜直接相加。百分数按百分点数值表示，`pct = 2.5` 即 2.5%，要套用 Excel 百分比格式时先除以 100。
- `factors.gross` 是毛利率，`financials.gross` 是毛利金额。单股财报的毛利率是 `grossMargin`。其他口径见[财务与估值](finance.md)。历史数字可能经过修订。
- 如果出现本机连接错误，先核对端口、服务状态和查询写法。若数据源无记录或参数无效，查询会显示错误提示。Excel 刷新失败时可能保留工作表上的旧值。

函数用微软文档中的 [Web.Contents](https://learn.microsoft.com/en-us/powerquery-m/web-contents) 组合本机 URL 与参数，按 [Csv.Document](https://learn.microsoft.com/en-us/powerquery-m/csv-document) 读取 UTF-8 CSV，再通过 [Table.TransformColumnTypes](https://learn.microsoft.com/en-us/powerquery-m/table-transformcolumntypes) 转换列类型。

## Python 也能读同一组数据

在源码根目录或解压后的便携包目录运行以下命令。需要本机安装 Python 3，无需额外包。macOS 和 Linux 可将 `python` 换成 `python3`，源码用户也可用 `uv run --frozen python`。使用其他本机端口时在命令末尾加 `--port 8877`，其中数字换成实际端口。第三条命令遇到过期缓存会返回错误。

```powershell
python scripts/read_marcus.py
python scripts/read_marcus.py financials code=000333 mode=quarter --limit 2
python scripts/read_marcus.py bars code=600519 adjustment=raw --reject-stale
python scripts/read_marcus.py global code=usAAPL --limit 8
python scripts/read_marcus.py calendar "codes=000001,600519" --limit 5
python scripts/read_marcus.py indicator key=fx --limit 2
```

[示例程序](../scripts/read_marcus.py) 的 `table` 返回 CSV 字符串，便于保留证券代码和原始精度。下面这个例子只把确有数值的归母净利润转成十进制数。

```python
from decimal import Decimal
from scripts.read_marcus import table

for row in table("financials", code="000333", mode="quarter", reject_stale=True)[:8]:
    profit = Decimal(row["profit"]) / 100_000_000 if row["profit"] else None
    print(row["code"], row["period"], profit, row["source"], row["warning"])
```

首次读取需要联网取数。已有数据能否离线读取取决于本地缓存中是否有相同参数的结果。

## 从源文件重建配套工作簿

本节仅供维护者使用。Windows 上需要 Excel 桌面版、PowerShell 7、Python 3.11 或以上，以及正在本机 `8765` 端口运行的 Marcus。在完整[源码](https://github.com/starright00631-dev/marcus-terminal/tree/main/scripts/excel)的项目根目录执行下面的命令。便携版无需构建。

```powershell
pwsh -File scripts/excel/build.ps1
```

脚本用独立的隐藏 Excel 实例打开 `scripts/excel/layout.xlsx`，接入 `Quotes.pq` 和 `Quarters.pq`，检查返回结果后清空数据。打包程序检查本机地址、文件路径、作者信息和结果区，再生成 `outputs/marcus-v1/Marcus.xlsx`。已有同名文件时请用 `-OutputFile` 指定新文件名。布局文件本身不含数据连接。
