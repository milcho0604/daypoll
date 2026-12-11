# OG 이미지 글꼴

`opengraph-image.tsx`(홈·방·블로그)가 서버에서 읽는 글꼴이다. 사이트 화면의 한글 글꼴(Apple SD Gothic Neo)과 같은 계열인
Pretendard 1.3.9(`dist/public/static/alternative/*.ttf`)를 한글 음절 전체(U+AC00–D7A3)·영문·기호만 남겨 줄였다.
공개 정적 파일로 내보내지 않고 서버 함수 번들에만 들어간다(`next.config.ts` 의 `outputFileTracingIncludes`).
라이선스: SIL Open Font License 1.1 (`Pretendard-LICENSE.txt`).
