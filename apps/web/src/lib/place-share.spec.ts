import { describe, expect, it } from 'vitest';
import {
  clipName,
  hasPlaceLink,
  hasShareMarker,
  isSameMarkerPaste,
  mapSearchLinks,
  nameFromMarkerPaste,
  parsePlaceShare,
  providerOf,
  safeHref,
} from './place-share';

describe('parsePlaceShare', () => {
  it('네이버 지도 공유 텍스트 — 이름과 링크', () => {
    const r = parsePlaceShare(
      '[네이버 지도]\n을지로 노가리골목\n서울 중구 을지로13길 19\nhttps://naver.me/5abcDEF',
    );
    expect(r).toEqual({
      url: 'https://naver.me/5abcDEF',
      urls: ['https://naver.me/5abcDEF'],
      name: '을지로 노가리골목',
    });
  });

  it('카카오맵 — 마커와 이름이 한 줄', () => {
    const r = parsePlaceShare(
      '[카카오맵] 성수 연무장 카페\n서울 성동구 연무장길 12\nhttps://kko.to/AbC123',
    );
    expect(r.name).toBe('성수 연무장 카페');
    expect(r.url).toBe('https://kko.to/AbC123');
  });

  it('CRLF 줄바꿈도 같은 결과', () => {
    const r = parsePlaceShare(
      '[네이버 지도]\r\n곱창집\r\n서울 마포구 ...\r\nhttps://naver.me/x',
    );
    expect(r.name).toBe('곱창집');
  });

  it('지도 호스트 링크 + 이름 한 줄 (마커 없음)', () => {
    const r = parsePlaceShare('소문난 국밥 https://map.naver.com/p/entry/place/123');
    expect(r.name).toBe('소문난 국밥');
    expect(r.url).toBe('https://map.naver.com/p/entry/place/123');
  });

  it('URL 만 — 링크만 채우고 이름은 비운다', () => {
    expect(parsePlaceShare('https://naver.me/abc')).toEqual({
      url: 'https://naver.me/abc',
      urls: ['https://naver.me/abc'],
      name: null,
    });
  });

  it('제목 + 링크를 한 줄로 붙여도 나눈다 (형식 몰라도)', () => {
    expect(parsePlaceShare('을지로 노가리골목 https://naver.me/5abc')).toMatchObject({
      name: '을지로 노가리골목',
      url: 'https://naver.me/5abc',
    });
    expect(parsePlaceShare('https://naver.me/5abc 을지로 노가리골목')).toMatchObject({
      name: '을지로 노가리골목',
    });
    expect(parsePlaceShare('곱창집 - https://blog.example.com/1')).toMatchObject({
      name: '곱창집',
      url: 'https://blog.example.com/1',
    });
  });

  it('여러 줄 공유 글이 한 줄로 뭉개져 들어와도 주소 앞에서 자른다', () => {
    // 한 줄 입력칸에 붙이면 브라우저가 줄바꿈을 공백으로 바꾼다
    const r = parsePlaceShare(
      '[네이버 지도] 을지로 노가리골목 서울 중구 을지로13길 19 https://naver.me/5abc',
    );
    expect(r.name).toBe('을지로 노가리골목');
    expect(r.url).toBe('https://naver.me/5abc');
  });

  it('주소·전화·앱 안내 줄은 이름으로 안 잡는다', () => {
    const r = parsePlaceShare(
      '[네이버 지도]\n서울 중구 을지로 1\n02-123-4567\nhttps://naver.me/x',
    );
    expect(r.name).toBeNull();
  });

  it('링크가 여러 개면 url 은 비우고 목록만 — 사용자가 고른다', () => {
    const r = parsePlaceShare('A https://naver.me/a\nB https://kko.to/b');
    expect(r.url).toBeNull();
    expect(r.urls).toEqual(['https://naver.me/a', 'https://kko.to/b']);
  });

  it('링크 끝에 붙은 괄호·마침표 제거, 쿼리는 보존', () => {
    const r = parsePlaceShare('(https://map.kakao.com/?q=곱창&x=1).');
    expect(r.url).toBe('https://map.kakao.com/?q=곱창&x=1');
  });

  it('링크 없는 텍스트는 이름만', () => {
    expect(parsePlaceShare('그냥 삼겹살')).toEqual({ url: null, urls: [], name: '그냥 삼겹살' });
  });

  it('40자 넘는 이름은 40자로 자른다 (입력칸 한도와 같다)', () => {
    const r = parsePlaceShare(`[네이버 지도]\n${'가'.repeat(45)}\nhttps://naver.me/x`);
    expect(r.name).toBe('가'.repeat(40));
  });
});

