@echo off
setlocal
pushd "%~dp0"
if not exist "%~dp0MarcusData\marcus.sqlite" (
  echo No MarcusData backup found alongside this script.
  echo Extract your private archive next to Marcus.exe before using this launcher.
  pause
  exit /b 1
)
"%~dp0Marcus.exe" --data "%~dp0MarcusData" --no-reuse
if errorlevel 1 pause
popd
