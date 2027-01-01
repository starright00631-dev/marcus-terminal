let
    Entries = Text.Split(Text.Replace(自选代码,"，",","),","),
    CleanCode = (entry as any) as nullable text =>
        let
            token = if entry = null then "" else Text.Trim(Text.From(entry, "en-US")),
            lower = Text.Lower(token),
            body = Text.Range(lower, List.Min({2, Text.Length(token)})),
            IsDigits = (s as text) as logical => Text.Length(s)>0 and Text.Select(s, {"0".."9"})=s,
            us = Text.StartsWith(lower, "us") and Text.Length(body)>0 and Text.Length(body)<=9
                 and Text.Select(body, {"a".."z","."})=body,
            stock = if token="" then null
                    else if IsDigits(token) and Text.Length(token)<=6 then Text.PadStart(token,6,"0")
                    else if Text.StartsWith(lower,"hk") and IsDigits(body) and Text.Length(body)<=5 then "hk"&Text.PadStart(body,5,"0")
                    else if List.Contains({"hkhsi","hkhstech","hkhscei"},lower) then "hk"&Text.Upper(body)
                    else if us then "us"&Text.Upper(body)
                    else if (Text.StartsWith(lower,"sh") or Text.StartsWith(lower,"sz")) and IsDigits(body) and Text.Length(body)=6 then lower
                    else error Error.Record("Marcus","请使用六位 A 股代码、hk 加数字或 us 加代码",token)
        in stock,
    Unique = List.Distinct(List.RemoveNulls(List.Transform(Entries, CleanCode))),
    Codes = if List.Count(Unique)>50 then error Error.Record("Marcus", "每次最多 50 个代码",List.Count(Unique)) else Unique,
    Requested = Table.FromColumns({Codes},type table[code=text]),
    Fields = {"name","currency","price","pct","day","time","pe","pb","cap","amount","volume","prev","open","high","low","source","retrieved","warning","stale"},
    Source = if List.IsEmpty(Codes) then #table({"code"} & Fields,{}) else Marcus("quotes", [codes=Text.Combine(Codes,",")]),
    Prices = Table.SelectColumns(Source,{"code"} & Fields,MissingField.UseNull),
    Joined = Table.NestedJoin(Requested, {"code"}, Prices, {"code"}, "stock", JoinKind.LeftOuter),
    Full = Table.ExpandTableColumn(Joined,"stock",Fields),
    Labeled = Table.AddColumn(Full,"flag",each
        if [price]=null and [stale]=1 then "无价，回退"
        else if [price]=null then "无报价"
        else if [stale]=1 then "缓存回退"
        else if [warning]<>null then "见提示"
        else "常规",type text),
    Scaled = Table.TransformColumns(Labeled,{
        {"pct",each _ / 100,type number},
        {"cap", each _ / 100000000,type number},
        {"amount", each _ / 100000000,type number}}),
    Columns = {{"code","行情代码"},{"name","证券简称"},{"currency","币种"},{"price","最新价"},{"pct","涨跌幅"},
        {"day","交易日"},{"time","当地时间"},{"flag","取数标记"},{"pe","市盈率 TTM"},{"pb","市净率"},
        {"cap","总市值（亿）"},{"amount","成交额（亿）"},{"volume","成交量（股）"},{"prev","昨收"},
        {"open","开盘"},{"high","最高"},{"low","最低"},{"source","来源"},{"retrieved","取数时间（含时区）"},{"warning","来源提示"}},
    Final = Table.RenameColumns(Table.SelectColumns(Scaled,List.Transform(Columns, each _{0})),Columns)
in
    Final