// 실제 공유 문구 fixture.
// 출처 표기: [확인] = 실제 사용자가 복사한 문구(공개 글·이슈에 있는 원문),
//            [간접] = 링크 형식만 개발 문서·PR 로 확인, 문구는 만든 것,
//            [추정] = 형식을 확인하지 못해 만든 입력 — 앱이 이렇게 줄 수도 있다는 방어용.
// 확인 못 한 앱(iOS 네이버·PC 웹의 줄 구성)은 [추정]. 앱 업데이트로 바뀔 수 있다.
describe('parsePlaceShare — 실제 공유 문구', () => {
  // [확인] kakaotechcampus-4/ktc4-chungnam-2 issue #1046 댓글(카톡 실제 샘플, 2026-11-02)
  it('네이버지도 앱 4줄 — 이름 / 도로명(숫자 든 길) + 층 / 링크', () => {
    expect(
      parsePlaceShare(
        '[네이버지도]\n유소바 안국역점\n서울 종로구 창덕궁1길 32 1층\nhttps://naver.me/FvTH6o34',
      ),
    ).toEqual({
      url: 'https://naver.me/FvTH6o34',
      urls: ['https://naver.me/FvTH6o34'],
      name: '유소바 안국역점',
    });
  });

  // [확인] 같은 댓글. 마커 뒤 같은 줄에 이름, 주소 뒤 빈 줄, 괄호 동
  it('카카오맵 앱 — 마커와 이름 한 줄, 주소 (대흥동), 빈 줄, kko.to', () => {
    expect(
      parsePlaceShare(
        '[카카오맵] 우슬\n대전 중구 중앙로138번길 48 (대흥동)\n\nhttps://kko.to/UPShtpIfbq',
      ),
    ).toEqual({
      url: 'https://kko.to/UPShtpIfbq',
      urls: ['https://kko.to/UPShtpIfbq'],
      name: '우슬',
    });
  });

  // [확인] kakaotechcampus-4/ktc4-chungnam-2 PR #1443 설명
  it('카카오맵 — 주소 끝 (성수동2가)', () => {
    const r = parsePlaceShare(
      '[카카오맵] 성수동대림창고갤러리\n서울 성동구 성수이로 78 1층 (성수동2가)\nhttps://kko.to/XUHbBr5jeL',
    );
    expect(r.name).toBe('성수동대림창고갤러리');
    expect(r.url).toBe('https://kko.to/XUHbBr5jeL');
  });

  // [확인] 같은 PR — place.map.kakao.com 으로 공유하면 이름 + 주소가 한 줄(마커 없음)
  it('카카오맵 장소 링크 — 마커 없이 "이름 주소" 한 줄', () => {
    const r = parsePlaceShare(
      '성수동대림창고갤러리 서울 성동구 성수이로 78 1층\nhttps://place.map.kakao.com/1038283810',
    );
    expect(r.name).toBe('성수동대림창고갤러리');
    expect(r.url).toBe('https://place.map.kakao.com/1038283810');
  });

  // [확인] 클리앙 cm_iphonien/16427883 (2021) — http, 링크가 주소와 같은 줄, 이름에 "CD동"
  it('카카오맵 — 이름에 "동" 이 있어도 주소로 안 본다, http 링크 보존', () => {
    const r = parsePlaceShare(
      '[카카오맵] H비지니스파크CD동 주차장\n\n서울 송파구 법원로9길 26 (문정동) http://kko.to/TS1uN74fB',
    );
    expect(r.name).toBe('H비지니스파크CD동 주차장');
    expect(r.url).toBe('http://kko.to/TS1uN74fB');
  });

  // [확인] 카톡 지도 카드, PR #1443 설명 — 링크 없음
  it('[지도] 이름 — 링크 없는 카드는 이름만', () => {
    expect(parsePlaceShare('[지도] 성수동대림창고갤러리')).toEqual({
      url: null,
      urls: [],
      name: '성수동대림창고갤러리',
    });
    expect(hasShareMarker('[지도] 성수동대림창고갤러리')).toBe(true);
  });

  // [확인] Threads @ccc_eat 게시글들 — 앱 공유 문구가 한 줄로 뭉개진 것
  it.each([
    ['[네이버지도] 서양면옥 연남 서울 마포구 연희로1길 43 1층 101호 https://naver.me/FLEHySag', '서양면옥 연남', 'https://naver.me/FLEHySag'],
    ['[네이버지도] 익선애뜻 서울 종로구 돈화문로11다길 24 1층 익선애뜻 https://naver.me/xwoWDsfX', '익선애뜻', 'https://naver.me/xwoWDsfX'],
    ['[네이버 지도] 꼭그닭 강남점 서울 강남구 봉은사로4길 37 지하 1층 https://naver.me/xjULp603', '꼭그닭 강남점', 'https://naver.me/xjULp603'],
    ['[네이버 지도] 평안도식당 신촌점 서울 서대문구 연세로4길 12 1층 https://naver.me/xbjpsjAF', '평안도식당 신촌점', 'https://naver.me/xbjpsjAF'],
    ['[네이버지도] 돈까스의집 서울 송파구 삼전로 100 1층 돈까스의집 https://naver.me/52cuXG18', '돈까스의집', 'https://naver.me/52cuXG18'],
    ['[네이버지도] 스탠다드브레드 성수 서울 성동구 성수이로18길 37 1층 https://naver.me/xPYtLvZ6', '스탠다드브레드 성수', 'https://naver.me/xPYtLvZ6'],
    ['[네이버지도] 마포식당 서울 마포구 신수동 81-17 https://naver.me/5ECWVdC6', '마포식당', 'https://naver.me/5ECWVdC6'],
    ['[네이버지도] 언벤트커피 부산 수영구 광남로 192 1층 https://naver.me/FpwmT7ri', '언벤트커피', 'https://naver.me/FpwmT7ri'],
  ])('네이버지도 한 줄 — %s', (text, name, url) => {
    const r = parsePlaceShare(text);
    expect(r.name).toBe(name);
    expect(r.url).toBe(url);
  });

  // [확인] Threads — 두 개를 이어 붙인 글(@ccc_eat DXiivGDjzjx)
  it('공유 문구 두 개가 한 줄에 — 링크 둘, 이름은 첫 가게', () => {
    const r = parsePlaceShare(
      '[네이버지도] 마포식당 서울 마포구 신수동 81-17 https://naver.me/5ECWVdC6 [네이버지도] 여우골 홍대점 서울 마포구 와우산로19길 9 2층 여우골 https://naver.me/xwoD0fsN',
    );
    expect(r.url).toBeNull();
    expect(r.urls).toEqual(['https://naver.me/5ECWVdC6', 'https://naver.me/xwoD0fsN']);
    expect(r.name).toBe('마포식당');
  });

  // [확인] Threads @nana.j_food DNuQMufZDL- — 리스트 공유. 이름이 시·도 이름으로 시작
  it('저장 리스트 공유 — 이름이 "대전" 으로 시작해도 주소로 안 본다', () => {
    const r = parsePlaceShare(
      '[네이버 지도] 대전 맛집 리스트 (재방문한곳만) https://naver.me/58jH6CyP',
    );
    expect(r.name).toBe('대전 맛집 리스트 (재방문한곳만)');
  });

  // [확인] Threads @seachange2070 DSZUeTvE6Oj — 카카오맵 리스트 공유, 안내 문장
  it('카카오맵 리스트 공유 — 안내 문장은 이름이 아니다', () => {
    const r = parsePlaceShare(
      '[카카오맵] 서울 연말결산 2025 TOP 100 장소를 확인해 보세요! https://kko.to/q8IUiQBheU',
    );
    expect(r.url).toBe('https://kko.to/q8IUiQBheU');
    expect(r.name).toBeNull();
  });
});

