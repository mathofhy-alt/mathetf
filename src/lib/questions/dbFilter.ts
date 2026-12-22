/**
 * 출제 자료(exam_materials 메타데이터) 한 칸의 모양.
 *
 * [12/22] 이 파일에 있던 buildDbOrConditions(자료 목록 → PostgREST .or() 조건)는 부르는 곳이 없어 지웠다.
 *   검색·단원 목록의 범위 규칙은 lib/questions/scope.ts 의 toScopeRule 과 DB 함수(question_bank_*)에만 있다 — 규칙을 고칠 때는 그쪽만 고친다.
 *   (모의 선택과목 목록도 scope.ts 의 mockSubjects 하나만 남았다)
 */

export interface DbDescriptor {
    school?: string;
    grade?: string | number;
    year?: string | number;
    exam_year?: string | number;
    semester?: string | number;
    exam_type?: string;
    subject?: string;
    title?: string;
    /**
     * 이 개인DB가 가리키는 questions.source_db_id.
     * 2014 고2 3월처럼 A형·B형이 같은 회차(학교·학년·연도·월·과목 전부 동일)에 있으면
     * 메타데이터만으로는 구분이 불가능해 양쪽 DB 모두 전체 문항을 반환한다.
     * 이 값이 있으면 그것 하나로 매칭한다. (2026-08-20)
     */
    source_db_id?: string | null;
}
