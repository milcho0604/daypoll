import { describe, expect, it } from 'vitest';
import { koServerMsg, koServerMsgs } from './server-messages';

describe('server-messages', () => {
  it('인원 상한·입력 검증 문구를 한국어로', () => {
    expect(koServerMsg('room is full')).toBe('이 방은 꽉 찼어요 (최대 100명)');
    expect(koServerMsg('nickname has invalid characters')).toContain('닉네임');
    expect(koServerMsg('title has invalid characters')).toContain('제목');
    expect(koServerMsg('createdBy has invalid characters')).toContain('이름');
  });
  it('모르는 문구는 그대로', () => {
    expect(koServerMsg('something else')).toBe('something else');
  });
  it('배열 message 는 항목마다 옮긴다', () => {
    expect(
      koServerMsgs(['nickname has invalid characters', 'nickname must be longer']),
    ).toContain('nickname must be longer');
    expect(koServerMsgs(['room is full'])).toBe('이 방은 꽉 찼어요 (최대 100명)');
  });
});
