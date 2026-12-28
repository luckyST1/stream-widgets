@echo off
chcp 65001 >nul
cd /d "%~dp0"
where py >nul 2>nul && (set "PY=py -3") || (set "PY=python")
if not exist ".venv\Scripts\python.exe" %PY% -m venv .venv
".venv\Scripts\python.exe" -m pip install -r requirements.txt pyinstaller
".venv\Scripts\pyinstaller.exe" --noconfirm --onefile --noconsole --name StreamWidgets ^
  --add-data "music.html;." --add-data "music.css;." --add-data "music.js;." ^
  --add-data "chat.html;." --add-data "chat.css;." --add-data "chat.js;." ^
  --add-data "fonts.css;." --add-data "config.js;." --add-data "settings.html;." --add-data "settings.css;." --add-data "settings.js;." --add-data "fonts;fonts" --collect-all winrt server.py
echo.
echo Готово: dist\StreamWidgets.exe  (лог: запускайте с --log server.log)
pause
