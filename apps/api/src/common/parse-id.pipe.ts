import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';

// 경로의 숫자 id(bigint 컬럼) 검증 — 양의 안전한 정수만.
// ParseIntPipe 는 "99999999999999999999" 같은 값도 통과시켜 pg 가 bigint 범위 오류(500)를 낸다.
@Injectable()
export class ParseIdPipe implements PipeTransform<string, number> {
  transform(value: string): number {
    if (!/^\d{1,16}$/.test(value)) {
      throw new BadRequestException('id must be a positive integer');
    }
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 1) {
      throw new BadRequestException('id must be a positive integer');
    }
    return n;
  }
}
