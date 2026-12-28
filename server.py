#!/usr/bin/env python3
"""
Stream widgets server: Yandex Music "Now Playing" + Twitch chat for OBS.

Читает текущий трек из Windows System Media Transport Controls (SMTC) —
то же самое, что Windows показывает во всплывающем окне громкости —
и отдаёт его локальной веб-странице для OBS Browser Source.

    python server.py                 # http://127.0.0.1:8765/
    python server.py --demo          # демо-режим без Windows (проверить дизайн)
    python server.py --app any       # брать любой плеер, а не только Яндекс Музыку
"""
from __future__ import annotations

import argparse
import asyncio
import datetime as dt
import hashlib
import json
import os
import sys
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

BASE_DIR = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
# настройки храним рядом с server.py / .exe (а не во временной папке PyInstaller)
DATA_DIR = Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else Path(__file__).resolve().parent
SETTINGS_FILE = DATA_DIR / "settings.json"
SETTINGS_PROFILES = {"chat", "music", "music-corner"}
# Раздаём только файлы виджетов из папки (никаких .py/.log и выхода за её пределы)
STATIC_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".woff2": "font/woff2",
    ".png": "image/png",
    ".svg": "image/svg+xml",
}
ALIASES = {"/": "music.html", "/music": "music.html", "/corner": "music.html",
           "/chat": "chat.html", "/settings": "settings.html",
           "/widget": "music.html", "/index.html": "music.html"}


def resolve_static(url_path: str) -> Path | None:
    name = ALIASES.get(url_path, url_path.lstrip("/"))
    target = (BASE_DIR / name).resolve()
    try:
        target.relative_to(BASE_DIR.resolve())
    except ValueError:
        return None
    if target.suffix.lower() not in STATIC_TYPES or not target.is_file():
        return None
    return target


