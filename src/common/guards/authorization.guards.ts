// PrincipalKindGuard (§14.3), RolesGuard (RBA) and PermissionsGuard (ABA, feature level), in that order.
import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { EffectivePermissionsService } from '../permissions/effective-permissions.service';
import { ANY_PRINCIPAL, IS_PUBLIC, PERMISSION, PLATFORM_API, ROLES, type AnyRole, type PermissionRequirement } from '../decorators';
import type { AuthUser } from '../scope/scope.types';
import { ForbiddenError } from '../utils/errors';

function userOf(ctx: ExecutionContext): AuthUser | undefined {
  return ctx.switchToHttp().getRequest<{ user?: AuthUser }>().user;
}

function isPublic(reflector: Reflector, ctx: ExecutionContext): boolean {
  return reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()]) === true;
}

@Injectable()
export class PrincipalKindGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    if (isPublic(this.reflector, ctx)) return true;
    if (this.reflector.getAllAndOverride<boolean>(ANY_PRINCIPAL, [ctx.getHandler(), ctx.getClass()])) return true;
    const platformApi = this.reflector.getAllAndOverride<boolean>(PLATFORM_API, [ctx.getHandler(), ctx.getClass()]) === true;
    const kind = userOf(ctx)?.kind;
    if (platformApi ? kind === 'platform' : kind === 'tenant') return true;
    throw new ForbiddenError('PRINCIPAL_KIND', 'Not allowed with this account');
  }
}

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    if (isPublic(this.reflector, ctx)) return true;
    const roles = this.reflector.getAllAndOverride<AnyRole[] | undefined>(ROLES, [ctx.getHandler(), ctx.getClass()]);
    if (!roles || roles.length === 0) return true;
    const role = userOf(ctx)?.role;
    if (role && roles.includes(role)) return true;
    throw new ForbiddenError('ROLE_NOT_ALLOWED');
  }
}

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly permissions: EffectivePermissionsService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (isPublic(this.reflector, ctx)) return true;
    const need = this.reflector.getAllAndOverride<PermissionRequirement | undefined>(PERMISSION, [ctx.getHandler(), ctx.getClass()]);
    if (!need) return true;
    const user = userOf(ctx);
    if (user && (await this.permissions.has(user, need.modules, need.level))) return true;
    throw new ForbiddenError('PERMISSION_DENIED');
  }
}
