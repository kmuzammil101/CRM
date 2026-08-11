import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

@Injectable()
export class PasswordUpdateGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const user = request.user;

    // If user is not logged in (should be handled by JwtAuthGuard), let it pass to next guard
    if (!user) return true;

    // Check if the route is the password update route
    const isUpdateRoute = request.url.includes('/users/update-password');

    if (user.isPasswordUpdateRequired && !isUpdateRoute) {
      throw new ForbiddenException(
        'Please update your password before accessing other features.',
      );
    }

    return true;
  }
}
