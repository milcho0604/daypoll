import { INVISIBLE_CHARS } from './invisible-chars';
import { NO_CONTROL } from './no-control';
import { normalizePlaceUrl } from './place-url';

const INVISIBLES: [string, string][] = [
  ['U+00AD', '­'],
  ['U+200B', '​'],
  ['U+200C', '‌'],
  ['U+200E', '‎'],
  ['U+200F', '‏'],
  ['U+2060', '⁠'],
  ['U+2061', '⁡'],
  ['U+2062', '⁢'],
  ['U+2063', '⁣'],
  ['U+2064', '⁤'],
  ['U+FEFF', '﻿'],
  ['U+3164', 'ㅤ'],
  ['U+115F', 'ᅟ'],
  ['U+1160', 'ᅠ'],
  ['U+FFA0', 'ﾠ'],
];

describe('보이지 않는 글자 (공용 목록)', () => {
  it.each(INVISIBLES)('%s 는 목록에 있다', (_n, ch) => {
    expect(INVISIBLE_CHARS.test(ch)).toBe(true);
  });

  it.each(INVISIBLES)('%s 가 섞인 닉네임은 거부', (_n, ch) => {
    expect(NO_CONTROL.test(`지수${ch}`)).toBe(false);
    expect(NO_CONTROL.test(ch)).toBe(false);
    expect(NO_CONTROL.test(`a${ch}b`)).toBe(false);
  });

  it.each(INVISIBLES)('%s 가 섞인 장소 링크는 거부', (_n, ch) => {
    expect(() => normalizePlaceUrl(`https://naver.me/a${ch}b`)).toThrow();
  });

  it('기존 닉네임 금지 대상(제어문자·방향 제어)은 그대로 거부', () => {
    for (const ch of ['\u0000', '\n', '\r', '\u007F', '\u0085', '‮', '⁦']) {
      expect(NO_CONTROL.test(`a${ch}b`)).toBe(false);
    }
  });

  it('보통 한글·영문·숫자·공백·이모지는 통과', () => {
    for (const s of [
      '지수',
      '김민수 (2)',
      'Alice',
      'ㅋㅋ',
      '민수🙂',
      '❤️',
      '👍🏽',
      '🇰🇷',
      '1️⃣',
      '한글 ㄱ ㅏ',
      'ｱｲｳ',
    ]) {
      expect(NO_CONTROL.test(s)).toBe(true);
    }
  });

  it('ZWJ 는 이모지 사이에서만 허용 (👨‍👩‍👧, 🏳️‍🌈, 👩🏽‍💻)', () => {
    for (const s of ['👨‍👩‍👧', '🏳️‍🌈', '👩🏽‍💻', '지수👩‍❤️‍👨']) {
      expect(NO_CONTROL.test(s)).toBe(true);
    }
  });

  it('홀로 박힌 ZWJ 는 거부 (맨 앞·뒤, 한글·숫자 사이, 연속)', () => {
    for (const s of [
      '‍',
      '‍지수',
      '지수‍',
      '지‍수',
      '1‍2',
      '👨‍',
      '‍👨',
      '👨‍‍👩',
      '👨 ‍👩',
    ]) {
      expect(NO_CONTROL.test(s)).toBe(false);
    }
  });

  it('장소 링크는 이모지 결합이 필요 없어 ZWJ 도 거부', () => {
    expect(() => normalizePlaceUrl('https://naver.me/a‍b')).toThrow();
  });
});
