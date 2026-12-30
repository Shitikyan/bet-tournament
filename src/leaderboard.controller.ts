import { BadRequestException, Controller, Get, Headers } from '@nestjs/common';
import { Database } from './database';

interface Entry {
  position: number;
  playerId: string;
  points: number;
}
interface Leaderboard {
  top: Entry[];
  /** position is null while the player has no points. */
  player: Omit<Entry, 'position'> & { position: number | null };
}

@Controller('leaderboard')
export class LeaderboardController {
  constructor(private readonly db: Database) {}

  @Get()
  async get(@Headers('x-player-id') header?: string): Promise<Leaderboard> {
    // Node reads header bytes as latin1, but they are UTF-8: without this "Анна" would not be found.
    const playerId = header && Buffer.from(header, 'latin1').toString('utf8').trim();
    if (!playerId) throw new BadRequestException('X-Player-Id header is required');

    // One statement = one snapshot: the top and the player's position never contradict each other.
    const [row] = await this.db.query<{ top: Entry[]; me: Entry | null }>(
      `with top as (
         select rank() over (order by points desc) as position, player_id, points
         from player_scores where points > 0
         order by points desc, player_id limit 100
       )
       select
         (select coalesce(json_agg(json_build_object('position', position, 'playerId', player_id, 'points', points)
            order by position, player_id), '[]') from top) as top,
         (select json_build_object('playerId', player_id, 'points', points,
            'position', 1 + (select count(*) from player_scores other where other.points > mine.points))
          from player_scores mine where player_id = $1 and points > 0) as me`,
      [playerId],
    );
    return { top: row!.top, player: row!.me ?? { playerId, points: 0, position: null } };
  }
}
