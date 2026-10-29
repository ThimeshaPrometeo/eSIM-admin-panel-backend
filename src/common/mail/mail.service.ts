// Outgoing mail. Phase 1 has two transports: `log` (development: the message is printed to the console) and
// `memory` (tests read it back). SMTP comes with notifications in Phase 5.
import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_ENV } from '../../config/config.module';
import type { AppEnv } from '../../config/env';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

@Injectable()
export class MailService {
  private readonly logger = new Logger('Mail');
  readonly sent: MailMessage[] = [];

  constructor(@Inject(APP_ENV) private readonly env: AppEnv) {}

  async send(message: MailMessage): Promise<void> {
    if (this.env.mail.transport === 'memory') {
      this.sent.push(message);
      return;
    }
    this.logger.log(`[development mail] to ${message.to}: ${message.subject}\n${message.text}`);
  }
}
