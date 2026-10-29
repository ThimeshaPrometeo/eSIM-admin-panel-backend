// Login directory (architecture §14.4): usernames, emails and passkey handles, unique across every database
// (D14). Writes are reserve -> tenant transaction -> confirm; directoryReconcile repairs anything left behind.
import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/platform/client';
import type { LoginIdentifierType, PrincipalType } from '../generated/platform/enums';
import { ConflictError } from '../common/utils/errors';
import { PlatformAccess } from './platform-access';

export interface DirectoryHit {
  type: LoginIdentifierType;
  principalType: PrincipalType;
  tenantId: number | null;
  userId: number;
}

export interface IdentifierInput {
  type: 'username' | 'email';
  value: string;
}

export function normaliseIdentifier(value: string): string {
  return value.trim().toLowerCase();
}

export function identifierType(value: string): 'username' | 'email' {
  return value.includes('@') ? 'email' : 'username';
}

@Injectable()
export class LoginDirectoryService {
  constructor(private readonly access: PlatformAccess) {}

  private get db() {
    return this.access.crossTenant('login directory');
  }

  async lookup(identifier: string): Promise<DirectoryHit | null> {
    const value = normaliseIdentifier(identifier);
    const row = await this.db.loginIdentifier.findFirst({
      where: { type: identifierType(value), value, status: 'active' },
    });
    if (!row || row.userId === null) return null;
    return { type: row.type, principalType: row.principalType, tenantId: row.tenantId, userId: row.userId };
  }

  /** Claims every value or none. 409 USERNAME_TAKEN / EMAIL_TAKEN if any is used anywhere on the platform. */
  async reserve(principal: { type: PrincipalType; tenantId: number | null }, items: IdentifierInput[]): Promise<number[]> {
    try {
      return await this.db.$transaction(async (tx) => {
        const ids: number[] = [];
        for (const item of items) {
          const row = await tx.loginIdentifier.create({
            data: {
              type: item.type, value: normaliseIdentifier(item.value), principalType: principal.type,
              tenantId: principal.tenantId, status: 'reserved',
            },
          });
          ids.push(row.id);
        }
        return ids;
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const taken = await this.firstTaken(items);
        throw taken === 'email'
          ? new ConflictError('EMAIL_TAKEN', 'This email is already in use')
          : new ConflictError('USERNAME_TAKEN', 'This username is already in use');
      }
      throw err;
    }
  }

  async confirm(ids: number[], userId: number): Promise<void> {
    if (ids.length === 0) return;
    await this.db.loginIdentifier.updateMany({
      where: { id: { in: ids }, status: 'reserved' }, data: { status: 'active', userId },
    });
  }

  async release(ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    await this.db.loginIdentifier.deleteMany({ where: { id: { in: ids }, status: 'reserved' } });
  }

  /** After a confirmed username/email change: drop the old active value of that user. */
  async removeActive(principal: { type: PrincipalType; tenantId: number | null }, type: 'username' | 'email', value: string, userId: number): Promise<void> {
    await this.db.loginIdentifier.deleteMany({
      where: { type, value: normaliseIdentifier(value), principalType: principal.type, tenantId: principal.tenantId, userId, status: 'active' },
    });
  }

  private async firstTaken(items: IdentifierInput[]): Promise<'username' | 'email'> {
    for (const item of items) {
      const exists = await this.db.loginIdentifier.findFirst({ where: { type: item.type, value: normaliseIdentifier(item.value) } });
      if (exists) return item.type;
    }
    return items[0]?.type ?? 'username';
  }
}
