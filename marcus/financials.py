"""A-share statements on one calendar, with the vendor's *current* revisions.

Raw currency amounts and share counts are never rescaled here. Missing amounts
stay missing. We use quarter ends, not a positional offset in the returned rows.
"""

from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from math import isclose

from .net import CN, Unavailable, em, number, symbol

ENDS = ("03-31", "06-30", "09-30", "12-31")
SPECIAL = {"银行": "B", "证券": "S", "保险": "I"}
TITLES = {"main": "主要指标", "income": "利润表", "balance": "资产负债表", "cash": "现金流量表"}
REPORTS = {"income": "INCOME", "balance": "BALANCE", "cash": "CASHFLOW"}
UNITS = {"亿元": 1e8, "亿股": 1e8, "元": 1, "%": 1, "倍": 1, "百分点": 1}
# A statement can lag the indicator feed (or vice versa). Only like-for-like
# substitutions are allowed. The operating revenue line is never a substitute
# for total operating revenue at an industrial company.
FALLBACK = {
    "revenue": ("main", "TOTALOPERATEREVE"),
    "profit": ("main", "PARENTNETPROFIT"),
    "adjusted": ("main", "KCFJCXSYJLR"),
    "eps": ("main", "EPSJB"),
    "assets": ("main", "TOTAL_ASSETS_PK"),
    "allEquity": ("main", "TOTAL_EQUITY_PK"),
    "liabilities": ("main", "LIABILITY"),
    "cfo": ("main", "NETCASH_OPERATE_PK"),
    "cfi": ("main", "NETCASH_INVEST_PK"),
    "cff": ("main", "NETCASH_FINANCE_PK"),
}


