@echo off
setlocal EnableExtensions

set "CERT_PROFILE=%~1"
if "%CERT_PROFILE%"=="" (
  echo Usage: build.bat CERTIFICATE_PROFILE_NAME
  echo Example: build.bat MySamsungTV
  exit /b 2
)

set "PROJECT_DIR=%~dp0"
set "BUILD_DIR=%PROJECT_DIR%.buildResult"
set "TIZEN="

rem Prefer an explicitly supplied TIZEN_STUDIO installation directory.
if defined TIZEN_STUDIO if exist "%TIZEN_STUDIO%\tools\ide\bin\tizen.bat" (
  set "TIZEN=%TIZEN_STUDIO%\tools\ide\bin\tizen.bat"
)

rem Search PATH.
if "%TIZEN%"=="" (
  where tizen >nul 2>nul
  if not errorlevel 1 set "TIZEN=tizen"
)

rem Common Windows installation locations.
if "%TIZEN%"=="" if exist "C:\tizen-studio\tools\ide\bin\tizen.bat" (
  set "TIZEN=C:\tizen-studio\tools\ide\bin\tizen.bat"
)
if "%TIZEN%"=="" if exist "%USERPROFILE%\tizen-studio\tools\ide\bin\tizen.bat" (
  set "TIZEN=%USERPROFILE%\tizen-studio\tools\ide\bin\tizen.bat"
)
if "%TIZEN%"=="" if exist "%ProgramFiles%\tizen-studio\tools\ide\bin\tizen.bat" (
  set "TIZEN=%ProgramFiles%\tizen-studio\tools\ide\bin\tizen.bat"
)

if "%TIZEN%"=="" (
  echo Tizen CLI not found.
  echo Install Tizen Studio with Web CLI, or set TIZEN_STUDIO to its installation folder.
  exit /b 3
)

pushd "%PROJECT_DIR%"

echo.
echo [1/2] Building Tizen Web Application...
call "%TIZEN%" build-web -- "%PROJECT_DIR%"
if errorlevel 1 goto :error

if not exist "%BUILD_DIR%\config.xml" (
  echo Build output was not found: "%BUILD_DIR%"
  goto :error
)

echo.
echo [2/2] Packaging WGT with certificate profile "%CERT_PROFILE%"...
call "%TIZEN%" package -t wgt -s "%CERT_PROFILE%" -- "%BUILD_DIR%"
if errorlevel 1 goto :error

echo.
echo Build completed. WGT package:
dir /b "%BUILD_DIR%\*.wgt"

popd
exit /b 0

:error
echo.
echo Tizen build failed. Check the Web CLI, Samsung TV Extension and certificate profile.
popd
exit /b 1
