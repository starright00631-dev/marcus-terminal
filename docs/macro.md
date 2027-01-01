# 宏观与利率

## 三个常用操作

1. **比较中美国债**。点“中美利差”查看中国 10 年期减美国 10 年期。点“期限利差”比较各市场的长短端。修改起止日期，右侧曲线会同时展示起点虚线和终点实线。下表列出区间变化、最低值和最高值及其日期。
2. **按某一天的汇率试算**。选“外汇参考”，在“加拿大央行 · 日均交叉”中选 USD/CNY、HKD/CNY 或 USD/HKD，更改区间终点，输入金额或点“切换方向”。原始参考价与试算结果保留不同精度，试算使用未截断的比值。
3. **核对月度数据**。选“中国月度”，在物价、景气指数和货币供应量之间切换。月末有时仅公布了 PMI。可把截止月往前调一个月，让更多指标同时具备可比值。

顶部显示每项指标的最新观测日期，与该项上一次有效观测比较。选择日期只调整下方分析。图内滑块仅缩放视图。输入非观测日时，以区间内首末两条记录为准，请核对“实际比较”的日期。若某项在端点无值，该项区间变化留空。只有一条记录时只显示原值。

“导出区间”下载 Excel，包含比较表、选中日期的逐项数值、来源和计算说明。比较表同时列出区间极值日期和有效期数。并列极值取最早一天。“全量 CSV”包含该接口本次取回的所有行，保留原始缺项。

## 国债收益率

[东方财富中美国债收益率](https://data.eastmoney.com/cjsj/zmgzsyl.html)列明中国数据来自中国债券信息网，美国数据来自美联储。终端按日期从新到旧分页抓取，最多 3 页、每页 500 行，返回时按日期升序。各市场保留 2、5、10、30 年四个期限。曲线图横轴为这四个期限类别，点与点之间的连线用于观察形状。

| 序列 | 计算方式 |
|---|---|
| 收益率水平 | 单位为 %。例如 2.50 表示 2.50%。 |
| 中美利差 | 同一期限的中国收益率减美国收益率，再乘 100，单位为 bp。 |
| 期限利差 | 同一市场的 10 年期减 2 年期，再乘 100，单位为 bp。 |
| 区间变化 | 收益率终点减起点，换成 bp。已经用 bp 表示的利差只做减法。 |

1 bp 等于 0.01 个百分点。默认筛选两地均有 10 年期数据的日期。取消勾选可以看到仅单边有数据的日期。每一项利差仍需两项原值在该日同时存在。按各来源标注的当地日期匹配，两地收盘时间、币种与曲线方法有差异。美国口径可查阅[美国财政部收益率曲线方法](https://home.treasury.gov/policy-issues/financing-the-government/interest-rate-statistics/treasury-yield-curve-methodology/)。

## 两种汇率口径

- [加拿大央行 Valet](https://www.bankofcanada.ca/valet-api-how-to/)提供美元、人民币、港元各自兑加元的[日均参考汇率](https://www.bankofcanada.ca/rates/exchange/daily-exchange-rates/)。每项均为 1 单位外币对应的加元数。仅用同日数据计算 USD/CNY = USD/CAD ÷ CNY/CAD，USD/HKD = USD/CAD ÷ HKD/CAD，HKD/CNY = HKD/CAD ÷ CNY/CAD。缺少任一项时，相应交叉汇率留空。原值的四舍五入及取平均的方式会带来误差。
- [美联储 H.10 经 FRED 发布的 DEXCHUS](https://fred.stlouisfed.org/series/DEXCHUS)为纽约午间电汇买入参考价，按每美元对应人民币数表示。观测日期和实际发布时间存在间隔。与加拿大央行口径独立展示。
- 两种参考汇率均从当前年份减六年的 1 月 1 日起查询。区间变化按终点除以起点减一计算。参考价可能延迟，交易价格还会受点差、手续费和交易时间影响。台账折算选用加拿大央行口径。

## 中国月度指标

使用东方财富的 [CPI](https://data.eastmoney.com/cjsj/cpi.html)、[PPI](https://data.eastmoney.com/cjsj/ppi.html)、[采购经理指数](https://data.eastmoney.com/cjsj/pmi.html)、[货币供应量](https://data.eastmoney.com/cjsj/hbgyl.html)。每组取最近 180 个月，按所属月份合并。CPI 展示全国同比、环比，PPI 展示工业生产者出厂价格同比，M2 展示广义货币同比。同比或环比的变化单位为百分点。制造业 PMI 和非制造业商务活动指数的变化单位为点，50 为荣枯线。统计所属月早于或等于公布月，历史值可能修订，不能据此推断当时已公布的数值。

## 程序访问

| JSON 路径 | 行内字段 |
|---|---|
| `/api/rates` | `date`、`cn2/5/10/30`、`us2/5/10/30`、`gap2`、`gap10`、`cnSlope`、`usSlope` |
| `/api/indicator?key=fx` | `date`、`usdCny`、`usdHkd`、`hkdCny`，以及三个原值 `usdCad`、`cnyCad`、`hkdCad` |
| `/api/indicator?key=dexchus` | `date`、`usdCny` |
| `/api/indicators` | `date`（YYYY-MM）、`cpi`、`cpiMoM`、`ppi`、`pmi`、`nonManufacturing`、`m2` |

JSON 数据位于 `data.rows`，`data.links` 可回查来源。把 `/api/` 替换成 `/api/csv/` 可获取对应 CSV。终端在本机缓存，网页打开对应视图后才请求该组宏观数据。

## 交叉核验

2027-01-01 核验[美国财政部 2026 年原始数据](https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?data=daily_treasury_yield_curve&field_tdr_date_value=2026)，250 个观测日、4 个期限的 1,000 个值与来源接口一致。2026-12-25 美债无值，跨市场利差留空。另核对了[国家统计局 2026 年 12 月景气指标](https://www.stats.gov.cn/sj/zxfbhjd/202612/t20261231_1966220.html)及[11 月物价](https://www.stats.gov.cn/sj/zxfb/202612/t20261215_1966084.html)。这些核验覆盖所列样本，后续发布和修订以原始资料为准。
