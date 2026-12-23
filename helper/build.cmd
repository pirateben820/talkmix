@echo off
rem Builds TalkMix.exe and bin\tmhelper.exe with the C# compiler that comes with Windows.
rem Double-click this file, or run it in a terminal. "build.cmd nopause" never waits for a key.
setlocal
set "HERE=%~dp0"
set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"

rem Started by double-click (or from another program)? Then the window would close before
rem anything can be read, so wait for a key at the end.
set "WAIT="
set "HOW=%cmdcmdline:"=%"
if not "%HOW: /c =%"=="%HOW%" set "WAIT=1"
if /i "%~1"=="nopause" set "WAIT="

set "FAIL="
if not exist "%HERE%tmhelper.cs" set "FAIL=The files that belong next to build.cmd are missing. Unpack the whole TalkMix folder first, then run this again."
if not defined FAIL if not exist "%CSC%" set "FAIL=The C# compiler that comes with Windows was not found. TalkMix needs 64-bit Windows 10 or 11."
if not defined FAIL if not exist "%HERE%..\bin" mkdir "%HERE%..\bin"
if not defined FAIL echo Building, this takes a few seconds...
if not defined FAIL "%CSC%" /nologo /optimize+ /platform:x64 /target:exe /out:"%HERE%..\bin\tmhelper.exe" "%HERE%tmhelper.cs" "%HERE%defmic.cs" || set "FAIL=Building failed. If TalkMix is open, close it and try again."
if not defined FAIL "%CSC%" /nologo /optimize+ /platform:x64 /target:winexe /r:System.Windows.Forms.dll /out:"%HERE%..\TalkMix.exe" "%HERE%launcher.cs" || set "FAIL=Building failed. If TalkMix is open, close it and try again."

echo.
if defined FAIL echo %FAIL%
if not defined FAIL echo Done. TalkMix.exe is ready.
if defined WAIT pause
if defined FAIL exit /b 1
exit /b 0
