"""Public read API used by the desktop app, Python clients and Excel."""

import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

from . import disclosures, financials, market
from .net import Invalid, Unavailable, is_offline, stamp, symbol


def is_global(code):
    if not code.startswith(("hk", "us")):
        return False
    from . import global_markets

    if not global_markets.valid(code):
        raise Invalid("港美股代码无效")
    return True


def codes_from(value):
    codes = list(dict.fromkeys(value.strip().split(",")))
    if not 1 <= len(codes) <= 200:
        raise Invalid("交易代码需为 1 至 200 个")
    for code in codes:
        if not is_global(code):
            symbol(code, index=True)
    return codes


class Service:
    def __init__(self, store):
        self.store = store

    def directory(self, refresh=False):
        return self.store.cached("directory", 86400, market.directory, refresh=refresh, floor=600)

    def grouped_quotes(self, codes, refresh):
        groups = [[c for c in codes if not is_global(c)], [c for c in codes if is_global(c)]]

        def job(block):
            if is_global(block[0]):
                from . import global_markets

                loader = global_markets.quotes
            else:
                loader = market.quotes
            try:
                return self.store.cached(
                    "quotes:" + ",".join(sorted(block)), 30, lambda: loader(block), refresh=refresh
                )
            except Unavailable as exc:
                return {
                    "data": [],
                    "warning": str(exc),
                    "stale": True,
                    "cached": False,
                    "fetched": stamp(),
                }

        batches = [ls[i : i + 80] for ls in groups for i in range(0, len(ls), 80)]
        if is_offline():
            return self.store.offline_quotes(codes, batches)
        with ThreadPoolExecutor(3) as pool:
            packets = list(pool.map(job, batches))
        for packet in packets:
            if packet["data"] and not packet["cached"]:
                self.store.remember_quotes(
                    packet["data"], datetime.fromisoformat(packet["fetched"]).timestamp()
                )
        found = {r["code"]: r for b in packets for r in b["data"]}
        history = self.store.recall_quotes([c for c in codes if c not in found])
        if history:
            found.update({row["code"]: row for _, row in history})
            packets.append(
                dict(
                    stale=True,
                    cached=True,
                    warning="部分证券仅有本机历史报价",
                    fetched=stamp(min(ts for ts, _ in history)),
                )
            )
        missing = [c for c in codes if c not in found]
        if not found:
            raise Unavailable(next((p["warning"] for p in packets if p.get("warning")), "暂无报价"))
        response = dict(
            data=[found[c] for c in codes if c in found],
            cached=all(p["cached"] for p in packets),
            stale=any(p["stale"] for p in packets),
            fetched=min(p["fetched"] for p in packets),
        )
        issues = [p["warning"] for p in packets if p.get("warning")]
        if missing:
            issues.append("暂无报价 " + ", ".join(missing[:10]))
        if issues:
            response["warning"] = "。".join(issues)
        return response

    def get(self, route, params):
        refresh = params.get("refresh") == "1"
        code = params.get("code", "")

        def cached(key, ttl, loader, floor=10):
            return self.store.cached(key, ttl, loader, refresh=refresh, floor=floor)

        if route == "directory":
            return self.directory(refresh)
        if route == "calendar":
            from . import calendar_data

            codes = codes_from(params.get("codes", ""))
            if len(codes) > 120 or not all(c.isdigit() for c in codes):
                raise Invalid("日历仅支持 1 至 120 个 A 股代码")
            codes.sort()
            return cached("calendar:" + ",".join(codes), 3600, lambda: calendar_data.calendar(codes), 90)
        if route in {"rates", "indicators", "indicator"}:
            from . import macro

            if route == "indicator":
                key = params.get("key", "")
                if key not in {"fx", "dexchus"}:
                    raise Invalid("不支持此指标")
                return cached(f"indicator:{key}", 6 * 3600, lambda: macro.indicator(key), 60)
            return cached(route, 6 * 3600, macro.rates if route == "rates" else macro.indicators, 60)
        if route == "global-directory":
            from . import global_markets

            return cached("international", 86400, global_markets.directory, 1800)
        if route == "search":
            from . import global_markets

            term = params.get("q", "").strip()
            if not 1 <= len(term) <= 50 or not re.fullmatch(r"[\w .&/-]+", term):
                raise Invalid("请输入名称或代码")
            return cached("symbol:" + term, 86400, lambda: global_markets.search(term))
        if route == "quotes":
            return self.grouped_quotes(codes_from(params.get("codes", "")), refresh)
        if route == "snapshot":

            def load():
                stocks = self.directory()["data"]
                return market.snapshot(stocks)

            packet = cached("snapshot", 600, load, 60)
            if not packet["cached"]:
                self.store.remember_quotes(
                    packet["data"]["rows"], datetime.fromisoformat(packet["fetched"]).timestamp()
                )
            return packet
        if route == "factors":
            period = params.get("period", "latest")
            return cached("factors:" + period, 21600, lambda: market.factors(period), 180)
        if route == "pdf":
            path = params.get("path", "")
            return cached("text:" + path, 30 * 86400, lambda: disclosures.pdf(path), 120)
        if route == "bars":
            adj = params.get("adjustment", "qfq")
            if adj not in ("qfq", "raw"):
                raise Invalid("可选 qfq 或 raw")
            if is_global(code):
                from . import global_markets

                module = global_markets
            else:
                symbol(code, index=True)
                module = market
            return cached(f"bars2:{code}:{adj}", 900, lambda: module.bars(code, adj), 15)
        if route == "minutes":
            if is_global(code):
                from . import global_markets

                module = global_markets
            else:
                symbol(code, index=True)
                module = market
            return cached("minutes:" + code, 60, lambda: module.minutes(code), 10)
        if route == "global" and is_global(code):
            from . import global_markets

            return cached("global2:" + code, 14400, lambda: global_markets.overview(code), 60)
        symbol(code)
        if route == "profile":
            return cached("profile:" + code, 86400, lambda: market.profile(code), 300)
        if route == "financials":
            return cached("financials:" + code, 21600, lambda: financials.financials(code), 60)
        if route == "filings":
            raw = params.get("page", "1")
            if not raw.isdigit() or len(raw) > 4 or not 1 <= int(raw) <= 1000:
                raise Invalid("页码无效")
            page = int(raw)
            query = params.get("q", "").strip()
            if len(query) > 80:
                raise Invalid("关键词过长")

            def load_filings():
                try:
                    org = next((s["org"] for s in self.directory()["data"] if s["code"] == code), "")
                except Unavailable:
                    org = ""
                return disclosures.filings(code, org, page, query)

            return cached(f"filings:{code}:{page}:{query}", 900, load_filings, 20)
        if route == "reports":
            packet = cached("reports:" + code, 14400, lambda: disclosures.reports(code), 60)
            if params.get("asof"):
                packet["data"] = disclosures.report_view(packet["data"], params["asof"])
            return packet
        raise Invalid("未知接口")

    def table(self, dataset, params):
        if dataset not in {
            "snapshot",
            "factors",
            "bars",
            "quotes",
            "financials",
            "filings",
            "reports",
            "global",
            "minutes",
            "rates",
            "indicators",
            "indicator",
            "calendar",
        }:
            raise Invalid("不支持此表")
        packet = self.get(dataset, params)
        data = packet["data"]
        if dataset == "quotes":
            rows = data
        elif dataset == "global":
            rows = [
                {k: r.get(k) for k in ("period", "start", "end", "currency", "standard")}
                | {"derived": " − ".join(r.get("derived") or [])}
                | r["values"]
                for r in data["rows"]
            ]
        elif dataset == "minutes":
            rows = [dict(day=data["day"], **r) for r in data["rows"]]
        elif dataset == "financials":
            mode = params.get("mode", "ytd")
            if mode not in ("ytd", "quarter", "ttm"):
                raise Invalid("无效财期口径")
            rows = [
                dict(
                    period=r["period"],
                    filed=r["filed"],
                    updated=r.get("updated"),
                    mode=mode,
                    warning="。".join(r.get("flags", [])),
                    **(r[mode] or {}),
                )
                for r in data["rows"]
            ]
        elif dataset == "reports":
            rows = [
                {
                    **{k: v for k, v in r.items() if k != "eps"},
                    **{"EPS_" + str(k): v for k, v in r["eps"].items()},
                }
                for r in data["rows"]
            ]
        else:
            rows = data["rows"]
        issues = [packet.get("warning")]
        if isinstance(data, dict):
            issues.extend([data.get("note"), *data.get("issues", []), *data.get("warnings", [])])
        return [
            {
                **({"code": params["code"]} if "code" in params and "code" not in row else {}),
                **row,
                **({"adjustment": data["adjustment"]} if dataset == "bars" else {}),
                "retrieved": packet["fetched"],
                "stale": int(packet["stale"]),
                "source": row.get("source") or (data.get("source") if isinstance(data, dict) else ""),
                "warning": "。".join(filter(None, [*issues, row.get("warning")])),
            }
            for row in rows
        ]
