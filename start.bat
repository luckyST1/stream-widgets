@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Stream widgets
set PORT=8765

curl -s -o nul http://127.0.0.1:%PORT%/api/now && (echo [*] Уже запущено. & goto :urls)

if not exist ".venv\Scripts\pythonw.exe" (
  echo [*] Первый запуск: ставлю зависимости, это займёт минуту...
  where py >nul 2>nul && (py -3 -m venv .venv) || (python -m venv .venv)
  if not exist ".venv\Scripts\python.exe" (echo [!] Не найден Python 3.9+. Установите с python.org, галочка "Add to PATH". & pause & exit /b 1)
  ".venv\Scripts\python.exe" -m pip install -q --disable-pip-version-check -r requirements.txt || (echo [!] Ошибка установки зависимостей & pause & exit /b 1)
)

echo [*] Запускаю виджеты в фоне...
start "" ".venv\Scripts\pythonw.exe" server.py --port %PORT% --log server.log
for /l %%i in (1,1,10) do (
  timeout /t 1 /nobreak >nul
  curl -s -o nul http://127.0.0.1:%PORT%/api/now && goto :urls
)
echo [!] Сервер не ответил. Смотрите server.log
pause
exit /b 1

:urls
echo.
echo   Плеер:   http://127.0.0.1:%PORT%/
echo   Плеер в углу: http://127.0.0.1:%PORT%/corner
echo   Чат:     http://127.0.0.1:%PORT%/chat.html
echo.
echo   НАСТРОЙКИ: http://127.0.0.1:%PORT%/settings
echo.
echo   Вставьте адреса в OBS: Источник - Браузер.
echo   Остановить: stop.bat
echo.
start "" http://127.0.0.1:%PORT%/settings
timeout /t 10
