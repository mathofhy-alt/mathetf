// [12/26 대표] 내신 문항 = 이용권 구매자 전용. 모의고사(전국연합·평가원·수능)·사관·경찰대는 누구나 횟수 제한 없이 무료.
//   화면(잠금 표시)과 서버(그림 차단·저장 차단)가 같은 판정을 쓴다. 서버 전용 코드를 넣지 말 것.
//   회원 전용 개인DB(시중 교재, work_status 'private')는 따로 결제한 자료라 내신으로 보지 않는다.
//   학교 이름·시험 종류로 가른다 — 12/26 운영 DB 로 확인: 공개 문항 가운데 아래 두 식에 안 걸리는 것은 전부 「N학기 중간·기말」이다.
export type NaesinLike = { school?: string | null; semester?: string | null; work_status?: string | null };
const OPEN_SCHOOL = /사관|경찰대|전국연합|평가원|수능/;
const OPEN_TERM = /입학|모의|수능|학력평가/;
export const isNaesin = (q: NaesinLike | null | undefined): boolean =>
    !!q && q.work_status !== 'private' && !OPEN_SCHOOL.test(q.school || '') && !OPEN_TERM.test(q.semester || '');

export const NAESIN_LOCK_COPY = '내신 문제는 이용권 회원 전용입니다. 모의고사·사관·경찰대 문제는 횟수 제한 없이 무료로 만들 수 있어요.';
