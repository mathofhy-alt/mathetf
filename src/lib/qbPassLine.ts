import type { PassInfo } from '@/components/question-bank/PassModal';

// [12/22] PassModal.tsx 에서 옮겨 옴 — 문구·분기는 한 글자도 바꾸지 않았다.
//   하단 바·마이페이지가 이 한 줄만 쓰는데 결제 창 파일에서 가져오면 결제 묶음이 본체 번들에 같이 실린다.
//   위 import 는 type 전용이라 번들에 PassModal 을 끌어오지 않는다.
const md = (iso: string) => { const d = new Date(iso); return `${d.getMonth() + 1}월 ${d.getDate()}일`; };

/** 하단 바·마이페이지에 쓰는 한 줄 (10/7) */
export function passLine(p: PassInfo | null, examOnly = false): string {   // examOnly: 시험지 만들기 화면 — 좁은 바에 저장 횟수만
    if (!p) return '';
    // [12/26 대표] 내신 = 이용권 전용 — 주 무료 횟수가 없다(규칙 전에 산 이용권이 남은 회원만 옛 문구 그대로)
    if (p.naesinRule && !p.legacyFree) {
        const sheet = p.sheetLeft > 0 ? ` · 시험지 1장권 ${p.sheetLeft}장${p.sheetExpiresAt ? ` (${md(p.sheetExpiresAt)}까지 사용)` : ''}` : '';
        const exam = p.examUntil ? ` · 시험대비권 ${md(p.examUntil)}까지 (시험지·프린트 합쳐 ${p.examLeft}건 남음)` : '';
        if (examOnly) return p.passUntil ? `강사 이용권 ${md(p.passUntil)}까지` : p.admin ? '저장 무제한' : `모의고사·사관·경찰대 무료 · ${p.naesinOpen ? '내신·학교 양식은 이용권 사용' : '내신·학교 양식은 이용권 전용'}${sheet}${exam}`;
        if (p.passUntil) return `이용권 ${md(p.passUntil)}까지`;
        if (p.unlimited) return '';
        const extra = p.onceLeft > 0 ? ` · 1회권 ${p.onceLeft}장` : '';
        if (p.examUntil) return `시험대비권 ${md(p.examUntil)}까지 · 시험지·프린트 합쳐 ${p.examLeft}건 남음 · 예상문제 횟수 제한 없음${extra}`;
        return `모의고사 시험지 무료 · 시험지 1장권 ${p.sheetLeft}장 · 프린트 ${p.freeBundleLeft}건 · 예상 오늘 ${p.predictDayLeft}회·이번 주 ${p.predictWeekLeft}회 남음${extra}`;
    }
    if (examOnly) return `이번 주 무료 ${p.freeExamLeft}회 남음 · 월요일 0시에 다시 채워져요 · 시험지 1장권 ${p.sheetLeft}장${p.sheetExpiresAt ? ` (${md(p.sheetExpiresAt)}까지 사용)` : ''}${p.passUntil ? ` · 강사 이용권 ${md(p.passUntil)}까지` : p.unlimited ? ' · 저장 무제한' : ''}${p.examUntil ? ` · 시험대비권 ${md(p.examUntil)}까지 (시험지·프린트 합쳐 ${p.examLeft}건 남음)` : ''}`;
    if (p.passUntil) return `이용권 ${md(p.passUntil)}까지`;
    if (p.unlimited) return '';
    const extra = p.onceLeft > 0 ? ` · 1회권 ${p.onceLeft}장` : '';
    if (p.examUntil) return `시험대비권 ${md(p.examUntil)}까지 · 시험지·프린트 합쳐 ${p.examLeft}건 남음 · 예상문제 횟수 제한 없음${extra}`;
    return `이번 주 무료 시험지 ${p.freeExamLeft}회 · 시험지 1장권 ${p.sheetLeft}장 · 프린트 ${p.freeBundleLeft}건 · 예상 오늘 ${p.predictDayLeft}회·이번 주 ${p.predictWeekLeft}회 남음${extra}`;
}
