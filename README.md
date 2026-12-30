# Турнир на ставках

Сервис читает события ставок из RabbitMQ, начисляет игрокам очки и отдаёт таблицу лидеров.
Стек: NestJS 11, PostgreSQL 17, RabbitMQ 4.

Почему сделано именно так: [DECISIONS.md](DECISIONS.md).

## Запуск

Нужны Docker и Node.js 22+.

```bash
docker compose up -d --build --wait   # PostgreSQL, RabbitMQ и сервис на порту 3000
npm ci
npm run produce                       # отправить пример событий
```

Продюсер сам пишет ожидаемый результат и готовую команду `curl` для проверки.
В примере есть дубликат, проигрыш, возврат ставки, две валюты, rollback после ставки, rollback раньше ставки и неизвестная валюта.

Нагрузка (около 10% дубликатов и 5% отмен):

```bash
npm run produce -- --players 500 --bets 20000
```

Остановить и удалить данные: `docker compose down -v`. Интерфейс RabbitMQ: http://localhost:15672 (guest / guest).

## Демо-страница

После запуска откройте http://localhost:3000. Кнопка «Проверить всё» отправляет настоящие события в RabbitMQ (дубликаты, отмены, отмена раньше ставки, ошибочные события) и сверяет очки. Там же можно отправить свою ставку и посмотреть таблицу лидеров.

Страница включается переменной `DEMO=true` (в `docker compose` она включена). Без неё сервис отдаёт только `/leaderboard`. Код страницы лежит отдельно: `src/demo/` и `public/`.

## API

```
GET /leaderboard
X-Player-Id: anna
```

```json
{
  "top": [{ "position": 1, "playerId": "boris", "points": 250 }, { "position": 2, "playerId": "anna", "points": 111 }],
  "player": { "playerId": "anna", "points": 111, "position": 2 }
}
```

- `top`: не больше 100 игроков.
- `player.position` равна `null`, если у игрока нет очков.
- Без заголовка ответ `400`. Нелатинские символы в `X-Player-Id` передаются в UTF-8.

## События

Exchange `bets` (topic). Тип события передаётся в routing key.

| Routing key | Тело |
|---|---|
| `bet.settled` | `{ betId, playerId, currency, stake, winAmount, settledAt }` |
| `bet.rollback` | `{ betId }` |

Суммы можно передавать числом или строкой (`"10.50"`). `settledAt` в формате ISO 8601 с часовым поясом.

## Как это работает

```
bets (exchange) → tournament.bets (queue) → сервис → PostgreSQL → GET /leaderboard
                        │ ошибочные события
                        └→ tournament.bets.dlq
```

- `bets`: одна строка на ставку. Защищает от дубликатов и хранит историю.
- `player_scores`: сумма очков игрока. Меняется тем же SQL-запросом, что и ставка.

Событие, которое нельзя обработать (плохой формат, нет курса валюты), попадает в `tournament.bets.dlq`, причина видна в логе.
После исправления, например нового курса в `config/rates.json`:

```bash
docker compose up -d --build --wait app
npm run dlq:replay
```

Сообщение, которое нельзя отправить обратно (routing key не `bet.*`), остаётся в `tournament.bets.dlq`.

## Настройки

Все переменные описаны в [.env.example](.env.example) и имеют значения по умолчанию. Курсы лежат в `config/rates.json`: сколько USD стоит одна единица валюты. Сейчас там примерные курсы для проверки.

Период турнира запишите в файл `.env` рядом с `docker-compose.yml`:

```
TOURNAMENT_START=2026-06-01T00:00:00Z
TOURNAMENT_END=2026-07-01T00:00:00Z
```

Затем `docker compose up -d`. Файл нужен, чтобы период не пропал при следующем запуске или сборке. Уже сохранённые ставки не пересчитываются, поэтому задайте период до начала турнира.

## Тесты

```bash
docker compose up -d --wait postgres rabbitmq
npm test
```

Тесты работают с настоящими PostgreSQL и RabbitMQ. Каждый запуск создаёт отдельную базу и отдельный vhost, поэтому ваши данные не меняются.