describe('parsePlaceShare — 링크만', () => {
  it.each([
    // [확인] kko.to 단축 링크 (디시 여행갤 글 / PR #193 의 301 → applink.map.kakao.com/place?id=)
    'https://kko.to/Psz2YKiC_5',
    'https://applink.map.kakao.com/place?id=1652547690',
    // [확인] 검색 결과의 kko.kakao.com 단축 링크
    'https://kko.kakao.com/T3Dfi_cCfY',
    // [확인] naver.me 가 307 로 가는 곳 (OhJumWhat PR #32). PC 웹 주소창 복사도 이 모양
    'https://map.naver.com/p/entry/place/1868364770',
    // [간접] 모바일 플레이스 — firecrawl 문서에 입력 형식으로 있음
    'https://m.place.naver.com/restaurant/1114913849/home',
    'https://pcmap.place.naver.com/restaurant/1114913849/home',
    // [간접] 카카오맵 PC 장소 페이지 (PR #1443)
    'https://place.map.kakao.com/1038283810',
  ])('%s — 링크만 채우고 이름은 비운다', (u) => {
    expect(parsePlaceShare(u)).toEqual({ url: u, urls: [u], name: null });
    expect(parsePlaceShare(`  ${u}\n`).url).toBe(u);
  });
});

describe('parsePlaceShare — 이름 보존 (주소로 오판 금지)', () => {
  // [추정] 입력. 번지처럼 보이는 숫자가 이름 안에 있는 경우
  it.each([
    '스타벅스 을지로3가점',
    '스타벅스 을지로3가역점',
    '1992 덮밥',
    '이모네 곱창 2호점',
    '카페 파리 1호점',
    '남동 3호점',
    '을지로 3가 노가리골목',
    '종로3가 1번 출구 분식',
    '서울 막걸리',
    '제주 흑돼지 본점',
    '대구 막창',
    '서울역 맛집',
    '맥도날드 서울역점',
    '교촌치킨 대구 동성로점',
    '앱솔루트 카페',
    'Starbucks Gangnam R',
    '7번 국도',
    '성수 어니언 2층',
  ])('"%s" 는 그대로 이름', (n) => {
    expect(parsePlaceShare(n).name).toBe(n);
    expect(
      parsePlaceShare(`[카카오맵] ${n}\n서울 성동구 성수이로 78 1층\nhttps://kko.to/x`).name,
    ).toBe(n);
    expect(
      parsePlaceShare(`[네이버지도] ${n} 서울 마포구 연희로1길 43 1층 https://naver.me/x`).name,
    ).toBe(n);
  });

  it('주소·전화·상세 주소는 줄로 와도 이름이 아니다', () => {
    for (const addr of [
      '서울 마포구 연희로1길 43 1층 101호',
      '서울특별시 중구 을지로 281',
      '경기 성남시 분당구 판교역로 235',
      '세종 한누리대로 2130',
      '마포구 신수로 1',
      '을지로13길 19',
      '신수동 81-17',
      '주소: 서울 마포구 신수동',
      '1층',
      '지하 1층 101호',
      '(성수동2가)',
      '02-123-4567',
      '전화 042-123-4567',
      '(02) 123-4567',
      '1588-1234',
    ]) {
      expect(parsePlaceShare(`[네이버지도]\n${addr}\nhttps://naver.me/x`).name).toBeNull();
    }
  });

  it('이름 뒤에 주소 없이 전화가 붙어도 자른다', () => {
    expect(parsePlaceShare('우슬 042-123-4567 https://kko.to/x').name).toBe('우슬');
  });
});

