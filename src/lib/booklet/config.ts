// [12/14 대표] 학교별 유형 문제집 — 그 학교의 최근 4개년 기출을 단원·유형별로 다시 묶어 PDF 한 권으로 판다(학생용).
// 같은 구성은 한 번만 굽고(booklet_jobs → 아이윈브 일꾼 tools/pdf_worker/booklet.py) 서점 책 한 권으로 등록해 둔다. 결제·받기는 서점 책과 같다.
export const BOOKLET_SERIES = '학교별 유형 문제집';
// [12/14 대표] 문항당 정가 30원, 출시 기념 20원. 기념가를 끝낼 때는 아래 값을 30으로 올리고 이미 만든 책 값(store_books.price)도 함께 올린다.
export const BOOKLET_LIST_PRICE_PER_QUESTION = 30;
export const BOOKLET_PRICE_PER_QUESTION = 20;
export const BOOKLET_MIN_QUESTIONS = 10;
export const BOOKLET_YEARS = 4;
export const BOOKLET_ADMIN = 'mathofhy@naver.com';
// 공개 전에는 대표 계정만 본다. NEXT_PUBLIC 값은 빌드 때 굳는다.
// [12/14] 전체 공개. 급히 내릴 때는 Vercel 환경변수 NEXT_PUBLIC_BOOKLET_ENABLED=false (그래도 대표 계정에는 보인다).
export const bookletEnabled = () => process.env.NEXT_PUBLIC_BOOKLET_ENABLED !== 'false';
export const bookletAllowed = (email?: string | null) => bookletEnabled() || email === BOOKLET_ADMIN;

// 단원 이름은 DB 에 붙여 쓴 채 들어 있다 — 화면·책에는 띄어 쓴 이름으로.
const UNIT_LABEL: Record<string, string> = {
    '합성함수와역함수': '합성함수와 역함수', '여러가지방정식': '여러 가지 방정식', '여러가지부등식': '여러 가지 부등식', '순열조합': '순열과 조합',
    '직선의방정식': '직선의 방정식', '원의방정식': '원의 방정식', '도형의이동': '도형의 이동', '삼각함수그래프': '삼각함수의 그래프', '삼각함수활용': '삼각함수의 활용',
    '등차등비수열': '등차수열과 등비수열', '수열의합': '수열의 합', '수학적귀납법': '수학적 귀납법', '지수로그함수활용': '지수·로그함수의 활용', '함수의극한': '함수의 극한',
    '함수의연속': '함수의 연속', '미분계수와도함수': '미분계수와 도함수', '도함수의활용': '도함수의 활용', '정적분의활용': '정적분의 활용', '수열의극한': '수열의 극한',
    '여러가지미분법': '여러 가지 미분법', '여러가지적분법': '여러 가지 적분법', '경우의수': '경우의 수',
};
export const bookletUnitLabel = (unit: string) => UNIT_LABEL[unit] || unit;

// 카드·책에 쓰는 줄인 학교 이름. 대학 사범대학 부속고는 「동대부가람고」 꼴로(tools/pdf_worker/booklet.py short_name 과 같은 규칙).
export const bookletShort = (school: string) => {
    const m = school.match(/^(\S)\S*?대학교사범대학부속(.*)고등학교$/);
    return m ? `${m[1]}대부${m[2]}고` : school.replace('등학교', '');
};

// [12/14 대표] 비슷한 기출문제 한 회분 — 그 시험의 문항마다 가장 비슷한 다른 학교 기출을 한 문제씩 골라 같은 순서로 묶은 PDF. 한 권 1,000원.
// 처음 사는 사람이 누를 때 굽고, 그 뒤로는 저장된 책으로 보낸다(유형 문제집과 같은 길).
export const BOOKLET_SIMILAR_SERIES = '비슷한 기출문제';
export const SIMILAR_PRICE = 1000;
export const SIMILAR_MIN_QUESTIONS = 10;
export const SIMILAR_MIN_SCORE = 70;   // 재정렬 점수: 90↑ 숫자만 다른 문제, 70~89 설정이 바뀐 문제. 그 아래는 싣지 않는다
// 서점 목록·사이트맵·검색에 싣지 않는, 시험지 상세에서 만들어 사는 책들.
export const isBookletSeries = (series?: string | null) => series === BOOKLET_SERIES || series === BOOKLET_SIMILAR_SERIES;
