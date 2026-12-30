import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { CONFIG, type Config } from './config';
import { Database } from './database';
import { type BetSettled, InvalidEventError } from './events';

/**
 * settle and rollback are one SQL statement each: the bet, the score and the ledger change together or not at all.
 * Both are safe to repeat and give the same result in any order.
 */
@Injectable()
export class ScoringService implements OnModuleInit {
  constructor(
    private readonly db: Database,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** PostgreSQL checks the period itself, so a date it cannot read stops the service here, not on the first bet. */
  async onModuleInit() {
    const [row] = await this.db.query<{ ok: boolean }>('select $1::timestamptz < $2::timestamptz as ok', [this.config.start, this.config.end]);
    if (!row!.ok) throw new Error('TOURNAMENT_START must be before TOURNAMENT_END');
  }

  /** Returns false when this bet is already known (a duplicate, or it was rolled back first). */
  async settle(bet: BetSettled): Promise<boolean> {
    const rate = Object.hasOwn(this.config.rates, bet.currency) ? this.config.rates[bet.currency] : undefined;
    if (rate === undefined) throw new InvalidEventError(`no rate for currency ${bet.currency}`);

    // The scoring rule: a won bet (it paid more than its stake) inside the tournament gives floor(stake in USD).
    const rows = await this.db.query(
      `with bet as (
         insert into bets (bet_id, status, player_id, currency, stake, win_amount, rate, settled_at, points)
         values ($1, 'settled', $2, $3, $4::numeric, $5::numeric, $6::numeric, $7::timestamptz,
           case when $5::numeric > $4::numeric and $7::timestamptz >= $8::timestamptz and $7::timestamptz < $9::timestamptz
             then floor($4::numeric * $6::numeric) else 0 end)
         on conflict (bet_id) do nothing
         returning player_id, points
       ), score as (
         insert into player_scores (player_id, points)
         select player_id, points from bet where points > 0
         on conflict (player_id) do update set points = player_scores.points + excluded.points
       ), history as (
         insert into bet_history (type, result, bet_id, player_id, points, payload)
         select 'bet.settled', case when count(*) = 0 then 'ignored' else 'applied' end, $1, $2, coalesce(sum(points), 0), $10 from bet
       )
       select 1 from bet`,
      [bet.betId, bet.playerId, bet.currency, bet.stake, bet.winAmount, rate, bet.settledAt, this.config.start, this.config.end, JSON.stringify(bet)],
    );
    return rows.length > 0;
  }

  /** Returns false when the bet is already rolled back. An unknown bet is remembered, so it never scores later. */
  async rollback(betId: string): Promise<boolean> {
    // The score is changed by an upsert with a minus, not by UPDATE: when the bet is being saved by another copy at
    // this moment, UPDATE would not see the player's new row and the points would stay.
    const rows = await this.db.query(
      `with bet as (
         insert into bets (bet_id, status) values ($1, 'rolled_back')
         on conflict (bet_id) do update set status = 'rolled_back' where bets.status = 'settled'
         returning player_id, points
       ), score as (
         insert into player_scores (player_id, points)
         select player_id, -points from bet where points > 0
         on conflict (player_id) do update set points = player_scores.points + excluded.points
       ), history as (
         insert into bet_history (type, result, bet_id, player_id, points, payload)
         select 'bet.rollback', case when count(*) = 0 then 'ignored' else 'applied' end, $1, max(player_id), -coalesce(sum(points), 0), $2 from bet
       )
       select 1 from bet`,
      [betId, JSON.stringify({ betId })],
    );
    return rows.length > 0;
  }

  /** Keeps a rejected event in the ledger. PostgreSQL cannot store a null character in text. */
  async reject(type: string, payload: string, reason: string) {
    const [safeType, safePayload, safeReason] = [type, payload.slice(0, 2000), reason].map((x) => x.replaceAll('\0', '�'));
    await this.db.query(`insert into bet_history (type, result, payload, reason) values ($1, 'rejected', $2, $3)`, [safeType, safePayload, safeReason]);
  }
}
