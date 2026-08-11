import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exception');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    const message =
      exception instanceof HttpException
        ? exception.getResponse()
        : { message: (exception as Error).message };

    const errorResponse = {
      success: false,
      message:
        (message as any).message ||
        (message as string) ||
        'Internal server error',
      statusCode: status,
      data: null,
    };

    // Log server-side faults with their stack + request context so they aren't
    // silently swallowed. Client errors (4xx) are logged at a quieter level to
    // avoid noise from routine validation/auth failures.
    const where = request ? `${request.method} ${request.originalUrl}` : '';
    if (status >= HttpStatus.INTERNAL_SERVER_ERROR) {
      this.logger.error(
        `${status} ${where} — ${errorResponse.message}`,
        (exception as Error)?.stack,
      );
    } else {
      this.logger.warn(`${status} ${where} — ${errorResponse.message}`);
    }

    response.status(status).json(errorResponse);
  }
}
