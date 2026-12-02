# TIGO Labs

Система управления заказами для **The IKEA Guy** — независимый функциональный аналог TIGO Stable.
Клиент присылает ссылку на свой список «Избранное» IKEA Israel; система сама загружает товары,
раскрывает комплекты, считает стоимость и упаковки, проверяет наличие и расположение товаров в
выбранном магазине IKEA, ведёт заказ по статусам и готовит сообщение клиенту для WhatsApp.

| | |
|---|---|
| Стек | TypeScript · Node.js 22 · Fastify 5 · PostgreSQL 16 · React 19 + Vite |
| Развёртывание | один Docker-контейнер + PostgreSQL; любая платформа (VPS, Render, Fly, Replit) |
| Данные IKEA | живые: цены, остатки, ячейки склада, комплекты — из API, которым пользуется сам ikea.com |
| Тесты | 119 unit/integration · 3 live-теста против IKEA · 6 E2E (iPhone + desktop) |

## Возможности

- **Приём заказов**: публичная форма `/order` (английский, русский, иврит с RTL) и создание заказа оператором
  по ссылке IKEA или по списку артикулов (`202.074.10 x4`).
- **Разбор списка IKEA**: share-ссылка → позиции → комплекты (SPR) раскрываются в артикулы → сводный pick list.
- **Расчёт**: стоимость IKEA, сервисный сбор, доплата за позиции сверх лимита, подъём по лестнице, ручная
  итоговая сумма, предложение округления; пока чего-то не хватает, итог помечен «pending»; правила настраиваются и фиксируются в каждом заказе на момент создания.
- **Наличие**: остаток в магазине сравнивается с *требуемым количеством* (OK / не хватает / нет / неизвестно);
  расположение: ряд/ячейка self-serve, market hall, склад (через сотрудника).
- **Работа с заказом**: очереди Work / New / Active / Archive, поиск, статусы с проверкой переходов,
  редактирование клиента, цены, позиций и финального списка, отметки «взято» в магазине, история изменений,
  предупреждение о возможных дублях, экспорт CSV.
- **Сообщение клиенту**: готовый текст с суммой, наличием и инструкцией по оплате; кнопки «Копировать», WhatsApp, e-mail.
- **Безопасность**: личные учётные записи (admin/operator), scrypt, серверные сессии в HttpOnly-cookie, CSRF,
  проверка Origin, ограничение частоты входа и заявок, CSP и прочие заголовки, журналы без персональных данных.

Подробный статус каждой функции (реализовано / протестировано / не реализовано) — в [docs/STATUS.md](docs/STATUS.md).

## Быстрый старт (разработка)

Требуется Node.js ≥ 22 и PostgreSQL ≥ 14.

```bash
npm ci
createdb tigo_labs                                   # или любой доступный PostgreSQL
export DATABASE_URL=postgres://user:pass@localhost:5432/tigo_labs
export BOOTSTRAP_ADMIN_EMAIL=you@example.com BOOTSTRAP_ADMIN_PASSWORD='a-long-password'
npm run dev                                          # API :3000 + веб :5173 (прокси на API)
```

Миграции применяются автоматически при старте. Первый администратор создаётся из переменных
`BOOTSTRAP_ADMIN_*`, только если в базе ещё нет пользователей. Других пользователей добавляет администратор
в «Settings → Users» или через CLI: `npm run user:create -- --email a@b.c --name Имя --role operator`.

## Продакшн одной командой (Docker Compose)

```bash
cp .env.example .env        # задать POSTGRES_PASSWORD и BOOTSTRAP_ADMIN_*
docker compose up -d --build
# с автоматическим HTTPS (Caddy + Let's Encrypt) на своём домене:
echo DOMAIN=orders.example.com >> .env && docker compose --profile tls up -d --build
```

Другие варианты (Render, Fly.io, Replit, резервное копирование, обновления) — [docs/DEPLOY.md](docs/DEPLOY.md).

## Тесты

```bash
npm run typecheck
npm test                    # unit + integration (нужен PostgreSQL: TEST_DATABASE_URL)
npm run test:live           # контрактные тесты против настоящего IKEA Israel
npm run build && npm run test:e2e   # Playwright: production-сборка + реальный IKEA, iPhone и desktop
```

Все тестовые заказы синтетические (вымышленные клиенты, публичные артикулы каталога). Интеграционные тесты
используют реальные HTTP-запросы к локальному replay-серверу IKEA с записанными *настоящими* ответами каталога
(`tests/fixtures/ikea`, перезапись: `scripts/record-ikea-fixtures.ts`). Подробнее — ADR-009 в [docs/DECISIONS.md](docs/DECISIONS.md).

## Структура

```
src/shared/      доменная логика без зависимостей: деньги, цены, статусы, телефоны, ссылки IKEA, сообщение клиенту
src/server/      Fastify API: auth, orders, settings, users, публичная форма; ikea/ — адаптер IKEA; db/ — миграции
src/web/         React SPA (оператор + публичная форма)
tests/           unit · integration (PostgreSQL + replay IKEA) · live (настоящий IKEA) · e2e (Playwright)
docs/            архитектура, решения, статус, анализ TIGO Stable, развёртывание
```

## Документация

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — компоненты, потоки данных, модель данных, интеграция с IKEA, безопасность
- [docs/DECISIONS.md](docs/DECISIONS.md) — архитектурные решения и их причины (ADR)
- [docs/STATUS.md](docs/STATUS.md) — что реализовано, что протестировано, что ещё не сделано
- [docs/STABLE-ANALYSIS.md](docs/STABLE-ANALYSIS.md) — разбор TIGO Stable и найденные недостатки
- [docs/DEPLOY.md](docs/DEPLOY.md) — развёртывание, стоимость, резервные копии, эксплуатация
