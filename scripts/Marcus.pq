// Name this function Marcus in Excel Power Query.
// Example: Marcus("quotes", [codes = "000001,600519,hk00700,usAAPL"])
(dataset as text, optional parameters as nullable record, optional rejectStale as nullable logical) as table =>
let
    Known = {"quotes", "snapshot", "bars", "minutes", "factors", "financials", "global", "filings", "reports"},
    Path = if List.Contains(Known, dataset)
           then "api/csv/" & dataset
           else error Error.Record("Marcus", "不支持的数据表", dataset),
    Inputs = if parameters = null then [] else parameters,
    Response = Web.Contents("http://127.0.0.1:8765", [
        RelativePath = Path,
        Query = Inputs,
        Timeout = #duration(0, 0, 2, 0),
        IsRetry = true,
        ManualStatusHandling = {400, 404, 503}
    ]),
    Status = Record.FieldOrDefault(Value.Metadata(Response), "Response.Status", 200),
    Raw = if Status = 200 then Response
          else error Error.Record(
              "Marcus",
              try Json.Document(Response)[error] otherwise "请求失败，请检查终端和输入参数",
              Status
          ),
    Parsed = Csv.Document(Raw, [Delimiter = ",", Encoding = 65001, QuoteStyle = QuoteStyle.Csv]),
    Headers = Table.PromoteHeaders(Parsed, [PromoteAllScalars = true, Culture = "en-US"]),
    Required = {"code", "retrieved", "source", "stale", "warning"}
               & (if dataset = "global" then {"period", "derived"} else {}),
    Valid = if Table.HasColumns(Headers, Required)
            then Headers
            else error Error.Record("Marcus", "数据表结构与终端不匹配", Table.ColumnNames(Headers)),
    Names = Table.ColumnNames(Valid),
    Blanks = Table.ReplaceValue(Valid, "", null, Replacer.ReplaceValue, Names),
    Dates = {"date", "day", "period", "filed", "updated", "start", "end"},
    Texts = {"code", "name", "currency", "standard", "derived", "sector", "board", "adjustment", "mode",
             "org", "id", "url", "path", "kind", "title", "broker", "rating",
             "source", "warning", "retrieved", "time"},
    ColumnType = (key as text) as type =>
        if key = "stale" then Int64.Type
        else if key = "period" and dataset = "global" then type text
        else if List.Contains(Dates, key) then type date
        else if List.Contains(Texts, key) then type text
        else if List.Contains({"filings", "reports"}, dataset) and not Text.StartsWith(key, "EPS_")
             then type text
        else type number,
    Typed = Table.TransformColumnTypes(Blanks, List.Transform(Names, each {_, ColumnType(_)}), "en-US"),
    Result = if rejectStale = true and List.Contains(Typed[stale], 1)
             then error Error.Record("Marcus", "刷新失败，只有历史缓存，请检查数据源", dataset)
             else Typed
in
    Result
