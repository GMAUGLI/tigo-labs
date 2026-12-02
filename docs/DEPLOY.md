# Развёртывание и эксплуатация

Приложению нужны две вещи: контейнер или процесс Node.js 22 и PostgreSQL 14+. Вся конфигурация задаётся
переменными окружения (полный список — в `.env.example`). Обязательные: `DATABASE_URL`, а при первом запуске
ещё `BOOTSTRAP_ADMIN_EMAIL` и `BOOTSTRAP_ADMIN_PASSWORD`. Исходящий доступ нужен только к
`api.commerce.ikea.com` (HTTPS).

## Варианты (ориентировочная стоимость — проверьте актуальные цены у провайдера)

| Вариант | Что делать | Порядок цен | Плюсы и минусы |
|---|---|---|---|
| **VPS + Docker Compose** (Hetzner, DigitalOcean и др.) | `docker compose --profile tls up -d --build` | один небольшой VPS, ~5 €/мес | Дешевле всего, полный контроль. Обновления ОС и бэкапы — на вас. |
| **Render** | New → Blueprint → репозиторий (`render.yaml`) | веб-сервис + managed Postgres, ~15 $/мес | Ничего не администрировать, бэкапы БД включены. Бесплатный Postgres Render живёт ограниченное время, для продакшна не подходит. |
| **Fly.io** | `fly launch` (Dockerfile подхватится), Postgres у Fly или внешний (Neon, Supabase) | от нескольких $/мес | Есть европейские регионы; управляемый Postgres у Fly стоит отдельно. |
| **Replit** | Импорт репозитория, Deployments, встроенный PostgreSQL | по тарифу Replit | Привычно владельцу. Build: `npm ci && npm run build`, Run: `npm start`. |

Для наших объёмов (сотни заказов в месяц) хватает самой маленькой конфигурации: 256–512 МБ RAM, 0.25–1 vCPU,
БД меньше 1 ГБ.

## Replit за 5 минут (для проверки)

1. Replit → **Create Repl → Import from GitHub** → репозиторий TIGO Labs. Файл `.replit` уже в репозитории.
2. В инструментах Repl откройте **Database → PostgreSQL → Create**. Replit сам задаст `DATABASE_URL`.
3. В **Secrets** добавьте `BOOTSTRAP_ADMIN_EMAIL` и `BOOTSTRAP_ADMIN_PASSWORD` (не короче 12 символов).
4. Нажмите **Run**. При первом запуске устанавливаются зависимости и собирается приложение (1–2 минуты).
   Затем откроется адрес вида `https://<repl>.replit.dev`: вход для оператора — `/login`, форма для
   клиентов — `/order`.
5. Для постоянного адреса: **Deploy → Autoscale**. Команды сборки и запуска берутся из `.replit`.

## VPS шаг за шагом

```bash
# на сервере с Docker
git clone <репозиторий TIGO Labs> && cd tigo-labs
cp .env.example .env
#   POSTGRES_PASSWORD=<длинный случайный>  BOOTSTRAP_ADMIN_EMAIL/PASSWORD
#   DOMAIN=orders.example.com              PUBLIC_ORIGIN=https://orders.example.com
docker compose --profile tls up -d --build
docker compose logs -f app                 # "applied migration…", "Created bootstrap administrator…"
```

DNS-запись A для домена должна указывать на сервер: Caddy сам получит сертификат Let's Encrypt. После
первого входа удалите `BOOTSTRAP_ADMIN_PASSWORD` из `.env`.

## Обновление

```bash
git pull && docker compose up -d --build   # миграции применяются при старте автоматически
```

Миграции только добавляют изменения (новые файлы `src/server/db/migrations/NNN_*.sql`) и выполняются
в транзакции под advisory lock, поэтому одновременный запуск двух экземпляров безопасен.

## Резервные копии

```bash
# ежедневно по cron на VPS (хранить 14 дней)
docker compose exec -T db pg_dump -U tigo -Fc tigo > /backups/tigo-$(date +%F).dump
find /backups -name 'tigo-*.dump' -mtime +14 -delete
# восстановление
docker compose exec -T db pg_restore -U tigo -d tigo --clean < /backups/tigo-2026-12-01.dump
```

Копии надо хранить вне сервера: в объектном хранилище или на другой машине. В них есть персональные данные
клиентов, поэтому шифруйте их и ограничьте доступ. На Render и других управляемых БД бэкапы встроены.

## Мониторинг

- `GET /api/ready` → 200, если приложение работает и БД доступна. Подключите внешний пинг: UptimeRobot,
  Better Stack или health-check платформы.
- Журналы — JSON в stdout. Ошибки IKEA пишутся с кодом (`IKEA_UNAVAILABLE`, `IKEA_CONTRACT_CHANGED`).
  Если `IKEA_CONTRACT_CHANGED` повторяется, IKEA изменила формат и адаптер нужно обновить. Ежедневный
  live-тест в CI сообщит об этом раньше.

## Безопасность эксплуатации

- Задавайте `PUBLIC_ORIGIN`: тогда Origin проверяется строго по нему.
- `TRUST_PROXY=true` (по умолчанию) нужен за обратным прокси или роутером платформы, чтобы лимиты считались
  по реальному IP клиента. Если порт приложения открыт напрямую в интернет, поставьте `false`.
- Пароль администратора — не короче 12 символов. Операторам создавайте отдельные учётные записи.
- Секреты храните только в `.env` или в секретах платформы. В репозиторий `.env` не попадает (`.gitignore`).
