# Развёртывание Tomsk4everyone

Тестовая версия разворачивается единым Docker Compose-стеком: nginx раздаёт frontend и проксирует `/api` в Flask, PostgreSQL доступен только локально, загруженные изображения и данные БД лежат в Docker volumes.

## 1. Установить зависимости

На сервере нужны Docker с Compose plugin, Git и curl.

```bash
sudo apt update
sudo apt install -y docker.io docker-compose-plugin git curl
sudo systemctl enable --now docker
```

## 2. Получить код

```bash
cd /opt
git clone https://github.com/Bezzdar/Tomsk4everyone.git
cd Tomsk4everyone
```

Для проверки интеграционной версии до её слияния:

```bash
git checkout user-test-ready-integration
```

## 3. Создать конфигурацию

```bash
cp tomsk-db/.env.example tomsk-db/.env
nano tomsk-db/.env
```

Обязательно заменить значения:

- `POSTGRES_PASSWORD`;
- `DB_PASSWORD`;
- `SECRET_KEY`;
- `JWT_SECRET_KEY`;
- при необходимости `PGADMIN_PASSWORD`.

Секреты должны быть независимыми случайными значениями. Production-backend завершит запуск с ошибкой, если получить пустые значения или известные заглушки.

## 4. Первый запуск

```bash
cd /opt/Tomsk4everyone/tomsk-db
docker compose --env-file .env up -d --build
```

Инициализация чистой БД выполняется в фиксированном порядке:

1. `000_bootstrap.sh` — создаёт и настраивает технического пользователя `tomsk_app` с паролем из окружения;
2. `init.sql` — базовая схема;
3. `002_articles_v2.sql` — жизненный цикл статей и медиа-поля;
4. `003_task_completions.sql` — сохранение выполненных заданий;
5. `004_user_test_ready.sql` — задания первой тестовой версии и дополнительные ограничения.

Проверка:

```bash
docker compose ps
curl -fsS http://127.0.0.1/api/health
```

Ожидаемый ответ:

```json
{"database":"ok","status":"ok"}
```

## 5. Адреса

По умолчанию:

