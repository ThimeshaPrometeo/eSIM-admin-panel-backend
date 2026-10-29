import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module';
import { AssistantsController } from './assistants.controller';
import { AssistantsRepository } from './assistants.repository';
import { AssistantsService } from './assistants.service';

@Module({ imports: [UsersModule], controllers: [AssistantsController], providers: [AssistantsService, AssistantsRepository] })
export class AssistantsModule {}
