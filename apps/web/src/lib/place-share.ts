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

function cleanUrl(raw: string): string {
  let u = raw;
  for (;;) {
    const last = u.slice(-1);
    if (last === '' || !/[)\].,!?;:~…'"”’」』>*]/.test(last)) return u;
    // 괄호가 URL 안에서 짝이 맞으면(위키 주소 등) 닫는 괄호는 링크의 일부.
    if (last === ')' && (u.match(/\(/g)?.length ?? 0) >= (u.match(/\)/g)?.length ?? 0)) {
      return u;
    }
    u = u.slice(0, -1);
  }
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
    links.push(cleanUrl(m));
    return ' ';
  });
  rest = rest.replace(SCHEMELESS_RE, (_m, pre: string, _open: string, url: string) => {
    links.push(`https://${cleanUrl(url)}`);
    return `${pre} `;
  });
  return { links, rest };
}

// 입력 전처리 — 폭 없는 문자(붙여넣기에 딸려오는 ZWSP·BOM)가 링크·이름을 깨지 않게.
function normalizeInput(text: string): string {
  return text.replace(/[\u200B-\u200D\u2060\uFEFF]/g, '');
}

// ── 이름 후보 판별 ────────────────────────────────────────────────────────

// 앱이 앞에 붙이는 표지. [네이버지도] [네이버 지도] [카카오맵] [지도](카톡 지도 카드) …
const MARKER_SRC =
  '\\[\\s*(?:네이버\\s*지도|카카오\\s*맵|구글\\s*지도|지도|naver\\s*maps?|kakao\\s*maps?|google\\s*maps?)\\s*\\]';
const MARKER_RE = new RegExp(MARKER_SRC, 'gi');
const MARKER_TEST = new RegExp(MARKER_SRC, 'i');

const SIDO_SRC =
  '(?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|충청|전북|전남|전라|경북|경남|경상|제주)(?:특별시|광역시|특별자치시|특별자치도|[남북]도|도|시)?';
// 번지 숫자 — 뒤가 공백·끝·괄호·쉼표여야 한다. "3가점", "2호점" 의 숫자는 번지가 아니다.
const NUM_SRC = '(?:산\\s*|지하\\s*)?\\d+(?:-\\d+)?(?=\\s|$|[(,])';
const ROAD_SRC = `\\S*[로길]\\d*(?:번길)?\\s+${NUM_SRC}`; // 을지로13길 19 / 중앙로138번길 48 / 연희로1길 43
const JIBUN_SRC = `\\S+[동읍면가]\\s+${NUM_SRC}`; // 신수동 81-17
const JIBUN_RI_SRC = `\\S+[동읍면가리]\\s+${NUM_SRC}`; // 시·군·구 뒤에서만 "리" 허용

// 단어(공백 뒤) 시작 위치에서 "여기부터 주소/전화" 로 보이는 패턴.
const ADDR_STARTS: RegExp[] = [
  // 시·도 + 시/군/구 ("서울 마포구", "경기 성남시", "서울특별시 중구")
  new RegExp(`^${SIDO_SRC}\\s+\\S+[시군구](?=\\s|$|[(,])`),
  // 시·도 + 도로명/지번 ("세종 한누리대로 2130")
  new RegExp(`^${SIDO_SRC}\\s+(?:${ROAD_SRC}|${JIBUN_RI_SRC})`),
  // 시·도 없이 구·군부터 ("마포구 신수로 1")
  new RegExp(`^\\S+[시군구]\\s+(?:\\S+\\s+){0,2}?(?:${ROAD_SRC}|${JIBUN_RI_SRC})`),
  // 시·도·구 없이 도로명·지번만 ("을지로 100", "신수동 81-17")
  new RegExp(`^(?:${ROAD_SRC}|${JIBUN_SRC})`),
  // "(성수동2가)" "(문정동)" 같은 괄호 동 이름
  /^\([가-힣\d]*[동가로길읍면리]\)/,
  // 전화번호 "042-123-4567" "(02) 123-4567" "1588-1234"
  /^(?:\(?0\d{1,2}\)?[\s.-]\d{3,4}[\s.-]\d{4}|1\d{3}-\d{4})(?=\s|$)/,
  // 지도 앱이 붙이는 안내 꼬리 ("… 카카오맵에서 확인하세요", "… 네이버 지도 앱으로 보기")
  /^(?:카카오\s*맵|네이버\s*지도|지도)(?:에서|으로|\s*앱|\s*[을를])/,
];

function findAddressStart(l: string): number {
  for (let i = 0; i < l.length; i++) {
    if (i > 0 && l[i - 1] !== ' ') continue;
    const s = l.slice(i);
    if (ADDR_STARTS.some((re) => re.test(s))) return i;
  }
  return -1;
}

// 줄 전체가 이름이 아닌 것 — 상세 주소, 전화, 라벨, 앱 안내.
const NOISE: RegExp[] = [
  /^\(.*\)$/, // "(문정동)" "(04790)"
  /^(?:지하\s*|B)?\d+\s*층/i, // "1층" "지하 1층 101호"
  /^\d+\s*호$/,
  /^\(?\d{5}\)?$/, // 우편번호
  /^\+?[\d\s-]{8,}$/, // 02 123 4567
  /^(?:(?:tel|전화(?:번호)?|연락처|phone)\s*[:.：]?\s*)?\+?\(?\d{2,4}\)?[\s.-]*\d{3,4}[\s.-]*\d{4}$/i,
  /^(?:주소|도로명(?:\s*주소)?|지번(?:\s*주소)?|전화(?:번호)?|연락처|tel|phone|홈페이지|영업\s*시간|링크|url)\s*(?:[:：]|$)/i,
  /^(?:네이버\s*지도|카카오\s*맵|구글\s*지도|naver\s*maps?|kakao\s*maps?|google\s*maps?)$/i,
  // 앱 안내 문구. "앱" 한 글자만으로는 거르지 않는다("앱솔루트" 같은 이름).
  /(?:카카오\s*맵|네이버\s*지도|지도|링크|앱|App)(?:에서|으로|를|을|에)\s*(?:확인|보기|보세요|열기|열어|열려|공유|클릭|눌러|이동|길찾기|검색|다운로드|설치)/i,
  /(?:확인|열어|눌러|클릭|탭)\s*(?:하세요|해\s*보세요|해보세요|해\s*주세요|주세요|보세요)/,
  /(?:다운로드|설치|자세히\s*보기|바로가기|더\s*보기|길찾기)/,
  /공유\s*(?:했|한|합니다|드립|된|하기)/,
];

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
  l = l.replace(/[\s\-–—:|·,/]+$/, '').replace(LABEL_PREFIX, '').trim();
  const wrapped = BRACKET_WRAP.exec(l);
  if (wrapped) l = wrapped[1].trim();
  if (!/[\p{L}\p{N}]/u.test(l)) return null; // 구두점만 남음
  return l.slice(0, 40).trim();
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