def _fields(org):
    """Metadata also drives the table, metric inspector and Excel dictionary."""
    fields = {}
    financial = org in SPECIAL

    def add(key, label, table, column, kind="flow", unit="亿元"):
        fields[key] = {
            "key": key,
            "label": label,
            "table": table,
            "column": column,
            "kind": kind,
            "unit": unit,
            "scale": UNITS[unit],
        }

    def pl(key, label, column):
        add(key, label, "income", column)

    def bs(key, label, column):
        add(key, label, "balance", column, "point")

    def cf(key, label, column):
        add(key, label, "cash", column)

    def indicator(key, label, column, kind="report", unit="%"):
        add(key, label, "main", column, kind, unit)

    def calc(key, label, expression, unit="%"):
        add(key, label, "derived", expression, "calc", unit)

    if financial:
        pl("revenue", "营业收入", "OPERATE_INCOME")
        if org == "保险":
            pl("insurance", "保险业务收入", "INSURANCE_INCOME")
            pl("bankInterest", "银行业务利息净收入", "BANK_INTEREST_NI")
        else:
            pl("interestNet", "利息净收入", "INTEREST_NI")
            pl("feeNet", "手续费及佣金净收入", "FEE_COMMISSION_NI")
        if org == "证券":
            pl("brokerage", "经纪业务净收入", "AGENT_SECURITY_NI")
            pl("underwriting", "投行业务净收入", "SECURITY_UNDERWRITE_NI")
            pl("assetMgmt", "资管业务净收入", "ASSET_MANAGE_NI")
        if org == "银行":
            pl("interestIncome", "利息收入", "INTEREST_INCOME")
            pl("interestExpense", "利息支出", "INTEREST_EXPENSE")
        pl("expenses", "营业支出", "OPERATE_EXPENSE")
        pl("admin", "业务及管理费", "BUSINESS_MANAGE_EXPENSE")
        pl("creditLoss", "信用减值损失", "CREDIT_IMPAIRMENT_LOSS")
    else:
        pl("revenue", "营业总收入", "TOTAL_OPERATE_INCOME")
        pl("operatingRevenue", "营业收入", "OPERATE_INCOME")
        pl("interestIncome", "利息收入", "INTEREST_INCOME")
        pl("expenses", "营业总成本", "TOTAL_OPERATE_COST")
        pl("cost", "营业成本", "OPERATE_COST")
        pl("sell", "销售费用", "SALE_EXPENSE")
        pl("admin", "管理费用", "MANAGE_EXPENSE")
        pl("research", "研发费用", "RESEARCH_EXPENSE")
        pl("finance", "财务费用", "FINANCE_EXPENSE")
        pl("impairment", "资产减值损益", "ASSET_IMPAIRMENT_INCOME")
        pl("credit", "信用减值损益", "CREDIT_IMPAIRMENT_INCOME")
    pl("surcharge", "税金及附加", "OPERATE_TAX_ADD")
    pl("investment", "投资收益", "INVEST_INCOME")
    pl(
        "fairValue",
        "公允价值变动收益",
        "FAIRVALUE_CHANGE" if org == "保险" else "FAIRVALUE_CHANGE_INCOME",
    )
    pl("otherIncome", "其他收益", "OTHER_INCOME")
    pl("assetDisposal", "资产处置收益", "ASSET_DISPOSAL_INCOME")
    pl("operatingProfit", "营业利润", "OPERATE_PROFIT")
    pl("nonOpIncome", "营业外收入", "NONBUSINESS_INCOME")
    pl("nonOpExpense", "营业外支出", "NONBUSINESS_EXPENSE")
    pl("preTax", "利润总额", "TOTAL_PROFIT")
    pl("tax", "所得税费用", "INCOME_TAX")
    pl("net", "合并净利润", "NETPROFIT")
    pl("minority", "少数股东损益", "MINORITY_INTEREST")
    pl("profit", "归母净利润", "PARENT_NETPROFIT")
    pl("adjusted", "扣非归母净利润", "DEDUCT_PARENT_NETPROFIT")
    add("eps", "基本每股收益", "income", "BASIC_EPS", "report", "元")
    add("dilutedEPS", "稀释每股收益", "income", "DILUTED_EPS", "report", "元")
    pl("oci", "其他综合收益", "OTHER_COMPRE_INCOME")
    pl("comprehensive", "综合收益总额", "TOTAL_COMPRE_INCOME")

    if org == "银行":
        bs("centralBankCash", "现金及存放央行款项", "CASH_DEPOSIT_PBC")
        bs("interbankCash", "存放同业款项", "DEPOSIT_INTERBANK")
    else:
        bs("cash", "货币资金", "MONETARYFUNDS")
    if financial:
        bs("resale", "买入返售金融资产", "BUY_RESALE_FINASSET")
        bs("loans", "发放贷款和垫款", "LOAN_ADVANCE")
        bs("creditor", "债权投资", "CREDITOR_INVEST")
        bs("otherCreditor", "其他债权投资", "OTHER_CREDITOR_INVEST")
        bs("repo", "卖出回购金融资产款", "SELL_REPO_FINASSET")
        bs("deposits", "吸收存款", "ACCEPT_DEPOSIT")
        bs("agentFunds", "代理买卖证券款", "AGENT_TRADE_SECURITY")
        bs("margin", "融出资金", "FIN_FUND")
    else:
        bs("notes", "应收票据", "NOTE_RECE")
        bs("receivables", "应收账款", "ACCOUNTS_RECE")
        bs("prepaid", "预付款项", "PREPAYMENT")
        bs("inventory", "存货", "INVENTORY")
        bs("contractAssets", "合同资产", "CONTRACT_ASSET")
        bs("currentAssets", "流动资产合计", "TOTAL_CURRENT_ASSETS")
        bs("construction", "在建工程", "CIP")
    bs("investments", "长期股权投资", "LONG_EQUITY_INVEST")
    bs("fixed", "固定资产", "FIXED_ASSET")
    bs("intangibles", "无形资产", "INTANGIBLE_ASSET")
    bs("goodwill", "商誉", "GOODWILL")
    bs("assets", "资产总计", "TOTAL_ASSETS")
    if not financial:
        bs("shortDebt", "短期借款", "SHORT_LOAN")
        bs("notesPayable", "应付票据", "NOTE_PAYABLE")
        bs("payables", "应付账款", "ACCOUNTS_PAYABLE")
        bs("contractLiab", "合同负债", "CONTRACT_LIAB")
        bs("due", "一年内到期的非流动负债", "NONCURRENT_LIAB_1YEAR")
        bs("currentLiab", "流动负债合计", "TOTAL_CURRENT_LIAB")
        bs("longDebt", "长期借款", "LONG_LOAN")
    bs("bonds", "应付债券", "BOND_PAYABLE")
    bs("leases", "租赁负债", "LEASE_LIAB")
    bs("liabilities", "负债合计", "TOTAL_LIABILITIES")
    bs("capital", "实收资本或股本", "SHARE_CAPITAL")
    bs("capitalReserve", "资本公积", "CAPITAL_RESERVE")
    bs("retained", "未分配利润", "UNASSIGN_RPOFIT")
    bs("equity", "归母权益", "TOTAL_PARENT_EQUITY")
    bs("minorityEquity", "少数股东权益", "MINORITY_EQUITY")
    bs("allEquity", "所有者权益合计", "TOTAL_EQUITY")

    if financial:
        cf("interestReceived", "收取利息、手续费及佣金", "RECEIVE_INTEREST_COMMISSION")
        cf("interestPaid", "支付利息、手续费及佣金", "PAY_INTEREST_COMMISSION")
    else:
        cf("receipts", "销售商品、提供劳务收到现金", "SALES_SERVICES")
        cf("purchases", "购买商品、接受劳务支付现金", "BUY_SERVICES")
    cf("staff", "支付给职工及为职工支付现金", "PAY_STAFF_CASH")
    cf("paidTax", "支付的各项税费", "PAY_ALL_TAX")
    cf("inOperations", "经营活动现金流入", "TOTAL_OPERATE_INFLOW")
    cf("outOperations", "经营活动现金流出", "TOTAL_OPERATE_OUTFLOW")
    cf("cfo", "经营现金流净额", "NETCASH_OPERATE")
    cf("investIn", "收回投资收到的现金", "WITHDRAW_INVEST")
    cf("investOut", "投资支付的现金", "INVEST_PAY_CASH")
    cf("capex", "购建长期资产支付现金", "CONSTRUCT_LONG_ASSET")
    cf("cfi", "投资现金流净额", "NETCASH_INVEST")
    cf("debtIn", "取得借款收到的现金", "RECEIVE_LOAN_CASH")
    cf("debtOut", "偿还债务支付的现金", "PAY_DEBT_CASH")
    cf("divInterest", "分红及偿付利息支付现金", "ASSIGN_DIVIDEND_PORFIT")
    cf("cff", "筹资现金流净额", "NETCASH_FINANCE")
    cf("fx", "汇率变动影响", "RATE_CHANGE_EFFECT")
    cf("cashChange", "现金及等价物净增加额", "CCE_ADD")
    add("endingCash", "期末现金及等价物", "cash", "END_CCE", "point")

    indicator("shares", "总股数", "TOTAL_SHARE", "point", "亿股")
    indicator("bps", "每股净资产", "BPS", "point", "元")
    indicator("roe", "加权 ROE", "ROEJQ")
    if org == "银行":
        indicator("nim", "净息差", "NET_INTEREST_MARGIN")
        indicator("npl", "不良贷款率", "NONPERLOAN", "point")
        indicator("coverage", "拨备覆盖率", "BLDKBBL", "point")
        indicator("cet1", "核心一级资本充足率", "HXYJBCZL", "point")
        indicator("car", "资本充足率", "NEWCAPITALADER", "point")
        indicator("costIncome", "成本收入比", "REVENUE_RATIO")
    if org == "保险":
        indicator("nbv", "寿险新业务价值", "NBV_LIFE", "report", "亿元")
    if org == "证券":
        indicator("capitalRatio", "净资本 / 净资产", "JZBJZC", "point")

    for key in ("revenue", "profit", "adjusted", "cfo", "operatingRevenue", "receivables", "inventory"):
        if key in fields:
            label = fields[key]["label"]
            calc(key + "YoY", label + "同比", f"（本期{label} ÷ 上年同期 − 1）× 100，基数须为正")
    calc("nonRecurring", "非经常损益净额", "归母净利润 − 扣非归母净利润", "亿元")
    calc("netMargin", "归母净利率", f"归母净利润 ÷ {fields['revenue']['label']} × 100")
    calc("netMarginDelta", "归母净利率同比变动", "本期归母净利率 − 上年同期归母净利率", "百分点")
    calc("debtRatio", "资产负债率", "负债合计 ÷ 资产总计 × 100")
    if not financial:
        calc("gross", "毛利", "营业收入 − 营业成本", "亿元")
        calc("grossMargin", "毛利率", "毛利 ÷ 营业收入 × 100")
        calc("grossMarginDelta", "毛利率同比变动", "本期毛利率 − 上年同期毛利率", "百分点")
        calc("rdRatio", "研发费率", "研发费用 ÷ 营业收入 × 100")
        calc(
            "fcf",
            "经营现金减资本开支",
            "经营现金流净额 − 购建长期资产支付现金，非完整自由现金流",
            "亿元",
        )
        calc("cashConversion", "净现比", "经营现金流净额 ÷ 合并净利润 × 100，净利润须为正")
        calc("currentRatio", "流动比率", "流动资产合计 ÷ 流动负债合计", "倍")
    return fields


