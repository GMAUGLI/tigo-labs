# Архитектура TIGO Labs

## Общая схема

```mermaid
flowchart LR
  subgraph Browser
    OP[Оператор: React SPA<br/>/orders, /settings]
    CU[Клиент: публичная форма<br/>/order]
  end
  subgraph App["Контейнер tigo-labs (Node.js 22)"]
    API[Fastify API<br/>auth · orders · settings · users · public]
    SVC[OrdersService<br/>бизнес-логика]
    IK[IKEA adapter<br/>client + mapper]
    DOM[src/shared<br/>pricing · status · message · phone]
    STATIC[Статика SPA]
  end
  DB[(PostgreSQL)]
  IKEA[(api.commerce.ikea.com<br/>IKEA Israel)]
  OP -- HTTPS, cookie-сессия + CSRF --> API
  CU -- HTTPS, rate limit --> API
  API --> SVC --> DB
  SVC --> IK -- HTTPS JSON --> IKEA
  SVC --> DOM
  OP -. использует ту же доменную логику .-> DOM
  API --> STATIC
```

Одно развёртываемое приложение: API и собранный фронтенд отдаются одним процессом, единственная внешняя
зависимость — PostgreSQL. Обоснование — ADR-001 и ADR-003 в [DECISIONS.md](DECISIONS.md).

## Слои

| Слой | Где | Ответственность |
|---|---|---|
| Домен | `src/shared` | Чистые функции без I/O: деньги в агорот, правила цены, переходы статусов, нормализация телефона, разбор ссылок/артикулов, текст сообщения клиенту. Используются и сервером, и браузером — один источник правды. |
| Адаптер IKEA | `src/server/ikea` | `client.ts` — HTTP (таймауты, ретраи с backoff, батчи по 80, классификация ошибок); `schemas.ts` — zod-контракты ответов; `mapper.ts` — превращение данных IKEA в позиции заказа и pick list. |
| Сервисы | `src/server/modules` | `orders/service.ts` — сценарии (создание, импорт, приём с формы, позиции, наличие, статусы, правки); `orders/repo.ts` — SQL; `auth`, `users`, `settings`. |
| HTTP | `src/server/app.ts` | Маршруты, валидация входа, сессии, CSRF/Origin, rate limit, заголовки безопасности, единый формат ошибок, раздача SPA. |
| UI | `src/web` | React + TanStack Query; mobile-first; страница заказа — главный рабочий экран оператора. |

## Интеграция с IKEA

IKEA Israel работает на глобальной платформе ikea.com. Публичного документированного API нет, поэтому
используются те же HTTP-эндпоинты, что вызывает фронтенд самого ikea.com (найдены при разборе его JS-кода):

| Задача | Запрос | Особенности |
|---|---|---|
| Список по share-коду | `POST /il/he/favourites/api/purchase-code/get` `{"inStorePurchaseCode":"SYN0A1"}` | Ответ `{results:[{itemNo,itemQty}]}`. Несуществующий код → **HTTP 400** с `{"status":404}` в теле (обнаружено live-тестом). |
| Данные товаров | `GET /il/he/favourites/api/item-meta-data/stores/{storeId}/items/{n1,n2,…}/` | До 80 номеров за запрос; только цифры. Названия, тип (ART/SPR), упаковки, дочерние артикулы комплектов, цены (ILS с НДС), остаток cash&carry в магазине, расположение (ряд/ячейка, market hall, склад). Неизвестные номера просто отсутствуют в ответе. |
| Магазины | `GET www.ikea.com/il/he/meta-data/informera/stores-detailed.json` | Используется только live-тестом для сверки статического списка 5 магазинов. |

Обработка заказа:

1. Ссылка клиента → `parseListReference` (проверка домена, страны, отличие приватной ссылки от share).
2. `getSharedList(code)` → строки `{itemNo, qty}` (дубли суммируются).
3. `getItemsMeta(store, items)`; для комплектов — второй запрос по недостающим дочерним артикулам.
4. `buildOrderContent`: позиции (цена, упаковки на единицу — по правилу IKEA: у комплекта сумма упаковок
   детей) и **сводный pick list** (один артикул из нескольких комплектов собирается одной строкой с суммарным
   количеством); статус наличия сравнивает остаток с требуемым количеством.
5. Запись в транзакции, пересчёт итогов, событие в истории. Сетевые вызовы — вне транзакций БД.

Риски и защита: эндпоинты неофициальные и могут измениться. Поэтому:
- все обращения изолированы в одном адаптере;
- ответы проверяются zod-схемами, и при изменении формата ошибка явная (`IKEA_CONTRACT_CHANGED`) вместо тихих неверных цифр;
- live-тесты в CI запускаются ежедневно;
- оператор всегда может ввести артикулы вручную;
- при недоступности IKEA заказ клиента сохраняется, импорт повторяется кнопкой.

