// [12/14 대표] 학교별 유형 문제집 — 그 학교의 최근 4개년 기출을 단원·유형별로 다시 묶어 PDF 한 권으로 판다(학생용).
// 같은 구성은 한 번만 굽고(booklet_jobs → 아이윈브 일꾼 tools/pdf_worker/booklet.py) 서점 책 한 권으로 등록해 둔다. 결제·받기는 서점 책과 같다.
export const BOOKLET_SERIES = '학교별 유형 문제집';
export const BOOKLET_PRICE_PER_QUESTION = 100;
export const BOOKLET_MIN_QUESTIONS = 10;   // 1,000원 미만은 결제 단위가 너무 작아 받지 않는다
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
