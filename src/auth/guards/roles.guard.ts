import { Injectable, CanActivate, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '../../users/schemas/user.schema';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    // Handler-level @Roles overrides class-level @Roles
    const roles = this.reflector.getAllAndOverride<UserRole[]>('roles', [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!roles) return true;
    const request = context.switchToHttp().getRequest();
    const user = request.user;

    // Management is a read-only, "view everything" role. It may access ANY
    // read (GET) endpoint regardless of the route's @Roles list — so it can see
    // all data (revenue, budgets, ROI, PPC, invoices, refunds, etc.) — but it is
    // never allowed on a write (POST/PATCH/PUT/DELETE). Because every mutation is
    // a non-GET method, this can never grant edit/delete power.
    if (user?.role === UserRole.MANAGEMENT && request.method === 'GET') {
      return true;
    }

    return roles.includes(user.role);
  }
}
