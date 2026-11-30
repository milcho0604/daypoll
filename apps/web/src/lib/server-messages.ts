import { MAX_PARTICIPANTS_PER_ROOM } from '@whenever/shared';

// 서버가 주는 영어 message → 사용자가 뭘 하면 되는지 말해주는 한국어.
// 모르는 문구는 그대로 돌려준다(호출부가 그대로 보여 준다).
const EXACT: Record<string, string> = {
  'not the creator': '방장만 할 수 있어요. 방을 만든 폰에서 해주세요.',
  'creator token required': '방장만 할 수 있어요. 방을 만든 폰에서 해주세요.',
  'not a participant': '참여 정보를 못 찾았어요. 새로고침 뒤 다시 들어와주세요.',
  'client token required': '참여 정보를 못 찾았어요. 새로고침 뒤 다시 들어와주세요.',
  'room is full': `이 방은 꽉 찼어요 (최대 ${MAX_PARTICIPANTS_PER_ROOM}명)`,
};

// 입력 검증(NO_CONTROL) 실패 — 보이지 않는 글자·방향 제어 문자 등.
const INVALID_CHARS: [RegExp, string][] = [
  [/^nickname has invalid characters$/, '닉네임에 쓸 수 없는 글자가 들어 있어요. 보이지 않는 글자나 특수 문자는 빼주세요.'],
  [/^createdBy has invalid characters$/, '이름에 쓸 수 없는 글자가 들어 있어요. 보이지 않는 글자나 특수 문자는 빼주세요.'],
  [/^title has invalid characters$/, '제목에 쓸 수 없는 글자가 들어 있어요. 보이지 않는 글자나 특수 문자는 빼주세요.'],
];

export function koServerMsg(text: string): string {
  const exact = EXACT[text];
  if (exact) return exact;
  const hit = INVALID_CHARS.find(([re]) => re.test(text));
  return hit ? hit[1] : text;
}

// ValidationPipe 는 message 를 배열로 준다 — 항목마다 옮기고 중복은 한 번만.
export function koServerMsgs(m: unknown): string {
  const list = Array.isArray(m) ? m.map(String) : [String(m)];
  return [...new Set(list.map(koServerMsg))].join(', ');
}
