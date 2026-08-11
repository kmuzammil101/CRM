import { BadRequestException, HttpStatus, Logger } from '@nestjs/common';
import { AllExceptionsFilter } from './http-exception.filter';

describe('AllExceptionsFilter', () => {
  let filter: AllExceptionsFilter;
  let json: jest.Mock;
  let status: jest.Mock;

  const host = (exception: unknown) => {
    json = jest.fn();
    status = jest.fn().mockReturnValue({ json });
    const response = { status };
    const request = { method: 'GET', originalUrl: '/crm-backend/x' };
    return {
      switchToHttp: () => ({
        getResponse: () => response,
        getRequest: () => request,
      }),
    } as any;
  };

  beforeEach(() => {
    filter = new AllExceptionsFilter();
    jest.restoreAllMocks();
  });

  it('maps an HttpException to the standard error envelope and logs at warn (4xx)', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();

    filter.catch(new BadRequestException('bad input'), host(null));

    expect(status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    expect(json).toHaveBeenCalledWith({
      success: false,
      message: 'bad input',
      statusCode: HttpStatus.BAD_REQUEST,
      data: null,
    });
    expect(warn).toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled(); // 4xx is not an error-level log
  });

  it('treats an unknown throwable as 500 and logs the stack at error level', () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();

    filter.catch(new Error('kaboom'), host(null));

    expect(status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    const body = json.mock.calls[0][0];
    expect(body.statusCode).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(body.success).toBe(false);
    // 5xx must be logged (previously these were swallowed silently).
    expect(error).toHaveBeenCalled();
  });
});
