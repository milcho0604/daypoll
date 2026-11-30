// 장소 후보 입력 보조 — 지도 앱 "공유 → 복사" 텍스트에서 링크와 가게 이름을 뽑는다.
//
// 서버로 링크를 긁어오지 않는다(미리보기 fetch 없음). 순수 문자열 처리만 한다.
// 규칙: 링크(http… 또는 알려진 지도 호스트의 스킴 없는 주소)는 링크 칸으로, 나머지 글은
// 이름으로. "제목 + 링크" 를 한 칸에 붙여도 알아서 나눠져야 한다(사용자 요청).
// 이름 후보에서 주소·전화·앱 안내 줄만 걸러낸다. 틀리면 사용자가 고치면 된다.
//
// 실제 공유 문구 (place-share.spec.ts 에 fixture 로 있다 — 출처는 거기에 적는다):
//   [네이버지도]\n가게이름\n서울 종로구 창덕궁1길 32 1층\nhttps://naver.me/xxxx
//   [카카오맵] 가게이름\n대전 중구 중앙로138번길 48 (대흥동)\n\nhttps://kko.to/xxxx
//   (한 줄 입력칸에 붙으면 줄바꿈이 공백이 되어 "[네이버지도] 이름 주소 링크" 한 줄)
//
// 이름 판별에서 가장 조심하는 것: "스타벅스 을지로3가점", "1992 덮밥" 같은 이름을
// 주소로 오판하지 않는 것. 그래서 "로/길/동 뒤에 숫자" 만 보지 않고, 번지 숫자가
// 단어 경계로 끝나는지("3가점"·"2호점" 은 아니다)와 시·도 뒤에 시·군·구가 오는지를 본다.

export interface ParsedShare {
  url: string | null; // 링크가 정확히 하나일 때만
  urls: string[]; // 찾은 링크 전부 (여러 개면 사용자가 고른다)
  name: string | null;
}

// ── 호스트 ────────────────────────────────────────────────────────────────

export interface Provider {
  label: string;
  kind: 'map' | 'link';
}

// 호스트 → 표시 라벨. 문자열 포함 검사가 아니라 파싱한 hostname 의 정확한 목록으로
// 판정한다 (naver.me.evil.example 같은 위장 방지). 단축 링크는 목적지를 모르므로
// "지도" 라고 단정하지 않는다.
// 서버(apps/api/src/common/place-url.ts)는 호스트 허용 목록 없이 http(s) 만 받는다 —
// 이 목록은 화면 라벨과 "스킴 없는 링크 인식" 용이라 서버와 맞출 게 없다.
const HOSTS: Record<string, Provider> = {
  // 네이버
  'map.naver.com': { label: '네이버 지도', kind: 'map' },
  'm.map.naver.com': { label: '네이버 지도', kind: 'map' },
  'm.place.naver.com': { label: '네이버 플레이스', kind: 'map' },
  'pcmap.place.naver.com': { label: '네이버 플레이스', kind: 'map' },
  'naver.me': { label: '네이버', kind: 'link' },
  // 카카오. kko.to 는 301 로 applink.map.kakao.com/place?id=… 로 간다.
  'map.kakao.com': { label: '카카오맵', kind: 'map' },
  'place.map.kakao.com': { label: '카카오맵', kind: 'map' },
  'm.map.kakao.com': { label: '카카오맵', kind: 'map' },
  'applink.map.kakao.com': { label: '카카오맵', kind: 'map' },
  'map.daum.net': { label: '카카오맵', kind: 'map' }, // 옛 다음 지도 주소(추정: 아직 열림)
  'm.map.daum.net': { label: '카카오맵', kind: 'map' },
  'kko.to': { label: '카카오', kind: 'link' },
  'kko.kakao.com': { label: '카카오', kind: 'link' },
  // 그 밖
  'maps.google.com': { label: '구글 지도', kind: 'map' },
  'maps.app.goo.gl': { label: '구글 지도', kind: 'map' },
  'app.catchtable.co.kr': { label: '캐치테이블', kind: 'link' },
  'catchtable.co.kr': { label: '캐치테이블', kind: 'link' },
  'www.instagram.com': { label: '인스타그램', kind: 'link' },
  'instagram.com': { label: '인스타그램', kind: 'link' },
};

