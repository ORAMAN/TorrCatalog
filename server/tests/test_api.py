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