def _day(raw):
    try:
        return date.fromisoformat(str(raw)[:10]).isoformat()
    except ValueError:
        return None


def _index(code, rows, table, issues):
    """Reject crossed tickers, currencies, future notices and ambiguous duplicates."""
    result, conflicts = {}, set()
    today = datetime.now(CN).date().isoformat()
    invalid = 0
    for row in rows:
        end, notice = _day(row.get("REPORT_DATE")), _day(row.get("NOTICE_DATE"))
        if (
            row.get("SECURITY_CODE") != code
            or row.get("CURRENCY") != "CNY"
            or not end
            or end[5:] not in ENDS
            or end > today
            or (row.get("NOTICE_DATE") and not notice)
            or (notice and (notice > today or notice <= end))
        ):
            invalid += 1
            continue
        if end in result and result[end] != row:
            conflicts.add(end)
        result[end] = row
    for end in conflicts:
        del result[end]
    if conflicts:
        issues.append(
            f"{TITLES[table]}有同一财期多条不一致的记录，已排除 {', '.join(sorted(conflicts))}"
        )
    if invalid:
        issues.append(f"{TITLES[table]}跳过 {invalid} 条证券、币种或日期异常记录")
    return result


def _periods(period):
    year = int(period[:4])
    end = period[5:]
    prev = period[:5] + ENDS[ENDS.index(end) - 1] if end != "03-31" else None
    return prev, f"{year - 1}-{end}", f"{year - 1}-12-31"