describe('parsePlaceShare — 표지·괄호·안내 문구 변형', () => {
  it('이름에 대괄호가 붙은 경우 벗긴다', () => {
    expect(
      parsePlaceShare('[네이버지도]\n[가게]\n서울 마포구 연희로1길 43\nhttps://naver.me/x').name,
    ).toBe('가게');
    expect(parsePlaceShare('[카카오맵] [가게]\nhttps://kko.to/x').name).toBe('가게');
    expect(parsePlaceShare('[가게] https://kko.to/x').name).toBe('가게');
    expect(parsePlaceShare('【가게】\nhttps://kko.to/x').name).toBe('가게');
  });

  it('대괄호가 이름 일부면 그대로 둔다', () => {
    expect(parsePlaceShare('[성수] 어니언 https://kko.to/x').name).toBe('[성수] 어니언');
    expect(
      parsePlaceShare('[네이버지도] [성수] 어니언 서울 성동구 아차산로9길 8 https://naver.me/x').name,
    ).toBe('[성수] 어니언');
  });

  it('마커 변형 — 붙여쓰기·띄어쓰기·대소문자·영문', () => {
    for (const m of [
      '[네이버지도]',
      '[네이버 지도]',
      '[ 네이버지도 ]',
      '[Naver Map]',
      '[NAVER MAP]',
      '[카카오맵]',
      '[카카오 맵]',
      '[KakaoMap]',
      '[kakao map]',
      '[지도]',
    ]) {
      expect(parsePlaceShare(`${m}\n우슬\nhttps://kko.to/x`).name).toBe('우슬');
      expect(parsePlaceShare(`${m} 우슬\nhttps://kko.to/x`).name).toBe('우슬');
      expect(parsePlaceShare(`${m} 우슬 https://kko.to/x`).name).toBe('우슬');
    }
  });

  // [추정] 안내 줄 — 실제 앱 문구는 확인 못 했다. 이름으로 잡히지 않아야 한다.
  it.each([
    '카카오맵에서 확인하세요',
    '카카오맵 앱에서 열기',
    '네이버 지도에서 보기',
    '네이버지도 앱으로 보기',
    '네이버 지도 앱을 설치하세요',
    '자세히 보기',
    '길찾기',
  ])('안내 줄 "%s" 는 이름이 아니다 (앞이든 뒤든)', (promo) => {
    expect(parsePlaceShare(`[카카오맵] 우슬\n${promo}\nhttps://kko.to/x`).name).toBe('우슬');
    expect(parsePlaceShare(`${promo}\n우슬\nhttps://kko.to/x`).name).toBe('우슬');
    expect(parsePlaceShare(`${promo}\nhttps://kko.to/x`).name).toBeNull();
  });

  // 한 줄로 뭉개져 안내가 이름 뒤에 붙는 경우 — 지도 앱 이름으로 시작하는 안내만 꼬리로 자른다
  it.each([
    '카카오맵에서 확인하세요',
    '카카오맵 앱에서 열기',
    '네이버 지도에서 보기',
    '네이버지도 앱으로 보기',
    '네이버 지도 앱을 설치하세요',
  ])('이름 뒤에 붙은 안내 꼬리 "%s" 는 자른다', (promo) => {
    expect(parsePlaceShare(`[카카오맵] 우슬 ${promo} https://kko.to/x`).name).toBe('우슬');
  });

  it('"이름:" 같은 라벨은 떼고 값만', () => {
    expect(parsePlaceShare('가게: 우슬\nhttps://kko.to/x').name).toBe('우슬');
    expect(parsePlaceShare('상호명 : 우슬\nhttps://kko.to/x').name).toBe('우슬');
  });

  it('줄 중간·끝의 구분자·링크 앞뒤 공백 정리', () => {
    expect(parsePlaceShare('우슬 - https://kko.to/x').name).toBe('우슬');
    expect(parsePlaceShare('우슬 | https://kko.to/x').name).toBe('우슬');
    expect(parsePlaceShare('https://kko.to/x — 우슬').name).toBe('우슬');
  });
});

