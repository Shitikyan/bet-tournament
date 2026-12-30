import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { CONFIG, type Config } from './config';
import { DemoModule } from './demo/demo.module';

async function main() {
  const app = await NestFactory.create(process.env.DEMO === 'true' ? DemoModule : AppModule);
  app.enableShutdownHooks();
  await app.listen(app.get<Config>(CONFIG).port);
}
void main();
