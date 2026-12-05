# TorrCatalog для Samsung Tizen

Целевая модель: Samsung UE55NU8500 (линейка 2018 года, платформа Tizen 4.0).

## 1. Подготовка ПК

1. Установите Tizen Studio для Windows.
2. В Package Manager установите **Web CLI**, **Samsung TV Extension** и **Samsung Certificate Extension**. Для этой модели выставляйте минимальную версию приложения 4.0.
3. В Certificate Manager создайте профиль **Samsung TV**. Потребуется Samsung Developers account и DUID телевизора. Сохраните резервную копию сертификатов: подписывать обновления приложения желательно тем же профилем.
4. Обновите Samsung Certificate Manager минимум до версии 2.0.74. Для телевизоров на Tizen 4.0 или ниже после подключения может потребоваться разрешить установку приложений через Device Manager.

Официальные инструкции:
- [Установка и подключение TV Device / Developer Mode](https://developer.samsung.com/smarttv/develop/getting-started/using-sdk/tv-device.html)
- [Создание сертификатов](https://developer.samsung.com/smarttv/develop/getting-started/setting-up-sdk/creating-certificates.html)
- [Команды Tizen CLI: сборка, упаковка и установка](https://developer.samsung.com/smarttv/develop/getting-started/using-sdk/command-line-interface.html)

## 2. Включение Developer Mode на UE55NU8500

1. Телевизор и ПК должны находиться в одной локальной сети.
2. На телевизоре откройте **Apps** → **App Settings**.
3. На пульте введите 12345.
4. Включите **Developer mode**.
5. Введите IP-адрес ПК, на котором установлен Tizen Studio, подтвердите и перезагрузите телевизор.
6. После перезагрузки в разделе Apps должна появиться отметка **Develop Mode**.

Если Developer Mode уже включён, проверьте, что в нём указан актуальный IP ПК. После смены IP его нужно обновить.

## 3. Подключение телевизора

В Tizen Studio откройте **Tools → Device Manager → Remote Device Manager → +**. Добавьте телевизор по его IP и включите Connection.

Альтернативно из командной строки Windows:

~~~bat
sdb connect IP_ТЕЛЕВИЗОРА
sdb devices
~~~

Для старых устройств на Tizen 4.0 или ниже: в Device Manager щёлкните правой кнопкой по папке подключённого устройства и выберите **Permit to install applications**, если этот пункт доступен.

## 4. Сборка WGT

Распакуйте репозиторий и откройте командную строку в каталоге tizen.

Убедитесь, что активный профиль сертификата Samsung TV создан в Certificate Manager. Его точное имя видно в панели Certificate Profile.

Запустите:

~~~bat
build.bat MySamsungCertificate
~~~

Либо выполните команды вручную:

~~~bat
tizen build-web -- .
tizen package -t wgt -s "MySamsungCertificate" -- .buildResult
~~~

Результат сборки появится в каталоге .buildResult как файл TorrCatalog.wgt (имя может содержать имя приложения/пакета SDK).

## 5. Установка на телевизор

Убедитесь, что телевизор подключён:

~~~bat
sdb devices
~~~

Затем установите WGT (замените DEVICE_NAME на имя/target телевизора из Device Manager, а имя файла — на фактическое имя созданного WGT):

~~~bat
tizen install -t DEVICE_NAME --name TorrCatalog.wgt -- .buildResult
~~~

Идентификатор приложения из текущего config.xml:

~~~text
TorrCat001.TorrCatalog
~~~

Для запуска из CLI:

~~~bat
tizen run -t DEVICE_NAME -p TorrCat001.TorrCatalog
~~~

Также можно установить и запустить приложение через Device Manager / Tizen Studio.

## 6. Первичная настройка TorrCatalog

При первом запуске приложение откроет экран настроек. Укажите адрес API сервера TorrCatalog на TrueNAS:

~~~text
http://192.168.1.180:8091
~~~

Это адрес TorrCatalog, а не TorrServer. Оставьте поле API-ключа пустым, если на сервере не задан CATALOG_API_KEY.

После сохранения должно появиться сообщение об успешном подключении и статус TorrServer «подключён».

## 7. Проверка функций

1. Создайте тестовую коллекцию.
2. Откройте её и выберите **Добавить видео**.
3. Убедитесь, что приложение получает список раздач из TorrServer.
4. Добавьте один небольшой видеофайл в коллекцию.
5. Проверьте навигацию стрелками, OK и BACK.
6. Запустите воспроизведение и отдельно проверьте паузу, перемотку и сохранение позиции.

AVPlay и фактические кодеки необходимо проверять непосредственно на телевизоре. Поддержка конкретного аудио/видеофайла зависит от кодеков и прошивки; например, некоторые варианты DTS могут не декодироваться телевизором.

## Ограничения первой версии

- AVPlay воспроизводит поток через HTTP Range proxy TorrCatalog.
- Поддержка выбора дорожек и внешних субтитров будет расширяться после испытаний на реальном ТВ.
- Интерфейс рассчитан на горизонтальную ориентацию и навигацию пультом.