describe('parsePlaceShare — 링크 처리', () => {
  it('끝 구두점·괄호·따옴표 제거, 쿼리·퍼센트 인코딩 보존', () => {
    for (const [raw, want] of [
      ['https://kko.to/x.', 'https://kko.to/x'],
      ['(https://kko.to/x)', 'https://kko.to/x'],
      ['"https://kko.to/x",', 'https://kko.to/x'],
      ['<https://kko.to/x>', 'https://kko.to/x'],
      ['https://kko.to/x!!', 'https://kko.to/x'],
      ['https://kko.to/x…', 'https://kko.to/x'],
      ['「https://kko.to/x」', 'https://kko.to/x'],
      [
        'https://map.naver.com/p/search/%EA%B3%B1%EC%B0%BD?c=15.00,0,0',
        'https://map.naver.com/p/search/%EA%B3%B1%EC%B0%BD?c=15.00,0,0',
      ],
    ] as const) {
      expect(parsePlaceShare(`우슬 ${raw}`).url).toBe(want);
    }
  });

  it('짝이 맞는 괄호는 링크의 일부', () => {
    expect(parsePlaceShare('https://map.kakao.com/link/map/가게(본점),37.5,127.0').url).toBe(
      'https://map.kakao.com/link/map/가게(본점),37.5,127.0',
    );
  });

  it('같은 링크 중복은 하나로 — 끝 슬래시·대소문자 호스트·http/https 차이 포함', () => {
    const r = parsePlaceShare(
      '우슬 https://kko.to/AbC\n[카카오맵] 우슬\nhttps://kko.to/AbC\nhttps://KKO.to/AbC/\nhttp://kko.to/AbC',
    );
    expect(r.urls).toEqual(['https://kko.to/AbC']);
    expect(r.url).toBe('https://kko.to/AbC');
  });

  it('경로가 다르면 다른 링크 (대소문자 구분)', () => {
    expect(parsePlaceShare('https://kko.to/AbC https://kko.to/abc').urls).toHaveLength(2);
  });

  // [간접] OhJumWhat PR #32 — 스킴 없이 붙인 naver.me 때문에 400 이 났던 사례
  it('스킴 없는 지도 앱 링크는 https 를 붙여 링크로 (서버는 스킴 없는 링크를 거부한다)', () => {
    expect(parsePlaceShare('우슬 naver.me/FvTH6o34')).toMatchObject({
      url: 'https://naver.me/FvTH6o34',
      name: '우슬',
    });
    expect(parsePlaceShare('kko.to/UPShtpIfbq').url).toBe('https://kko.to/UPShtpIfbq');
    expect(parsePlaceShare('(map.naver.com/p/entry/place/1868364770)').url).toBe(
      'https://map.naver.com/p/entry/place/1868364770',
    );
    expect(hasPlaceLink('우슬 naver.me/abc')).toBe(true);
  });

  it('스킴 없는 링크 — 위장 호스트·경로 속 호스트·모르는 호스트는 링크로 안 본다', () => {
    for (const t of [
      'naver.me.evil.example/x',
      'evil.naver.me/x',
      'xnaver.me/x',
      'evil.example/naver.me/x',
      'user@naver.me/x',
      'naver.me',
      'naver.me/',
      'example.com/abc',
      'instagram.com/abc', // 스킴 없는 SNS 는 이름으로 남긴다 (지도 앱 호스트만)
    ]) {
      expect(parsePlaceShare(t).urls).toEqual([]);
    }
  });

  it('http 링크 안의 호스트 문자열은 중복으로 잡지 않는다', () => {
    expect(parsePlaceShare('https://evil.example/naver.me/x').urls).toEqual([
      'https://evil.example/naver.me/x',
    ]);
  });

  it('폭 없는 문자(ZWSP·BOM)가 끼어도 링크·이름이 안 깨진다', () => {
    const r = parsePlaceShare('﻿[네이버지도]​\n우슬​\nhttps://naver.me/​x​');
    expect(r.name).toBe('우슬');
    expect(r.url).toBe('https://naver.me/x');
  });

  it('NBSP·전각 공백으로 뭉개져도 나눈다', () => {
    const r = parsePlaceShare(
      '[카카오맵] 우슬　대전 중구 중앙로138번길 48 https://kko.to/x',
    );
    expect(r.name).toBe('우슬');
  });

  it('링크 없는 일반 글은 hasPlaceLink 가 false', () => {
    expect(hasPlaceLink('그냥 삼겹살')).toBe(false);
    expect(hasPlaceLink('우슬 https://kko.to/x')).toBe(true);
  });
});

// ── 리뷰 반영 회귀 방지 ─────────────────────────────────────────────────────
// 아래 입력은 모두 [추정] — 실제 가게 이름은 아니지만, 이름 끝 낱말이 시·군·구·번지·안내 문구처럼
// 보이는 경우를 만든 것. 앱 공유 문구 앞뒤는 위 [확인] fixture 와 같은 모양으로 맞췄다.
describe('parsePlaceShare — 이름 끝 낱말이 시·군·구처럼 보이는 경우', () => {
  it.each([
    '미도리스시',
    '알파문구',
    '한샘가구',
    '스크린야구',
    '은행골 스시',
    '옛날 친구',
    '다이소 홍대입구',
    '홍대 9번 출구',
    '동네 낚시',
    '사랑방 식구',
    '황금 당구',
    '부산항 항구',
    '용감한 장군',
  ])('"%s" — 한 줄로 뭉개진 입력에서도 이름 그대로', (n) => {
    const r = parsePlaceShare(
      `[카카오맵] ${n} 서울 중구 을지로 100 (을지로2가) https://kko.to/a`,
    );
    expect(r.name).toBe(n);
    expect(r.url).toBe('https://kko.to/a');
    expect(
      parsePlaceShare(`[카카오맵] ${n}\n서울 중구 을지로 100 (을지로2가)\nhttps://kko.to/a`).name,
    ).toBe(n);
  });

  it.each([
    '제주 낚시',
    '부산 스시',
    '서울 당구',
    '서울 장군 족발',
    '부산 항구 포차',
    '광주 식구',
    '대전 친구네',
    '인천 문구 카페',
  ])('시·도로 시작하는 이름 "%s" 는 주소가 아니다', (n) => {
    expect(parsePlaceShare(n).name).toBe(n);
    expect(parsePlaceShare(`[네이버지도]\n${n}\n서울 마포구 연희로1길 43\nhttps://naver.me/x`).name).toBe(n);
    expect(parsePlaceShare(`[네이버지도] ${n} 서울 마포구 연희로1길 43 https://naver.me/x`).name).toBe(n);
  });

  it('진짜 시·군·구는 그대로 주소 — 예외 낱말로 끝나는 구 이름도', () => {
    for (const addr of [
      '서울 서대문구 연세로4길 12 1층',
      '서울 동대문구 왕산로 214',
      '경기 성남시 분당구 판교역로 235',
      '경기 의정부시 민락동 12',
      '경북 청도군 각북면 오리 123',
      '서울 중구 을지로 100',
    ]) {
      expect(parsePlaceShare(`[네이버지도]\n${addr}\nhttps://naver.me/x`).name).toBeNull();
      expect(parsePlaceShare(`[네이버지도] 우슬 ${addr} https://naver.me/x`).name).toBe('우슬');
    }
  });

  it('세종 읍·면 주소가 한 줄 입력에서 이름에 붙지 않는다', () => {
    expect(
      parsePlaceShare('[카카오맵] 카페 온 세종 조치원읍 새내로 123 https://kko.to/AbC').name,
    ).toBe('카페 온');
    expect(parsePlaceShare('[카카오맵]\n세종 조치원읍 새내로 123\nhttps://kko.to/AbC').name).toBeNull();
  });
});

