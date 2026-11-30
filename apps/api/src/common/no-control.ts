import {
  BIDI_CONTROL_CLASS,
  DEFAULT_IGNORABLE_CLASS,
  INVISIBLE_CHAR_CLASS,
  TAG_CHAR_CLASS,
  TAG_SEQUENCE_BODY,
} from './invisible-chars';

// 보이지 않는 제어문자·방향 제어 문자·폭 없는 문자 금지 (이름으로 화면을 흐트러뜨리거나
// U+202E 같은 글자로 다른 사람인 척 위장하는 것, 한글 채움 문자로 "빈 이름" 을 만드는 것 방지).
// 제어문자를 막는 게 목적이라 정규식에 제어문자 범위가 들어가는 건 의도다(문자열로 조립해 린트 규칙엔 안 걸린다).
//
// 원칙: 유니코드 Default_Ignorable_Code_Point(화면에 안 그려지는 글자 전체)와 명시 목록
// (invisible-chars.ts)을 막고, 아래 세 가지 정상 쓰임만 예외로 허용한다.
//  1) ZWJ(U+200D) — 이모지 결합(가족 이모지 등)에 쓰이므로 **앞뒤가 모두 이모지일 때만**.
//     앞: 이모지(Extended_Pictographic) 또는 그 뒤에 붙는 변형 선택자(U+FE0F)·피부색(U+1F3FB~F), 뒤: 이모지.
//     맨 앞·뒤나 한글 사이에 홀로 박힌 ZWJ 는 눈에 안 보이는 위장이라 거부.
//  2) 변형 선택자 U+FE0E/U+FE0F — **\p{Emoji} 글자 바로 뒤에서만**(하트·키캡 등 이모지 표시용).
//     "지수" 뒤에 홀로 붙은 FE0F 는 거부.
//  3) 태그 문자 — 🏴 바로 뒤의 올바른 하위 지역 깃발 꼴(🏴 + gbeng 태그 + 취소 태그 등)일 때만.
// 결합 문자(\p{M})는 é(e + U+0301)·옛 한글 조합처럼 정상 글자 뒤에서는 허용하되,
// 문자열 맨 앞에 홀로 오거나 결합 문자·공백만으로 이루어진 "겉보기 빈 이름" 은 거부한다.
const CONTROL_CLASS = '\\u0000-\\u001F\\u007F-\\u009F';
const ZWJ_BETWEEN_EMOJI =
  '(?<=[\\p{Extended_Pictographic}\\uFE0F\\u{1F3FB}-\\u{1F3FF}])\\u200D(?=\\p{Extended_Pictographic})';
const VARIATION_AFTER_EMOJI = '(?<=\\p{Emoji})[\\uFE0E\\uFE0F]';
const TAG_FLAG_TAIL = `(?<=\\u{1F3F4})${TAG_SEQUENCE_BODY}`;

// 허용 글자 하나: 금지 목록·Default_Ignorable·태그에 속하지 않는 글자.
const PLAIN_CHAR = `[^${CONTROL_CLASS}${BIDI_CONTROL_CLASS}${INVISIBLE_CHAR_CLASS}${TAG_CHAR_CLASS}${DEFAULT_IGNORABLE_CLASS}]`;

export const NO_CONTROL = new RegExp(
  '^' +
    '(?![\\p{M}\\s]+$)' + // 결합 문자·공백만으로 된 문자열 거부
    '(?!\\p{M})' + // 결합 문자로 시작 거부
    `(?:${PLAIN_CHAR}|${ZWJ_BETWEEN_EMOJI}|${VARIATION_AFTER_EMOJI}|${TAG_FLAG_TAIL})*` +
    '$',
  'u',
);