## Модель данных

```mermaid
erDiagram
  app_user ||--o{ user_session : has
  app_user ||--o{ order_event : "actor of"
  customer_order ||--o{ order_item : contains
  customer_order ||--o{ order_pick_line : "pick list"
  customer_order ||--o{ order_event : history
  app_settings
  customer_order {
    uuid id PK
    int number "1001, 1002… для людей"
    text status "NEW…CANCELLED"
    text client_name
    text phone "phone_normalized для WhatsApp"
    text address
    text customer_list_url "+ customer_list_code"
    text working_list_url "финальный список"
    text store_id
    date delivery_date
    int service_fee "агорот"
    int manual_total "агорот, null = расчёт"
    jsonb pricing_rules "снимок правил"
    int ikea_total "денормализованные итоги"
    int version "оптимистичная блокировка"
  }
```

- Деньги — целые агорот (ADR-004). Итоги денормализованы для списков и всегда пересчитываются из позиций
  функцией `computeTotals` после любой правки.
- `pricing_rules` — снимок настроек на момент создания: изменение тарифов не меняет старые заказы (ADR-006).
- `version` — защита от одновременного редактирования (409 `VERSION_CONFLICT`).
- `order_event` — журнал действий: кто, когда, что; для денежных полей — старое/новое значение. Персональные
  данные в журнал не копируются.
- Ограничения целостности в БД: статусы, контакт (телефон или e-mail обязателен), формат артикулов, длины полей.

## Жизненный цикл заказа

```mermaid
stateDiagram-v2
  [*] --> NEW
  NEW --> REVIEWING
  NEW --> CONFIRMED
  REVIEWING --> NEW
  REVIEWING --> CONFIRMED
  CONFIRMED --> REVIEWING
  CONFIRMED --> PURCHASED
  PURCHASED --> CONFIRMED
  PURCHASED --> DELIVERED
  NEW --> CANCELLED
  REVIEWING --> CANCELLED
  CONFIRMED --> CANCELLED
  PURCHASED --> CANCELLED
  CANCELLED --> NEW: с причиной
  DELIVERED --> PURCHASED: с причиной
```

Очереди как в TIGO Stable: **Work** = CONFIRMED + PURCHASED (сортировка по дате закупки), **New** = NEW,
**Active** = всё, кроме DELIVERED/CANCELLED, **Archive** = DELIVERED + CANCELLED.

## Безопасность

| Угроза | Мера |
|---|---|
| Подбор пароля | scrypt (N=2¹⁵); лимит 10 попыток / 15 мин на IP; одинаковый ответ и время для неизвестного e-mail. |
| Кража сессии | случайный 256-битный токен в HttpOnly + SameSite=Lax (+Secure в продакшне) cookie; в БД только SHA-256; logout и деактивация удаляют сессии. |
| CSRF | SameSite + проверка Origin + CSRF-токен сессии в заголовке `x-csrf-token` для всех изменяющих запросов. |
| XSS | React-экранирование; CSP `script-src 'self'`; без `dangerouslySetInnerHTML`. |
| Кликджекинг | `frame-ancestors 'none'`. |
| Спам с публичной формы | лимит 10 заявок/час на IP, honeypot-поле, ключ идемпотентности, проверка существования списка в IKEA, выключатель приёма. |
| SQL-инъекции | только параметризованные запросы; экранирование LIKE. |
| Утечки ПДн | API отдаёт списки постранично (не всю базу, как Stable); журналы без query string, cookie и токенов; CSV с защитой от формул. |
| Доступ | роли: `operator` (заказы) и `admin` (+ настройки, пользователи); нельзя деактивировать последнего администратора. |

## Обработка ошибок

Единый формат `{"error":{"code","message","details"}}`. Ошибки валидации — 400/422 с полем (`details.field`),
которое UI подсвечивает. Ошибки IKEA классифицируются: `IKEA_LIST_NOT_FOUND` (422), `IKEA_UNAVAILABLE` (503),
`IKEA_REJECTED` / `IKEA_CONTRACT_CHANGED` (502). Неожиданные ошибки — 500 без внутренних деталей, полная
информация только в журнале сервера. Неудачный импорт сохраняется в заказе (`import_status`, `import_error`)
и виден оператору с кнопкой повтора.

## Наблюдаемость

`/api/health` — жив ли процесс; `/api/ready` — доступна ли БД (для health-check платформ и Docker).
Журнал в JSON (pino) с идентификатором запроса. Корректное завершение по SIGTERM.