# --------------------------------------------------------------------------- state
class NowPlaying:
    """Потокобезопасное хранилище текущего состояния."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.info: dict = {"active": False}
        self.cover: bytes | None = None
        self.cover_type = "image/jpeg"

    def set(self, info: dict, cover: bytes | None = None, keep_cover: bool = True) -> None:
        with self._lock:
            self.info = info
            if cover is not None:
                self.cover = cover
                self.cover_type = sniff_image_type(cover)
            elif not keep_cover:
                self.cover = None

    def snapshot(self) -> dict:
        with self._lock:
            data = dict(self.info)
        data["serverTime"] = time.time()
        return data

    def get_cover(self) -> tuple[bytes | None, str]:
        with self._lock:
            return self.cover, self.cover_type


STATE = NowPlaying()


def sniff_image_type(data: bytes) -> str:
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if data[:4] == b"\x00\x00\x01\x00":
        return "image/x-icon"
    return "application/octet-stream"


# --------------------------------------------------------------------------- SMTC reader
def _seconds(value) -> float:
    """TimeSpan из pywinrt приходит как datetime.timedelta (или int в 100нс тиках)."""
    if value is None:
        return 0.0
    if isinstance(value, dt.timedelta):
        return value.total_seconds()
    try:
        return float(value) / 10_000_000
    except (TypeError, ValueError):
        return 0.0


async def _read_thumbnail(thumb_ref) -> bytes | None:
    if thumb_ref is None:
        return None
    from winrt.windows.storage.streams import Buffer, DataReader, InputStreamOptions

    stream = await thumb_ref.open_read_async()
    size = int(stream.size)
    if size <= 0:
        return None
    buf = Buffer(size)
    await stream.read_async(buf, size, InputStreamOptions.READ_AHEAD)
    length = int(buf.length)

    # pywinrt >= 2: IBuffer поддерживает buffer protocol
    try:
        data = bytes(memoryview(buf))[:length]
        if data:
            return data
    except TypeError:
        pass
    # запасной путь через DataReader (разные версии pywinrt)
    reader = DataReader.from_buffer(buf)
    try:
        out = bytearray(length)
        reader.read_bytes(out)
        return bytes(out)
    except TypeError:
        return bytes(reader.read_bytes(length))


class SmtcWatcher:
    def __init__(self, app_filter: str, interval: float, files_dir: Path | None) -> None:
        self.app_filter = app_filter.lower()
        self.interval = interval
        self.files_dir = files_dir
        self._track_key: tuple | None = None
        self._cover_for_key: tuple | None = None
        self._last_status_line = ""

    def log_once(self, line: str) -> None:
        if line != self._last_status_line:
            self._last_status_line = line
            print(time.strftime("[%H:%M:%S]"), line, flush=True)

    def pick_session(self, manager):
        sessions = list(manager.get_sessions())
        if self.app_filter in ("any", "*", ""):
            return manager.get_current_session() or (sessions[0] if sessions else None)
        tokens = [t.strip() for t in self.app_filter.split(",") if t.strip()]
        matching = [
            s for s in sessions
            if any(t in (s.source_app_user_model_id or "").lower() for t in tokens)
        ]
        if not matching:
            return None
        # если играют несколько — предпочитаем ту, что сейчас в PLAYING
        for s in matching:
            info = s.get_playback_info()
            if info and int(info.playback_status) == 4:
                return s
        return matching[0]

    async def run(self) -> None:
        from winrt.windows.media.control import (
            GlobalSystemMediaTransportControlsSessionManager as MediaManager,
        )

        manager = await MediaManager.request_async()
        print("SMTC подключён. Ищу плеер:", self.app_filter, flush=True)

        while True:
            try:
                await self.tick(manager)
            except Exception as exc:  # noqa: BLE001 — не падаем на временных ошибках WinRT
                self.log_once(f"ошибка чтения SMTC: {exc!r}")
            await asyncio.sleep(self.interval)

    async def tick(self, manager) -> None:
        session = self.pick_session(manager)
        if session is None:
            all_ids = [s.source_app_user_model_id for s in manager.get_sessions()]
            self.log_once(f"плеер не найден; доступные сессии: {all_ids or 'нет'}")
            STATE.set({"active": False}, keep_cover=False)
            if self._track_key is not None:
                self._track_key = None
                self.write_files({"active": False}, None)
            return

        app_id = session.source_app_user_model_id or ""
        props = await session.try_get_media_properties_async()
        playback = session.get_playback_info()
        timeline = session.get_timeline_properties()

        title = (props.title or "").strip()
        artist = (props.artist or props.album_artist or "").strip()
        album = (props.album_title or "").strip()
        playing = bool(playback) and int(playback.playback_status) == 4

        position = _seconds(timeline.position) if timeline else 0.0
        duration = _seconds(timeline.end_time) - _seconds(timeline.start_time) if timeline else 0.0
        # позиция актуальна на момент last_updated_time — досчитываем до «сейчас»
        if timeline and playing:
            updated = getattr(timeline, "last_updated_time", None)
            if isinstance(updated, dt.datetime):
                now = dt.datetime.now(updated.tzinfo or dt.timezone.utc)
                drift = (now - updated).total_seconds()
                if 0 < drift < 6 * 3600:
                    position += drift
        if duration > 0:
            position = max(0.0, min(position, duration))

        key = (app_id, title, artist, album)
        cover: bytes | None = None
        if key != self._track_key:
            self._track_key = key
            self._cover_for_key = None
            self.log_once(f"{'▶' if playing else '⏸'} {artist} — {title}  [{app_id}]")
        # обложка иногда приходит позже названия — повторяем, пока не получим
        if self._cover_for_key != key:
            try:
                cover = await _read_thumbnail(props.thumbnail)
            except Exception as exc:  # noqa: BLE001
                self.log_once(f"не удалось прочитать обложку: {exc!r}")
            if cover:
                self._cover_for_key = key

        has_cover = self._cover_for_key == key
        cover_id = hashlib.sha1(repr(key).encode()).hexdigest()[:12]
        info = {
            "active": bool(title),
            "title": title,
            "artist": artist,
            "album": album,
            "playing": playing,
            "position": round(position, 2),
            "duration": round(max(duration, 0.0), 2),
            "cover": f"/cover?id={cover_id}" if has_cover else None,
            "app": app_id,
        }
        STATE.set(info, cover=cover, keep_cover=has_cover)
        if cover is not None or key != getattr(self, "_written_key", None):
            self.write_files(info, cover)

    def write_files(self, info: dict, cover: bytes | None) -> None:
        """Опционально: nowplaying.txt + cover.* для обычных Text/Image источников OBS."""
        if not self.files_dir:
            return
        self._written_key = self._track_key
        self.files_dir.mkdir(parents=True, exist_ok=True)
        text = f"{info['artist']} — {info['title']}" if info.get("active") else ""
        (self.files_dir / "nowplaying.txt").write_text(text, encoding="utf-8")
        (self.files_dir / "title.txt").write_text(info.get("title", ""), encoding="utf-8")
        (self.files_dir / "artist.txt").write_text(info.get("artist", ""), encoding="utf-8")
        if cover:
            tmp = self.files_dir / "cover.tmp"
            tmp.write_bytes(cover)
            os.replace(tmp, self.files_dir / "cover.jpg")


# --------------------------------------------------------------------------- demo mode
DEMO_TRACKS = [
    ("Кино", "Группа крови", "Группа крови", 286, ((229, 57, 53), (40, 10, 10))),
    ("Земфира", "Хочешь?", "Прости меня моя любовь", 213, ((126, 87, 194), (20, 10, 40))),
    ("Daft Punk", "Instant Crush (feat. Julian Casablancas) — very long title to test marquee",
     "Random Access Memories", 337, ((255, 193, 7), (40, 25, 0))),
]


def demo_cover_svg(text: str, c1, c2) -> bytes:
    initials = "".join(w[0] for w in text.split()[:2]).upper()
    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="rgb{c1}"/><stop offset="1" stop-color="rgb{c2}"/></linearGradient></defs>
<rect width="400" height="400" fill="url(#g)"/>
<circle cx="300" cy="90" r="140" fill="rgba(255,255,255,.12)"/>
<text x="40" y="350" font-family="Segoe UI,Arial" font-weight="800" font-size="150" fill="rgba(255,255,255,.9)">{initials}</text>
</svg>"""
    return svg.encode()


