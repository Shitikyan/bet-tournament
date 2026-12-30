/** Runs at every start and changes nothing when the tables exist. The lock lets several copies start together. */
export const SCHEMA = `
  select pg_advisory_xact_lock(7201);

  -- One row per bet: protects from duplicates and keeps the history.
  create table if not exists bets (
    bet_id      text primary key,
    status      text not null check (status in ('settled', 'rolled_back')),
    -- Empty when the rollback came before the bet itself.
    player_id   text,
    currency    text,
    stake       numeric,
    win_amount  numeric,
    rate        numeric,
    settled_at  timestamptz,
    points      bigint not null default 0,
    received_at timestamptz not null default now()
  );

  -- The running total, so the leaderboard never sums all bets.
  create table if not exists player_scores (
    player_id text primary key,
    points    bigint not null
  );
  create index if not exists player_scores_rank on player_scores (points desc, player_id);
`;
