import { Inject, Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { Pool, type QueryResultRow } from 'pg';
import { CONFIG, type Config } from './config';
import { SCHEMA } from './schema';

@Injectable()
export class Database implements OnModuleInit, OnApplicationShutdown {
  private readonly pool: Pool;

  constructor(@Inject(CONFIG) config: Config) {
    this.pool = new Pool({ connectionString: config.databaseUrl });
    // Without a listener, a dropped idle connection would stop the process.
    this.pool.on('error', (e) => new Logger(Database.name).error(e.message));
  }

  async query<T extends QueryResultRow>(sql: string, params?: unknown[]): Promise<T[]> {
    return (await this.pool.query<T>(sql, params)).rows;
  }

  async onModuleInit() {
    await this.query(SCHEMA);
  }

  async onApplicationShutdown() {
    await this.pool.end();
  }
}
