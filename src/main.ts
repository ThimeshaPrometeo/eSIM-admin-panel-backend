import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { APP_ENV } from './config/config.module';
import { loadDotEnv, type AppEnv } from './config/env';

async function main(): Promise<void> {
  loadDotEnv();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
  configureApp(app);
  const env = app.get<AppEnv>(APP_ENV);
  await app.listen(env.port);
  new Logger('Main').log(`API listening on port ${env.port}`);
}

main().catch((err: unknown) => {
  // Config errors list every problem; nothing secret is printed.
  console.error((err as Error).message);
  process.exit(1);
});
