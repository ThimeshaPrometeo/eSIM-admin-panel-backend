import { Global, Module } from '@nestjs/common';
import { parseEnv, type AppEnv } from './env';

export const APP_ENV = Symbol('APP_ENV');

@Global()
@Module({
  providers: [{ provide: APP_ENV, useFactory: (): AppEnv => parseEnv(process.env, 'api') }],
  exports: [APP_ENV],
})
export class AppConfigModule {}
