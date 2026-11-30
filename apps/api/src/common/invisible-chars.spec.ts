import { NO_CONTROL } from './no-control';
import { normalizePlaceUrl } from './place-url';

// 코드 포인트로 적는다 — 소스에 보이지 않는 글자가 그대로 박히지 않게.
const INVISIBLES: [string, string][] = [
  ['U+00AD', String.fromCodePoint(0x00ad)],
  ['U+200B', String.fromCodePoint(0x200b)],
  ['U+200C', String.fromCodePoint(0x200c)],
  ['U+200E', String.fromCodePoint(0x200e)],
  ['U+200F', String.fromCodePoint(0x200f)],
  ['U+2060', String.fromCodePoint(0x2060)],
  ['U+2061', String.fromCodePoint(0x2061)],
  ['U+2062', String.fromCodePoint(0x2062)],
  ['U+2063', String.fromCodePoint(0x2063)],
  ['U+2064', String.fromCodePoint(0x2064)],
  ['U+2065', String.fromCodePoint(0x2065)],
  ['U+FEFF', String.fromCodePoint(0xfeff)],
  ['U+3164', String.fromCodePoint(0x3164)],
  ['U+115F', String.fromCodePoint(0x115f)],
  ['U+1160', String.fromCodePoint(0x1160)],
  ['U+FFA0', String.fromCodePoint(0xffa0)],
  ['U+2800', String.fromCodePoint(0x2800)],
  ['U+2028', String.fromCodePoint(0x2028)],
  ['U+2029', String.fromCodePoint(0x2029)],
  ['U+034F', String.fromCodePoint(0x034f)],
  ['U+180E', String.fromCodePoint(0x180e)],
];

const ENGLAND =
  '\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}';
const SCOTLAND =
  '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}';

