import {
  BIDI_CONTROL_CLASS,
  INVISIBLE_CHAR_CLASS,
  TAG_CHAR_CLASS,
  TAG_SEQUENCE_BODY,
} from './invisible-chars';

// 보이지 않는 제어문자·방향 제어 문자·폭 없는 문자 금지 (이름으로 화면을 흐트러뜨리거나
// U+202E 같은 글자로 다른 사람인 척 위장하는 것, 한글 채움 문자로 "빈 이름" 을 만드는 것 방지).
// 제어문자를 막는 게 목적이라 정규식에 제어문자 범위가 들어가는 건 의도다(문자열로 조립해 린트 규칙엔 안 걸린다).
//
// ZWJ(U+200D)는 이모지 결합(👨\u200D👩\u200D👧)에 쓰이는 정상 글자라 허용하되, **앞뒤가 모두 이모지일 때만**
// 허용한다. 닉네임 맨 앞·뒤나 한글 사이에 홀로 박힌 ZWJ 는 눈에 안 보이는 위장이라 거부.
//  - 앞: 이모지(Extended_Pictographic) 또는 그 뒤에 붙는 변형 선택자(U+FE0F)·피부색(U+1F3FB~F)
//  - 뒤: 이모지
// 태그 문자는 🏴 바로 뒤의 올바른 하위 지역 깃발 꼴(예: 잉글랜드 깃발 = 🏴 + gbeng 태그 + 취소 태그)일 때만 허용한다.
const CONTROL_CLASS = '\\u0000-\\u001F\\u007F-\\u009F';
const ZWJ_BETWEEN_EMOJI =
  '(?<=[\\p{Extended_Pictographic}\\uFE0F\\u{1F3FB}-\\u{1F3FF}])\\u200D(?=\\p{Extended_Pictographic})';

const TAG_FLAG_TAIL = `(?<=\\u{1F3F4})${TAG_SEQUENCE_BODY}`;

export const NO_CONTROL = new RegExp(
  `^(?:[^${CONTROL_CLASS}${BIDI_CONTROL_CLASS}${INVISIBLE_CHAR_CLASS}${TAG_CHAR_CLASS}\\u200D]|${ZWJ_BETWEEN_EMOJI}|${TAG_FLAG_TAIL})*$`,
  'u',
);