```text
Browser
  |
  v
:80 nginx/frontend
  |-- /HTML, /JS, /CSS, /Sourse
  `-- /api/* -> Flask/Gunicorn :5000
                    |
                    v
                PostgreSQL :5432
```

Порт Flask наружу не публикуется. PostgreSQL опубликован только на `127.0.0.1:5432`.

Для изменения HTTP-порта задайте в `tomsk-db/.env`:

```env
HTTP_PORT=8080
```

## 6. Назначение модератора

Пользователь сначала регистрируется через сайт. После этого роль можно назначить администратором БД:

```bash
docker compose exec postgres \
  psql -U postgres -d tomsk \
  -c "UPDATE users SET role='site_moderator' WHERE email='moderator@example.com';"
```

После изменения роли повторный вход не обязателен: backend проверяет актуальную роль в БД при каждом модераторском запросе.

## 7. Обновление тестового стенда

Перед обновлением сделать резервную копию БД:

```bash
docker compose exec -T postgres \
  pg_dump -U postgres -d tomsk > ../backup-$(date +%Y%m%d-%H%M%S).sql
```

Затем:

```bash
cd /opt/Tomsk4everyone
git pull
cd tomsk-db
docker compose --env-file .env up -d --build
```

Обычное обновление не удаляет volumes.

**Не использовать `docker compose down -v` на стенде с нужными данными.** Флаг `-v` предназначен только для чистого тестового развёртывания и CI.

## 8. Проверка после обновления

```bash
curl -fsS http://127.0.0.1/api/health
docker compose ps
docker compose logs --tail=100 backend
```

После этого пройти `USER_TEST_CHECKLIST.md`.

## 9. pgAdmin

pgAdmin исключён из обычного запуска и включается только отдельным профилем:

```bash
docker compose --profile admin --env-file .env up -d pgadmin
```

Он слушает только `127.0.0.1:8080`. Для удалённого доступа используйте SSH-туннель.

## 10. Загруженные изображения

Изображения сохраняются в volume `uploads`. API принимает только файлы, которые проходят проверку реального формата изображения; имя генерирует backend.

Публичный путь имеет вид:

```text
/api/uploads/<generated-name>
```

Размер запроса ограничивается `MAX_CONTENT_LENGTH`.

## 11. Чистая проверка воспроизводимости

Только на тестовой машине или в CI:

```bash
cd tomsk-db
docker compose down -v --remove-orphans
docker compose --env-file .env up -d --build
cd ..
SMOKE_API_BASE=http://127.0.0.1/api python3 tests/smoke_api.py
```

Этот сценарий удаляет тестовые volumes и затем проверяет полный пользовательский цикл. На рабочей БД его запускать нельзя.

## Карта: координаты статей и маршруты

Перед запуском обновлённого API примените миграцию к существующей БД (новые
Docker-тома получают её из `init` автоматически):

```sh
docker compose -f tomsk-db/docker-compose.yml exec -T postgres \
  psql -U postgres -d tomsk -v ON_ERROR_STOP=1 \
  < tomsk-db/init/005_article_locations.sql
```

Если имя БД отличается, замените `tomsk`. Затем перезапустите API и обновите
статические файлы. Миграция добавляет nullable `latitude` / `longitude` и проверяет
диапазоны и парность значений. Старые публикации из БД без координат остаются
доступными в каталоге, но не получают выдуманную точку на карте: координаты нужно
внести в данные статьи. В редакторе новых статей есть соответствующие поля.
Черновики и статьи на модерации на публичную карту не попадают.

Карта читает HTML-каталог `HTML/articlepage.html` и метаданные страниц, на которые
ведут его ссылки `.article-link`, а также `/api/articles/public`. Новая статическая
статья появляется на карте после добавления в каталог и указания в её `<head>`:

```html
<meta name="geo.position" content="56.473111;84.950669" />
```

Название и ссылка берутся непосредственно из статьи. Данные обновляются при
открытии карты, возвращении в окно и кнопкой «Обновить места». Недоступный источник
помечается сообщением, доступные статьи продолжают отображаться.

Геолокация требует HTTPS (для разработки подходит localhost) и разрешения
пользователя. Включается кнопкой «Где я?» или «Маршрут сюда», показывает точку и
окружность точности. При перемещении более чем на 50 м маршрут пересчитывается.
Координаты не сохраняются приложением; при построении маршрута передаются
выбранному внешнему сервису.

По умолчанию используются отдельные пешеходный и автомобильный серверы
OSRM/FOSSGIS. Маршрут рекомендован движком по дорожной сети; автомобильный маршрут
не учитывает текущие пробки. Публичный сервис не имеет гарантии доступности.
Для нагрузки production настройте свои совместимые конечные точки до config.js:

```js
window.__TOMSK_CONFIG__ = {
  ROUTING_ENDPOINTS: {
    foot: 'https://your-routing.example/foot/route/v1/foot',
    car: 'https://your-routing.example/car/route/v1/driving'
  }
};
```

Серверы должны разрешать CORS для сайта. У каждого должен быть соответствующий
профиль: замена слова `driving` на `foot` не меняет профиль автомобильного OSRM.
Запросы ограничены одним в 1,1 секунды; при сбое есть повторная попытка вручную.

Документация: [геолокация](https://developer.mozilla.org/en-US/docs/Web/API/Geolocation/watchPosition),
[маршруты OSRM](https://project-osrm.org/docs/v26.4.0/http),
[условия FOSSGIS](https://routing.openstreetmap.de/about.html).

Привязки существующих HTML-статей:
- ТУСУР, Лагерный сад и «Безумно» используют координаты прежней карты.
- Памятник стройотрядам: [объект OSM 3354754236](https://www.openstreetmap.org/node/3354754236).
- Музей НКВД: пр. Ленина, 44; [координаты](https://urbanplaces.su/ru_tomskaya-oblast/tomsk-gorodskoj-okrug-tomsk/card-422740746201662-sledstvennaia-tiurma-nkvd).
- В заголовке «Дом Дракулы» указана Красноармейская, но история купца Егорова
  в тексте относится к пр. Ленина, 8: [краеведческая справка, запрос 2410](https://kraeved.lib.tomsk.ru/page/885?pn=353).
  Маркер привязан к этому дому: [объект OSM 39662527](https://www.openstreetmap.org/way/39662527).
  Заголовок и текст статьи следует редакционно согласовать.

Проверки API с подменённым SQL-курсором (без подключения к БД):

```sh
python -m unittest discover -s tests -p 'test_article_locations.py'
```

Браузерные регрессионные проверки требуют `playwright` и установленный Chromium.
Запустите статический сервер из корня проекта (`python3 -m http.server 8765`),
затем `node tests/map_browser.cjs`. При другом адресе задайте `TEST_SITE_URL`, при
своём Chromium — `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`. Тест подменяет публичный API
и маршрутизатор; проверяет шесть HTML-статей, добавление и удаление публикации,
геолокацию, оба режима маршрута, отсутствие маршрута, отказ в разрешении,
безопасный вывод заголовков и мобильную ширину.
