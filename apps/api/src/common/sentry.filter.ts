import { ArgumentsHost, Catch, HttpException } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { Sentry } from '../sentry';

// 요청 처리 중 터진 예외를 Sentry 로 보고하는 전역 필터.
// Nest 는 컨트롤러·서비스에서 던져진 예외를 직접 응답으로 바꿔 버려서 process 의
// uncaughtException 까지 올라오지 않는다 — 그래서 in-request 500 이 Sentry 에 안 갔다.
//  - 5xx(HttpException 의 5xx 포함) 와 예상 못 한 Error 만 보고. 4xx 는 정상 흐름이라 제외.
//  - 응답은 Nest 기본 필터(BaseExceptionFilter)에 그대로 맡겨 모양을 바꾸지 않는다.
//  - SENTRY_DSN 이 없으면 아무것도 안 한다 (DSN 은 요청마다 확인 — 테스트에서 켜고 끌 수 있게).
// 보고되는 URL 의 방 id 는 sentry.ts 의 beforeSend 가 지운다.
@Catch()
export class SentryExceptionFilter extends BaseExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    if (process.env.SENTRY_DSN && isServerError(exception)) {
      Sentry.captureException(exception);
    }
    super.catch(exception, host);
  }
}

export function isServerError(exception: unknown): boolean {
  if (exception instanceof HttpException) return exception.getStatus() >= 500;
  return true; // HttpException 이 아니면 Nest 가 500 으로 응답하는 예상 밖 오류
}