describe('parsePlaceShare — 이름 줄을 소음으로 잘못 버리지 않는다', () => {
  it.each([
    '2층 카페',
    '3층집',
    '2층 201호 식당',
    '공유 한식당',
    '공유한옥',
    '(구) 종로집 (본점)',
    '길찾기 쉬운 집',
    '설치미술 카페',
    '다운로드 커피',
    '카페 (성수동)',
    '카페 (성수동2가)',
  ])('"%s" 는 그대로 이름', (n) => {
    expect(parsePlaceShare(n).name).toBe(n);
    expect(parsePlaceShare(`[카카오맵] ${n}\n서울 성동구 성수이로 78\nhttps://kko.to/x`).name).toBe(n);
    expect(
      parsePlaceShare(`[카카오맵] ${n} 서울 성동구 성수이로 78 1층 https://kko.to/x`).name,
    ).toBe(n);
  });

  it('줄 전체가 층·호·괄호 한 쌍이면 여전히 상세 주소로 거른다', () => {
    for (const l of ['1층', '2층 201호', '지하 1층', 'B1층', '101호', '(성수동2가)', '(문정동)', '(04790)', '1층 (성수동2가)']) {
      expect(parsePlaceShare(`[카카오맵]\n${l}\nhttps://kko.to/x`).name).toBeNull();
    }
  });

  it('안내 줄은 여전히 거른다 (줄 끝·조사가 있는 경우)', () => {
    for (const l of ['앱 다운로드', '카카오맵 설치하기', '길찾기', '자세히 보기!', '공유했어요', '카카오맵으로 공유합니다']) {
      expect(parsePlaceShare(`${l}\n우슬\nhttps://kko.to/x`).name).toBe('우슬');
    }
  });
});

describe('parsePlaceShare — 숫자로 끝나는 이름을 번지로 오판하지 않는다', () => {
  // 옛 코드에서도 정상이던 입력은 회귀 방지.
  it.each(['본가 2', '카페 제로 9', '세븐일레븐 종로 3', '진미 명가 1', '홍대 1', '한우마을 5'])(
    '"%s" 는 그대로 이름',
    (n) => {
      expect(parsePlaceShare(n).name).toBe(n);
      expect(parsePlaceShare(`[카카오맵] ${n}\n서울 성동구 성수이로 78\nhttps://kko.to/x`).name).toBe(n);
      expect(
        parsePlaceShare(`[카카오맵] ${n} 서울 성동구 성수이로 78 https://kko.to/x`).name,
      ).toBe(n);
    },
  );

  it('시·도·구 없는 맨 주소는 줄이면 여전히 주소', () => {
    for (const addr of ['연남동 239-20', '을지로 127', '가로수길 5', '을지로3가 12-3', '신수동 81-17', '을지로13길 19']) {
      expect(parsePlaceShare(`[카카오맵]\n${addr}\nhttps://kko.to/x`).name).toBeNull();
    }
  });

  it('이름 뒤에 번지가 바로 붙는 한 줄도 (두 자리 이상·하이픈·층이 이어지면) 자른다', () => {
    expect(parsePlaceShare('곱창집 을지로 127 https://kko.to/x').name).toBe('곱창집');
    expect(parsePlaceShare('곱창집 연남동 239-20 https://kko.to/x').name).toBe('곱창집');
    expect(parsePlaceShare('곱창집 가로수길 5 1층 https://kko.to/x').name).toBe('곱창집');
  });
});

describe('parsePlaceShare — 사이트 이름 꼬리·표지', () => {
  it.each([
    ['우슬 | 카카오맵', '우슬'],
    ['우슬 : 네이버', '우슬'],
    ['우슬 - Google 지도', '우슬'],
    ['우슬 · 네이버 지도', '우슬'],
    ['우슬 — 네이버 플레이스', '우슬'],
    ['우슬 - Google Maps', '우슬'],
    ['우슬 | 카카오 맵', '우슬'],
  ])('"%s" → %s', (t, want) => {
    expect(parsePlaceShare(`${t} https://kko.to/x`).name).toBe(want);
    expect(parsePlaceShare(`${t}\nhttps://kko.to/x`).name).toBe(want);
  });

  it('구분 기호 없는 이름 끝 "네이버" 는 이름의 일부', () => {
    expect(parsePlaceShare('카페 네이버 https://kko.to/x').name).toBe('카페 네이버');
  });

  it('[네이버 플레이스] 표지', () => {
    expect(parsePlaceShare('[네이버 플레이스]\n우슬\nhttps://naver.me/x').name).toBe('우슬');
    expect(hasShareMarker('[네이버 플레이스] 우슬')).toBe(true);
  });
});

