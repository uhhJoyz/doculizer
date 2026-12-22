@echo off
rem Install Doculizer for ChatGPT Desktop: double-click this file. Options pass
rem through to install.ps1, e.g. "install.cmd -Uninstall". Without install.ps1
rem beside it (this file downloaded on its own), it runs the latest release's one.
setlocal
set "REPO=OWNER/REPO"
if exist "%~dp0install.ps1" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
) else (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "& ([scriptblock]::Create((Invoke-RestMethod 'https://github.com/%REPO%/releases/latest/download/install.ps1'))) %*"
)
set "code=%errorlevel%"
rem Started by double-click (cmd /c): keep the window open so the result can be read.
setlocal EnableDelayedExpansion
set "line=!cmdcmdline!"
if /i not "!line:/c =!"=="!line!" pause
exit /b %code%
