import httpx
from fastapi.testclient import TestClient

from app import main


def test_collection_lifecycle(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DATA_DIR", tmp_path)
    monkeypatch.setattr(main, "DB_PATH", tmp_path / "test.sqlite3")

    with TestClient(main.app) as client:
        created = client.post(
            "/api/collections",
            json={
                "title": "Матрица",
                "description": "Все фильмы серии",
                "kind": "collection",
            },
        )
        assert created.status_code == 201
        collection = created.json()
        assert collection["title"] == "Матрица"
        assert collection["items"] == []

        collection_id = collection["id"]
        updated = client.patch(
            f"/api/collections/{collection_id}",
            json={"description": "Трилогия"},
        )
        assert updated.status_code == 200
        assert updated.json()["description"] == "Трилогия"

        listed = client.get("/api/collections")
        assert listed.status_code == 200
        assert len(listed.json()) == 1

        deleted = client.delete(f"/api/collections/{collection_id}")
        assert deleted.status_code == 200
        assert client.get(f"/api/collections/{collection_id}").status_code == 404


def test_api_health_does_not_require_torrserver(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DATA_DIR", tmp_path)
    monkeypatch.setattr(main, "DB_PATH", tmp_path / "health.sqlite3")

    with TestClient(main.app) as client:
        response = client.get("/api/health")
        assert response.status_code == 200
        assert response.json()["app"] == "TorrCatalog"


def test_add_existing_torrent_file_and_save_progress(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DATA_DIR", tmp_path)
    monkeypatch.setattr(main, "DB_PATH", tmp_path / "items.sqlite3")

    async def fake_ts_get(request, torrent_hash):
        return {
            "hash": torrent_hash,
            "file_stats": [
                {"id": 1, "path": "Matrix/Matrix.mkv", "length": 1024},
                {"id": 2, "path": "Matrix/sample.txt", "length": 20},
            ],
        }

    monkeypatch.setattr(main, "ts_get", fake_ts_get)

    with TestClient(main.app) as client:
        collection = client.post("/api/collections", json={"title": "Матрица"}).json()
        torrent_hash = "a" * 40

        added = client.post(
            f"/api/collections/{collection['id']}/items",
            json={"torrent_hash": torrent_hash, "file_index": 1},
        )
        assert added.status_code == 201
        item = added.json()
        assert item["title"] == "Matrix.mkv"
        assert item["file_index"] == 1
        assert item["stream_path"] == f"/api/media/{torrent_hash}/1"

        progress = client.put(
            f"/api/items/{item['id']}/progress",
            json={
                "position_seconds": 125,
                "duration_seconds": 7200,
                "watched": False,
            },
        )
        assert progress.status_code == 200

        refreshed = client.get(f"/api/collections/{collection['id']}").json()
        assert refreshed["items"][0]["position_seconds"] == 125
        assert refreshed["items"][0]["duration_seconds"] == 7200

        removed = client.delete(f"/api/items/{item['id']}")
        assert removed.status_code == 200
        # Removing a catalog entry removes only the local association.


def test_api_key_protects_catalog_routes(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DATA_DIR", tmp_path)
    monkeypatch.setattr(main, "DB_PATH", tmp_path / "auth.sqlite3")
    monkeypatch.setattr(main, "CATALOG_API_KEY", "test-secret")

    with TestClient(main.app) as client:
        denied = client.get("/api/collections")
        assert denied.status_code == 401

        allowed = client.get(
            "/api/collections",
            headers={"X-API-Key": "test-secret"},
        )
        assert allowed.status_code == 200


def test_torrserver_list_is_slimmed_for_tv_picker(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DATA_DIR", tmp_path)
    monkeypatch.setattr(main, "DB_PATH", tmp_path / "torrents.sqlite3")

    async def fake_ts_list(request):
        return [
            {
                "hash": "a" * 40,
                "title": "The Matrix",
                "name": "matrix.torrent",
                "poster": "https://example.org/matrix.jpg",
                "stat": 3,
                "stat_string": "Preload",
                "large_internal_metadata": "x" * 10000,
            },
            {"title": "Entry without hash"},
            None,
        ]

    monkeypatch.setattr(main, "ts_list", fake_ts_list)

    with TestClient(main.app) as client:
        response = client.get("/api/torrents")

    assert response.status_code == 200
    assert response.json() == [
        {
            "hash": "a" * 40,
            "title": "The Matrix",
            "name": "matrix.torrent",
            "poster_url": "https://example.org/matrix.jpg",
        }
    ]


def test_torrent_files_endpoint_returns_only_one_page(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DATA_DIR", tmp_path)
    monkeypatch.setattr(main, "DB_PATH", tmp_path / "torrent-files.sqlite3")

    async def fake_ts_get(request, torrent_hash):
        return {
            "hash": torrent_hash,
            "title": "Big archive",
            "file_stats": [
                {"id": 1, "path": "Film/film-1.mkv", "length": 100},
                {"id": 2, "path": "Film/readme.txt", "length": 10},
                {"id": 3, "path": "Film/film-2.mp4", "length": 200},
                {"id": 4, "path": "Film/film-3.avi", "length": 300},
            ],
        }

    monkeypatch.setattr(main, "ts_get", fake_ts_get)
    torrent_hash = "b" * 40

    with TestClient(main.app) as client:
        response = client.get(
            f"/api/torrents/{torrent_hash}/files",
            params={"offset": 1, "limit": 1},
        )

    assert response.status_code == 200
    assert response.json() == {
        "hash": torrent_hash,
        "title": "Big archive",
        "total": 3,
        "offset": 1,
        "limit": 1,
        "files": [
            {"id": 3, "path": "Film/film-2.mp4", "length": 200}
        ],
    }


def test_torrent_files_endpoint_resolves_file_metadata_when_torrent_is_not_loaded(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DATA_DIR", tmp_path)
    monkeypatch.setattr(main, "DB_PATH", tmp_path / "torrent-resolve.sqlite3")

    torrent_hash = "d" * 40

    async def fake_ts_get(request, requested_hash):
        assert requested_hash == torrent_hash
        # TorrServer action=get can return a saved status without file metadata.
        return {"hash": torrent_hash, "title": "Saved torrent", "file_stats": []}

    class FakeResponse:
        def json(self):
            return {
                "hash": torrent_hash,
                "title": "Resolved torrent",
                "file_stats": [
                    {"id": 1, "path": "Film/Film.mkv", "length": 1234},
                ],
            }

    async def fake_ts_request(request, method, path, **kwargs):
        assert method == "GET"
        assert path == "/stream"
        assert kwargs["params"] == {"link": torrent_hash, "stat": ""}
        return FakeResponse()

    monkeypatch.setattr(main, "ts_get", fake_ts_get)
    monkeypatch.setattr(main, "ts_request", fake_ts_request)

    with TestClient(main.app) as client:
        response = client.get(f"/api/torrents/{torrent_hash}/files")

    assert response.status_code == 200
    assert response.json()["files"] == [
        {"id": 1, "path": "Film/Film.mkv", "length": 1234}
    ]


def test_add_item_resolves_file_metadata_when_torrent_is_not_loaded(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DATA_DIR", tmp_path)
    monkeypatch.setattr(main, "DB_PATH", tmp_path / "item-resolve.sqlite3")

    torrent_hash = "e" * 40

    async def fake_ts_get(request, requested_hash):
        return {"hash": torrent_hash, "title": "Saved torrent", "file_stats": []}

    class FakeResponse:
        def json(self):
            return {
                "hash": torrent_hash,
                "title": "Resolved torrent",
                "file_stats": [
                    {"id": 1, "path": "Film/Film.mkv", "length": 1234},
                ],
            }

    async def fake_ts_request(request, method, path, **kwargs):
        return FakeResponse()

    monkeypatch.setattr(main, "ts_get", fake_ts_get)
    monkeypatch.setattr(main, "ts_request", fake_ts_request)

    with TestClient(main.app) as client:
        collection = client.post("/api/collections", json={"title": "Films"}).json()
        response = client.post(
            f"/api/collections/{collection['id']}/items",
            json={"torrent_hash": torrent_hash, "file_index": 1},
        )

    assert response.status_code == 201
    assert response.json()["file_path"] == "Film/Film.mkv"


def test_torrent_files_endpoint_rejects_negative_offset(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DATA_DIR", tmp_path)
    monkeypatch.setattr(main, "DB_PATH", tmp_path / "torrent-files-invalid.sqlite3")

    async def fake_ts_get(request, torrent_hash):
        return {"hash": torrent_hash, "file_stats": []}

    monkeypatch.setattr(main, "ts_get", fake_ts_get)

    with TestClient(main.app) as client:
        response = client.get(
            f"/api/torrents/{'c' * 40}/files",
            params={"offset": -1},
        )

    assert response.status_code == 400


def test_batch_add_multiple_files_and_torrents_once(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DATA_DIR", tmp_path)
    monkeypatch.setattr(main, "DB_PATH", tmp_path / "batch-items.sqlite3")

    torrent_hash = "f" * 40
    calls = []

    async def fake_ts_get(request, requested_hash):
        calls.append(requested_hash)
        return {
            "hash": requested_hash,
            "title": "Example Series",
            "poster": "https://example.org/series.jpg",
            "file_stats": [
                {"id": 1, "path": "Series/Season 1/S01E01.mkv", "length": 1000},
                {"id": 2, "path": "Series/Season 1/S01E02.mkv", "length": 2000},
                {"id": 3, "path": "Series/Season 1/readme.txt", "length": 50},
            ],
        }

    monkeypatch.setattr(main, "ts_get", fake_ts_get)

    with TestClient(main.app) as client:
        collection = client.post(
            "/api/collections",
            json={"title": "Series", "kind": "series"},
        ).json()

        response = client.post(
            f"/api/collections/{collection['id']}/items/batch",
            json={
                "items": [
                    {"torrent_hash": torrent_hash, "file_index": 1, "title": "S01E01"},
                    {"torrent_hash": torrent_hash, "file_index": 2, "title": "S01E02"},
                    {"torrent_hash": torrent_hash, "file_index": 1},
                    {"torrent_hash": torrent_hash, "file_index": 99},
                ]
            },
        )

        assert response.status_code == 200
        data = response.json()
        assert data["total_requested"] == 4
        assert data["total_added"] == 2
        assert data["total_skipped"] == 2
        assert [item["title"] for item in data["added"]] == ["S01E01", "S01E02"]
        assert data["added"][0]["poster_url"] == "https://example.org/series.jpg"
        assert {item["reason"] for item in data["skipped"]} == {
            "duplicate_selection", "file_not_found"
        }
        assert calls == [torrent_hash]

        repeated = client.post(
            f"/api/collections/{collection['id']}/items/batch",
            json={
                "items": [
                    {"torrent_hash": torrent_hash, "file_index": 1},
                    {"torrent_hash": torrent_hash, "file_index": 2},
                ]
            },
        )
        assert repeated.status_code == 200
        assert repeated.json()["total_added"] == 0
        assert repeated.json()["total_skipped"] == 2
        assert all(
            item["reason"] == "already_in_collection"
            for item in repeated.json()["skipped"]
        )

        refreshed = client.get(f"/api/collections/{collection['id']}").json()
        assert len(refreshed["items"]) == 2


def test_batch_add_requires_existing_collection(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DATA_DIR", tmp_path)
    monkeypatch.setattr(main, "DB_PATH", tmp_path / "batch-missing-collection.sqlite3")

    with TestClient(main.app) as client:
        response = client.post(
            "/api/collections/999/items/batch",
            json={"items": [{"torrent_hash": "a" * 40, "file_index": 1}]},
        )
    assert response.status_code == 404

def test_media_proxy_uses_torrserver_stream_play_url(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "DATA_DIR", tmp_path)
    monkeypatch.setattr(main, "DB_PATH", tmp_path / "media-proxy.sqlite3")
    monkeypatch.setattr(main, "TORRSERVER_URL", "http://torrserver.test:8090")

    torrent_hash = "9" * 40

    async def fake_ts_get(request, requested_hash):
        return {
            "hash": requested_hash,
            "file_stats": [
                {
                    "id": 1,
                    "path": "Series/Season 1/Эпизод 01 Pilot.mkv",
                    "length": 4096,
                }
            ],
        }

    monkeypatch.setattr(main, "ts_get", fake_ts_get)

    class FakeHttpClient:
        def __init__(self):
            self.last_request = None
            self.requests = []

        def build_request(self, method, url, **kwargs):
            self.last_options = kwargs
            return httpx.Request(
                method,
                url,
                params=kwargs.get("params"),
                headers=kwargs.get("headers"),
            )

        async def aclose(self):
            return None

        async def send(self, request, stream=False):
            self.last_request = request
            self.requests.append(request)
            return httpx.Response(
                206,
                request=request,
                headers={
                    "content-type": "video/x-matroska",
                    "content-length": "4",
                    "content-range": "bytes 0-3/4096",
                    "accept-ranges": "bytes",
                },
                content=b"DATA",
            )

    fake_http = FakeHttpClient()

    with TestClient(main.app) as client:
        collection = client.post(
            "/api/collections",
            json={"title": "Series", "kind": "series"},
        ).json()
        added = client.post(
            f"/api/collections/{collection['id']}/items",
            json={"torrent_hash": torrent_hash, "file_index": 1},
        )
        assert added.status_code == 201

        client.app.state.http = fake_http
        response = client.get(
            f"/api/media/{torrent_hash}/1",
            headers={"Range": "bytes=0-3", "Origin": "http://tv.local"},
        )
        head = client.head(f"/api/media/{torrent_hash}/1")

    assert response.status_code == 206
    assert response.content == b"DATA"
    assert response.headers["content-type"] == "video/x-matroska"
    assert response.headers["content-range"] == "bytes 0-3/4096"
    assert response.headers["accept-ranges"] == "bytes"
    assert "Content-Range" in response.headers["access-control-expose-headers"]
    assert str(fake_http.requests[0].url) == (
        "http://torrserver.test:8090/stream/"
        "%D0%AD%D0%BF%D0%B8%D0%B7%D0%BE%D0%B4%2001%20Pilot.mkv"
        f"?link={torrent_hash}&index=1&play="
    )
    assert fake_http.requests[0].method == "GET"
    assert fake_http.requests[0].headers["range"] == "bytes=0-3"
    assert fake_http.requests[0].headers["accept-encoding"] == "identity"
    assert fake_http.requests[1].method == "HEAD"
    assert head.status_code == 206
    assert head.content == b""
    assert head.headers["content-length"] == "4"
    assert head.headers["accept-ranges"] == "bytes"
    assert fake_http.last_options["timeout"].read is None


