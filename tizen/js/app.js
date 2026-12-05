/* TorrCatalog TV client. Kept ES5-friendly for Tizen 4.0 / Chromium M56. */
(function () {
  "use strict";

  var DEFAULT_API = "http://192.168.1.180:8091";
  var APP_VERSION = "0.2.3";
  var app = document.getElementById("app");
  var modalRoot = document.getElementById("modal-root");
  var apiBase = readSetting("torrcatalog_api") || DEFAULT_API;
  var apiKey = readSetting("torrcatalog_key") || "";
  var collections = [];
  var torrents = [];
  var torrentListRequestId = 0;
  var torrentPage = 0;
  var torrentFiles = [];
  var torrentFilePage = 0;
  var torrentPageSize = 25;
  var selectedTorrentHash = "";
  var torrentFileTotal = 0;
  var torrentFileRequestId = 0;
  var currentCollection = null;
  var currentView = "home";
  var activePlayer = false;
  var playerItem = null;
  var playerTimer = null;
  var lastMessageTimer = null;

  function readSetting(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }

  function writeSetting(key, value) {
    try { window.localStorage.setItem(key, value); } catch (e) {}
  }

  function esc(value) {
    return String(value === null || value === undefined ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function api(path, options) {
    options = options || {};
    options.headers = options.headers || {};
    options.headers.Accept = "application/json";
    if (apiKey) { options.headers["X-API-Key"] = apiKey; }
    if (options.body && typeof options.body !== "string") {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(options.body);
    }
    var method = String(options.method || "GET").toUpperCase();
    var requestUrl = apiBase.replace(/\/$/, "") + path;
    return fetch(requestUrl, options).then(function (response) {
      if (!response.ok) {
        return response.text().then(function (text) {
          var message = text;
          try { message = JSON.parse(text).detail || text; } catch (e) {}
          var error = new Error("HTTP " + response.status + " · " + method + " " + path + " · " +
            (message || response.statusText || "Ошибка API"));
          error.isApiResponseError = true;
          throw error;
        });
      }
      if (response.status === 204) { return null; }
      return response.text().then(function (text) {
        if (!text) { return null; }
        try { return JSON.parse(text); } catch (e) { return text; }
      });
    }).catch(function (error) {
      if (error && error.isApiResponseError) { throw error; }
      throw new Error(method + " " + path + " · " +
        (error && error.message ? error.message : "сетевая ошибка или блокировка запроса"));
    });
  }

  function notify(text) {
    var old = document.getElementById("tc-message");
    if (old && old.parentNode) { old.parentNode.removeChild(old); }
    var node = document.createElement("div");
    node.id = "tc-message";
    node.className = "message";
    node.textContent = text;
    document.body.appendChild(node);
    if (lastMessageTimer) { clearTimeout(lastMessageTimer); }
    lastMessageTimer = setTimeout(function () {
      if (node.parentNode) { node.parentNode.removeChild(node); }
    }, 3500);
  }

  function posterStyle(url) {
    if (!url) { return ""; }
    return " style=\"background-image:url('" + esc(url).replace(/'/g, "%27") + "')\"";
  }

  function posterMarkup(url, title, extraClass) {
    var initial = esc((title || "?").substring(0, 1).toUpperCase());
    return "<div class=\"poster " + (extraClass || "") + "\"" + posterStyle(url) +
      (url ? "></div>" : "><span class=\"poster-initial\">" + initial + "</span></div>");
  }

  function focusFirst() {
    window.setTimeout(function () {
      var root = modalRoot.innerHTML ? modalRoot : app;
      var node = root.querySelector(".focusable:not([disabled])");
      if (node && node.focus) { node.focus(); }
    }, 60);
  }

  function navButton(label, view) {
    return "<button class=\"nav-button focusable " + (currentView === view ? "active" : "") +
      "\" data-action=\"navigate\" data-view=\"" + view + "\">" + label + "</button>";
  }

  function shell(content, connected) {
    app.innerHTML =
      "<div class=\"topbar\">" +
        "<div class=\"brand\"><div class=\"brand-mark\">TC</div><div>" +
          "<div class=\"brand-name\">TORRCATALOG</div><div class=\"brand-subtitle\">"+ APP_VERSION +"</div>" +
        "</div></div>" +
        "<div class=\"top-status\"><span class=\"status-dot " + (connected ? "online" : "offline") + "\"></span>" +
          (connected ? "TorrServer подключён" : "Нет связи с сервером") +
        "</div>" +
      "</div>" +
      "<div class=\"navbar\">" +
        navButton("Главная", "home") +
        navButton("Коллекции", "collections") +
        navButton("Настройки", "settings") +
      "</div>" +
      "<main class=\"content\">" + content + "</main>";
    focusFirst();
  }

  function loadHome() {
    Promise.all([api("/api/collections"), api("/api/health")]).then(function (result) {
      collections = result[0] || [];
      var connected = !!(result[1] && result[1].torrserver && result[1].torrserver.connected);
      renderHome(connected);
    }).catch(function (error) {
      collections = [];
      renderHome(false);
      notify("Сервер каталога недоступен: " + error.message);
    });
  }

  function renderHome(connected) {
    currentView = "home";
    var cards = "";
    var list = collections.slice(0, 12);
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      cards += "<button class=\"collection-card focusable\" data-action=\"open-collection\" data-id=\"" + c.id + "\">" +
        posterMarkup(c.poster_url, c.title) +
        "<div class=\"card-title\">" + esc(c.title) + "</div>" +
        "<div class=\"card-meta\">" + (c.item_count || 0) + " видео</div></button>";
    }
    var body = "<div class=\"page-heading\"><div><h1 class=\"page-title\">Твоя фильмотека</h1>" +
      "<div class=\"page-description\">Собирай фильмы и серии из разных раздач в собственные коллекции</div></div>" +
      "<div class=\"action-row\"><button class=\"primary-button focusable\" data-action=\"create-collection\">＋ Создать коллекцию</button></div></div>";
    if (cards) {
      body += "<div class=\"card-grid\">" + cards + "</div>";
    } else {
      body += "<div class=\"empty-state\"><div class=\"empty-title\">Коллекции пока не созданы</div>" +
        "Создай подборку, например «Матрица», и добавь в неё отдельные торрент-раздачи." +
        "<br><br><button class=\"primary-button focusable\" data-action=\"create-collection\">Создать первую коллекцию</button></div>";
    }
    shell(body, connected);
  }

  function loadCollections() {
    api("/api/collections").then(function (data) {
      collections = data || [];
      renderCollections();
    }).catch(function (error) { notify(error.message); });
  }

  function renderCollections() {
    currentView = "collections";
    var cards = "";
    for (var i = 0; i < collections.length; i++) {
      var c = collections[i];
      cards += "<button class=\"collection-card focusable\" data-action=\"open-collection\" data-id=\"" + c.id + "\">" +
        posterMarkup(c.poster_url, c.title) +
        "<div class=\"card-title\">" + esc(c.title) + "</div>" +
        "<div class=\"card-meta\">" + (c.item_count || 0) + " видео</div></button>";
    }
    var content = "<div class=\"page-heading\"><div><h1 class=\"page-title\">Мои коллекции</h1>" +
      "<div class=\"page-description\">Управляй подборками фильмов и сериалов</div></div>" +
      "<button class=\"primary-button focusable\" data-action=\"create-collection\">＋ Новая коллекция</button></div>";
    content += cards ? "<div class=\"card-grid\">" + cards + "</div>" :
      "<div class=\"empty-state\"><div class=\"empty-title\">Здесь пока пусто</div>Создай первую коллекцию.</div>";
    shell(content, true);
  }

  function openCollection(id) {
    api("/api/collections/" + id).then(function (collection) {
      currentCollection = collection;
      currentView = "detail";
      renderDetail();
    }).catch(function (error) { notify(error.message); });
  }

  function renderDetail() {
    var c = currentCollection;
    if (!c) { loadCollections(); return; }
    var items = "";
    for (var i = 0; i < c.items.length; i++) {
      var item = c.items[i];
      var pct = item.duration_seconds > 0 ?
        Math.min(100, Math.round(item.position_seconds * 100 / item.duration_seconds)) : 0;
      items += "<div class=\"item-row-wrap\"><button class=\"item-row focusable\" data-action=\"play-item\" data-id=\"" + item.id + "\">" +
        "<div class=\"item-thumb\"" + posterStyle(item.poster_url || c.poster_url) + "></div>" +
        "<div class=\"item-main\"><div class=\"item-title\">" + esc(item.title) + "</div>" +
        "<div class=\"item-path\">" + esc(item.file_path || ("Файл " + item.file_index)) +
        (item.watched ? " · Просмотрено" : "") + "</div>" +
        "<div class=\"item-progress\"><span style=\"width:" + pct + "%\"></span></div></div></button>" +
        "<div class=\"item-actions\">" +
        "<button class=\"order-button focusable\" data-action=\"move-item\" data-id=\"" + item.id + "\" data-direction=\"up\" aria-label=\"Выше\">↑</button>" +
        "<button class=\"order-button focusable\" data-action=\"move-item\" data-id=\"" + item.id + "\" data-direction=\"down\" aria-label=\"Ниже\">↓</button>" +
        "<button class=\"danger-button focusable item-remove\" data-action=\"remove-item\" data-id=\"" + item.id + "\">×</button></div></div>";
    }
    var content = "<div class=\"page-heading\"><div><h1 class=\"page-title\">" + esc(c.title) + "</h1>" +
      "<div class=\"page-description\">" + esc(c.description || "Коллекция") + " · " + c.items.length + " видео</div></div>" +
      "<div class=\"action-row\"><button class=\"secondary-button focusable\" data-action=\"edit-collection\">Изменить</button>" +
      "<button class=\"primary-button focusable\" data-action=\"add-torrent\">＋ Добавить видео</button>" +
      "<button class=\"danger-button focusable\" data-action=\"delete-collection\">Удалить</button>" +
      "<button class=\"secondary-button focusable\" data-action=\"back-collections\">← Назад</button></div></div>" +
      "<div class=\"detail-layout\"><div class=\"detail-poster\"" + posterStyle(c.poster_url) + "></div>" +
      "<div class=\"detail-info\"><div class=\"item-list\">" +
      (items || "<div class=\"empty-state\"><div class=\"empty-title\">В коллекции ещё нет видео</div>Добавь существующую раздачу TorrServer.</div>") +
      "</div></div></div>";
    shell(content, true);
  }

  function renderSettings() {
    currentView = "settings";
    var content = "<div class=\"page-heading\"><div><h1 class=\"page-title\">Настройки подключения</h1>" +
      "<div class=\"page-description\">Адрес сервера каталога в домашней сети</div></div></div>" +
      "<div class=\"settings-panel\"><label class=\"field-label\" for=\"api-address\">Адрес TorrCatalog API</label>" +
      "<input id=\"api-address\" class=\"text-field focusable\" type=\"text\" value=\"" + esc(apiBase) + "\" />" +
      "<label class=\"field-label\" for=\"api-key\">API-ключ (если включён на сервере)</label>" +
      "<input id=\"api-key\" class=\"text-field focusable\" type=\"password\" value=\"" + esc(apiKey) + "\" />" +
      "<div class=\"help-text\">Например, http://192.168.1.180:8091. Адрес и порт должны соответствовать настройкам Docker-контейнера TorrCatalog на TrueNAS.</div>" +
      "<div class=\"action-row\" style=\"margin-top:24px\"><button class=\"primary-button focusable\" data-action=\"save-settings\">Сохранить и проверить</button>" +
      "<button class=\"secondary-button focusable\" data-action=\"home\">На главную</button></div></div>";
    shell(content, false);
  }

  function openModal(html) {
    modalRoot.innerHTML = "<div class=\"modal-backdrop\"><div class=\"modal\">" + html + "</div></div>";
    focusFirst();
  }

  function closeModal() { torrentListRequestId++; torrentFileRequestId++; modalRoot.innerHTML = ""; }

  function createCollectionModal(collection) {
    collection = collection || {};
    var isEdit = !!collection.id;
    openModal(
      "<div class=\"modal-title\">" + (isEdit ? "Изменить коллекцию" : "Новая коллекция") + "</div>" +
      "<div class=\"modal-description\">Название, тип и постер подборки</div>" +
      "<label class=\"field-label\" for=\"collection-title\">Название</label>" +
      "<input class=\"text-field focusable\" id=\"collection-title\" maxlength=\"200\" value=\"" + esc(collection.title || "") + "\" />" +
      "<label class=\"field-label\" for=\"collection-kind\">Тип</label>" +
      "<select class=\"select-field focusable\" id=\"collection-kind\">" +
        "<option value=\"collection\">Коллекция фильмов</option><option value=\"series\">Сериал</option><option value=\"movie\">Один фильм</option></select>" +
      "<label class=\"field-label\" for=\"collection-poster\">URL постера (необязательно)</label>" +
      "<input class=\"text-field focusable\" id=\"collection-poster\" value=\"" + esc(collection.poster_url || "") + "\" />" +
      "<label class=\"field-label\" for=\"collection-description\">Описание</label>" +
      "<input class=\"text-field focusable\" id=\"collection-description\" value=\"" + esc(collection.description || "") + "\" />" +
      "<div class=\"modal-actions\"><button class=\"secondary-button focusable\" data-action=\"close-modal\">Отмена</button>" +
      "<button class=\"primary-button focusable\" data-action=\"save-collection\" data-id=\"" + (collection.id || "") + "\">Сохранить</button></div>"
    );
    document.getElementById("collection-kind").value = collection.kind || "collection";
  }

  function videoFiles(torrent) {
    var files = torrent && torrent.file_stats ? torrent.file_stats : [];
    var result = [];
    var videoPattern = /\.(mkv|mp4|m4v|avi|mov|ts|webm|mpg|mpeg|wmv)$/i;
    for (var i = 0; i < files.length; i++) {
      if (videoPattern.test(files[i].path || "")) { result.push(files[i]); }
    }
    return result.length ? result : files;
  }

  function showTorrentListError(message) {
    openModal("<div class=\"modal-title\">Не удалось получить список раздач</div>" +
      "<div class=\"modal-description\">" + esc(message) + "</div>" +
      "<div class=\"modal-actions\"><button class=\"secondary-button focusable\" data-action=\"close-modal\">Отмена</button>" +
      "<button class=\"primary-button focusable\" data-action=\"retry-add-torrent\">Повторить</button></div>");
  }

  function addTorrentModal() {
    var requestId = ++torrentListRequestId;
    torrentFileRequestId++;
    torrents = [];
    torrentFiles = [];
    torrentPage = 0;
    torrentFilePage = 0;
    torrentFileTotal = 0;
    selectedTorrentHash = "";

    openModal("<div class=\"modal-title\">Добавить видео из TorrServer</div>" +
      "<div class=\"modal-description\" id=\"torrent-list-status\">Этап 1/2: получаем список раздач…</div>" +
      "<div class=\"modal-actions\"><button class=\"secondary-button focusable\" data-action=\"close-modal\">Отмена</button></div>");

    var timeoutId = window.setTimeout(function () {
      if (requestId !== torrentListRequestId) { return; }
      showTorrentListError("Список раздач не получен за 25 секунд. Запрос: GET /api/torrents");
    }, 25000);

    api("/api/torrents").then(function (data) {
      if (requestId !== torrentListRequestId) { return; }
      window.clearTimeout(timeoutId);

      if (data && !Array.isArray(data) && Array.isArray(data.torrents)) {
        data = data.torrents;
      }
      if (!Array.isArray(data)) {
        throw new Error("Сервер вернул неожиданный формат списка раздач.");
      }

      torrents = data.filter(function (item) {
        return item && item.hash;
      });

      if (!torrents.length) {
        openModal("<div class=\"modal-title\">Нет доступных раздач TorrServer</div>" +
          "<div class=\"modal-description\">API ответил, но список пуст или не содержит Info Hash.</div>" +
          "<div class=\"modal-actions\"><button class=\"secondary-button focusable\" data-action=\"close-modal\">Закрыть</button>" +
          "<button class=\"primary-button focusable\" data-action=\"retry-add-torrent\">Обновить</button></div>");
        return;
      }

      renderTorrentPicker();
    }).catch(function (error) {
      if (requestId !== torrentListRequestId) { return; }
      window.clearTimeout(timeoutId);
      showTorrentListError(error && error.message ? error.message : String(error));
    });
  }

  function renderTorrentPicker(focusHash) {
    var start = torrentPage * torrentPageSize, end = Math.min(start + torrentPageSize, torrents.length), cards = "";
    if (!selectedTorrentHash && torrents.length) { selectedTorrentHash = torrents[start].hash; }
    for (var i = start; i < end; i++) {
      var item = torrents[i], title = item.title || item.name || item.hash;
      var selected = item.hash === selectedTorrentHash, initial = esc((title || "?").substring(0, 1).toUpperCase());
      cards += "<button type=\"button\" class=\"torrent-option focusable " + (selected ? "selected" : "") +
        "\" data-action=\"select-torrent\" data-hash=\"" + esc(item.hash) + "\">" +
        (item.poster_url ? "<span class=\"torrent-poster\"" + posterStyle(item.poster_url) + "></span>" :
          "<span class=\"torrent-poster torrent-poster-empty\">" + initial + "</span>") +
        "<span class=\"torrent-option-title\">" + esc(title) + "</span>" +
        (selected ? "<span class=\"torrent-selected-mark\">✓</span>" : "") + "</button>";
    }
    openModal("<div class=\"modal-title\">Добавить видео из TorrServer</div>" +
      "<div class=\"modal-description\">Этап 2/2: выбери раздачу. Всего раздач: " + torrents.length + ".</div>" +
      "<div class=\"torrent-grid\">" + cards + "</div>" +
      "<div class=\"picker-paging\"><button class=\"secondary-button focusable\" data-action=\"torrent-page-prev\"" +
      (torrentPage === 0 ? " disabled" : "") + ">← Предыдущие</button>" +
      "<span class=\"picker-page-label\">Страница " + (torrentPage + 1) + " / " +
      Math.max(1, Math.ceil(torrents.length / torrentPageSize)) + "</span>" +
      "<button class=\"secondary-button focusable\" data-action=\"torrent-page-next\"" +
      (end >= torrents.length ? " disabled" : "") + ">Следующие →</button></div>" +
      "<div class=\"field-label\">Файлы выбранной раздачи</div>" +
      "<div class=\"modal-description\" id=\"torrent-file-status\">Выбери раздачу кнопкой OK, затем нажми «Показать видеофайлы».</div>" +
      "<div class=\"action-row\"><button class=\"primary-button focusable\" data-action=\"load-torrent-files\">Показать видеофайлы</button></div>" +
      "<select class=\"select-field focusable\" id=\"file-select\" disabled=\"disabled\"><option value=\"\">Файлы ещё не загружены</option></select>" +
      "<div class=\"picker-paging\" id=\"file-paging\"></div>" +
      "<label class=\"field-label\" for=\"item-title\">Название в каталоге</label>" +
      "<input class=\"text-field focusable\" id=\"item-title\" value=\"\" />" +
      "<div class=\"modal-actions\"><button class=\"secondary-button focusable\" data-action=\"close-modal\">Отмена</button>" +
      "<button class=\"primary-button focusable\" data-action=\"save-item\">Добавить в коллекцию</button></div>");
  }

  function selectTorrent(hash) {
    if (!hash) { return; }
    selectedTorrentHash = hash; torrentFileRequestId++; torrentFilePage = 0; torrentFileTotal = 0; torrentFiles = [];
    var cards = modalRoot.querySelectorAll(".torrent-option");
    for (var i = 0; i < cards.length; i++) {
      var selected = cards[i].getAttribute("data-hash") === hash;
      cards[i].className = "torrent-option focusable" + (selected ? " selected" : "");
      var mark = cards[i].querySelector(".torrent-selected-mark");
      if (selected && !mark) { mark = document.createElement("span"); mark.className = "torrent-selected-mark"; mark.textContent = "✓"; cards[i].appendChild(mark); }
      else if (!selected && mark) { cards[i].removeChild(mark); }
    }
    var fileSelect = document.getElementById("file-select"), status = document.getElementById("torrent-file-status");
    var paging = document.getElementById("file-paging"), title = document.getElementById("item-title");
    if (fileSelect) { fileSelect.disabled = true; fileSelect.innerHTML = "<option value=\"\">Нажми «Показать видеофайлы»</option>"; }
    if (status) { status.textContent = "Раздача выбрана. Нажми «Показать видеофайлы»."; }
    if (paging) { paging.innerHTML = ""; }
    if (title) { title.value = ""; }
  }

  function showTorrentListError(message) {
    openModal("<div class=\"modal-title\">Не удалось получить список раздач</div>" +
      "<div class=\"modal-description\">" + esc(message) + "</div>" +
      "<div class=\"modal-actions\"><button class=\"secondary-button focusable\" data-action=\"close-modal\">Отмена</button>" +
      "<button class=\"primary-button focusable\" data-action=\"retry-add-torrent\">Повторить</button></div>");
  }

  function loadTorrentFiles() {
    var fileSelect = document.getElementById("file-select");
    var status = document.getElementById("torrent-file-status");
    if (!fileSelect) { return; }

    var hash = selectedTorrentHash;
    if (!hash) {
      notify("Сначала выбери раздачу");
      return;
    }
    selectedTorrentHash = hash;
    var requestId = ++torrentFileRequestId;
    fileSelect.disabled = true;
    fileSelect.innerHTML = "<option value=\"\">Получаем файлы…</option>";
    if (status) { status.textContent = "Запрос файлов раздачи, страница " + (torrentFilePage + 1) + "…"; }

    var timeoutId = window.setTimeout(function () {
      if (requestId !== torrentFileRequestId) { return; }
      if (status) { status.textContent = "Тайм-аут: GET /api/torrents/" + hash + "/files"; }
      fileSelect.innerHTML = "<option value=\"\">Сервер не ответил за 25 секунд</option>";
      fileSelect.disabled = true;
      notify("Не получен список файлов. Проверь серверный API и журнал контейнера.");
    }, 25000);

    var offset = torrentFilePage * torrentPageSize;
    api("/api/torrents/" + encodeURIComponent(hash) + "/files?offset=" + offset + "&limit=" + torrentPageSize)
      .then(function (data) {
        if (requestId !== torrentFileRequestId) { return; }
        window.clearTimeout(timeoutId);
        if (!data || !Array.isArray(data.files)) {
          throw new Error("Ожидался ответ с массивом files. Проверь, что сервер TorrCatalog обновлён.");
        }
        torrentFiles = data.files;
        torrentFileTotal = Number(data.total) || 0;
        fileSelect.disabled = false;
        if (status) {
          status.textContent = "Получено файлов: " + torrentFiles.length + " из " + torrentFileTotal +
            ". Страница " + (torrentFilePage + 1) + ".";
        }
        renderTorrentFileOptions();
      }).catch(function (error) {
        if (requestId !== torrentFileRequestId) { return; }
        window.clearTimeout(timeoutId);
        fileSelect.disabled = true;
        fileSelect.innerHTML = "<option value=\"\">Ошибка получения списка</option>";
        if (status) { status.textContent = "Ошибка API: " + (error.message || String(error)); }
        notify("Файлы раздачи: " + (error.message || String(error)));
      });
  }

  function renderTorrentFileOptions() {
    var fileSelect = document.getElementById("file-select");
    var paging = document.getElementById("file-paging");
    if (!fileSelect || !paging) { return; }

    var start = torrentFilePage * torrentPageSize;
    var end = start + torrentFiles.length;
    var options = "";
    for (var i = 0; i < torrentFiles.length; i++) {
      var file = torrentFiles[i];
      options += "<option value=\"" + file.id + "\">" +
        esc(file.path || ("Файл " + file.id)) + "</option>";
    }
    if (!options) {
      options = "<option value=\"\">Видео не найдено</option>";
    }
    fileSelect.innerHTML = options;

    var title = document.getElementById("item-title");
    if (title && torrentFiles.length) {
      title.value = (torrentFiles[0].path || "").split("/").pop();
    }

    if (torrentFileTotal > torrentPageSize) {
      paging.innerHTML =
        "<button class=\"secondary-button focusable\" data-action=\"file-page-prev\"" +
          (torrentFilePage === 0 ? " disabled" : "") + ">← Предыдущие</button>" +
        "<span class=\"picker-page-label\">Файлы " + (start + 1) + "–" + end +
          " из " + torrentFileTotal + "</span>" +
        "<button class=\"secondary-button focusable\" data-action=\"file-page-next\"" +
          (end >= torrentFileTotal ? " disabled" : "") + ">Следующие →</button>";
    } else {
      paging.innerHTML = "<span class=\"picker-page-label\">Файлов: " + torrentFileTotal + "</span>";
    }
    focusFirst();
  }

  function saveCollection(id) {
    var title = document.getElementById("collection-title").value.trim();
    if (!title) { notify("Укажи название коллекции"); return; }
    var payload = {
      title: title,
      kind: document.getElementById("collection-kind").value,
      poster_url: document.getElementById("collection-poster").value.trim(),
      description: document.getElementById("collection-description").value.trim()
    };
    api(id ? "/api/collections/" + id : "/api/collections", {
      method: id ? "PATCH" : "POST", body: payload
    }).then(function () {
      closeModal();
      notify("Коллекция сохранена");
      if (id) { openCollection(id); } else { loadHome(); }
    }).catch(function (error) { notify(error.message); });
  }

  function saveItem() {
    var fileSelect = document.getElementById("file-select");
    if (!selectedTorrentHash || !fileSelect || !fileSelect.value) {
      notify("Выбери видеофайл"); return;
    }
    var title = document.getElementById("item-title").value.trim();
    api("/api/collections/" + currentCollection.id + "/items", {
      method: "POST",
      body: {
        torrent_hash: selectedTorrentHash,
        file_index: parseInt(fileSelect.value, 10),
        title: title || null,
        poster_url: (function () { for (var i = 0; i < torrents.length; i++) { if (torrents[i].hash === selectedTorrentHash) { return torrents[i].poster_url || ""; } } return ""; }())
      }
    }).then(function () {
      closeModal();
      notify("Видео добавлено в коллекцию");
      openCollection(currentCollection.id);
    }).catch(function (error) { notify(error.message); });
  }

  function reorderItem(id, direction) {
    if (!currentCollection) { return; }
    var items = currentCollection.items.slice(0);
    var index = -1;
    for (var i = 0; i < items.length; i++) {
      if (items[i].id === id) { index = i; break; }
    }
    if (index < 0) { return; }
    var target = direction === "up" ? index - 1 : index + 1;
    if (target < 0 || target >= items.length) { return; }
    var temp = items[index];
    items[index] = items[target];
    items[target] = temp;
    var requests = [];
    for (var j = 0; j < items.length; j++) {
      requests.push(api("/api/items/" + items[j].id, {
        method: "PATCH", body: { sort_order: (j + 1) * 10 }
      }));
    }
    Promise.all(requests).then(function () {
      openCollection(currentCollection.id);
    }).catch(function (error) { notify("Не удалось изменить порядок: " + error.message); });
  }

  function deleteCollection() {
    if (!currentCollection) { return; }
    var id = currentCollection.id;
    if (!window.confirm("Удалить коллекцию из TorrCatalog? Исходные раздачи в TorrServer не будут затронуты.")) { return; }
    api("/api/collections/" + id, { method: "DELETE" }).then(function () {
      currentCollection = null;
      notify("Коллекция удалена из каталога");
      loadHome();
    }).catch(function (error) { notify(error.message); });
  }

  function removeItem(id) {
    if (!window.confirm("Убрать это видео из коллекции? Исходная раздача TorrServer останется без изменений.")) { return; }
    api("/api/items/" + id, { method: "DELETE" }).then(function () {
      notify("Запись удалена из каталога");
      openCollection(currentCollection.id);
    }).catch(function (error) { notify(error.message); });
  }

  function saveSettings() {
    var address = document.getElementById("api-address").value.trim().replace(/\/$/, "");
    var key = document.getElementById("api-key").value.trim();
    if (!/^https?:\/\//i.test(address)) { notify("Адрес должен начинаться с http:// или https://"); return; }
    apiBase = address;
    apiKey = key;
    writeSetting("torrcatalog_api", apiBase);
    writeSetting("torrcatalog_key", apiKey);
    api("/api/health").then(function (result) {
      notify(result.torrserver && result.torrserver.connected ? "Подключение успешно" : "Каталог доступен, но TorrServer не отвечает");
      loadHome();
    }).catch(function (error) { notify("Ошибка подключения: " + error.message); });
  }

  function avplayErrorText(error) {
    if (error === null || error === undefined) { return "пустой код ошибки"; }
    if (typeof error === "string") { return error; }
    if (error.name || error.message) {
      return String(error.name || "AVPlay") + (error.message ? ": " + error.message : "");
    }
    try { return JSON.stringify(error); } catch (e) {}
    return String(error);
  }

  function avplayState(player) {
    try { return String(player.getState()); } catch (e) { return "неизвестно"; }
  }

  function probeHttpStream(url) {
    return new Promise(function (resolve) {
      var result = {headStatus: 0, rangeStatus: 0, contentType: "", contentLength: "", contentRange: "", acceptRanges: "", receivedBytes: 0, error: ""};
      var completed = false;
      function finish() { if (!completed) { completed = true; resolve(result); } }
      function rangeRequest() {
        var xhr = new XMLHttpRequest();
        xhr.open("GET", url, true);
        xhr.timeout = 15000;
        xhr.responseType = "arraybuffer";
        xhr.setRequestHeader("Range", "bytes=0-1023");
        xhr.onload = function () {
          result.rangeStatus = xhr.status;
          result.contentType = xhr.getResponseHeader("Content-Type") || result.contentType;
          result.contentLength = xhr.getResponseHeader("Content-Length") || result.contentLength;
          result.contentRange = xhr.getResponseHeader("Content-Range") || "";
          result.acceptRanges = xhr.getResponseHeader("Accept-Ranges") || result.acceptRanges;
          try { result.receivedBytes = xhr.response ? xhr.response.byteLength : 0; } catch (e) {}
          finish();
        };
        xhr.onerror = function () { result.error = "GET Range: сетевой/CORS сбой"; finish(); };
        xhr.ontimeout = function () { result.error = "GET Range: тайм-аут 15 секунд"; finish(); };
        try { xhr.send(); } catch (e) { result.error = "GET Range: " + avplayErrorText(e); finish(); }
      }
      var head = new XMLHttpRequest();
      head.open("HEAD", url, true);
      head.timeout = 10000;
      head.onload = function () {
        result.headStatus = head.status;
        result.contentType = head.getResponseHeader("Content-Type") || "";
        result.contentLength = head.getResponseHeader("Content-Length") || "";
        result.acceptRanges = head.getResponseHeader("Accept-Ranges") || "";
        rangeRequest();
      };
      head.onerror = function () { result.error = "HEAD: сетевой/CORS сбой"; rangeRequest(); };
      head.ontimeout = function () { result.error = "HEAD: тайм-аут 10 секунд"; rangeRequest(); };
      try { head.send(); } catch (e) { result.error = "HEAD: " + avplayErrorText(e); rangeRequest(); }
      window.setTimeout(finish, 27000);
    });
  }

  function playItem(id) {
    if (typeof webapis === "undefined" || !webapis.avplay) {
      notify("AVPlay недоступен. Запусти приложение на телевизоре Samsung.");
      return;
    }
    var item = null;
    for (var i = 0; i < currentCollection.items.length; i++) {
      if (currentCollection.items[i].id === id) { item = currentCollection.items[i]; break; }
    }
    if (!item) { return; }
    playerItem = item;
    activePlayer = true;
    var streamUrl = apiBase.replace(/\/$/, "") + item.stream_path;
    if (apiKey) { streamUrl += "?api_key=" + encodeURIComponent(apiKey); }
    showPlayerUi("Проверка доступа к медиапотоку…");
    setPlayerDiagnostic("Проверяются HEAD и GET Range bytes=0-1023");
    probeHttpStream(streamUrl).then(function (probe) {
      var report = "HTTP HEAD=" + (probe.headStatus || "ошибка") +
        "; Range GET=" + (probe.rangeStatus || "ошибка") +
        "; MIME=" + (probe.contentType || "не указан") +
        "; Content-Length=" + (probe.contentLength || "не указан") +
        "; Content-Range=" + (probe.contentRange || "не получен") +
        "; Accept-Ranges=" + (probe.acceptRanges || "не получен") +
        "; байт получено=" + probe.receivedBytes + (probe.error ? "; " + probe.error : "");
      setPlayerDiagnostic(report);
      startAvplayPlayback(streamUrl, item, report);
    });
  }

  function startAvplayPlayback(streamUrl, item, probeReport) {
    var player = webapis.avplay;
    try {
      try { player.stop(); } catch (stopError) {}
      try { player.close(); } catch (closeError) {}
      player.open(streamUrl);
      player.setListener({
        onbufferingstart: function () { setPlayerStatus("Буферизация…"); },
        onbufferingprogress: function (percent) { setPlayerStatus("Буферизация " + percent + "%"); },
        onbufferingcomplete: function () { setPlayerStatus("Воспроизведение"); },
        onstreamcompleted: function () { savePlayerProgress(true); closePlayer(true); notify("Просмотр завершён"); },
        onerror: function (error) {
          setPlayerStatus("AVPlay: " + avplayErrorText(error));
          setPlayerDiagnostic("AVPlay onerror=" + avplayErrorText(error) + "; state=" + avplayState(player) + "; " + probeReport);
        },
        onerrormsg: function (error, message) {
          setPlayerDiagnostic("AVPlay onerrormsg=" + avplayErrorText(error) + "; message=" + String(message) + "; " + probeReport);
        },
        onevent: function (eventType, eventData) {
          var name = String(eventType);
          if (name.indexOf("HTTP_ERROR") >= 0 || name === "PLAYER_MSG_HTTP_ERROR_CODE") {
            setPlayerDiagnostic("AVPlay HTTP event=" + name + "; data=" + String(eventData) + "; " + probeReport);
          }
        }
      });
      player.setDisplayRect(0, 0, 1920, 1080);
      if (player.setDisplayMethod) { try { player.setDisplayMethod("PLAYER_DISPLAY_MODE_FULL_SCREEN"); } catch (displayError) {} }
      setPlayerStatus("Подготовка потока…");
      player.prepareAsync(function () {
        try {
          if (item.position_seconds > 20 && player.seekTo) { player.seekTo(Math.floor(item.position_seconds * 1000), function () {}, function () {}); }
          player.play();
          setPlayerStatus("Воспроизведение");
          setPlayerDiagnostic("AVPlay state=" + avplayState(player) + "; " + probeReport);
          startProgressTimer();
        } catch (error) {
          setPlayerStatus("Не удалось начать воспроизведение: " + avplayErrorText(error));
          setPlayerDiagnostic("play() error=" + avplayErrorText(error) + "; state=" + avplayState(player) + "; " + probeReport);
        }
      }, function (error) {
        setPlayerStatus("Ошибка подготовки потока: " + avplayErrorText(error));
        setPlayerDiagnostic("prepareAsync error=" + avplayErrorText(error) + "; state=" + avplayState(player) + "; " + probeReport);
      });
    } catch (error) {
      activePlayer = false;
      modalRoot.innerHTML = "";
      notify("AVPlay: " + avplayErrorText(error));
    }
  }
  function showPlayerUi(status) {
    modalRoot.innerHTML = "<div class=\"player-screen\"><div class=\"player-top\"><div>" +
      "<div class=\"player-title\">" + esc(playerItem.title) + "</div><div id=\"player-status\" class=\"player-status\">" + esc(status) + "</div>" +
      "</div><button class=\"secondary-button focusable\" data-action=\"close-player\">Закрыть ✕</button></div>" +
      "<div id=\"player-diagnostic\" class=\"player-diagnostic\"></div>" +
      "<div class=\"player-bottom\"><div class=\"player-controls\">" +
      "<button class=\"focusable\" data-action=\"seek-back\">↶ 10 сек</button>" +
      "<button class=\"focusable\" data-action=\"toggle-player\">Ⅱ Пауза</button>" +
      "<button class=\"focusable\" data-action=\"seek-forward\">10 сек ↷</button></div>" +
      "<div class=\"player-hint\">← / → — перемотка · OK — пауза/продолжить · BACK — закрыть</div></div></div>";
    focusFirst();
  }

  function setPlayerStatus(text) {
    var node = document.getElementById("player-status");
    if (node) { node.textContent = text; }
  }

  function setPlayerDiagnostic(text) {
    var node = document.getElementById("player-diagnostic");
    if (node) { node.textContent = text || ""; }
  }

  function startProgressTimer() {
    if (playerTimer) { clearInterval(playerTimer); }
    playerTimer = setInterval(function () { savePlayerProgress(false); }, 10000);
  }

  function savePlayerProgress(watched) {
    if (!activePlayer || !playerItem || typeof webapis === "undefined" || !webapis.avplay) { return; }
    var position = 0;
    var duration = 0;
    try {
      position = Math.max(0, webapis.avplay.getCurrentTime() / 1000);
      duration = Math.max(0, webapis.avplay.getDuration() / 1000);
    } catch (e) {}
    api("/api/items/" + playerItem.id + "/progress", {
      method: "PUT",
      body: {
        position_seconds: position,
        duration_seconds: duration,
        watched: !!watched || (duration > 0 && position / duration > 0.95)
      }
    }).catch(function () {});
  }

  function closePlayer(progressAlreadySaved) {
    if (!activePlayer) { return; }
    if (!progressAlreadySaved) { savePlayerProgress(false); }
    activePlayer = false;
    if (playerTimer) { clearInterval(playerTimer); playerTimer = null; }
    try { webapis.avplay.stop(); } catch (e) {}
    try { webapis.avplay.close(); } catch (e) {}
    modalRoot.innerHTML = "";
    if (currentCollection) { openCollection(currentCollection.id); }
  }

  function playerAction(action) {
    if (!activePlayer || typeof webapis === "undefined" || !webapis.avplay) { return; }
    try {
      if (action === "seek-back") { webapis.avplay.jumpBackward(10000); }
      if (action === "seek-forward") { webapis.avplay.jumpForward(10000); }
      if (action === "toggle-player") {
        if (webapis.avplay.getState() === "PLAYING") { webapis.avplay.pause(); }
        else { webapis.avplay.play(); }
      }
    } catch (error) { setPlayerStatus(error.message); }
  }

  function navigate(view) {
    currentView = view;
    if (view === "settings") { renderSettings(); }
    else if (view === "collections") { loadCollections(); }
    else { currentView = "home"; loadHome(); }
  }

  function handleClick(event) {
    var button = event.target;
    while (button && button !== app && button !== modalRoot && !button.getAttribute("data-action")) { button = button.parentNode; }
    if (!button || button === app || button === modalRoot) { return; }
    var action = button.getAttribute("data-action");
    var id = button.getAttribute("data-id");
    if (action === "navigate" || action === "home") { navigate(button.getAttribute("data-view") || "home"); }
    else if (action === "open-collection") { openCollection(parseInt(id, 10)); }
    else if (action === "create-collection") { createCollectionModal(); }
    else if (action === "edit-collection") { createCollectionModal(currentCollection); }
    else if (action === "save-collection") { saveCollection(id); }
    else if (action === "add-torrent" || action === "retry-add-torrent") { addTorrentModal(); }
    else if (action === "select-torrent") { selectTorrent(button.getAttribute("data-hash")); }
    else if (action === "load-torrent-files") { loadTorrentFiles(); }
    else if (action === "torrent-page-prev" && torrentPage > 0) { torrentPage--; renderTorrentPicker(); }
    else if (action === "torrent-page-next" && (torrentPage + 1) * torrentPageSize < torrents.length) { torrentPage++; renderTorrentPicker(); }
    else if (action === "file-page-prev" && torrentFilePage > 0) { torrentFilePage--; loadTorrentFiles(); }
    else if (action === "file-page-next" && (torrentFilePage + 1) * torrentPageSize < torrentFileTotal) { torrentFilePage++; loadTorrentFiles(); }
    else if (action === "torrent-page-prev" && torrentPage > 0) { torrentPage--; renderTorrentPicker(); }
    else if (action === "torrent-page-next" && (torrentPage + 1) * torrentPageSize < torrents.length) { torrentPage++; renderTorrentPicker(); }
    else if (action === "file-page-prev" && torrentFilePage > 0) { torrentFilePage--; renderTorrentFileOptions(); }
    else if (action === "file-page-next" && (torrentFilePage + 1) * torrentPageSize < torrentFiles.length) { torrentFilePage++; renderTorrentFileOptions(); }
    else if (action === "save-item") { saveItem(); }
    else if (action === "play-item") { playItem(parseInt(id, 10)); }
    else if (action === "remove-item") { removeItem(parseInt(id, 10)); }
    else if (action === "move-item") { reorderItem(parseInt(id, 10), button.getAttribute("data-direction")); }
    else if (action === "delete-collection") { deleteCollection(); }
    else if (action === "back-collections") { navigate("collections"); }
    else if (action === "close-modal") { closeModal(); }
    else if (action === "save-settings") { saveSettings(); }
    else if (action === "close-player") { closePlayer(); }
    else if (action === "seek-back" || action === "seek-forward" || action === "toggle-player") { playerAction(action); }
  }

  /*
   * Card-based media picker (Tizen 4.0 / Chromium M56).
   * Selection is kept across torrents; a single batch request adds every
   * selected episode/movie to the open collection.
   */
  var pickerMode = "torrents";
  var pickerTorrentPage = 0;
  var pickerTorrentPageSize = 18;
  var pickerFilePageSize = 20;
  var pickerFilesByHash = {};
  var pickerSelectedMedia = {};
  var pickerCurrentTorrent = null;
  var pickerLoadTimeout = null;
  var pickerSaving = false;

  function pickerKey(hash, fileId) {
    return String(hash).toLowerCase() + ":" + String(fileId);
  }

  function pickerSelectionCount() {
    return Object.keys(pickerSelectedMedia).length;
  }

  function pickerTorrentSelectionCount(hash) {
    var count = 0;
    var prefix = String(hash).toLowerCase() + ":";
    var keys = Object.keys(pickerSelectedMedia);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].indexOf(prefix) === 0) { count++; }
    }
    return count;
  }

  function pickerFileExists(hash, fileId) {
    if (!currentCollection || !currentCollection.items) { return false; }
    for (var i = 0; i < currentCollection.items.length; i++) {
      var item = currentCollection.items[i];
      if (String(item.torrent_hash).toLowerCase() === String(hash).toLowerCase() &&
          Number(item.file_index) === Number(fileId)) {
        return true;
      }
    }
    return false;
  }

  function pickerSize(bytes) {
    var value = Number(bytes) || 0;
    if (value <= 0) { return "Размер неизвестен"; }
    var units = ["Б", "КБ", "МБ", "ГБ", "ТБ"];
    var index = 0;
    while (value >= 1024 && index < units.length - 1) {
      value = value / 1024;
      index++;
    }
    return (index === 0 ? Math.round(value) : Math.round(value * 10) / 10) + " " + units[index];
  }

  function pickerFileName(path) {
    return String(path || "").replace(/\\/g, "/").split("/").pop() || "Видео";
  }

  function pickerFolderName(path) {
    var normalized = String(path || "").replace(/\\/g, "/");
    var parts = normalized.split("/");
    parts.pop();
    return parts.join(" / ") || "Корень раздачи";
  }

  function pickerTorrentByHash(hash) {
    for (var i = 0; i < torrents.length; i++) {
      if (String(torrents[i].hash).toLowerCase() === String(hash).toLowerCase()) {
        return torrents[i];
      }
    }
    return null;
  }

  function pickerHeader(description, showBack) {
    var count = pickerSelectionCount();
    var back = showBack ?
      '<button class="secondary-button focusable picker-back-button" data-action="back-to-torrents">← К раздачам</button>' : "";
    return '<div class="picker-header">' +
      '<div class="picker-heading-block">' +
        '<div class="picker-eyebrow">TORRCATALOG · ДОБАВЛЕНИЕ В КОЛЛЕКЦИЮ</div>' +
        '<div class="picker-title">Выбор видео</div>' +
        '<div class="picker-description">' + esc(description || "") + '</div>' +
      '</div>' +
      '<div class="picker-header-actions">' + back +
        '<div class="picker-basket"><span class="picker-basket-number">' + count + '</span><span>выбрано</span></div>' +
        '<button class="primary-button focusable picker-add-button" data-action="add-selected"' +
          (count === 0 || pickerSaving ? " disabled=\"disabled\"" : "") +
          '>Добавить выбранное (' + count + ')</button>' +
        '<button class="secondary-button focusable" data-action="close-modal">Отмена</button>' +
      '</div></div>';
  }

  function pickerFrame(content) {
    modalRoot.innerHTML = '<div class="picker-backdrop"><div class="picker-window">' + content + '</div></div>';
  }

  function pickerFocus(selector) {
    window.setTimeout(function () {
      var root = modalRoot;
      var node = root.querySelector(selector);
      if (node && !node.disabled && node.focus) { node.focus(); }
      else { focusFirst(); }
    }, 70);
  }

  function addTorrentModal() {
    var requestId = ++torrentListRequestId;
    torrentFileRequestId++;
    if (pickerLoadTimeout) { window.clearTimeout(pickerLoadTimeout); pickerLoadTimeout = null; }
    torrents = [];
    torrentFiles = [];
    torrentPage = 0;
    torrentFilePage = 0;
    torrentFileTotal = 0;
    selectedTorrentHash = "";
    pickerTorrentPage = 0;
    pickerFilesByHash = {};
    pickerSelectedMedia = {};
    pickerCurrentTorrent = null;
    pickerSaving = false;
    pickerMode = "torrents";

    pickerFrame(pickerHeader("Загружаем список раздач TorrServer…", false) +
      '<div class="picker-loading"><div class="picker-spinner"></div>' +
      '<div class="picker-loading-title">Получаем раздачи</div>' +
      '<div class="picker-loading-text">Подготавливаем карточки фильмов и сериалов</div></div>');

    pickerLoadTimeout = window.setTimeout(function () {
      if (requestId !== torrentListRequestId) { return; }
      showTorrentListError("Список раздач не получен за 30 секунд. Проверь доступность TorrServer и TorrCatalog.");
    }, 30000);

    api("/api/torrents").then(function (data) {
      if (requestId !== torrentListRequestId) { return; }
      if (pickerLoadTimeout) { window.clearTimeout(pickerLoadTimeout); pickerLoadTimeout = null; }
      if (data && !Array.isArray(data) && Array.isArray(data.torrents)) {
        data = data.torrents;
      }
      if (!Array.isArray(data)) { throw new Error("Сервер вернул неожиданный формат списка раздач."); }
      torrents = data.filter(function (item) { return item && item.hash; });
      if (!torrents.length) {
        pickerFrame(pickerHeader("В TorrServer пока нет доступных раздач", false) +
          '<div class="picker-empty"><div class="picker-empty-title">Раздачи не найдены</div>' +
          '<div>Добавь торрент в TorrServer и обнови список</div>' +
          '<button class="primary-button focusable" data-action="retry-add-torrent">Обновить список</button></div>');
        pickerFocus(".picker-empty button");
        return;
      }
      renderTorrentPicker();
    }).catch(function (error) {
      if (requestId !== torrentListRequestId) { return; }
      if (pickerLoadTimeout) { window.clearTimeout(pickerLoadTimeout); pickerLoadTimeout = null; }
      showTorrentListError(error && error.message ? error.message : String(error));
    });
  }

  function showTorrentListError(message) {
    pickerMode = "torrents";
    pickerFrame(pickerHeader("Не удалось получить список раздач", false) +
      '<div class="picker-error"><div class="picker-empty-title">Ошибка подключения</div>' +
      '<div>' + esc(message) + '</div>' +
      '<div class="picker-error-actions">' +
        '<button class="secondary-button focusable" data-action="close-modal">Отмена</button>' +
        '<button class="primary-button focusable" data-action="retry-add-torrent">Повторить</button>' +
      '</div></div>');
    pickerFocus('[data-action="retry-add-torrent"]');
  }

  function renderTorrentPicker(focusHash) {
    pickerMode = "torrents";
    var start = pickerTorrentPage * pickerTorrentPageSize;
    var end = Math.min(start + pickerTorrentPageSize, torrents.length);
    var cards = "";
    for (var i = start; i < end; i++) {
      var item = torrents[i];
      var title = item.title || item.name || item.hash;
      var selectedCount = pickerTorrentSelectionCount(item.hash);
      var initial = esc(String(title || "?").substring(0, 1).toUpperCase());
      var poster = item.poster_url ?
        '<div class="torrent-card-poster"' + posterStyle(item.poster_url) + '></div>' :
        '<div class="torrent-card-poster torrent-card-poster-empty">' + initial + '</div>';
      cards += '<button type="button" class="torrent-card focusable" data-action="open-torrent" data-hash="' +
        esc(item.hash) + '">' + poster +
        '<span class="torrent-card-info"><span class="torrent-card-title">' + esc(title) + '</span>' +
        '<span class="torrent-card-subtitle">' +
          (selectedCount ? '<span class="torrent-card-selected">' + selectedCount + ' выбрано</span>' : 'Открыть список видео') +
        '</span></span>' +
        (selectedCount ? '<span class="torrent-card-check">✓</span>' : '') +
      '</button>';
    }

    var pageCount = Math.max(1, Math.ceil(torrents.length / pickerTorrentPageSize));
    var paging = '<div class="picker-pagination">' +
      '<button class="secondary-button focusable" data-action="torrent-page-prev"' +
        (pickerTorrentPage === 0 ? ' disabled="disabled"' : '') + '>← Назад</button>' +
      '<div class="picker-page-label">Раздачи ' + (start + 1) + '–' + end + ' из ' + torrents.length +
        ' · Страница ' + (pickerTorrentPage + 1) + ' из ' + pageCount + '</div>' +
      '<button class="secondary-button focusable" data-action="torrent-page-next"' +
        (end >= torrents.length ? ' disabled="disabled"' : '') + '>Далее →</button>' +
    '</div>';

    pickerFrame(pickerHeader("Выбери раздачу. Отметки из разных раздач сохраняются — можно собрать одну коллекцию из нескольких источников.", false) +
      '<div class="picker-section-title">Раздачи TorrServer <span>' + torrents.length + '</span></div>' +
      '<div class="torrent-card-grid">' + cards + '</div>' + paging);
    if (focusHash) { pickerFocus('.torrent-card[data-hash="' + String(focusHash) + '"]'); }
    else { pickerFocus(".torrent-card"); }
  }

  function selectTorrent(hash) {
    var item = pickerTorrentByHash(hash);
    if (!item) { return; }
    pickerCurrentTorrent = item;
    selectedTorrentHash = item.hash;
    torrentFilePage = 0;
    pickerMode = "files";
    if (pickerFilesByHash[String(hash).toLowerCase()]) {
      torrentFiles = pickerFilesByHash[String(hash).toLowerCase()];
      torrentFileTotal = torrentFiles.length;
      renderFilePicker();
      return;
    }
    fetchTorrentFiles(item.hash);
  }

  function renderFileLoading() {
    pickerMode = "files";
    var title = pickerCurrentTorrent ? (pickerCurrentTorrent.title || pickerCurrentTorrent.name || "Раздача") : "Раздача";
    pickerFrame(pickerHeader("Загружаем видеофайлы из «" + title + "»…", true) +
      '<div class="picker-loading"><div class="picker-spinner"></div>' +
      '<div class="picker-loading-title">Читаем содержимое раздачи</div>' +
      '<div class="picker-loading-text" id="picker-file-load-status">Получаем список файлов…</div></div>');
    pickerFocus(".picker-back-button");
  }

  function fetchTorrentFiles(hash) {
    var requestId = ++torrentFileRequestId;
    var key = String(hash).toLowerCase();
    var collected = [];
    var total = 0;
    if (pickerLoadTimeout) { window.clearTimeout(pickerLoadTimeout); }
    renderFileLoading();

    pickerLoadTimeout = window.setTimeout(function () {
      if (requestId !== torrentFileRequestId) { return; }
      torrentFileRequestId++;
      showPickerFileError("Сервер не завершил загрузку списка файлов за 90 секунд.");
    }, 90000);

    function loadPage(offset) {
      api("/api/torrents/" + encodeURIComponent(hash) + "/files?offset=" + offset + "&limit=500")
        .then(function (data) {
          if (requestId !== torrentFileRequestId) { return; }
          if (!data || !Array.isArray(data.files)) {
            throw new Error("Сервер не вернул список файлов. Проверь версию TorrCatalog API.");
          }
          total = Number(data.total) || 0;
          for (var i = 0; i < data.files.length; i++) { collected.push(data.files[i]); }
          var status = document.getElementById("picker-file-load-status");
          if (status) { status.textContent = "Получено " + collected.length + " из " + total + " видеофайлов…"; }

          if (collected.length < total && data.files.length > 0) {
            loadPage(collected.length);
          } else {
            if (pickerLoadTimeout) { window.clearTimeout(pickerLoadTimeout); pickerLoadTimeout = null; }
            pickerFilesByHash[key] = collected;
            torrentFiles = collected;
            torrentFileTotal = collected.length;
            torrentFilePage = 0;
            renderFilePicker();
          }
        }).catch(function (error) {
          if (requestId !== torrentFileRequestId) { return; }
          if (pickerLoadTimeout) { window.clearTimeout(pickerLoadTimeout); pickerLoadTimeout = null; }
          showPickerFileError(error && error.message ? error.message : String(error));
        });
    }
    loadPage(0);
  }

  function showPickerFileError(message) {
    pickerMode = "files";
    var title = pickerCurrentTorrent ? (pickerCurrentTorrent.title || pickerCurrentTorrent.name || "Раздача") : "Раздача";
    pickerFrame(pickerHeader("Не удалось прочитать «" + title + "»", true) +
      '<div class="picker-error"><div class="picker-empty-title">Ошибка загрузки видеофайлов</div>' +
      '<div>' + esc(message) + '</div>' +
      '<div class="picker-error-actions">' +
        '<button class="secondary-button focusable" data-action="back-to-torrents">К раздачам</button>' +
        '<button class="primary-button focusable" data-action="retry-files">Повторить</button>' +
      '</div></div>');
    pickerFocus('[data-action="retry-files"]');
  }

  function renderFilePicker(focusFileId) {
    if (!pickerCurrentTorrent) { renderTorrentPicker(); return; }
    pickerMode = "files";
    var hash = pickerCurrentTorrent.hash;
    var files = pickerFilesByHash[String(hash).toLowerCase()] || torrentFiles || [];
    var start = torrentFilePage * pickerFilePageSize;
    var end = Math.min(start + pickerFilePageSize, files.length);
    var cards = "";
    var available = 0;
    var selectedHere = pickerTorrentSelectionCount(hash);
    for (var availableIndex = 0; availableIndex < files.length; availableIndex++) {
      if (!pickerFileExists(hash, files[availableIndex].id)) { available++; }
    }

    for (var i = start; i < end; i++) {
      var file = files[i];
      var id = Number(file.id);
      var exists = pickerFileExists(hash, id);
      var key = pickerKey(hash, id);
      var selected = !!pickerSelectedMedia[key];
      var path = file.path || ("Файл " + id);
      var name = pickerFileName(path);
      var folder = pickerFolderName(path);
      var className = "file-card focusable" + (selected ? " selected" : "") + (exists ? " already-added" : "");
      cards += '<button type="button" class="' + className + '" data-action="toggle-file" data-id="' + id + '"' +
        (exists ? ' disabled="disabled"' : '') + '>' +
        '<span class="file-card-icon">' + (selected ? '✓' : '▶') + '</span>' +
        '<span class="file-card-details"><span class="file-card-title">' + esc(name) + '</span>' +
        '<span class="file-card-folder">' + esc(folder) + '</span>' +
        '<span class="file-card-meta">' + pickerSize(file.length) +
          (exists ? ' · Уже в коллекции' : (selected ? ' · Выбрано' : '')) +
        '</span></span></button>';
    }

    var pageCount = Math.max(1, Math.ceil(files.length / pickerFilePageSize));
    var controls = '<div class="picker-file-toolbar">' +
      '<div class="picker-file-summary">Видео в раздаче: <b>' + files.length + '</b>' +
        ' <span>· Выбрано здесь: ' + selectedHere + '</span></div>' +
      '<div class="picker-file-actions">' +
        '<button class="secondary-button focusable" data-action="select-all-files"' + (available === 0 ? ' disabled="disabled"' : '') + '>Выбрать всё</button>' +
        '<button class="secondary-button focusable" data-action="clear-torrent-selection"' + (selectedHere === 0 ? ' disabled="disabled"' : '') + '>Снять выбор</button>' +
      '</div></div>';

    var paging = '<div class="picker-pagination">' +
      '<button class="secondary-button focusable" data-action="file-page-prev"' +
        (torrentFilePage === 0 ? ' disabled="disabled"' : '') + '>← Назад</button>' +
      '<div class="picker-page-label">Видео ' + (files.length ? start + 1 : 0) + '–' + end +
        ' из ' + files.length + ' · Страница ' + (torrentFilePage + 1) + ' из ' + pageCount + '</div>' +
      '<button class="secondary-button focusable" data-action="file-page-next"' +
        (end >= files.length ? ' disabled="disabled"' : '') + '>Далее →</button>' +
    '</div>';

    var title = pickerCurrentTorrent.title || pickerCurrentTorrent.name || hash;
    var empty = files.length ? "" :
      '<div class="picker-empty"><div class="picker-empty-title">Видео в раздаче не найдены</div>' +
      '<div>В выбранном торренте нет файлов поддерживаемых видеоформатов</div></div>';

    pickerFrame(pickerHeader("«" + title + "» · можно отметить отдельные серии или выбрать все видео сразу", true) +
      controls + (files.length ? '<div class="file-card-grid">' + cards + '</div>' : empty) + paging);
    if (focusFileId !== undefined && focusFileId !== null) {
      pickerFocus('.file-card[data-id="' + Number(focusFileId) + '"]');
    } else { pickerFocus(".file-card:not([disabled])"); }
  }

  function togglePickerFile(fileId) {
    if (!pickerCurrentTorrent) { return; }
    var hash = pickerCurrentTorrent.hash;
    var files = pickerFilesByHash[String(hash).toLowerCase()] || [];
    var file = null;
    for (var i = 0; i < files.length; i++) {
      if (Number(files[i].id) === Number(fileId)) { file = files[i]; break; }
    }
    if (!file || pickerFileExists(hash, fileId)) { return; }
    var key = pickerKey(hash, fileId);
    if (pickerSelectedMedia[key]) {
      delete pickerSelectedMedia[key];
    } else {
      pickerSelectedMedia[key] = {
        torrent_hash: hash,
        file_index: Number(file.id),
        title: pickerFileName(file.path),
        poster_url: pickerCurrentTorrent.poster_url || ""
      };
    }
    renderFilePicker(fileId);
  }

  function selectAllTorrentFiles() {
    if (!pickerCurrentTorrent) { return; }
    var hash = pickerCurrentTorrent.hash;
    var files = pickerFilesByHash[String(hash).toLowerCase()] || [];
    for (var i = 0; i < files.length; i++) {
      var file = files[i];
      if (pickerFileExists(hash, file.id)) { continue; }
      var key = pickerKey(hash, file.id);
      pickerSelectedMedia[key] = {
        torrent_hash: hash,
        file_index: Number(file.id),
        title: pickerFileName(file.path),
        poster_url: pickerCurrentTorrent.poster_url || ""
      };
    }
    renderFilePicker();
  }

  function clearTorrentFilesSelection() {
    if (!pickerCurrentTorrent) { return; }
    var prefix = String(pickerCurrentTorrent.hash).toLowerCase() + ":";
    var keys = Object.keys(pickerSelectedMedia);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].indexOf(prefix) === 0) { delete pickerSelectedMedia[keys[i]]; }
    }
    renderFilePicker();
  }

  function renderPickerSaving(total) {
    pickerFrame(pickerHeader("Добавляем выбранные видео в «" + currentCollection.title + "»…", pickerMode === "files") +
      '<div class="picker-loading"><div class="picker-spinner"></div>' +
      '<div class="picker-loading-title">Сохранение подборки</div>' +
      '<div class="picker-loading-text">Передано серверу файлов: ' + total + '. Раздачи TorrServer не изменяются.</div></div>');
  }

  function addSelectedMedia() {
    if (pickerSaving) { return; }
    var keys = Object.keys(pickerSelectedMedia);
    if (!keys.length) { notify("Сначала выбери видеофайлы"); return; }
    if (!currentCollection) { notify("Не выбрана коллекция"); return; }
    var items = [];
    for (var i = 0; i < keys.length; i++) { items.push(pickerSelectedMedia[keys[i]]); }
    pickerSaving = true;
    renderPickerSaving(items.length);

    api("/api/collections/" + currentCollection.id + "/items/batch", {
      method: "POST",
      body: { items: items }
    }).then(function (result) {
      var added = Number(result && result.total_added) || 0;
      var skipped = Number(result && result.total_skipped) || 0;
      var collectionId = currentCollection.id;
      closeModal();
      notify("Добавлено видео: " + added + (skipped ? " · пропущено: " + skipped : ""));
      openCollection(collectionId);
    }).catch(function (error) {
      pickerSaving = false;
      renderBatchAddError(error && error.message ? error.message : String(error));
    });
  }

  function renderBatchAddError(message) {
    var selected = pickerSelectionCount();
    pickerFrame(pickerHeader("Выбор сохранён · " + selected + " видео ожидают добавления", pickerMode === "files") +
      '<div class="picker-error">' +
        '<div class="picker-empty-title">Не удалось добавить выбранные видео</div>' +
        '<div class="picker-error-detail">' + esc(message) + '</div>' +
        '<div class="picker-error-actions">' +
          '<button class="secondary-button focusable" data-action="review-selection">Вернуться к выбору</button>' +
          '<button class="primary-button focusable" data-action="retry-batch-add">Повторить добавление</button>' +
        '</div>' +
      '</div>');
    pickerFocus('[data-action="retry-batch-add"]');
  }

  function reviewPickerSelection() {
    if (pickerMode === "files" && pickerCurrentTorrent) { renderFilePicker(); }
    else { renderTorrentPicker(); }
  }

  function backToTorrentPicker() {
    var previousHash = pickerCurrentTorrent ? pickerCurrentTorrent.hash : selectedTorrentHash;
    if (pickerLoadTimeout) { window.clearTimeout(pickerLoadTimeout); pickerLoadTimeout = null; }
    torrentFileRequestId++;
    pickerCurrentTorrent = null;
    selectedTorrentHash = "";
    pickerMode = "torrents";
    renderTorrentPicker(previousHash);
  }

  function closeModal() {
    torrentListRequestId++;
    torrentFileRequestId++;
    if (pickerLoadTimeout) { window.clearTimeout(pickerLoadTimeout); pickerLoadTimeout = null; }
    modalRoot.innerHTML = "";
    pickerMode = "torrents";
    pickerSaving = false;
  }

  function handleClick(event) {
    var button = event.target;
    while (button && button !== app && button !== modalRoot && !button.getAttribute("data-action")) {
      button = button.parentNode;
    }
    if (!button || button === app || button === modalRoot) { return; }
    var action = button.getAttribute("data-action");
    var id = button.getAttribute("data-id");

    if (action === "navigate" || action === "home") { navigate(button.getAttribute("data-view") || "home"); }
    else if (action === "open-collection") { openCollection(parseInt(id, 10)); }
    else if (action === "create-collection") { createCollectionModal(); }
    else if (action === "edit-collection") { createCollectionModal(currentCollection); }
    else if (action === "save-collection") { saveCollection(id); }
    else if (action === "add-torrent" || action === "retry-add-torrent") { addTorrentModal(); }
    else if (action === "open-torrent") { selectTorrent(button.getAttribute("data-hash")); }
    else if (action === "toggle-file") { togglePickerFile(parseInt(id, 10)); }
    else if (action === "select-all-files") { selectAllTorrentFiles(); }
    else if (action === "clear-torrent-selection") { clearTorrentFilesSelection(); }
    else if (action === "add-selected") { addSelectedMedia(); }
    else if (action === "retry-batch-add") { addSelectedMedia(); }
    else if (action === "review-selection") { reviewPickerSelection(); }
    else if (action === "back-to-torrents") { backToTorrentPicker(); }
    else if (action === "retry-files" && pickerCurrentTorrent) { fetchTorrentFiles(pickerCurrentTorrent.hash); }
    else if (action === "torrent-page-prev" && pickerTorrentPage > 0) { pickerTorrentPage--; renderTorrentPicker(); }
    else if (action === "torrent-page-next" && (pickerTorrentPage + 1) * pickerTorrentPageSize < torrents.length) { pickerTorrentPage++; renderTorrentPicker(); }
    else if (action === "file-page-prev" && torrentFilePage > 0) { torrentFilePage--; renderFilePicker(); }
    else if (action === "file-page-next" && (torrentFilePage + 1) * pickerFilePageSize < torrentFiles.length) { torrentFilePage++; renderFilePicker(); }
    else if (action === "play-item") { playItem(parseInt(id, 10)); }
    else if (action === "remove-item") { removeItem(parseInt(id, 10)); }
    else if (action === "move-item") { reorderItem(parseInt(id, 10), button.getAttribute("data-direction")); }
    else if (action === "delete-collection") { deleteCollection(); }
    else if (action === "back-collections") { navigate("collections"); }
    else if (action === "close-modal") { closeModal(); }
    else if (action === "save-settings") { saveSettings(); }
    else if (action === "close-player") { closePlayer(); }
    else if (action === "seek-back" || action === "seek-forward" || action === "toggle-player") { playerAction(action); }
  }

  function back() {
    if (activePlayer) { closePlayer(); return; }
    if (modalRoot.innerHTML) {
      if (pickerMode === "files") { backToTorrentPicker(); }
      else { closeModal(); }
      return;
    }
    if (currentView === "detail") { navigate("collections"); return; }
    if (currentView !== "home") { navigate("home"); return; }
  }

  function handleFormKey(event, key) {
    var active = document.activeElement;
    var tag = active && active.tagName ? active.tagName.toLowerCase() : "";
    if (tag !== "input" && tag !== "textarea" && tag !== "select") { return false; }
    if (tag !== "select" && key === 65376) {
      active.blur();
      if (!focusAction("save-item") && !focusAction("save-collection")) {
        focusAction("save-settings");
      }
      return true;
    }
    if (key === 65385 || key === 10009 || key === 27 || key === 8) {
      active.blur();
      back();
      return true;
    }
    if (tag !== "select" && (key === 38 || key === 40)) {
      event.preventDefault();
      moveFocus(key === 38 ? "up" : "down");
      return true;
    }
    return true;
  }

  app.addEventListener("click", handleClick);
  modalRoot.addEventListener("click", handleClick);

  function back() {
    if (activePlayer) { closePlayer(); return; }
    if (modalRoot.innerHTML) { closeModal(); return; }
    if (currentView === "detail") { navigate("collections"); return; }
    if (currentView !== "home") { navigate("home"); return; }
  }

  function moveFocus(direction) {
    var root = modalRoot.innerHTML ? modalRoot : app;
    var nodes = root.querySelectorAll(".focusable");
    var current = document.activeElement;
    var origin = current && current.getBoundingClientRect ? current.getBoundingClientRect() : null;
    if (!origin) { focusFirst(); return; }
    var ox = origin.left + origin.width / 2;
    var oy = origin.top + origin.height / 2;
    var best = null;
    var bestScore = Infinity;
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (node === current || node.disabled || !node.getBoundingClientRect) { continue; }
      var rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height) { continue; }
      var x = rect.left + rect.width / 2;
      var y = rect.top + rect.height / 2;
      var dx = x - ox;
      var dy = y - oy;
      var primary = direction === "left" ? -dx : direction === "right" ? dx :
        direction === "up" ? -dy : dy;
      var cross = direction === "left" || direction === "right" ? Math.abs(dy) : Math.abs(dx);
      if (primary <= 2) { continue; }
      var score = primary + cross * 2.4;
      if (score < bestScore) { bestScore = score; best = node; }
    }
    if (best) { best.focus(); }
  }

  function focusAction(action) {
    var root = modalRoot.innerHTML ? modalRoot : app;
    var node = root.querySelector('[data-action="' + action + '"]');
    if (node && node.focus) {
      node.focus();
      return true;
    }
    return false;
  }

  function handleFormKey(event, key) {
    var active = document.activeElement;
    var tag = active && active.tagName ? active.tagName.toLowerCase() : "";
    if (tag !== "input" && tag !== "textarea" && tag !== "select") { return false; }

    // Samsung TV IME uses 65376 (Done) and 65385 (Cancel).
    // Blur the editor so the native keyboard closes and its value is committed.
    // Do not call preventDefault() for keydown on form controls: Samsung documents
    // that this blocks normal text insertion/deletion in input elements.
    if (tag !== "select" && key === 65376) {
      active.blur();
      // The current modal decides which save action is appropriate.
      if (!focusAction("save-item") && !focusAction("save-collection")) {
        focusAction("save-settings");
      }
      return true;
    }

    if (tag !== "select" && (key === 65385 || key === 10009 || key === 27)) {
      active.blur();
      focusAction("close-modal");
      if (!document.activeElement || document.activeElement === document.body) {
        focusAction("home");
      }
      return true;
    }

    // In a text field, Up/Down leave the field and move TV focus to the
    // nearest control. Left/Right remain available for caret movement and
    // Samsung IME navigation; Enter and other editing keys stay native.
    if (tag !== "select" && (key === 38 || key === 40)) {
      event.preventDefault();
      moveFocus(key === 38 ? "up" : "down");
      return true;
    }

    // Keep native select navigation and text editing behavior.
    return true;
  }

  document.addEventListener("keydown", function (event) {
    var key = event.keyCode || event.which;
    if (activePlayer) {
      if (key === 10009 || key === 27 || key === 8 || key === 413) { event.preventDefault(); closePlayer(); return; }
      if (key === 37 || key === 412) { event.preventDefault(); playerAction("seek-back"); return; }
      if (key === 39 || key === 417) { event.preventDefault(); playerAction("seek-forward"); return; }
      if (key === 13 || key === 32 || key === 10252) { event.preventDefault(); playerAction("toggle-player"); return; }
      return;
    }
    if (handleFormKey(event, key)) { return; }
    if (key === 10009 || key === 27 || key === 8) { event.preventDefault(); back(); return; }
    if (key === 37) { event.preventDefault(); moveFocus("left"); }
    else if (key === 38) { event.preventDefault(); moveFocus("up"); }
    else if (key === 39) { event.preventDefault(); moveFocus("right"); }
    else if (key === 40) { event.preventDefault(); moveFocus("down"); }
    else if (key === 13) {
      var active = document.activeElement;
      if (active && active.click) { event.preventDefault(); active.click(); }
    }
  });

  try {
    if (window.tizen && tizen.tvinputdevice) {
      var keys = ["MediaPlayPause", "MediaStop", "MediaRewind", "MediaFastForward"];
      for (var k = 0; k < keys.length; k++) {
        try { tizen.tvinputdevice.registerKey(keys[k]); } catch (e) {}
      }
    }
  } catch (e) {}

  if (!readSetting("torrcatalog_api")) {
    currentView = "settings";
    renderSettings();
    notify("Укажи адрес TorrCatalog на TrueNAS");
  } else {
    loadHome();
  }

  /* Final overrides: declared after the legacy handlers so TV BACK uses the picker stack. */
  function back() {
    if (activePlayer) { closePlayer(); return; }
    if (modalRoot.innerHTML) {
      if (pickerMode === "files") { backToTorrentPicker(); }
      else { closeModal(); }
      return;
    }
    if (currentView === "detail") { navigate("collections"); return; }
    if (currentView !== "home") { navigate("home"); return; }
  }

  function handleFormKey(event, key) {
    var active = document.activeElement;
    var tag = active && active.tagName ? active.tagName.toLowerCase() : "";
    if (tag !== "input" && tag !== "textarea" && tag !== "select") { return false; }
    if (tag !== "select" && key === 65376) {
      active.blur();
      if (!focusAction("save-item") && !focusAction("save-collection")) {
        focusAction("save-settings");
      }
      return true;
    }
    if (key === 65385 || key === 10009 || key === 27 || key === 8) {
      active.blur();
      back();
      return true;
    }
    if (tag !== "select" && (key === 38 || key === 40)) {
      event.preventDefault();
      moveFocus(key === 38 ? "up" : "down");
      return true;
    }
    return true;
  }

}());
