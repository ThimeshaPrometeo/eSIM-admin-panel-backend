import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module';
import { UsersModule } from '../users/users.module';
import { ResellerProfileController, ResellersController } from './resellers.controller';
import { ResellersRepository } from './resellers.repository';
import { ResellersService } from './resellers.service';

@Module({
  imports: [UsersModule, SettingsModule],
  controllers: [ResellersController, ResellerProfileController],
  providers: [ResellersService, ResellersRepository],
})
export class ResellersModule {}
