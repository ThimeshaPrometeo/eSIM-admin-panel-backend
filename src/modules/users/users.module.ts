import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { TenantAccountsService } from './tenant-accounts.service';
import { UsersController } from './users.controller';
import { UsersRepository } from './users.repository';
import { UsersService } from './users.service';

@Module({
  imports: [AuthModule],
  controllers: [UsersController],
  providers: [UsersService, UsersRepository, TenantAccountsService],
  exports: [UsersService, TenantAccountsService],
})
export class UsersModule {}
