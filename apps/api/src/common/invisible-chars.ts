// 눈에 안 보이거나 방향을 바꿔 "다른 글자인 척" 위장하는 문자 — 닉네임·제목(no-control.ts)과
// 장소 링크(place-url.ts)가 같은 목록을 쓰도록 한 곳에 둔다.
// 정규식 문자 클래스 "안쪽" 조각(문자열)으로 내보내 각 용도가 자기 규칙을 덧붙여 조립한다.

// 방향 제어(LRE/RLE/PDF/LRO/RLO, LRI/RLI/FSI/PDI) — U+202E 같은 글자로 순서를 뒤집는 위장.
export const BIDI_CONTROL_CLASS = '\\u202A-\\u202E\\u2066-\\u2069';

// 폭 없는/보이지 않는 글자.
//  - U+00AD 소프트 하이픈, U+200B 폭 없는 공백, U+200C ZWNJ, U+200E/F 방향 표시
//  - U+2060~2065 워드 조이너·보이지 않는 연산자 등, U+FEFF BOM
//  - U+3164 한글 채움, U+115F/U+1160 한글 초성·중성 채움, U+FFA0 반각 한글 채움
//    (눈에는 빈칸인데 "글자가 있는" 이름·빈 이름을 만드는 데 쓰인다)
// U+200D(ZWJ)는 일부러 뺐다: 👨‍👩‍👧 같은 이모지 결합에 쓰이는 정상 글자라서다.
// 닉네임·제목은 ZWJ 를 "이모지 사이에 있을 때만" 허용하고(no-control.ts),
// 링크는 어느 위치든 금지한다(place-url.ts).
export const INVISIBLE_CHAR_CLASS =
  '\\u00AD\\u200B\\u200C\\u200E\\u200F\\u2060-\\u2065\\uFEFF\\u3164\\u115F\\u1160\\uFFA0';

// 위 목록 중 한 글자라도 들어 있는지 (ZWJ 제외).
export const INVISIBLE_CHARS = new RegExp(`[${INVISIBLE_CHAR_CLASS}]`);
