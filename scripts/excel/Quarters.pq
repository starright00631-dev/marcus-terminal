let
    Entry = 财报代码,
    Token = if Entry = null then "" else Text.Trim(Text.From(Entry,"en-US")),
    Code = if Text.Length(Token)>0 and Text.Length(Token)<=6 and Text.Select(Token,{"0".."9"})=Token
           then Text.PadStart(Token,6,"0")
           else error Error.Record("Marcus","请输入六位 A 股代码",Token),
    Source = Marcus("financials", [code=Code,mode="quarter"]),
    Recent = Table.FirstN(Table.Sort(Source,{{"period",Order.Descending}}),12),
    Labeled = Table.AddColumn(Recent,"flag",each if [stale]=1 then "缓存回退"
              else if [warning]<>null then "见提示"
              else "常规", type text),
    Columns = {{"code","证券代码"},{"period","季度末"},{"revenue","营业总收入"},{"revenueYoY","营收同比"},
        {"profit","归母净利润"},{"profitYoY","归母同比"},{"adjusted","扣非归母"},{"cfo","经营净现金流"},
        {"netMargin","归母净利率"},{"filed","公告日"},{"flag","取数标记"},{"updated","数据更新日"},
        {"source","来源"},{"retrieved","取数时间（含时区）"},{"warning","来源提示"}},
    Selected = Table.SelectColumns(Labeled,List.Transform(Columns, each _{0}),MissingField.UseNull),
    Amounts = List.Transform({"revenue","profit","adjusted","cfo"},(key)=>{key, each _ / 100000000,type number}),
    Rates = List.Transform({"revenueYoY","profitYoY","netMargin"},(key)=>{key, each _ / 100,type number}),
    Converted = Table.TransformColumns(Selected,Amounts & Rates),
    Final = Table.RenameColumns(Converted,Columns)
in
    Final