// 스킴 없이 붙여도(예: "naver.me/AbC") 링크로 인정하는 호스트 — 지도 앱 호스트만.
const SCHEMELESS_HOSTS = Object.keys(HOSTS).filter(
  (h) => !/catchtable|instagram/.test(h),
);

// ── 링크 찾기 ─────────────────────────────────────────────────────────────

const URL_RE = /https?:\/\/[^\s<>"'`]+/gi;
const SCHEMELESS_RE = new RegExp(
  // 토큰 맨 앞(공백 뒤, 여는 괄호 허용)에서 시작해야 한다 — "x.naver.me/…" 나
  // "evil.example/naver.me/…" 같은 건 걸리지 않는다. lookbehind 는 구형 Safari 에서
  // 문법 오류라 쓰지 않는다.
  `(^|\\s)([(\\[<「『"'“‘]*)((?:${SCHEMELESS_HOSTS.map((h) => h.replace(/\./g, '\\.')).join('|')})/[^\\s<>"'\`]+)`,
  'gi',
);

const URL_TRAIL = /[)\].,!?;:~…'"”’」』>*]/;

// 끝 구두점 떼기. 괄호 수는 한 번만 세고 줄여 간다(긴 입력에서도 선형).
function cleanUrl(raw: string): string {
  let open = 0;
  let close = 0;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '(') open++;
    else if (raw[i] === ')') close++;
  }
  let end = raw.length;
  while (end > 0 && URL_TRAIL.test(raw[end - 1])) {
    if (raw[end - 1] === ')') {
      // 괄호가 URL 안에서 짝이 맞으면(위키 주소 등) 닫는 괄호는 링크의 일부.
      if (open >= close) break;
      close--;
    }
    end--;
  }
  return raw.slice(0, end);
}

