@echo off
setlocal
set "CERT_PROFILE=%~1"
if "%CERT_PROFILE%"=="" (
  echo Usage: build.bat CERTIFICATE_PROFILE_NAME
  echo Example: build.bat MySamsungTV
  exit /b 2
)

set "TIZEN="
where tizen >nul 2>nul
if not errorlevel 1 set "TIZEN=tizen"
if "%TIZEN%"=="" if exist "%USERPROFILE%\tizen-studio\tools\ide\bin\tizen.bat" set "TIZEN=%USERPROFILE%\tizen-studio\tools\ide\bin\tizen.bat"
if "%TIZEN%"=="" (
  echo Tizen CLI not found. Install Tizen Studio and add its tools\ide\bin folder to PATH.
  exit /b 3
)

pushd "%~dp0"
echo Building Tizen Web Application...
call "%TIZEN%" build-web -- .
if errorlevel 1 goto :error

echo Packaging WGT with certificate profile "%CERT_PROFILE%"...
call "%TIZEN%" package -t wgt -s "%CERT_PROFILE%" -- .
if errorlevel 1 goto :error

echo.
echo Build completed. Find the WGT file in the Tizen Studio package output directory.
popd
exit /b 0

:error
echo.
echo Tizen build failed. Check the SDK version, TV Extension and certificate profile.
popd
exit /b 1