def run_demo(switch_every: float) -> None:
    print("ДЕМО-режим: треки переключаются каждые", switch_every, "с", flush=True)
    idx, started, paused_at = -1, 0.0, None
    while True:
        now = time.time()
        if idx < 0 or now - started > switch_every:
            idx = (idx + 1) % len(DEMO_TRACKS)
            started = now
            artist, title, album, dur, colors = DEMO_TRACKS[idx]
            STATE.cover_type = "image/svg+xml"
            cover = demo_cover_svg(artist, *colors)
        artist, title, album, dur, _ = DEMO_TRACKS[idx]
        elapsed = now - started
        playing = not (switch_every * 0.7 < elapsed < switch_every * 0.85)  # имитация паузы
        if not playing and paused_at is None:
            paused_at = elapsed
        if playing:
            paused_at = None
        info = {
            "active": True, "title": title, "artist": artist, "album": album,
            "playing": playing, "position": round(30 + (paused_at or elapsed), 2),
            "duration": dur, "cover": f"/cover?id=demo{idx}", "app": "demo",
        }
        with STATE._lock:  # noqa: SLF001
            STATE.info = info
            STATE.cover = cover
            STATE.cover_type = "image/svg+xml"
        time.sleep(0.5)


# --------------------------------------------------------------------------- settings
class Settings:
    """settings.json: {"profiles": {"chat": {...}, "music": {...}, "music-corner": {...}}}"""

    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock = threading.Lock()
        self.profiles: dict = {}
        self.rev = 0
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            self.profiles = {k: v for k, v in data.get("profiles", {}).items()
                             if k in SETTINGS_PROFILES and isinstance(v, dict)}
            self.rev = int(path.stat().st_mtime * 1000)
        except FileNotFoundError:
            pass
        except (OSError, ValueError) as exc:
            print("settings.json не прочитан:", exc, flush=True)

    def snapshot(self) -> dict:
        with self._lock:
            return {"rev": self.rev, "profiles": self.profiles}

    @staticmethod
    def _valid(values) -> bool:
        if not isinstance(values, dict) or len(values) > 64:
            return False
        for k, v in values.items():
            if not isinstance(k, str) or len(k) > 40:
                return False
            if isinstance(v, str):
                if len(v) > 200:
                    return False
            elif not isinstance(v, (bool, int, float)) or v != v:  # NaN
                return False
        return True

    def update(self, profile: str, values: dict | None) -> bool:
        if profile not in SETTINGS_PROFILES or (values is not None and not self._valid(values)):
            return False
        with self._lock:
            if values is None:
                self.profiles.pop(profile, None)   # сброс к значениям по умолчанию
            else:
                self.profiles[profile] = values
            self.rev = max(self.rev + 1, int(time.time() * 1000))
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps({"profiles": self.profiles}, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(tmp, self.path)
        return True


SETTINGS = Settings(SETTINGS_FILE)


# --------------------------------------------------------------------------- HTTP
class Handler(BaseHTTPRequestHandler):
    server_version = "YMWidget/1.0"

    def log_message(self, fmt, *args):  # тихий лог
        pass

    def _send(self, code: int, body: bytes, ctype: str, cache: str = "no-store") -> None:
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_POST(self):  # noqa: N802
        if urlparse(self.path).path != "/api/settings":
            return self._send(404, b"not found", "text/plain")
        # писать настройки можно только со своей страницы /settings:
        # JSON (чужой сайт не отправит его без CORS-preflight) и Origin = этот сервер
        port = self.server.server_address[1]
        origin = self.headers.get("Origin")
        if origin and origin not in (f"http://127.0.0.1:{port}", f"http://localhost:{port}"):
            return self._send(403, b"forbidden origin", "text/plain")
        if not (self.headers.get("Content-Type") or "").startswith("application/json"):
            return self._send(415, b"json only", "text/plain")
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = -1
        if not 0 < length <= 65536:
            return self._send(413, b"bad length", "text/plain")
        try:
            req = json.loads(self.rfile.read(length))
        except ValueError:
            return self._send(400, b"bad json", "text/plain")
        if not isinstance(req, dict) or not SETTINGS.update(req.get("profile"), None if req.get("reset") else req.get("values")):
            return self._send(400, b"bad settings", "text/plain")
        body = json.dumps({"ok": True, "rev": SETTINGS.rev}).encode()
        return self._send(200, body, "application/json; charset=utf-8")

    def do_HEAD(self):  # noqa: N802
        self.do_GET()

    def do_GET(self):  # noqa: N802
        path = urlparse(self.path).path
        static = resolve_static(path)
        if static is not None:
            ctype = STATIC_TYPES[static.suffix.lower()]
            body = static.read_bytes()  # читаем каждый раз — правки видны без перезапуска
            cache = "public, max-age=604800" if ctype.startswith("font/") else "no-store"
            return self._send(200, body, ctype, cache=cache)
        if path == "/api/settings":
            body = json.dumps(SETTINGS.snapshot(), ensure_ascii=False).encode()
            return self._send(200, body, "application/json; charset=utf-8")
        if path == "/api/now":
            body = json.dumps(STATE.snapshot(), ensure_ascii=False).encode()
            return self._send(200, body, "application/json; charset=utf-8")
        if path == "/cover":
            data, ctype = STATE.get_cover()
            if not data:
                return self._send(404, b"", "text/plain")
            return self._send(200, data, ctype, cache="public, max-age=86400")
        self._send(HTTPStatus.NOT_FOUND, b"not found", "text/plain")


# --------------------------------------------------------------------------- main
def main() -> None:
    ap = argparse.ArgumentParser(description="Yandex Music now-playing widget for OBS")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--app", default="yandex",
                    help="подстрока(и) AppUserModelId плеера через запятую; 'any' — любой плеер "
                         "(по умолчанию: yandex)")
    ap.add_argument("--interval", type=float, default=0.5, help="период опроса, сек")
    ap.add_argument("--files", metavar="DIR",
                    help="дополнительно писать nowplaying.txt и cover.jpg в эту папку")
    ap.add_argument("--demo", action="store_true", help="демо-данные без Windows")
    ap.add_argument("--log", metavar="FILE", help="писать лог в файл (удобно для запуска через pythonw без окна)")
    args = ap.parse_args()

    if args.log:
        log = open(args.log, "a", encoding="utf-8", buffering=1)  # noqa: SIM115
        sys.stdout = sys.stderr = log
    elif sys.stdout is not None:
        try:
            sys.stdout.reconfigure(encoding="utf-8")
        except (AttributeError, ValueError):
            pass

    if args.demo:
        threading.Thread(target=run_demo, args=(20.0,), daemon=True).start()
    else:
        if sys.platform != "win32":
            sys.exit("Чтение треков работает только на Windows. Для проверки дизайна: --demo")
        try:
            import winrt.windows.media.control  # noqa: F401
        except ImportError:
            sys.exit("Не установлены пакеты winrt. Запустите: pip install -r requirements.txt")
        watcher = SmtcWatcher(args.app, args.interval, Path(args.files) if args.files else None)
        threading.Thread(target=lambda: asyncio.run(watcher.run()), daemon=True).start()

    httpd = ThreadingHTTPServer((args.host, args.port), Handler)
    url = f"http://{args.host}:{args.port}"
    print(f"Музыка: {url}/", flush=True)
    print(f"Угол:   {url}/corner", flush=True)
    print(f"Чат:    {url}/chat.html", flush=True)
    print(f"Настройки: {url}/settings", flush=True)
    print("Остановить: Ctrl+C", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
