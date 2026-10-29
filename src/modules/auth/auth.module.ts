import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { APP_ENV } from '../../config/config.module';
import type { AppEnv } from '../../config/env';
import { JwtStrategy } from '../../common/guards/jwt.strategy';
import { AccountStores } from './account-stores.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { MfaService } from './mfa.service';
import { PrincipalLoader } from './principal.loader';
import { SessionService } from './session.service';

@Module({
  imports: [
    PassportModule,
    JwtModule.registerAsync({
      inject: [APP_ENV],
      useFactory: (env: AppEnv) => ({ secret: env.auth.jwtSecret, signOptions: { algorithm: 'HS256' } }),
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, MfaService, SessionService, PrincipalLoader, AccountStores, JwtStrategy],
  exports: [AuthService, AccountStores, SessionService],
})
export class AuthModule {}
