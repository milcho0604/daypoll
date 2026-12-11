import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

// OG 카드(카톡·슬랙 미리보기)는 브라우저가 아니라 서버(satori)가 그린다.
// 글꼴을 안 넘기면 기본 글꼴로 나와 사이트 화면과 글씨가 달라 보인다.
// 사이트 한글 글꼴(Apple SD Gothic Neo)과 같은 계열인 Pretendard 를 넘긴다.
// 파일 설명: apps/web/assets/fonts/README.md
export const OG_FONT_FAMILY = 'OgSans';

const WEIGHTS = [400, 600, 700, 800] as const;
type Weight = (typeof WEIGHTS)[number];

let cache: Promise<
  { name: string; data: Buffer; weight: Weight; style: 'normal' }[]
> | null = null;

export function loadOgFonts() {
  cache ??= Promise.all(
    WEIGHTS.map(async (weight) => ({
      name: OG_FONT_FAMILY,
      data: await readFile(
        join(process.cwd(), 'assets', 'fonts', `og-sans-${weight}.ttf`),
      ),
      weight,
      style: 'normal' as const,
    })),
  ).catch((err) => {
    cache = null; // 실패를 캐시하지 않는다 — 다음 요청에서 다시 읽는다
    throw err;
  });
  return cache;
}
