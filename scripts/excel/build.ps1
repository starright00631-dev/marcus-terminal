# Rebuild the companion template from a blank, editable layout and native queries.
# Requires PowerShell 7 on Windows, desktop Excel, Python 3.11+ and a local Marcus server.
param(
    [string]$OutputFile = (Join-Path $PSScriptRoot '..\..\outputs\marcus-v1\Marcus.xlsx'),
    [string]$Python = 'python'
)
$ErrorActionPreference = "Stop"
$OutputFile = [IO.Path]::GetFullPath($OutputFile)
if (Test-Path -LiteralPath $OutputFile) {throw "Destination already exists. Use -OutputFile to select a new file."}
if ([IO.Path]::GetExtension($OutputFile) -ne '.xlsx') {throw "Expected an .xlsx file"}
$layout = Join-Path $PSScriptRoot 'layout.xlsx'
$packager = Join-Path $PSScriptRoot 'publish.py'
& $Python $packager $layout
if ($LASTEXITCODE -ne 0) {throw "Layout checks failed"}
$health = Invoke-RestMethod -Uri 'http://127.0.0.1:8765/api/health' -NoProxy -TimeoutSec 5 -MaximumRedirection 0
if ($health.app -ne "marcus-terminal") {throw "Start Marcus on port 8765"}
$work = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\run\xl'))
[void][IO.Directory]::CreateDirectory($work)
$temporary = Join-Path $work ("publish-" + [guid]::NewGuid().ToString("N") + ".xlsx")
$app = $null
$book = $null
$excelVersion = $null
function Get-RgbCode([string]$hex) {
    return [Convert]::ToInt32($hex.Substring(4,2)+$hex.Substring(2,2)+$hex.Substring(0,2),16)
}
function Add-MarcusQuery([object]$sheet, [string]$name, [string]$target) {
    $query = [System.IO.File]::ReadAllText((Join-Path $PSScriptRoot ($name+".pq")))
    [void]$book.Queries.Add($name, $query)
    $conn = 'OLEDB;Provider=Microsoft.Mashup.OleDb.1;Data Source=$Workbook$;Location='+$name+';Extended Properties=""'
    $tab = $sheet.ListObjects.Add(0,$conn,$true,1,$sheet.Range($target))
    $qt = $tab.QueryTable
    $qt.CommandType = 2
    $qt.CommandText = 'SELECT * FROM ['+$name+']'
    $qt.BackgroundQuery = $false
    $qt.RefreshOnFileOpen = $false
    $qt.AdjustColumnWidth = $false
    $qt.PreserveFormatting = $true
    $qt.RefreshStyle = 0
    $qt.RefreshPeriod = 0
    Write-Host ("Loading local data "+$name)
    $ok = $qt.Refresh($false)
    Write-Host "$name refresh $ok rows $($tab.ListRows.Count) cols $($tab.ListColumns.Count)"
    if (!$ok) {throw ($name+" refresh failed")}
    $tab.Name = $name+"Table"
    $tab.TableStyle = "TableStyleLight9"
    $tab.ShowTableStyleRowStripes = $true
    $header = $tab.HeaderRowRange
    $header.Interior.Color = Get-RgbCode "183654"
    $header.Font.Color = Get-RgbCode "FFFFFF"
    $header.Font.Name = "Microsoft YaHei"
    $header.Font.Size = 10
    $header.Font.Bold = $true
    $header.HorizontalAlignment = -4108
    $header.VerticalAlignment = -4108
    $header.Borders.Item(11).LineStyle = 1
    $header.Borders.Item(11).Color = Get-RgbCode "FFFFFF"
    $header.Borders.Item(11).Weight = 2
    $tab.DataBodyRange.Font.Name = "Microsoft YaHei"
    $tab.DataBodyRange.Font.Size = 10
    $tab.DataBodyRange.VerticalAlignment = -4108
    $tab.DataBodyRange.Font.Color = Get-RgbCode "142943"
    $tab.DataBodyRange.Columns.Item(1).NumberFormat = "@"
    $tab.DataBodyRange.Columns.Item(1).Font.Bold = $true
    $tab.DataBodyRange.Columns.Item(1).HorizontalAlignment = -4108
    $tab.DataBodyRange.Columns.Item($tab.ListColumns.Count).WrapText=$true
    $tab.DataBodyRange.Columns.Item($tab.ListColumns.Count).Font.Color = Get-RgbCode "9A4B1B"
    # A new query table can reset the first column's size and header height.
    $sheet.Range("B7").ColumnWidth=17
    $sheet.Range("B7").RowHeight=27
    $sheet.Range("B8").RowHeight=21
    $money = '#,##0.00;(#,##0.00);"-"'
    $price = '#,##0.00##;(#,##0.00##);"-"'
    $percent = '0.00%;(0.00%);"-"'
    if ($name -eq "Quotes") {
        $sheet.Range("B8:B57").NumberFormat="@"
        $sheet.Range("G8:G57").NumberFormat="yyyy-mm-dd"
        $sheet.Range("E8:E57,O8:R57").NumberFormat=$price
        $sheet.Range("F8:F57").NumberFormat=$percent
        $sheet.Range("J8:M57").NumberFormat=$money
        $sheet.Range("N8:N57").NumberFormat='#,##0;(#,##0);"-"'
        $sheet.Range("D8:D57,H8:I57").HorizontalAlignment=-4108
    } else {
        $sheet.Range("B8:B19").NumberFormat="@"
        $sheet.Range("C8:C19,K8:K19,M8:M19").NumberFormat="yyyy-mm-dd"
        $sheet.Range("D8:D19,F8:F19,H8:I19").NumberFormat=$money
        $sheet.Range("E8:E19,G8:G19,J8:J19").NumberFormat=$percent
        $sheet.Range("L8:L19").HorizontalAlignment=-4108
    }
    $qt.WorkbookConnection.Name="Marcus "+$name
    $qt.WorkbookConnection.RefreshWithRefreshAll = $true
    $qt.WorkbookConnection.OLEDBConnection.BackgroundQuery = $false
    $qt.WorkbookConnection.OLEDBConnection.RefreshOnFileOpen = $false
}
function Set-MarcusView([object]$sheet,[int]$col) {
    $sheet.Activate()
    $win = $book.Windows.Item(1)
    $win.FreezePanes = $false
    $win.DisplayGridlines = $false
    $win.Zoom = 90
    $win.SplitRow = 7
    $win.SplitColumn = $col
    $win.FreezePanes = $true
    $win.ScrollRow = 1
    $win.ScrollColumn = 1
    $sheet.Range("A1").Select() | Out-Null
}
try {
    $app = New-Object -ComObject Excel.Application
    $app.Visible = $false
    $app.DisplayAlerts = $false
    $app.EnableEvents = $false
    $app.AskToUpdateLinks = $false
    $app.AutomationSecurity = 3
    $excelVersion=$app.Version
    $book = $app.Workbooks.Open($layout,0,$true)
    $q = $book.Worksheets.Item(1)
    $f = $book.Worksheets.Item(2)
    Write-Output "Excel $excelVersion"
    $argsQ = $book.Queries.Add("自选代码", '"000001,600519,hk00700,usAAPL" meta [IsParameterQuery=true,Type="Text",IsParameterQueryRequired=true]')
    $argsF = $book.Queries.Add("财报代码", '"600519" meta [IsParameterQuery=true,Type="Text",IsParameterQueryRequired=true]')
    $fx = $book.Queries.Add("Marcus", [System.IO.File]::ReadAllText((Join-Path $PSScriptRoot "..\Marcus.pq")))
    Add-MarcusQuery $q "Quotes" "B7"
    Add-MarcusQuery $f "Quarters" "B7"
    $app.CalculateUntilAsyncQueriesDone()
    $app.CalculateFull()
    $qTable=$q.ListObjects.Item(1)
    $fTable=$f.ListObjects.Item(1)
    if ($qTable.ListRows.Count -ne 4 -or $fTable.ListRows.Count -ne 12) {throw 'Unexpected counts'}
    if ($q.Range("B8").Text -cne "000001" -or $f.Range("B8").Text -cne "600519") {throw 'Incorrect security codes'}
    Set-MarcusView $f 3
    Set-MarcusView $q 3
    foreach ($target in @($qTable,$fTable)) {
        $target.DataBodyRange.ClearContents() | Out-Null
        $target.QueryTable.RefreshOnFileOpen=$false
    }
    $app.CalculateFull()
    if ($q.Range("C5").Text -ne "待刷新" -or $f.Range("C5").Text -ne "待刷新") {throw 'Rows were not cleared'}
    $book.SaveAs($temporary,51)
} catch {
    Write-Output $_.Exception.Message
    Write-Output $_.ScriptStackTrace
    if ($app) {
      foreach ($err in $app.OLEDBErrors) {Write-Output ("OLEDB " + $err.ErrorString)}
    }
    throw
} finally {
    if ($book) {$book.Close($false)}
    if ($app) {$app.Quit()}
    foreach ($o in @($qTable,$fTable,$q,$f,$argsQ,$argsF,$fx,$book,$app)) {
        if ($null -ne $o -and [Runtime.InteropServices.Marshal]::IsComObject($o)) {
            [void][Runtime.InteropServices.Marshal]::ReleaseComObject($o)
        }
    }
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
}
try {
    & $Python $packager $temporary $OutputFile
    if ($LASTEXITCODE -ne 0) {throw "Publication checks failed"}
    Write-Output "Created $OutputFile"
} finally {
    if (Test-Path -LiteralPath $temporary) {Remove-Item -LiteralPath $temporary}
}
