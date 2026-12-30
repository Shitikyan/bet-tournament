import { Module } from '@nestjs/common';
import { AppModule } from '../app.module';
import { DemoController } from './demo.controller';

/** The service plus a web page that sends events and shows the result. Only with DEMO=true: anyone can use it. */
@Module({ imports: [AppModule], controllers: [DemoController] })
export class DemoModule {}