describe('nameFromMarkerPaste — 링크 없는 [지도] 붙여넣기', () => {
  it('붙인 글만으로 이름을 뽑는다 (칸에 이미 글이 있어도)', () => {
    expect(nameFromMarkerPaste('[지도] 노가리집', '기존 글')).toBe('노가리집');
    expect(nameFromMarkerPaste('[카카오맵] 노가리집\n서울 중구 을지로 100', '')).toBe('노가리집');
  });
  it('뽑을 게 없거나 지금 이름과 같으면 null — 기본 붙여넣기를 살린다', () => {
    expect(nameFromMarkerPaste('[지도] 노가리집', '노가리집')).toBeNull();
    expect(nameFromMarkerPaste('[지도] 노가리집', ' 노가리집 ')).toBeNull();
    expect(nameFromMarkerPaste('[지도]', '')).toBeNull();
    expect(nameFromMarkerPaste('그냥 글', '')).toBeNull(); // 표지 없음
    expect(nameFromMarkerPaste('[지도] 노가리집 https://kko.to/x', '')).toBeNull(); // 링크 있으면 absorb 몫
  });
});

describe('parsePlaceShare — 링크 경계·성능·이름 길이', () => {
  it('단축 링크 뒤에 붙은 한글 조사는 링크가 아니다', () => {
    const r = parsePlaceShare('https://naver.me/abc에서 확인');
    expect(r.url).toBe('https://naver.me/abc');
    expect(parsePlaceShare('우슬 https://kko.to/AbC_1-2를 보세요').url).toBe('https://kko.to/AbC_1-2');
    expect(parsePlaceShare('naver.me/abc입니다').url).toBe('https://naver.me/abc');
    expect(parsePlaceShare('https://kko.to/AbC우슬').name).toBeNull();
  });

  it('단축 링크라도 쿼리·끝 슬래시는 링크 그대로, 다른 호스트 경로는 건드리지 않는다', () => {
    expect(parsePlaceShare('https://naver.me/abc?x=1').url).toBe('https://naver.me/abc?x=1');
    expect(parsePlaceShare('https://naver.me/abc/').url).toBe('https://naver.me/abc/');
    expect(parsePlaceShare('https://map.naver.com/p/entry/place/1868364770에서').url).toBe(
      'https://map.naver.com/p/entry/place/1868364770에서',
    );
  });

  it('이름을 40자로 자를 때 이모지가 반쪽이 되지 않고 UTF-16 길이도 40 이하', () => {
    const n = `${'가'.repeat(39)}😀뒤`;
    const r = parsePlaceShare(`${n}\nhttps://kko.to/x`);
    expect(r.name).toBe('가'.repeat(39));
    const e = parsePlaceShare(`가${'😀'.repeat(30)}\nhttps://kko.to/x`);
    expect(e.name).toBe(`가${'😀'.repeat(19)}`);
    expect(e.name!.length).toBeLessThanOrEqual(40);
    expect(clipName('😀'.repeat(30))).toBe('😀'.repeat(20));
    expect(clipName('가나다', 2)).toBe('가나');
  });

  it(') 3만 개가 붙은 입력도 느려지지 않는다', () => {
    const t0 = performance.now();
    parsePlaceShare(`https://kko.to/x${')'.repeat(30000)}`);
    parsePlaceShare(`우슬 https://map.naver.com/a${')'.repeat(30000)}`);
    parsePlaceShare('가'.repeat(100000));
    parsePlaceShare(`${'서울 '.repeat(5000)}https://kko.to/x`);
    parsePlaceShare('\n'.repeat(100000));
    expect(performance.now() - t0).toBeLessThan(500);
  });

  it('정상 링크 뒤 닫는 괄호 여러 개', () => {
    expect(parsePlaceShare('(우슬 https://kko.to/x))').url).toBe('https://kko.to/x');
  });
});

