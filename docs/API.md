# TorrCatalog API (v0.1)

Все пути ниже относятся к серверу TorrCatalog. Ответы JSON. При заполненном CATALOG_API_KEY передавайте X-API-Key в HTTP-заголовке. Для media URL ключ передаётся параметром api_key, поскольку AVPlay не предоставляет произвольные HTTP-заголовки так же, как fetch.

## Состояние и настройки

- GET /api/health — состояние приложения и TorrServer.
- GET /api/settings — URL TorrServer, признак Basic Auth и необходимость API-ключа.
- GET /api/torrents — список раздач TorrServer (POST /torrents, action=list).
- GET /api/torrents/{hash} — полные сведения о раздаче (служебный endpoint).
- GET /api/torrents/{hash}/files?offset=0&limit=25 — постраничный список видеофайлов; возвращает total, offset, limit и files.

Для получения списка файлов TorrCatalog сначала читает статус через POST /torrents (action=get). Если TorrServer вернул сохранённую раздачу без file_stats, сервер дополнительно вызывает GET /stream?link={hash}&stat. Этот endpoint дожидается получения метаданных торрента и возвращает file_stats. Файловые индексы TorrServer начинаются с 1.

## Коллекции

- GET /api/collections — все коллекции с элементами.
- POST /api/collections — создать коллекцию: title, description, poster_url, kind.
- GET /api/collections/{id} — коллекция с её элементами.
- PATCH /api/collections/{id} — изменить title, description, poster_url, kind или sort_order.
- DELETE /api/collections/{id} — удалить коллекцию и только её записи TorrCatalog.

Типы kind: collection, movie, series.

## Элементы

- POST /api/collections/{id}/items — добавить существующий файл TorrServer: torrent_hash, file_index, title, poster_url.
- POST /api/collections/{id}/items/batch — пакетно добавить до 1000 файлов из одной или нескольких раздач. Тело: `{ "items": [{ "torrent_hash": "...", "file_index": 1, "title": "...", "poster_url": "..." }] }`. TorrCatalog загружает метаданные каждой раздачи один раз, добавляет все найденные файлы и возвращает массивы `added` и `skipped`; повторы и уже добавленные файлы пропускаются без отмены всей операции.
- PATCH /api/items/{id} — изменить название, постер или sort_order.
- DELETE /api/items/{id} — удалить связь из каталога, не удаляя торрент из TorrServer.
- PUT /api/items/{id}/progress — сохранить position_seconds, duration_seconds и watched.

Индекс файла TorrServer начинается с 1. Сервер проверяет индекс по file_stats; при необходимости TorrServer сначала загружает метаданные раздачи через /stream?stat.

## Воспроизведение

GET /api/media/{hash}/{file_index}

Этот endpoint проверяет наличие файла в коллекции и проксирует поток на TorrServer по штатной для Lampa ссылке GET /stream/{имя_файла}?link={hash}&index={file_index}&play. Имя файла берётся из file_path в базе TorrCatalog. Заголовки Range и If-Range передаются дальше, а статусы 200/206 и заголовки Content-Range / Content-Length возвращаются телевизору. Для ожидания запуска торрента у прокси отключён read timeout; connect timeout остаётся 8 секунд. Endpoint принимает GET и HEAD: HEAD возвращает метаданные без тела. Прокси принудительно использует Accept-Encoding: identity и сообщает Accept-Ranges: bytes, поскольку TorrServer обслуживает файл через Go http.ServeContent. TorrServer Basic Auth остаётся на сервере TorrCatalog. CORS открывает для TV WebView заголовки `Content-Length`, `Content-Range`, `Accept-Ranges` и `Content-Type`, используемые клиентской диагностикой потока.

Для защиты потока CATALOG_API_KEY допускается в параметре ?api_key=...; приложение не передаёт пароль TorrServer на телевизор.

## Важные гарантии

TorrCatalog не вызывает управляющие действия TorrServer POST /torrents с action=add, set, rem, drop, wipe и не вызывает /viewed. Для раздачи, сохранённой в базе TorrServer, но ещё не загруженной в память, GET /stream?link={hash}&stat может активировать её сессию на время получения метаданных. Эта операция не удаляет и не изменяет сохранённую запись TorrServer. Удаление элемента из TorrCatalog не затрагивает исходную раздачу.
