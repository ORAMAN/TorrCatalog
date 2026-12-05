import hmac
import os
import sqlite3
from contextlib import asynccontextmanager, closing
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask


APP_VERSION = "0.1.7"
DATA_DIR = Path(os.getenv("DATA_DIR", "./data"))
DB_PATH = DATA_DIR / "torrcatalog.sqlite3"
TORRSERVER_URL = os.getenv("TORRSERVER_URL", "http://127.0.0.1:8090").rstrip("/")
TORRSERVER_USERNAME = os.getenv("TORRSERVER_USERNAME", "")
TORRSERVER_PASSWORD = os.getenv("TORRSERVER_PASSWORD", "")
CATALOG_API_KEY = os.getenv("CATALOG_API_KEY", "")

@asynccontextmanager
async def lifespan(application: FastAPI):
    init_db()
    application.state.http = httpx.AsyncClient(
        timeout=httpx.Timeout(30.0, connect=8.0),
        follow_redirects=True,
    )
    try:
        yield
    finally:
        await application.state.http.aclose()


app = FastAPI(title="TorrCatalog API", version=APP_VERSION, lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Content-Length", "Content-Range", "Accept-Ranges", "Content-Type"],
)


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def connect_db() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db() -> None:
    with closing(connect_db()) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS collections (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                poster_url TEXT NOT NULL DEFAULT '',
                kind TEXT NOT NULL DEFAULT 'collection',
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
                torrent_hash TEXT NOT NULL,
                file_index INTEGER NOT NULL,
                title TEXT NOT NULL,
                file_path TEXT NOT NULL DEFAULT '',
                poster_url TEXT NOT NULL DEFAULT '',
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                UNIQUE(collection_id, torrent_hash, file_index)
            );

            CREATE TABLE IF NOT EXISTS playback (
                item_id INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
                position_seconds REAL NOT NULL DEFAULT 0,
                duration_seconds REAL NOT NULL DEFAULT 0,
                watched INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_items_collection
                ON items(collection_id, sort_order, id);
            """
        )
        conn.commit()


@app.middleware("http")
async def api_key_guard(request: Request, call_next):
    if CATALOG_API_KEY and request.url.path.startswith("/api/") and request.url.path != "/api/health":
        supplied = request.headers.get("x-api-key") or request.query_params.get("api_key", "")
        if not hmac.compare_digest(supplied, CATALOG_API_KEY):
            return JSONResponse(status_code=401, content={"detail": "Invalid or missing API key"})
    return await call_next(request)


def torrserver_auth():
    if TORRSERVER_USERNAME:
        return (TORRSERVER_USERNAME, TORRSERVER_PASSWORD)
    return None


async def ts_request(request: Request, method: str, path: str, **kwargs) -> httpx.Response:
    url = TORRSERVER_URL + path
    try:
        response = await request.app.state.http.request(
            method, url, auth=torrserver_auth(), **kwargs
        )
        response.raise_for_status()
        return response
    except httpx.HTTPStatusError as exc:
        status = exc.response.status_code
        detail = exc.response.text[:500] or "TorrServer returned an error"
        raise HTTPException(status_code=502, detail=f"TorrServer HTTP {status}: {detail}")
    except httpx.RequestError as exc:
        raise HTTPException(status_code=502, detail=f"Cannot connect to TorrServer: {exc}")


async def ts_list(request: Request) -> list[dict[str, Any]]:
    response = await ts_request(
        request, "POST", "/torrents", json={"action": "list"}
    )
    data = response.json()
    if not isinstance(data, list):
        raise HTTPException(status_code=502, detail="Unexpected TorrServer torrent list")
    return data

async def ts_get(request: Request, torrent_hash: str) -> dict[str, Any]:
    response = await ts_request(
        request, "POST", "/torrents",
        json={"action": "get", "hash": torrent_hash},
    )
    data = response.json()
    if not isinstance(data, dict):
        raise HTTPException(status_code=404, detail="Torrent not found in TorrServer")
    return data


def torrent_file_stats(torrent: dict[str, Any]) -> list[dict[str, Any]]:
    """Read TorrServer file metadata using its current and legacy JSON keys."""
    for key in ("file_stats", "fileStats", "FileStats"):
        value = torrent.get(key)
        if isinstance(value, list):
            return [item for item in value if isinstance(item, dict)]
    return []


async def ts_get_with_files(request: Request, torrent_hash: str) -> dict[str, Any]:
    """Get torrent metadata, forcing TorrServer to resolve metainfo if needed.

    POST /torrents action=get only returns the current status. For a torrent in
    the database but not yet active, that status can omit file_stats. The
    documented /stream?link=<hash>&stat endpoint calls GotInfo() before
    returning the status, so use it to resolve the file list.
    """
    torrent = await ts_get(request, torrent_hash)
    if torrent_file_stats(torrent):
        return torrent

    response = await ts_request(
        request,
        "GET",
        "/stream",
        params={"link": torrent_hash, "stat": ""},
    )
    try:
        resolved = response.json()
    except ValueError as exc:
        raise HTTPException(
            status_code=502,
            detail="TorrServer /stream?stat returned invalid JSON",
        ) from exc

    if not isinstance(resolved, dict):
        raise HTTPException(
            status_code=502,
            detail="TorrServer /stream?stat returned an unexpected response",
        )
    return resolved


class CollectionCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=2000)
    poster_url: str = Field(default="", max_length=2000)
    kind: str = Field(default="collection", pattern="^(collection|movie|series)$")


class CollectionUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=2000)
    poster_url: str | None = Field(default=None, max_length=2000)
    kind: str | None = Field(default=None, pattern="^(collection|movie|series)$")
    sort_order: int | None = None


class ItemCreate(BaseModel):
    torrent_hash: str = Field(min_length=32, max_length=64, pattern="^[a-fA-F0-9]{32,64}$")
    file_index: int = Field(ge=1)
    title: str | None = Field(default=None, max_length=300)
    poster_url: str = Field(default="", max_length=2000)


class BatchItemsCreate(BaseModel):
    items: list[ItemCreate] = Field(min_length=1, max_length=1000)


class ItemUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=300)
    poster_url: str | None = Field(default=None, max_length=2000)
    sort_order: int | None = None


class ProgressUpdate(BaseModel):
    position_seconds: float = Field(ge=0)
    duration_seconds: float = Field(default=0, ge=0)
    watched: bool = False


def row_dict(row: sqlite3.Row) -> dict[str, Any]:
    return dict(row)


def fetch_collection(conn: sqlite3.Connection, collection_id: int) -> dict[str, Any] | None:
    collection = conn.execute(
        "SELECT * FROM collections WHERE id = ?", (collection_id,)
    ).fetchone()
    if collection is None:
        return None

    result = row_dict(collection)
    rows = conn.execute(
        """
        SELECT i.*,
               COALESCE(p.position_seconds, 0) AS position_seconds,
               COALESCE(p.duration_seconds, 0) AS duration_seconds,
               COALESCE(p.watched, 0) AS watched
        FROM items i
        LEFT JOIN playback p ON p.item_id = i.id
        WHERE i.collection_id = ?
        ORDER BY i.sort_order, i.id
        """,
        (collection_id,),
    ).fetchall()
    result["items"] = []
    for row in rows:
        item = row_dict(row)
        item["watched"] = bool(item["watched"])
        item["stream_path"] = f"/api/media/{item['torrent_hash']}/{item['file_index']}"
        result["items"].append(item)
    result["item_count"] = len(result["items"])
    return result


@app.get("/api/health")
async def health(request: Request):
    try:
        echo = await ts_request(request, "GET", "/echo")
        torrserver = {"connected": True, "version": echo.text.strip()}
    except HTTPException as exc:
        torrserver = {"connected": False, "error": exc.detail}
    return {
        "ok": True,
        "app": "TorrCatalog",
        "version": APP_VERSION,
        "features": {"torrent_file_pagination": True, "torrent_posters": True, "torrent_file_metadata": True, "torrent_batch_add": True, "torrent_playback_proxy": True, "torrent_media_head": True, "torrent_media_probe_headers": True},
        "torrserver": torrserver,
    }


@app.get("/api/settings")
async def settings():
    return {
        "torrserver_url": TORRSERVER_URL,
        "torrserver_auth_enabled": bool(TORRSERVER_USERNAME),
        "api_key_required": bool(CATALOG_API_KEY),
        "stream_mode": "range-proxy",
    }


@app.get("/api/torrents")
async def list_torrents(request: Request):
    data = await ts_list(request)

    # The TV picker only needs the Info Hash and a display label. TorrServer
    # list entries may contain much more metadata; do not send it to the TV.
    result: list[dict[str, str]] = []
    for item in data:
        if not isinstance(item, dict):
            continue
        info_hash = item.get("hash") or item.get("info_hash")
        if not info_hash:
            continue
        title = item.get("title") or item.get("name") or str(info_hash)
        entry = {
            "hash": str(info_hash),
            "title": str(title),
            "name": str(item.get("name") or title),
        }
        poster_url = item.get("poster")
        if poster_url:
            entry["poster_url"] = str(poster_url)
        result.append(entry)
    return result


@app.get("/api/torrents/{torrent_hash}")
async def get_torrent(request: Request, torrent_hash: str):
    return await ts_get_with_files(request, torrent_hash)


@app.get("/api/torrents/{torrent_hash}/files")
async def list_torrent_files(
    request: Request,
    torrent_hash: str,
    offset: int = 0,
    limit: int = 25,
):
    if offset < 0:
        raise HTTPException(status_code=400, detail="offset must be zero or greater")
    limit = max(1, min(limit, 500))

    torrent = await ts_get_with_files(request, torrent_hash)
    raw_files = torrent_file_stats(torrent)
    if not isinstance(raw_files, list):
        raise HTTPException(status_code=502, detail="Unexpected TorrServer file list")

    video_extensions = {
        ".mkv", ".mp4", ".m4v", ".avi", ".mov", ".ts",
        ".webm", ".mpg", ".mpeg", ".wmv", ".m2ts", ".mts",
    }
    normalized = []
    all_files = []
    for item in raw_files:
        if not isinstance(item, dict):
            continue
        file_id = item.get("id")
        file_path = str(item.get("path") or "")
        if file_id is None:
            continue
        entry = {
            "id": int(file_id),
            "path": file_path,
            "length": int(item.get("length") or 0),
        }
        all_files.append(entry)
        suffix = "." + file_path.rsplit(".", 1)[-1].lower() if "." in file_path else ""
        if suffix in video_extensions:
            normalized.append(entry)

    # Preserve the old client behavior: if extension detection finds no media,
    # allow browsing the file list instead of making the torrent unusable.
    if not normalized:
        normalized = all_files

    total = len(normalized)
    page = normalized[offset:offset + limit]
    return {
        "hash": torrent_hash,
        "title": str(torrent.get("title") or torrent.get("name") or torrent_hash),
        "total": total,
        "offset": offset,
        "limit": limit,
        "files": page,
    }


@app.get("/api/collections")
def list_collections():
    with closing(connect_db()) as conn:
        ids = conn.execute(
            "SELECT id FROM collections ORDER BY sort_order, title COLLATE NOCASE"
        ).fetchall()
        return [fetch_collection(conn, row["id"]) for row in ids]


@app.post("/api/collections", status_code=201)
def create_collection(payload: CollectionCreate):
    now = utc_now()
    with closing(connect_db()) as conn:
        cursor = conn.execute(
            """
            INSERT INTO collections (title, description, poster_url, kind, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (payload.title.strip(), payload.description, payload.poster_url, payload.kind, now, now),
        )
        conn.commit()
        result = fetch_collection(conn, cursor.lastrowid)
    return result


@app.get("/api/collections/{collection_id}")
def get_collection(collection_id: int):
    with closing(connect_db()) as conn:
        result = fetch_collection(conn, collection_id)
    if result is None:
        raise HTTPException(status_code=404, detail="Collection not found")
    return result


@app.patch("/api/collections/{collection_id}")
def update_collection(collection_id: int, payload: CollectionUpdate):
    updates = payload.model_dump(exclude_unset=True)
    if not updates:
        return get_collection(collection_id)
    allowed = {"title", "description", "poster_url", "kind", "sort_order"}
    if any(key not in allowed for key in updates):
        raise HTTPException(status_code=400, detail="Invalid collection field")
    updates["updated_at"] = utc_now()
    assignments = ", ".join(f"{key} = ?" for key in updates)
    values = list(updates.values()) + [collection_id]
    with closing(connect_db()) as conn:
        cursor = conn.execute(f"UPDATE collections SET {assignments} WHERE id = ?", values)
        conn.commit()
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Collection not found")
        result = fetch_collection(conn, collection_id)
    return result


@app.delete("/api/collections/{collection_id}")
def delete_collection(collection_id: int):
    with closing(connect_db()) as conn:
        cursor = conn.execute("DELETE FROM collections WHERE id = ?", (collection_id,))
        conn.commit()
    if cursor.rowcount == 0:
        raise HTTPException(status_code=404, detail="Collection not found")
    return {"deleted": True}


@app.post("/api/collections/{collection_id}/items", status_code=201)
async def add_item(collection_id: int, payload: ItemCreate, request: Request):
    # Verify the local collection first.
    with closing(connect_db()) as conn:
        exists = conn.execute(
            "SELECT id FROM collections WHERE id = ?", (collection_id,)
        ).fetchone()
    if exists is None:
        raise HTTPException(status_code=404, detail="Collection not found")

    torrent = await ts_get_with_files(request, payload.torrent_hash)
    files = torrent_file_stats(torrent)
    selected = next(
        (f for f in files if int(f.get("id", -1)) == payload.file_index),
        None,
    )
    if selected is None:
        raise HTTPException(
            status_code=400,
            detail="File index not found. TorrServer file indexes start at 1; refresh the torrent list.",
        )

    file_path = str(selected.get("path") or "")
    default_title = Path(file_path).name if file_path else str(torrent.get("title") or torrent.get("name") or "Video")
    title = (payload.title or default_title).strip()
    now = utc_now()

    with closing(connect_db()) as conn:
        try:
            cursor = conn.execute(
                """
                INSERT INTO items
                    (collection_id, torrent_hash, file_index, title, file_path, poster_url, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    collection_id, payload.torrent_hash.lower(), payload.file_index,
                    title, file_path, payload.poster_url, now,
                ),
            )
            conn.commit()
        except sqlite3.IntegrityError:
            raise HTTPException(status_code=409, detail="This file is already in the collection")
        result = fetch_collection(conn, collection_id)
        item = next(x for x in result["items"] if x["id"] == cursor.lastrowid)
    return item


@app.post("/api/collections/{collection_id}/items/batch")
async def add_items_batch(collection_id: int, payload: BatchItemsCreate, request: Request):
    """Add files from one or more TorrServer torrents in a single catalog operation."""
    with closing(connect_db()) as conn:
        exists = conn.execute(
            "SELECT id FROM collections WHERE id = ?", (collection_id,)
        ).fetchone()
    if exists is None:
        raise HTTPException(status_code=404, detail="Collection not found")

    # Resolve each torrent once, even when the request contains many episodes
    # from the same series. Do not write anything until all metadata is loaded.
    hashes = list(dict.fromkeys(item.torrent_hash.lower() for item in payload.items))
    torrent_files: dict[str, dict[int, dict[str, Any]]] = {}
    torrent_posters: dict[str, str] = {}
    for torrent_hash in hashes:
        torrent = await ts_get_with_files(request, torrent_hash)
        torrent_files[torrent_hash] = {
            int(file.get("id", -1)): file
            for file in torrent_file_stats(torrent)
            if file.get("id") is not None
        }
        torrent_posters[torrent_hash] = str(torrent.get("poster") or "")

    added_keys: list[tuple[str, int]] = []
    skipped: list[dict[str, Any]] = []
    seen: set[tuple[str, int]] = set()
    now = utc_now()

    with closing(connect_db()) as conn:
        for item in payload.items:
            torrent_hash = item.torrent_hash.lower()
            key = (torrent_hash, item.file_index)
            if key in seen:
                skipped.append({
                    "torrent_hash": torrent_hash,
                    "file_index": item.file_index,
                    "reason": "duplicate_selection",
                })
                continue
            seen.add(key)

            selected = torrent_files.get(torrent_hash, {}).get(item.file_index)
            if selected is None:
                skipped.append({
                    "torrent_hash": torrent_hash,
                    "file_index": item.file_index,
                    "reason": "file_not_found",
                })
                continue

            file_path = str(selected.get("path") or "")
            default_title = file_path.replace("\\", "/").rsplit("/", 1)[-1] or "Video"
            title = (item.title or default_title).strip() or default_title
            poster_url = item.poster_url or torrent_posters.get(torrent_hash, "")

            cursor = conn.execute(
                """
                INSERT OR IGNORE INTO items
                    (collection_id, torrent_hash, file_index, title, file_path, poster_url, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    collection_id, torrent_hash, item.file_index,
                    title, file_path, poster_url, now,
                ),
            )
            if cursor.rowcount:
                added_keys.append(key)
            else:
                skipped.append({
                    "torrent_hash": torrent_hash,
                    "file_index": item.file_index,
                    "reason": "already_in_collection",
                })
        conn.commit()

        collection = fetch_collection(conn, collection_id)
        added_lookup = {
            (entry["torrent_hash"], entry["file_index"]): entry
            for entry in collection["items"]
        }
        added = [added_lookup[key] for key in added_keys if key in added_lookup]

    return {
        "total_requested": len(payload.items),
        "total_added": len(added),
        "total_skipped": len(skipped),
        "added": added,
        "skipped": skipped,
    }


@app.patch("/api/items/{item_id}")
def update_item(item_id: int, payload: ItemUpdate):
    updates = payload.dict(exclude_unset=True)
    if not updates:
        raise HTTPException(status_code=400, detail="No fields to update")
    allowed = {"title", "poster_url", "sort_order"}
    if any(key not in allowed for key in updates):
        raise HTTPException(status_code=400, detail="Invalid item field")
    assignments = ", ".join(f"{key} = ?" for key in updates)
    values = list(updates.values()) + [item_id]
    with closing(connect_db()) as conn:
        cursor = conn.execute(f"UPDATE items SET {assignments} WHERE id = ?", values)
        conn.commit()
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Item not found")
        row = conn.execute("SELECT collection_id FROM items WHERE id = ?", (item_id,)).fetchone()
        collection = fetch_collection(conn, row["collection_id"])
    return next(x for x in collection["items"] if x["id"] == item_id)


@app.delete("/api/items/{item_id}")
def delete_item(item_id: int):
    with closing(connect_db()) as conn:
        cursor = conn.execute("DELETE FROM items WHERE id = ?", (item_id,))
        conn.commit()
    if cursor.rowcount == 0:
        raise HTTPException(status_code=404, detail="Item not found")
    return {"deleted": True}


@app.put("/api/items/{item_id}/progress")
def save_progress(item_id: int, payload: ProgressUpdate):
    now = utc_now()
    with closing(connect_db()) as conn:
        exists = conn.execute("SELECT id FROM items WHERE id = ?", (item_id,)).fetchone()
        if exists is None:
            raise HTTPException(status_code=404, detail="Item not found")
        conn.execute(
            """
            INSERT INTO playback (item_id, position_seconds, duration_seconds, watched, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(item_id) DO UPDATE SET
                position_seconds = excluded.position_seconds,
                duration_seconds = excluded.duration_seconds,
                watched = excluded.watched,
                updated_at = excluded.updated_at
            """,
            (
                item_id, payload.position_seconds, payload.duration_seconds,
                int(payload.watched), now,
            ),
        )
        conn.commit()
    return {"saved": True}


@app.api_route("/api/media/{torrent_hash}/{file_index}", methods=["GET", "HEAD"])
async def media_proxy(torrent_hash: str, file_index: int, request: Request):
    if file_index < 1:
        raise HTTPException(status_code=400, detail="File index must be 1 or greater")

    # The proxy only serves media that the user explicitly placed in a collection.
    with closing(connect_db()) as conn:
        item = conn.execute(
            "SELECT file_path FROM items WHERE torrent_hash = ? AND file_index = ? LIMIT 1",
            (torrent_hash.lower(), file_index),
        ).fetchone()
    if item is None:
        raise HTTPException(status_code=404, detail="Media item is not in the catalog")

    # Use the same playback URL as Lampa and TorrServer's own clients:
    # /stream/<filename>?link=<hash>&index=<id>&play.
    # Unlike /play/{hash}/{id}, /stream can create/restore the torrent session
    # when it is only present in TorrServer's saved database.
    file_path = str(item["file_path"] or "")
    file_name = file_path.replace(chr(92), "/").rsplit("/", 1)[-1]
    stream_path = "/stream/" + quote(file_name, safe="") if file_name else "/stream"
    url = TORRSERVER_URL + stream_path
    params = {
        "link": torrent_hash.lower(),
        "index": str(file_index),
        "play": "",
    }

    forwarded = {}
    for name in ("range", "if-range", "if-modified-since", "if-none-match", "user-agent"):
        value = request.headers.get(name)
        if value:
            forwarded[name] = value

    try:
        # Torrent startup can take longer than the normal 30-second API read
        # timeout. Keep a connection timeout, but do not abort while TorrServer
        # is waiting for peers or the first requested bytes.
        stream_timeout = httpx.Timeout(connect=8.0, read=None, write=30.0, pool=8.0)
        # Keep responses uncompressed. AVPlay relies on exact byte
        # offsets and Content-Length when requesting ranges from a file.
        forwarded.setdefault("accept-encoding", "identity")
        outbound = request.app.state.http.build_request(
            request.method,
            url,
            params=params,
            headers=forwarded,
            auth=torrserver_auth(),
            timeout=stream_timeout,
        )
        upstream = await request.app.state.http.send(outbound, stream=True)
    except httpx.RequestError as exc:
        raise HTTPException(status_code=502, detail=f"Cannot open TorrServer stream: {exc}")

    if upstream.status_code >= 400:
        body = (await upstream.aread()).decode("utf-8", errors="replace")[:500]
        await upstream.aclose()
        raise HTTPException(status_code=502, detail=f"TorrServer stream error {upstream.status_code}: {body}")

    response_headers = {}
    for name in (
        "content-type", "content-length", "content-range", "accept-ranges",
        "last-modified", "etag", "cache-control",
    ):
        value = upstream.headers.get(name)
        if value:
            response_headers[name] = value

    # TorrServer streams through Go http.ServeContent, which supports byte
    # ranges even when the initial request itself did not contain Range.
    response_headers.setdefault("accept-ranges", "bytes")

    if request.method == "HEAD":
        await upstream.aclose()
        return Response(
            content=b"",
            status_code=upstream.status_code,
            headers=response_headers,
        )

    return StreamingResponse(
        upstream.aiter_bytes(),
        status_code=upstream.status_code,
        headers=response_headers,
        background=BackgroundTask(upstream.aclose),
    )