// 단축 링크 호스트는 경로가 짧은 영숫자 코드다. 뒤에 한글 조사가 붙어 오면
// ("https://naver.me/abc에서") 코드까지만 링크로 하고 나머지는 글로 돌려준다.
const SHORT_LINK_RE = /^(https?:\/\/(?:naver\.me|kko\.to|kko\.kakao\.com|maps\.app\.goo\.gl)\/)([A-Za-z0-9_-]+)(.*)$/i;
function splitShortLink(url: string): { link: string; rest: string } {
  const m = SHORT_LINK_RE.exec(url);
  if (!m || m[3] === '' || /^[/?#]/.test(m[3])) return { link: url, rest: '' };
  return { link: m[1] + m[2], rest: m[3] };
}

// 같은 링크 판정 키 — 호스트 대소문자·http/https·끝 슬래시·#조각 차이는 같은 링크.
function linkKey(u: string): string {
  try {
    const x = new URL(u);
    return `${x.hostname}${x.pathname.replace(/\/+$/, '')}${x.search}`;
  } catch {
    return u;
  }
}

function scanLine(line: string): { links: string[]; rest: string } {
  const links: string[] = [];
  let rest = line.replace(URL_RE, (m) => {
    const { link } = splitShortLink(cleanUrl(m));
    links.push(link);
    // 단축 링크 코드 뒤에 붙어 온 글("…/abc에서", "…/abc입니다")은 문장 조각이라 이름 후보로 돌려주지 않는다.
    return ' ';
  });
  rest = rest.replace(SCHEMELESS_RE, (_m, pre: string, _open: string, url: string) => {
    const { link } = splitShortLink(`https://${cleanUrl(url)}`);
    links.push(link);
    return `${pre} `;
  });
  return { links, rest };
}

// 공유 글은 길어야 수백 자. 입력이 터무니없이 길면(실수로 문서를 통째로 붙임 등)
// 앞쪽만 본다 — 정규식 비용을 입력 길이에 묶어 두려는 것.
const MAX_INPUT = 2000;

// 입력 전처리 — 폭 없는 문자(붙여넣기에 딸려오는 ZWSP·BOM)가 링크·이름을 깨지 않게.
function normalizeInput(text: string): string {
  const t = text.slice(0, MAX_INPUT * 2).replace(/[\u200B-\u200D\u2060\uFEFF]/g, '');
  if (t.length <= MAX_INPUT) return t;
  // 상한에서 잘렸으면 마지막 공백 뒤 토막(잘린 링크·낱말)은 버린다 — 깨진 링크가 들어가지 않게.
  const cut = t.slice(0, MAX_INPUT);
  const ws = cut.search(/\s\S*$/);
  return ws >= 0 ? cut.slice(0, ws) : '';
}

// 이름 길이 제한 — 코드포인트 단위로 자르되(이모지가 반쪽이 되지 않게) 서버가 세는
// UTF-16 길이(@Length)도 max 를 넘지 않게.
export function clipName(s: string, max = 40): string {
  let out = '';
  for (const ch of s) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out;
}

// ── 이름 후보 판별 ────────────────────────────────────────────────────────

// 앱이 앞에 붙이는 표지. [네이버지도] [네이버 지도] [카카오맵] [지도](카톡 지도 카드) …
const MARKER_SRC =
  '\\[\\s*(?:네이버\\s*지도|네이버\\s*플레이스|카카오\\s*맵|구글\\s*지도|지도|naver\\s*maps?|kakao\\s*maps?|google\\s*maps?)\\s*\\]';
const MARKER_RE = new RegExp(MARKER_SRC, 'gi');
const MARKER_TEST = new RegExp(MARKER_SRC, 'i');

const SIDO_SRC =
  '(?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|충청|전북|전남|전라|경북|경남|경상|제주)(?:특별시|광역시|특별자치시|특별자치도|[남북]도|도|시)?';

// 시·군·구 낱말. 이름 끝이 시·군·구로 끝나는 낱말(스시·친구·입구·출구·가구·문구·야구·
// 당구·항구·낚시·장군 …)을 행정구역으로 보면 이름이 잘린다. 그래서
//  - 두 글자는 중·동·서·남·북구 만 (친구·식구·입구·출구·가구·문구·야구·당구·항구·장군·스시·낚시 는 두 글자)
//  - 세 글자 이상은 2~5자 한글 + 시|군|구, 단 아래 예외 낱말로 끝나면 제외
//    (진짜 시·군·구 이름이 예외 낱말로 끝나는 서대문구·동대문구·분당구·기장군·남해군 은 따로 허용 —
//     전국 시·군·구 중 예외 낱말로 끝나는 건 이 다섯뿐)
const NOT_DISTRICT =
  '스시|친구|식구|입구|출구|가구|문구|야구|당구|항구|낚시|장군|육군|해군|공군|국군';
const DISTRICT_SRC = `(?:[중동서남북]구|서대문구|동대문구|분당구|기장군|남해군|(?![가-힣]*(?:${NOT_DISTRICT})(?=\\s|$|[(,]))[가-힣]{2,5}[시군구])(?=\\s|$|[(,])`;

// 번지 숫자 — 뒤가 공백·끝·괄호·쉼표여야 한다. "3가점", "2호점" 의 숫자는 번지가 아니다.
const NUM_SRC = '(?:산\\s*|지하\\s*)?\\d+(?:-\\d+)?(?=\\s|$|[(,])';
// 시·군·구가 없는 곳에서 줄 중간에 나오는 번지는 더 엄격하게 — "카페 제로 9", "세븐일레븐 종로 3"
// 처럼 이름 끝 숫자를 번지로 오판하지 않게. 두 자리 이상, 하이픈 번지, 또는 한 자리라도 층이 이어질 때만.
const NUM_STRICT_SRC =
  '(?:산\\s*|지하\\s*)?(?:\\d{2,}(?:-\\d+)?|\\d-\\d+|\\d(?=\\s+(?:지하\\s*)?\\d+층))(?=\\s|$|[(,])';
const ROAD_HEAD = '\\S*[로길]\\d*(?:번길)?'; // 을지로13길 / 중앙로138번길 / 연희로1길
const ROAD_SRC = `${ROAD_HEAD}\\s+${NUM_SRC}`; // 을지로13길 19
const ROAD_STRICT_SRC = `${ROAD_HEAD}\\s+${NUM_STRICT_SRC}`;
// 동·읍·면 번지(신수동 81-17)와 "3가" 계열(을지로3가 12-3). 그냥 "가" 로 끝나는 낱말("본가", "명가")은 제외.
const JIBUN_HEAD = '(?:\\S+[동읍면]|\\S*\\d가)';
const JIBUN_SRC = `${JIBUN_HEAD}\\s+${NUM_SRC}`;
const JIBUN_STRICT_SRC = `${JIBUN_HEAD}\\s+${NUM_STRICT_SRC}`;
const JIBUN_RI_SRC = `(?:${JIBUN_HEAD}|\\S+리)\\s+${NUM_SRC}`; // 시·군·구 뒤에서만 "리" 허용
// 시·군·구 바로 뒤에 올 수 있는 것: 줄 끝, 또는 도로·동·읍·면·리로 끝나는 낱말.
const AFTER_DISTRICT = '(?:\\s*$|\\s+\\S*[로길동읍면가리](?=\\s|$|[(,]))';

// 단어(공백 뒤) 시작 위치에서 "여기부터 주소/전화" 로 보이는 패턴.
// first: 줄 맨 앞에서만 적용 (줄 전체가 주소일 때)
const ADDR_STARTS: { re: RegExp; first?: boolean }[] = [
  // 시·도 + 시/군/구 (+ 구) + 도로·동 ("서울 마포구 연희로1길", "경기 성남시 분당구 판교역로")
  { re: new RegExp(`^${SIDO_SRC}\\s+${DISTRICT_SRC}(?:\\s+${DISTRICT_SRC})?${AFTER_DISTRICT}`) },
  // 시·도 + (읍·면·동) + 도로명/지번 ("세종 한누리대로 2130", "세종 조치원읍 새내로 123")
  { re: new RegExp(`^${SIDO_SRC}\\s+(?:\\S+[읍면동]\\s+)?(?:${ROAD_SRC}|${JIBUN_RI_SRC})`) },
  // 시·도 없이 구·군부터 ("마포구 신수로 1", "청도군 각북면 오리 123")
  {
    re: new RegExp(
      `^${DISTRICT_SRC}\\s+(?:(?:${DISTRICT_SRC}|\\S+[읍면])\\s+)?(?:${ROAD_SRC}|${JIBUN_RI_SRC})`,
    ),
  },
  // 시·도·구 없이 도로명·지번만 — 줄 맨 앞이면 느슨하게 ("가로수길 5"), 줄 중간이면 엄격하게
  { re: new RegExp(`^(?:${ROAD_SRC}|${JIBUN_SRC})`), first: true },
  { re: new RegExp(`^(?:${ROAD_STRICT_SRC}|${JIBUN_STRICT_SRC})`) },
  // 전화번호 "042-123-4567" "(02) 123-4567" "1588-1234"
  { re: /^(?:\(?0\d{1,2}\)?[\s.-]\d{3,4}[\s.-]\d{4}|1\d{3}-\d{4})(?=\s|$)/ },
  // 지도 앱이 붙이는 안내 꼬리 ("… 카카오맵에서 확인하세요", "… 네이버 지도 앱으로 보기")
  { re: /^(?:카카오\s*맵|네이버\s*지도|지도)(?:에서|으로|\s*앱|\s*[을를])/ },
];

function findAddressStart(l: string): number {
  for (let i = 0; i < l.length; i++) {
    if (i > 0 && l[i - 1] !== ' ') continue;
    const s = i === 0 ? l : l.slice(i);
    if (ADDR_STARTS.some((a) => (i === 0 || !a.first) && a.re.test(s))) return i;
  }
  return -1;
}

// 줄 전체가 이름이 아닌 것 — 상세 주소, 전화, 라벨, 앱 안내.
// 줄 전체와 맞출 때만 거른다(이름 일부에 같은 낱말이 있다고 버리지 않는다).
const PROMO_WORD =
  '(?:다운로드|설치|자세히\\s*보기|바로가기|더\\s*보기|길찾기)(?:\\s*(?:하세요|해\\s*보세요|해보세요|해\\s*주세요|하기|버튼|를|을|에서|으로))?\\s*[!.…~]*';
const NOISE: RegExp[] = [
  /^\([^()]*\)$/, // "(문정동)" "(04790)" — 괄호 한 쌍뿐인 줄
  /^(?:지하\s*|B)?\d+\s*층(?:\s*\d+\s*호)?(?:\s*\([^()]*\))?$/i, // "1층" "지하 1층 101호" "1층 (성수동2가)"
  /^\d+\s*호$/,
  /^\(?\d{5}\)?$/, // 우편번호
  /^\+?[\d\s-]{8,}$/, // 02 123 4567
  /^(?:(?:tel|전화(?:번호)?|연락처|phone)\s*[:.：]?\s*)?\+?\(?\d{2,4}\)?[\s.-]*\d{3,4}[\s.-]*\d{4}$/i,
  /^(?:주소|도로명(?:\s*주소)?|지번(?:\s*주소)?|전화(?:번호)?|연락처|tel|phone|홈페이지|영업\s*시간|링크|url)\s*(?:[:：]|$)/i,
  /^(?:네이버\s*지도|네이버\s*플레이스|카카오\s*맵|구글\s*지도|naver\s*maps?|kakao\s*maps?|google\s*maps?)$/i,
  // 앱 안내 문구. "앱" 한 글자만으로는 거르지 않는다("앱솔루트" 같은 이름).
  /(?:카카오\s*맵|네이버\s*지도|지도|링크|앱|App)(?:에서|으로|를|을|에)\s*(?:확인|보기|보세요|열기|열어|열려|공유|클릭|눌러|이동|길찾기|검색|다운로드|설치)/i,
  /(?:확인|열어|눌러|클릭|탭)\s*(?:하세요|해\s*보세요|해보세요|해\s*주세요|주세요|보세요)/,
  new RegExp(`^(?:(?:카카오\\s*맵|네이버\\s*지도|지도|앱)\\s*)?${PROMO_WORD}$`),
  /공유\s*(?:했|합니다|드립|하기)/,
];

// 이름 끝에 붙는 사이트 이름 꼬리 — "우슬 | 카카오맵", "우슬 : 네이버", "우슬 - Google 지도"
const SITE_TAIL =
  /\s*[|:·\-–—]\s*(?:카카오\s*맵|네이버(?:\s*지도|\s*플레이스)?|구글\s*지도|Google\s*(?:지도|Maps?))$/i;

const LABEL_PREFIX = /^(?:이름|상호(?:명)?|장소(?:명)?|가게(?:명)?|식당(?:명)?)\s*[:：]\s*/;
const BRACKET_WRAP = /^[[【「『<]\s*([^[\]【】「」『』<>]+?)\s*[\]】」』>]$/;

function candidateName(raw: string): string | null {
  let l = raw.replace(MARKER_RE, ' ').replace(/\s+/g, ' ').trim();
  l = l.replace(/^[\s\-–—:|·,/]+/, '');
  if (!l) return null;
  // 한 줄로 뭉개진 "이름 주소 전화 …" 는 주소가 시작되는 곳에서 자른다.
  const cut = findAddressStart(l);
  if (cut === 0) return null; // 줄 전체가 주소·전화
  if (cut > 0) l = l.slice(0, cut).trim();
  if (NOISE.some((re) => re.test(l))) return null;
  l = l.replace(/[\s\-–—:|·,/]+$/, '').replace(SITE_TAIL, '').replace(LABEL_PREFIX, '').trim();
  l = l.replace(/[\s\-–—:|·,/]+$/, '');
  const wrapped = BRACKET_WRAP.exec(l);
  if (wrapped) l = wrapped[1].trim();
  if (!/[\p{L}\p{N}]/u.test(l)) return null; // 구두점만 남음
  return clipName(l).trim();
}

export function parsePlaceShare(text: string): ParsedShare {
  const urls: string[] = [];
  const seen = new Set<string>();
  let name: string | null = null;

  for (const rawLine of normalizeInput(text).split(/\r?\n/)) {
    const { links, rest } = scanLine(rawLine);
    for (const u of links) {
      const k = linkKey(u);
      if (seen.has(k)) continue;
      seen.add(k);
      urls.push(u);
    }
    if (name === null) {
      // 첫 후보 줄만 — 아래쪽 줄은 주소·설명일 가능성이 크다
      name = candidateName(rest);
    }
  }

  return { url: urls.length === 1 ? urls[0] : null, urls, name };
}

// 입력칸이 "나눠야 하는 글" 인지 — 링크가 있거나, 링크는 없어도 앱 표지가 붙은 공유 글.
export function hasPlaceLink(text: string): boolean {
  return normalizeInput(text)
    .split(/\r?\n/)
    .some((l) => scanLine(l).links.length > 0);
}
export function hasShareMarker(text: string): boolean {
  return MARKER_TEST.test(text);
}

// 링크 없이 앱 표지만 있는 붙여넣기("[지도] 가게") — 붙인 글만으로 이름을 뽑는다.
// 칸에 이미 있는 글과 합쳐 읽으면 기존 글이 첫 줄이 돼 붙인 글이 사라진다.
// 뽑을 게 없거나 지금 이름과 같으면 null — 호출한 쪽이 기본 붙여넣기를 그대로 둔다.
// 표지만 있는 붙여넣기인데 뽑힌 이름이 지금 이름과 같은지 — 같은 공유 글을 두 번 붙여도
// 이름이 겹치지("노가리집 노가리집") 않게, 호출한 쪽은 기본 붙여넣기를 막고 아무것도 안 바꾼다.
export function isSameMarkerPaste(pasted: string, currentName: string): boolean {
  if (hasPlaceLink(pasted) || !hasShareMarker(pasted)) return false;
  const name = parsePlaceShare(pasted).name;
  return !!name && !!currentName.trim() && name === currentName.trim();
}

export function nameFromMarkerPaste(pasted: string, currentName: string): string | null {
  if (hasPlaceLink(pasted) || !hasShareMarker(pasted)) return null;
  const name = parsePlaceShare(pasted).name;
  if (!name || name === currentName.trim()) return null;
  return name;
}

export function providerOf(url: string): Provider | null {
  let host: string;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    host = u.hostname; // 브라우저가 소문자·punycode 로 정규화
  } catch {
    return null;
  }
  const hit = HOSTS[host];
  if (hit) return hit;
  // 구글 지도 PC 링크 — google.com/maps/… 는 경로까지 봐야 한다.
  if (/^(?:www\.)?google\.(?:com|co\.kr)$/.test(host) && /^\/maps(?:\/|$)/.test(new URL(url).pathname)) {
    return { label: '구글 지도', kind: 'map' };
  }
  // 모르는 호스트는 그대로(punycode) 보여준다 — 잘라서 정상 서비스처럼 보이게 하지 않는다.
  return { label: host.replace(/^www\./, ''), kind: 'link' };
}

// 렌더 직전 한 번 더 — 서버가 http(s) 만 저장하지만, 화면이 그 가정에 기대지 않게.
export function safeHref(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

// 이름으로 지도 앱 검색 — 링크 없는 후보도 한 번에 지도를 열 수 있게,
// 그리고 입력 중에 "찾아서 공유 링크 복사" 동선을 열어준다. 네트워크 요청 없음(그냥 링크).
export function mapSearchLinks(name: string): { label: string; href: string }[] {
  const q = encodeURIComponent(name.trim());
  if (!q) return [];
  return [
    { label: '네이버 지도', href: `https://map.naver.com/p/search/${q}` },
    { label: '카카오맵', href: `https://map.kakao.com/?q=${q}` },
  ];
}
