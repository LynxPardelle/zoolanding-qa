@echo off
setlocal
where.exe /q pwsh.exe
if errorlevel 1 (
  echo Se necesita PowerShell 7 para abrir los accesos de pruebas.
  pause >nul
  exit /b 1
)
pwsh.exe -NoLogo -NoProfile -STA -File "%~dp0scripts\testing-vault.ps1"
if errorlevel 1 (
  echo No se pudo abrir el acceso local. Usa tu perfil de Windows y PowerShell 7.
  pause >nul
  exit /b 1
)
