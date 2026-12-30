import { Module } from '@nestjs/common';
import { BetsConsumer } from './bets.consumer';
import { CONFIG, loadConfig } from './config';
import { Database } from './database';
import { LeaderboardController } from './leaderboard.controller';
import { ScoringService } from './scoring.service';

@Module({
  controllers: [LeaderboardController],
  providers: [{ provide: CONFIG, useFactory: () => loadConfig() }, Database, ScoringService, BetsConsumer],
  exports: [CONFIG, Database],
})
export class AppModule {}
