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