describe('보이지 않는 글자 (공용 목록)', () => {
  it('점자 빈칸(\u2800)만 있는 이름은 거부', () => {
    expect(NO_CONTROL.test('\u2800')).toBe(false);
    expect(NO_CONTROL.test('\u2800\u2800')).toBe(false);
  });

  it('태그 문자는 🏴 뒤의 올바른 깃발 꼴만 허용 (잉글랜드·스코틀랜드)', () => {
    expect(NO_CONTROL.test(ENGLAND)).toBe(true);
    expect(NO_CONTROL.test(`민수${SCOTLAND}`)).toBe(true);
  });

  it('깃발이 아닌 곳의 태그 문자·잘린 깃발은 거부', () => {
    const tag = (c: string) =>
      String.fromCodePoint(c.codePointAt(0)! + 0xe0000);
    const hidden = [...'secret'].map(tag).join('');
    expect(NO_CONTROL.test(`지수${hidden}`)).toBe(false); // 글자 뒤 숨은 글
    expect(NO_CONTROL.test(`\u{1F3F4}${hidden}`)).toBe(false); // 취소 태그 없음
    expect(NO_CONTROL.test(`\u{1F600}${ENGLAND.slice(2)}`)).toBe(false); // 🏴 아님
    expect(NO_CONTROL.test(ENGLAND.slice(0, -2))).toBe(false); // 취소 태그 빠짐
    expect(NO_CONTROL.test(`\u{1F3F4}${tag('g')}${tag('\u007F')}`)).toBe(false); // 1글자
    expect(NO_CONTROL.test('\u{E007F}')).toBe(false);
  });

  it('장소 링크는 태그 문자를 어디서든 거부 (깃발 꼴이어도)', () => {
    expect(() => normalizePlaceUrl(`https://naver.me/${ENGLAND}`)).toThrow();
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
    for (const ch of [
      '\u0000',
      '\n',
      '\r',
      '\u007F',
      '\u0085',
      '\u202E',
      '\u2066',
    ]) {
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

  it('ZWJ 는 이모지 사이에서만 허용 (👨\u200D👩\u200D👧, 🏳️\u200D🌈, 👩🏽\u200D💻)', () => {
    for (const s of [
      '👨\u200D👩\u200D👧',
      '🏳️\u200D🌈',
      '👩🏽\u200D💻',
      '지수👩\u200D❤️\u200D👨',
    ]) {
      expect(NO_CONTROL.test(s)).toBe(true);
    }
  });

  it('홀로 박힌 ZWJ 는 거부 (맨 앞·뒤, 한글·숫자 사이, 연속)', () => {
    for (const s of [
      '\u200D',
      '\u200D지수',
      '지수\u200D',
      '지\u200D수',
      '1\u200D2',
      '👨\u200D',
      '\u200D👨',
      '👨\u200D\u200D👩',
      '👨 \u200D👩',
    ]) {
      expect(NO_CONTROL.test(s)).toBe(false);
    }
  });

  it('장소 링크는 이모지 결합이 필요 없어 ZWJ 도 거부', () => {
    expect(() => normalizePlaceUrl('https://naver.me/a\u200Db')).toThrow();
  });

  describe('Default_Ignorable 원칙 규칙과 결합 문자', () => {
    const cp = (...c: number[]) => String.fromCodePoint(...c);

    it('이모지 뒤가 아닌 홀로 붙은 변형 선택자는 거부', () => {
      expect(NO_CONTROL.test('지수' + cp(0xfe0f))).toBe(false);
      expect(NO_CONTROL.test(cp(0xfe0f))).toBe(false);
      expect(NO_CONTROL.test('a' + cp(0xfe0e))).toBe(false);
      expect(NO_CONTROL.test('😀' + cp(0xfe0f) + cp(0xfe0f))).toBe(false);
    });

    it('이모지 뒤 변형 선택자·키캡은 허용 (❤️, 1️⃣)', () => {
      expect(NO_CONTROL.test('\u2764' + cp(0xfe0f))).toBe(true);
      expect(NO_CONTROL.test('1' + cp(0xfe0f, 0x20e3))).toBe(true);
    });

    it.each([
      ['변형 선택자 보충 E0100', cp(0xe0100)],
      ['변형 선택자 보충 E01EF', cp(0xe01ef)],
      ['아랍 문자 표시 061C', cp(0x061c)],
      ['크메르 17B4', cp(0x17b4)],
      ['크메르 17B5', cp(0x17b5)],
      ['몽골어 180B', cp(0x180b)],
      ['몽골어 180D', cp(0x180d)],
      ['몽골어 180F', cp(0x180f)],
      ['악보 1D173', cp(0x1d173)],
      ['악보 1D17A', cp(0x1d17a)],
      ['개체 대체 FFFC', cp(0xfffc)],
    ])('%s 는 거부', (_n, ch) => {
      expect(NO_CONTROL.test('a' + ch + 'b')).toBe(false);
      expect(NO_CONTROL.test(ch)).toBe(false);
      expect(() => normalizePlaceUrl('https://naver.me/a' + ch)).toThrow();
    });

    it('결합 문자: 정상 글자 뒤는 허용 (é, NFD 한글)', () => {
      expect(NO_CONTROL.test('e' + cp(0x0301))).toBe(true);
      expect(NO_CONTROL.test('한글'.normalize('NFD'))).toBe(true);
      expect(NO_CONTROL.test('민수'.normalize('NFD'))).toBe(true);
    });

    it('결합 문자로 시작하거나 결합 문자·공백만이면 거부', () => {
      expect(NO_CONTROL.test(cp(0x0301))).toBe(false);
      expect(NO_CONTROL.test(cp(0x0301) + 'a')).toBe(false);
      expect(NO_CONTROL.test(cp(0x0301, 0x0302))).toBe(false);
      expect(NO_CONTROL.test(' ' + cp(0x0301))).toBe(false);
      expect(NO_CONTROL.test('   ')).toBe(false);
    });
  });
});
