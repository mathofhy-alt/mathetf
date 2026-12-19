'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { createClient } from '@/utils/supabase/client';
import { gaEvent } from '@/lib/analytics/ga';
import { X } from 'lucide-react';
import BookletCard from '@/components/BookletCard';
import { BOOKLET_MIN_QUESTIONS } from '@/lib/booklet/config';
import { clearPendingPayment, rememberPaymentReview, clearPaymentReview } from '@/lib/payments/client';
type BoughtExam = { id: string; school: string; grade: string; units: string[] };
// 결제사 상태를 서버에서 확정한 뒤 복구 포인터를 정리하고 완료 문구를 보여 준다(구매 내역은 버튼으로).
export default function PaymentReturn() {
    const [message,setMessage] = useState('결제 결과를 확인하고 있습니다.');
    const [done,setDone] = useState(false);
    const [busy,setBusy] = useState(false);
    const [unpaid,setUnpaid] = useState(false);
    const [choice,setChoice] = useState(false);
    const [offer,setOffer] = useState<BoughtExam | null>(null);   // 유료 시험지 파일을 산 뒤 권하는 유형 문제집
    const verifying = useRef(false);
    async function verify() {
        if (verifying.current) return;
        verifying.current = true;
        setBusy(true);
        setUnpaid(false); setChoice(false);
        try {
            const params = new URLSearchParams(window.location.search);
            const paymentId = params.get('paymentId');
            if (!paymentId) { setMessage('주문 번호가 없습니다. 결제를 시작한 화면에서 결과 확인을 눌러주세요.'); return; }
            // Redirect code/message are untrusted and can race with approval.
            // Always reconcile PAID on the server before clearing recovery state.
            const res = await fetch('/api/payments/complete', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({paymentId}), signal:AbortSignal.timeout(45000) });
            if (res.status===401) { window.location.href=`/login?next=${encodeURIComponent(window.location.pathname+window.location.search)}`; return; }
            const data = await res.json();
            if (['PAYMENT_MANUAL_REVIEW', 'PAYMENT_REFUND_PENDING'].includes(data.code)) {
                const { data: { user } } = await createClient().auth.getUser();
                if (user) rememberPaymentReview(user.id, 'cart', paymentId);
            }
            if (['PAYMENT_NOT_PAID', 'PAYMENT_SUPERSEDED', 'PAYMENT_REFUNDED', 'PAYMENT_RETRY_CHOICE', 'PAYMENT_CLOSED'].includes(data.code)) {
                const { data: { user } } = await createClient().auth.getUser();
                if (user && ['PAYMENT_SUPERSEDED', 'PAYMENT_REFUNDED', 'PAYMENT_CLOSED'].includes(data.code)) for (const kind of ['topup', 'cart']) {
                    clearPendingPayment(user.id, kind, paymentId);
                    clearPaymentReview(user.id, kind, paymentId);
                }
                setUnpaid(data.code !== 'PAYMENT_RETRY_CHOICE');
                setChoice(data.code === 'PAYMENT_RETRY_CHOICE');
            }
            if (!res.ok || !data.success) throw new Error(data.message);
            const {data:{user}} = await createClient().auth.getUser();
            if(user) { clearPendingPayment(user.id, data.kind, paymentId); clearPaymentReview(user.id, data.kind, paymentId); }
            if (!data.alreadyProcessed) gaEvent('purchase', { transaction_id: paymentId, value: data.amount, currency: 'KRW', kind: data.kind });
            // [12/18 대표] 완료 문구를 볼 수 있게 자동으로 넘기지 않는다. 산 것에 맞춰 문구를 고르고, 유료 시험지 파일을 샀으면 그 학교 유형 문제집을 권한다.
            let bought: { files: number; others: number; exams: BoughtExam[] } | null = null;
            if (data.kind !== 'topup' && !data.hasStoreBooks) bought = await fetch(`/api/payments/bought?paymentId=${encodeURIComponent(paymentId)}`).then(r => r.ok ? r.json() : null).catch(() => null);
            setDone(true);
            setMessage(data.kind==='topup' ? `${data.points.toLocaleString()} 포인트 충전이 완료되었습니다.`
                : data.hasStoreBooks ? '책 구매가 완료되었습니다. 마이페이지 구매 내역에서 책을 받거나 이용할 수 있습니다.'
                : bought && bought.files > 0 && bought.others === 0 ? '결제가 완료되었습니다. 구매한 자료는 내 보관함의 구매 내역에서 바로 받을 수 있습니다.'
                : bought && bought.files === 0 && bought.others > 0 ? '결제가 완료되었습니다. 이용권은 시험지 만들기에 바로 적용됩니다.'
                : '결제가 완료되었습니다. 이용권은 시험지 만들기에 바로 적용되고, 자료는 마이페이지 구매 내역에서 받을 수 있습니다.');
            const exam = bought?.exams?.[0];
            if (exam) {
                // 문제집으로 묶을 문항이 모자란 학교는 권하지 않는다(카드가 스스로 숨는 기준과 같다).
                const units = await fetch(`/api/booklet?school=${encodeURIComponent(exam.school)}&grade=${encodeURIComponent(exam.grade)}`).then(r => r.ok ? r.json() : null).catch(() => null);
                const total = (units?.units || []).reduce((sum: number, u: { n: number }) => sum + u.n, 0);
                if (total >= BOOKLET_MIN_QUESTIONS) setOffer(exam);
            }
        } catch (e:any) { setMessage(e.message || '같은 주문의 결과를 다시 확인해주세요.'); }
        finally { verifying.current = false; setBusy(false); }
    }
    useEffect(()=>{ void verify(); },[]);
    return <div className="rd rd-auth rd-cart-ret">
        <div className="rd-auth-card">
            <Link href="/" className="rd-auth-brand"><Image src="/icon.svg" alt="" width={32} height={32} /><span>수학ETF</span></Link>
            <h1 className="rd-auth-title">결제 결과</h1>
            <p role="status" className={done ? 'rd-cart-ret-msg is-done' : 'rd-cart-ret-msg'}>{message}</p>
            <div className="rd-cart-ret-actions">
                {!done && !unpaid && <button disabled={busy} onClick={verify} className="rd-btn rd-btn-primary rd-btn-block">결제 결과 다시 확인</button>}
                {unpaid && <Link href="/cart" className="rd-btn rd-btn-primary rd-btn-block">장바구니에서 다시 결제</Link>}
                {choice && <Link href="/cart" className="rd-btn rd-btn-gray rd-btn-block">결제창을 닫았어요 · 장바구니에서 새로 결제</Link>}
                <Link href="/mypage" className={done ? 'rd-btn rd-btn-primary rd-btn-block' : 'rd-btn rd-btn-gray rd-btn-block'}>내 보관함으로</Link>
            </div>
        </div>
        <Link className="rd-auth-home" href="/">홈으로 돌아가기</Link>
        {offer && <div className="rd rd-overlay" style={{ zIndex: 300 }} onClick={e => { if (e.target === e.currentTarget) setOffer(null); }}>
            <div className="rd-modal rd-modal-sm rd-cart-ret-offer" role="dialog" aria-modal="true" aria-labelledby="ret-offer-title">
                <div className="rd-modal-head">
                    <div>
                        <h2 id="ret-offer-title" className="rd-modal-title">결제가 완료되었습니다</h2>
                        <p className="rd-modal-sub">구매한 자료는 내 보관함의 구매 내역에서 받을 수 있습니다.</p>
                    </div>
                    <button type="button" className="rd-modal-x" aria-label="닫기" onClick={() => setOffer(null)}><X size={20} /></button>
                </div>
                <div className="rd-modal-body">
                    <BookletCard examId={offer.id} school={offer.school} grade={offer.grade} examUnits={offer.units} brief where="paid" />
                </div>
                <div className="rd-modal-actions">
                    <Link href="/mypage" className="rd-btn rd-btn-gray rd-btn-block">괜찮아요 · 구매한 자료 받으러 가기</Link>
                </div>
            </div>
        </div>}
    </div>;
}