describe('providerOf', () => {
  it('카카오·네이버 호스트 전부', () => {
    for (const h of [
      'map.kakao.com',
      'place.map.kakao.com',
      'm.map.kakao.com',
      'applink.map.kakao.com',
      'map.daum.net',
      'm.map.daum.net',
    ]) {
      expect(providerOf(`https://${h}/x`)).toEqual({ label: '카카오맵', kind: 'map' });
    }
    for (const h of ['kko.to', 'kko.kakao.com']) {
      expect(providerOf(`https://${h}/x`)).toEqual({ label: '카카오', kind: 'link' });
    }
    for (const h of ['map.naver.com', 'm.map.naver.com']) {
      expect(providerOf(`https://${h}/x`)).toEqual({ label: '네이버 지도', kind: 'map' });
    }
    for (const h of ['m.place.naver.com', 'pcmap.place.naver.com']) {
      expect(providerOf(`https://${h}/restaurant/1`)).toEqual({
        label: '네이버 플레이스',
        kind: 'map',
      });
    }
    expect(providerOf('http://KKO.TO/x')?.label).toBe('카카오');
  });

  it('구글 지도 PC 링크는 경로까지 본다', () => {
    expect(providerOf('https://www.google.com/maps/place/x')?.label).toBe('구글 지도');
    expect(providerOf('https://www.google.com/search?q=x')?.label).toBe('google.com');
    expect(providerOf('https://www.google.com.evil.example/maps')?.label).toBe(
      'google.com.evil.example',
    );
  });

  it('카카오 위장 호스트도 실제 호스트로 보인다', () => {
    expect(providerOf('https://kko.to.evil.example/x')?.label).toBe('kko.to.evil.example');
    expect(providerOf('https://evil.example/applink.map.kakao.com')?.label).toBe('evil.example');
    expect(providerOf('https://map.kakao.com@evil.example/x')?.label).toBe('evil.example');
  });

  it('정확한 호스트로만 판정', () => {
    expect(providerOf('https://map.naver.com/p/1')).toEqual({ label: '네이버 지도', kind: 'map' });
    expect(providerOf('https://place.map.kakao.com/1')?.label).toBe('카카오맵');
    // 단축 링크는 지도라고 단정하지 않는다
    expect(providerOf('https://naver.me/x')).toEqual({ label: '네이버', kind: 'link' });
  });

  it('위장 호스트는 실제 호스트로 보인다', () => {
    expect(providerOf('https://naver.me.evil.example/x')?.label).toBe('naver.me.evil.example');
    expect(providerOf('https://naver.me@evil.example/x')?.label).toBe('evil.example');
    // 키릴 a — punycode 로 드러난다
    expect(providerOf(`https://n${String.fromCharCode(0x430)}ver.me/x`)?.label).toBe(
      'xn--nver-53d.me',
    );
  });

  it('모르는 호스트는 www. 만 떼고 그대로', () => {
    expect(providerOf('https://www.example.com/a')?.label).toBe('example.com');
  });

  it('http(s) 가 아니면 null', () => {
    expect(providerOf('javascript:alert(1)')).toBeNull();
    expect(providerOf('not a url')).toBeNull();
  });
});

describe('safeHref', () => {
  it('http(s) 만 통과', () => {
    expect(safeHref('https://naver.me/x')).toBe('https://naver.me/x');
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref('data:text/html,x')).toBeNull();
    expect(safeHref(null)).toBeNull();
  });
});


describe('mapSearchLinks', () => {
  it('이름을 인코딩해 네이버·카카오 검색 링크를 만든다', () => {
    const links = mapSearchLinks(' 을지로 노가리&골목 ');
    expect(links.map((l) => l.href)).toEqual([
      'https://map.naver.com/p/search/%EC%9D%84%EC%A7%80%EB%A1%9C%20%EB%85%B8%EA%B0%80%EB%A6%AC%26%EA%B3%A8%EB%AA%A9',
      'https://map.kakao.com/?q=%EC%9D%84%EC%A7%80%EB%A1%9C%20%EB%85%B8%EA%B0%80%EB%A6%AC%26%EA%B3%A8%EB%AA%A9',
    ]);
  });
  it('빈 이름이면 없음', () => {
    expect(mapSearchLinks('  ')).toEqual([]);
  });
});

describe('parsePlaceShare — 2차 리뷰 반영', () => {
  it.each(['서대문구', '동대문구', '분당구', '기장군', '남해군'])(
    '이름이 예외 낱말로 끝나는 진짜 시·군·구 %s 는 주소로 본다',
    (gu) => {
      const sido = { 서대문구: '서울', 동대문구: '서울', 분당구: '경기 성남시', 기장군: '부산', 남해군: '경남' }[gu];
      expect(parsePlaceShare(`[카카오맵] 가게 ${sido} ${gu} 어떤로 123 https://kko.to/a`).name).toBe('가게');
      expect(parsePlaceShare(`[네이버지도]\n${sido} ${gu} 어떤로 123\nhttps://naver.me/a`).name).toBeNull();
    },
  );
  it('기장군·남해군 읍 주소가 이름에 붙지 않는다', () => {
    expect(parsePlaceShare('[카카오맵] 가게 부산 기장군 기장읍 차성로 123 https://kko.to/a').name).toBe('가게');
    expect(parsePlaceShare('[카카오맵] 가게 경남 남해군 남해읍 화전로 45 https://kko.to/a').name).toBe('가게');
  });
  it('2000자 상한에서 잘린 링크는 버린다', () => {
    const r = parsePlaceShare('x'.repeat(1990) + ' https://naver.me/abcdefgh12');
    expect(r.urls).toEqual([]);
  });
  it('단축 링크 뒤에 붙은 문장 조각은 이름이 되지 않는다', () => {
    expect(parsePlaceShare('https://kko.to/abc입니다')).toMatchObject({ url: 'https://kko.to/abc', name: null });
    expect(parsePlaceShare('https://naver.me/abc에서').url).toBe('https://naver.me/abc');
  });
  it('같은 [지도] 글을 다시 붙이면 같은 이름으로 본다', () => {
    expect(isSameMarkerPaste('[지도] 노가리집', '노가리집')).toBe(true);
    expect(isSameMarkerPaste('[지도] 노가리집', '을지로')).toBe(false);
    expect(isSameMarkerPaste('[지도] 노가리집', '')).toBe(false);
    expect(nameFromMarkerPaste('[지도] 노가리집', '노가리집')).toBeNull();
  });
});