def _diff(a, b):
    return a - b if a is not None and b is not None else None


def _ratio(a, b, scale=100):
    return scale * a / b if a is not None and b is not None and b > 0 else None


def _calc(values, before, industrial):
    get = values.get
    values["nonRecurring"] = _diff(get("profit"), get("adjusted"))
    values["netMargin"] = _ratio(get("profit"), get("revenue"))
    values["debtRatio"] = _ratio(get("liabilities"), get("assets"))
    if industrial:
        values["gross"] = _diff(get("operatingRevenue"), get("cost"))
        values["grossMargin"] = _ratio(get("gross"), get("operatingRevenue"))
        values["rdRatio"] = _ratio(get("research"), get("operatingRevenue"))
        values["fcf"] = _diff(get("cfo"), get("capex"))
        values["cashConversion"] = _ratio(get("cfo"), get("net"))
        values["currentRatio"] = _ratio(get("currentAssets"), get("currentLiab"), 1)
    for key in ("revenue", "profit", "adjusted", "cfo", "operatingRevenue", "receivables", "inventory"):
        if key in values:
            values[key + "YoY"] = _ratio(_diff(get(key), before.get(key)), before.get(key))
    for key in ("netMargin", "grossMargin"):
        if key in values:
            values[key + "Delta"] = _diff(get(key), before.get(key))


def _bridge(current, before):
    """Two exact, independent reconciliations to the same change in profit."""
    if not before:
        return None
    a, b = current.get, before.get
    delta = _diff(a("profit"), b("profit"))
    if delta is None:
        return None
    bridge = {"delta": delta}
    if a("netMargin") is not None and b("netMargin") is not None:
        scale = (a("revenue") - b("revenue")) * b("netMargin") / 100
        mix = (a("netMargin") - b("netMargin")) * a("revenue") / 100
        bridge.update(scale=scale, margin=mix)
    if a("adjusted") is not None and b("adjusted") is not None:
        bridge.update(
            recurring=a("adjusted") - b("adjusted"), other=a("nonRecurring") - b("nonRecurring")
        )
    return bridge


