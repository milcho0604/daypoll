import {
  ArgumentsHost,
  BadRequestException,
  HttpException,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';

jest.mock('../sentry', () => ({
  Sentry: { captureException: jest.fn() },
}));
import { Sentry } from '../sentry';
import { isServerError, SentryExceptionFilter } from './sentry.filter';

const capture = Sentry.captureException as jest.Mock;

function makeFilter() {
  const reply = jest.fn();
  const adapter = { reply, isHeadersSent: () => false } as never;
  const host = {
    getArgByIndex: (i: number) => (i === 1 ? { res: true } : {}),
    getType: () => 'http',
  } as unknown as ArgumentsHost;
  return { filter: new SentryExceptionFilter(adapter), host, reply };
}

describe('SentryExceptionFilter', () => {
  const OLD = process.env.SENTRY_DSN;
  beforeEach(() => {
    capture.mockClear();
    process.env.SENTRY_DSN = 'https://dsn.example/1';
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    if (OLD === undefined) delete process.env.SENTRY_DSN;
    else process.env.SENTRY_DSN = OLD;
  });

  it('4xx HttpException 은 보고하지 않고 응답은 그대로', () => {
    const { filter, host, reply } = makeFilter();
    filter.catch(new NotFoundException('room not found'), host);
    filter.catch(new BadRequestException('x'), host);
    expect(capture).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledTimes(2);
    expect(reply.mock.calls[0][1]).toEqual({
      statusCode: 404,
      message: 'room not found',
      error: 'Not Found',
    });
    expect(reply.mock.calls[0][2]).toBe(404);
  });

  it('5xx HttpException 과 예상 밖 Error 는 보고하고 기본 500 모양으로 응답', () => {
    const { filter, host, reply } = makeFilter();
    filter.catch(new InternalServerErrorException(), host);
    const boom = new Error('pg: boom');
    filter.catch(boom, host);
    expect(capture).toHaveBeenCalledTimes(2);
    expect(capture).toHaveBeenLastCalledWith(boom);
    expect(reply.mock.calls[1][1]).toEqual({
      statusCode: 500,
      message: 'Internal server error',
    });
    expect(reply.mock.calls[1][2]).toBe(500);
  });

  it('SENTRY_DSN 이 없으면 보고 안 함(no-op) — 응답은 그대로', () => {
    delete process.env.SENTRY_DSN;
    const { filter, host, reply } = makeFilter();
    filter.catch(new Error('boom'), host);
    expect(capture).not.toHaveBeenCalled();
    expect(reply.mock.calls[0][2]).toBe(500);
  });

  it('isServerError', () => {
    expect(isServerError(new HttpException('x', 503))).toBe(true);
    expect(isServerError(new HttpException('x', 429))).toBe(false);
    expect(isServerError(new Error('x'))).toBe(true);
    expect(isServerError('string thrown')).toBe(true);
  });
});
