'use client';

import { Lock } from 'lucide-react';

// [12/26 대표] 내신 = 이용권 전용 — 이용권 없는 회원에게는 서버가 내신 문항 그림을 주지 않는다. 그 자리에 그리는 잠금 칸.
//   누르면 이용권 창을 연다(부모가 넘긴 onClick). 출처(학교·연도·번호)는 카드 머리·꼬리에 그대로 보인다.
export default function NaesinLock({ onClick, small }: { onClick?: () => void; small?: boolean }) {
    return (
        <button type="button" className={`rd-naesin-lock${small ? ' is-small' : ''}`} onClick={onClick}>
            <span className="rd-naesin-lock-ic" aria-hidden="true"><Lock size={small ? 16 : 20} /></span>
            <b>이용권 전용 내신 문제</b>
            <small>눌러서 이용권 보기</small>
        </button>
    );
}