def _values(period, fields, docs):
    report, flags, substitutions = {}, [], {}
    for key, f in fields.items():
        if f["kind"] == "calc":
            continue
        value = number(docs.get(f["table"], {}).get(f["column"]))
        if key in FALLBACK:
            table, column = FALLBACK[key]
            check = number(docs.get(table, {}).get(column))
            if value is None and check is not None:
                substitutions[key] = column
                value = check
            elif (
                value is not None
                and check is not None
                and not isclose(value, check, rel_tol=1e-5, abs_tol=0.005)
            ):
                flags.append(f"{f['label']}与主要指标有差异，按报表列示")
        report[key] = value

    for key, x, y in (
        ("资产负债", "assets", ("liabilities", "allEquity")),
        ("税前利润", "preTax", ("tax", "net")),
        ("归母利润", "net", ("profit", "minority")),
    ):
        if all(report.get(k) is not None for k in (x, *y)):
            if not isclose(report[x], sum(report[k] for k in y), rel_tol=1e-6, abs_tol=1):
                flags.append(f"{key}勾稽不符，请核对公告原表")
    dates = {
        name: {"filed": _day(d.get("NOTICE_DATE")), "updated": _day(d.get("UPDATE_DATE"))}
        for name, d in docs.items()
    }
    notices = {d["filed"] for d in dates.values()} - {None}
    updates = [d["updated"] for d in dates.values()]
    if len(notices) > 1:
        flags.append("各表公告日期不同，按最晚日期标注")
    if any(d["filed"] is None for d in dates.values()):
        flags.append("部分数据缺公告日期，请核对原文")
    return {
        "period": period,
        "filed": max(notices, default=None),
        "updated": max(filter(None, updates), default=None),
        "dates": dates,
        "flags": flags,
        "substitutions": substitutions,
        "ytd": report,
    }


def _calculate(fields, records, industrial):
    """Turn the reported YTD series into comparable flows and point balances."""
    for period in sorted(records):
        row = records[period]
        ytd = row["ytd"]
        prev, prior, annual = _periods(period)
        preceding = records.get(prev, {}).get("ytd", {})
        comparable = records.get(prior, {}).get("ytd", {})
        base = records.get(annual, {}).get("ytd", {})
        row["quarter"], row["ttm"] = {}, {}
        for key, value in ytd.items():
            kind = fields[key]["kind"]
            if kind == "point":
                single = trailing = value
            elif kind == "report":
                single = trailing = None
            else:
                single = value if not prev else _diff(value, preceding.get(key))
                if period.endswith("-12-31"):
                    trailing = value
                elif value is None or base.get(key) is None or comparable.get(key) is None:
                    trailing = None
                else:
                    trailing = value + (base[key] - comparable[key])
            row["quarter"][key] = single
            row["ttm"][key] = trailing
        row["bridge"] = {}
        for mode in ("ytd", "quarter", "ttm"):
            values = row[mode]
            before = records.get(prior, {}).get(mode, {})
            _calc(values, before, industrial)
            row["bridge"][mode] = _bridge(values, before)


def financials(code: str) -> dict:
    """Fetch up to 48 report dates. One classification query, then three tables."""
    market = symbol(code).upper()
    condition = f'(SECURITY_CODE="{code}")'
    issues = []
    main = "RPT_F10_FINANCE_MAINFINADATA"
    index = _index(code, em(main, condition, n=48, sort="REPORT_DATE")[0], "main", issues)
    if not index:
        raise Unavailable("东方财富暂无该证券的人民币财报，请查看公司公告")
    latest = index[max(index)]
    org = latest.get("ORG_TYPE") or "通用"
    prefix = SPECIAL.get(org, "G")
    reports = {k: "RPT_F10_FINANCE_" + prefix + s for k, s in REPORTS.items()}
    docs = {"main": index}
    with ThreadPoolExecutor(max_workers=3) as pool:
        jobs = {
            table: pool.submit(em, name, condition, n=48, sort="REPORT_DATE")
            for table, name in reports.items()
        }
        for table, job in jobs.items():
            try:
                docs[table] = _index(code, job.result()[0], table, issues)
            except Unavailable:
                docs[table] = {}
            if not docs[table]:
                issues.append(f"{TITLES[table]}暂无数据，可刷新重试")
            elif max(docs[table]) != max(index):
                issues.append(f"{TITLES[table]}与主要指标最新财期不同，请核对原件")
    fields = _fields(org)
    records = {
        period: _values(period, fields, {t: rows[period] for t, rows in docs.items() if period in rows})
        for period in index
    }
    _calculate(fields, records, org not in SPECIAL)
    if not any(v["ytd"].get(k) is not None for v in records.values() for k in ("revenue", "profit")):
        raise Unavailable("缺少收入及归母净利润，请查公司公告")
    return {
        "code": code,
        "name": latest["SECURITY_NAME_ABBR"],
        "org": org,
        "source": "东方财富",
        "issues": issues,
        "url": f"https://emweb.eastmoney.com/PC_HSF10/NewFinanceAnalysis/Index?code={market}&type=web",
        "reports": {"main": main, **reports},
        "fields": fields,
        "rows": [records[p] for p in sorted(records, reverse=True)],
    }
